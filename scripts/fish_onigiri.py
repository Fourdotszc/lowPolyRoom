"""Cut the rice ball out of the first frame of her eat clip, for the rice balls thrown into the room.

    python scripts/fish_onigiri.py

The eat clip (new_eat) starts with the rice ball lying on the floor in front of her feet; she picks it up around
frame 7. The thrown rice ball (web/src/fish/food.js) is that very picture, and she walks to where the ball of frame 0
lands exactly on it (fish.js eatSpot); when the clip starts the thrown one disappears and the drawn one carries on.

From the sharp atlas's frame 0 the ball is found by its white / grey rice; its convex hull (a rounded triangle, so
that covers the nori too), grown by its black outline, is cut out with a transparent background:

    web/public/fish/onigiri.png    the picture (sharp-atlas pixels)
    web/public/fish/onigiri.json   {"clip", "frame", "w", "h": its size in canvas px (the room's metres per canvas px
                                    are fish.js MPC), "x", "y": the middle of its bottom edge, canvas px from her feet
                                    (y down; the clip's ground lift not included)}

Re-run after build_sprites.py rebuilds new_eat.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import ConvexHull

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "fish"
CLIP, FRAME = "new_eat", 0
OUTLINE = 7          # sharp-atlas px of black outline around the rice and nori


def main() -> None:
    meta = json.loads((OUT / "sprites.json").read_text(encoding="utf-8"))
    a = meta["anims"][CLIP]
    H = a["hi"]
    atlas = np.array(Image.open(OUT / H["file"]).convert("RGBA"))
    r, c = divmod(FRAME, H["cols"])
    cell = atlas[r * H["h"]:(r + 1) * H["h"], c * H["w"]:(c + 1) * H["w"]]
    rgb = cell[..., :3].astype(int)
    hi_, lo_ = rgb.max(2), rgb.min(2)
    opaque = cell[..., 3] > 128

    # where to look: the bottom fifth of the frame (she stands above it; the ball lies at her feet)
    band = np.zeros(opaque.shape, bool)
    band[int(H["h"] * 0.78):, :] = True
    rice = opaque & band & (lo_ > 150) & (hi_ - lo_ < 45)                      # white to light grey
    seeds, n = ndimage.label(rice)
    if not n:
        raise SystemExit("no rice found in frame 0")
    biggest = 1 + int(np.argmax(ndimage.sum(rice, seeds, range(1, n + 1))))
    # the ball is a rounded triangle: the convex hull of its rice covers the nori on it too, then its black outline
    ys, xs = np.nonzero(seeds == biggest)
    hull = ConvexHull(np.stack([xs, ys], 1))
    poly = Image.new("L", (opaque.shape[1], opaque.shape[0]), 0)
    ImageDraw.Draw(poly).polygon([(float(xs[v]), float(ys[v])) for v in hull.vertices], fill=1)
    ball = ndimage.binary_dilation(np.array(poly, bool), iterations=OUTLINE) & opaque
    ys, xs = np.nonzero(ball)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    pic = cell[y0:y1, x0:x1].copy()
    pic[..., 3] = np.where(ball[y0:y1, x0:x1], pic[..., 3], 0)
    Image.fromarray(pic).save(OUT / "onigiri.png")

    # sharp-atlas px -> canvas px around her feet (the cell spans the clip's box)
    l, t, rr, b = a["box"]
    sx, sy = (rr - l) / H["w"], (b - t) / H["h"]
    info = {"clip": CLIP, "frame": FRAME, "w": round(float((x1 - x0) * sx), 2), "h": round(float((y1 - y0) * sy), 2),
            "x": round(float(l + (x0 + x1) / 2 * sx), 2), "y": round(float(t + y1 * sy), 2)}
    (OUT / "onigiri.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
    print(info, f"{x1 - x0}x{y1 - y0} px")


if __name__ == "__main__":
    main()
