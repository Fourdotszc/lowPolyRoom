"""The arm she pets her cat with, per frame of new_pet_cat -> web/public/fish/new_pet_cat_arm.json.

    python scripts/fish_arm.py

While she pets the cat, only her arm is drawn in front of it (the rest of her, her hair spread on the floor and her
feet, stays behind it, as it would be: the cat sits in front of her). fish.js needs to know where the arm is in each
frame: a convex polygon around it, in canvas px around her feet (x right, y down, like the clip's `box`).

The arm is found by colour: the cream sleeve and the hand are the only light, unsaturated, non-blue parts of her low
down (the face is higher up, hair highlights are blue, the cuff stripes are pink and navy). Around where her hand
rests (fish.js PET_HAND) the lowest light patch is the hand; the sleeve is the biggest light patch close to it. The
polygon is the convex hull of both (so the striped cuff between them is inside), grown by the ink line around them.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
FISH = ROOT / "web" / "public" / "fish"
CLIP = "new_pet_cat"
HAND = (-12, -4)                  # fish.js PET_HAND.at
REGION = (-75, -58, 45, 14)       # canvas px searched (x0, y0, x1, y1): below her face
GROW = 4                          # canvas px: the ink outline around the arm and a little to spare
MAX_POINTS = 12                   # the shader takes up to this many


def light_mask(rgba: np.ndarray) -> np.ndarray:
    r, g, b, a = (rgba[..., i].astype(int) for i in range(4))
    return (a > 128) & (r > 165) & (g > 150) & (b > 120) & (b < r + 15)


def hull(points: np.ndarray) -> list:
    """Convex hull, monotone chain; counter-clockwise for x right / y up (clockwise on the canvas, y down)."""
    pts = sorted(set(map(tuple, points.tolist())))
    if len(pts) < 3:
        return pts
    cross = lambda o, a, b: (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def simplify(poly: list, n: int) -> list:
    """Drop the vertices whose triangle with their neighbours is smallest until n are left (it stays convex)."""
    poly = list(poly)
    while len(poly) > n:
        areas = []
        for i in range(len(poly)):
            a, b, c = poly[i - 1], poly[i], poly[(i + 1) % len(poly)]
            areas.append(abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])))
        poly.pop(int(np.argmin(areas)))
    return poly


def arm_of(frame: Image.Image, box: list) -> list:
    # down to canvas px (one pixel per canvas px), then the region below her face
    l, t, r, b = box
    w, h = round(r - l), round(b - t)
    small = np.asarray(frame.resize((w, h), Image.BOX))
    x0, y0, x1, y1 = REGION
    ox, oy = round(x0 - l), round(y0 - t)
    sub = small[oy:oy + (y1 - y0), ox:ox + (x1 - x0)]
    labels, n = ndimage.label(light_mask(sub))
    if not n:
        return []
    ys, xs = np.nonzero(labels)
    cx, cy = xs + x0, ys + y0                                     # canvas px
    lab = labels[ys, xs]
    rgb = sub[ys, xs, :3].astype(int)
    patches = {}
    for k in range(1, n + 1):
        m = lab == k
        if m.sum() < 6:
            continue                                              # specks (glints, stripe ends)
        # skin is redder (more red over green than green over blue), the cream sleeve yellower
        skin = np.mean(rgb[m, 0] - rgb[m, 1]) > np.mean(rgb[m, 1] - rgb[m, 2])
        patches[k] = {"pts": np.stack([cx[m], cy[m]], 1), "skin": skin, "size": int(m.sum())}
    if not patches:
        return []
    near = lambda p: np.min(np.hypot(p["pts"][:, 0] - HAND[0], (p["pts"][:, 1] - HAND[1]) * 1.5))
    # the hand: the skin patch nearest where the hand rests (low down: her chin is skin too, higher up)
    hands = [k for k, p in patches.items() if p["skin"] and np.max(p["pts"][:, 1]) > -40]
    hand = min(hands, key=lambda k: near(patches[k])) if hands else None
    keep = {hand} if hand else set()
    # the sleeve: the biggest cream patch close to the hand (or, no hand in sight, nearest where it rests)
    creams = [k for k, p in patches.items() if not p["skin"]]
    if hand:
        hp = patches[hand]["pts"]
        gap = lambda k: np.min(np.hypot(*(patches[k]["pts"][:, None, :] - hp[None, :, :]).transpose(2, 0, 1)))
        creams = [k for k in creams if gap(k) < 18]
        if creams:
            keep.add(max(creams, key=lambda k: patches[k]["size"]))
    elif creams:
        keep.add(min(creams, key=lambda k: near(patches[k])))
    # and anything light low down around where the hand rests: only the hand and the cuff are light there (her
    # trousers are dark, her hair on the floor blue), but in shade the hand may not pass for skin
    for k, p in patches.items():
        if np.any((p["pts"][:, 1] > -15) & (np.abs(p["pts"][:, 0] - HAND[0]) < 30)):
            keep.add(k)
    if not keep:
        return []
    sel = np.isin(lab, list(keep))
    sel = np.isin(labels[ys, xs], list(keep))
    pts = np.stack([cx[sel], cy[sel]], 1).astype(float)
    # grow: every point also at GROW px around it (8 directions), then the hull
    ring = np.array([[np.cos(a), np.sin(a)] for a in np.linspace(0, 2 * np.pi, 8, endpoint=False)]) * GROW
    grown = (pts[:, None, :] + ring[None, :, :]).reshape(-1, 2)
    poly = hull(np.round(grown, 1))
    poly = simplify(poly, MAX_POINTS)
    return [[round(x, 1), round(y, 1)] for x, y in poly]


def main() -> None:
    meta = json.loads((FISH / "sprites.json").read_text(encoding="utf-8"))
    a = meta["anims"][CLIP]
    hi = a["hi"]
    atlas = Image.open(FISH / hi["file"]).convert("RGBA")
    cols, fw, fh = hi["cols"], hi["w"], hi["h"]
    polys = []
    for f in range(a["frames"]):
        cell = atlas.crop(((f % cols) * fw, (f // cols) * fh, (f % cols + 1) * fw, (f // cols + 1) * fh))
        polys.append(arm_of(cell, a["box"]))
    out = {"clip": CLIP, "frames": polys}
    text = json.dumps(out, indent=1)
    (FISH / f"{CLIP}_arm.json").write_text(text + "\n", encoding="utf-8")
    print(f"{len(polys)} frames, {sum(1 for p in polys if p)} with an arm")


if __name__ == "__main__":
    main()
