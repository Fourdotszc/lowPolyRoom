"""Normal maps for the whale-girl sprites by "inflating" each frame's silhouette (no AI).

    python scripts/fish_normals.py new_idle            # -> web/public/fish/new_idle_n.webp, "normal" in sprites.json
    D:/ComfyUI/ComfyUI_windows_portable/python_embeded/python.exe scripts/fish_normals.py new_idle --ai
                                                       # -> new_idle_n_ai.webp, from NormalCrafter (fish_normals_ai.py)

The silhouette (alpha) of every frame is blown up like a balloon: solve -laplace(u) = 4 inside it with u = 0 on the
edge, height = sqrt(u). For a disc that is exactly a hemisphere, for a long strip (an arm, the tail) a half cylinder,
so thin parts get thin round shapes and the body a big one, with no ridge along the middle. The normals of that height
field light her as a round figure: lit on the side that faces a lamp, shading into the other side, bright rims.
It knows nothing of what is inside the silhouette (an arm in front of the body, the face), that is what an AI normal
map would add.

The map is written in the layout of the regular atlas (same cells, same columns), so the viewer can move it with the
same per-frame offset. It is computed from the hi-res atlas when there is one (a cleaner edge), at WORK of its size.
Tangent space as three.js reads it: red = right, green = up in the picture, blue = towards the camera.
Alpha: how far the pixel is inside her outline (outline_distance), for the rim light. `--none` writes only that, with
flat normals, for clips without a normal map of their own; `--keep` rewrites it under an existing map.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve

OUT = Path(__file__).resolve().parent.parent / "web" / "public" / "fish"
WORK = 0.5          # solve at this fraction of the hi-res cell (the shape is smooth, the result is shrunk anyway)
FLAT = 0.7          # height scale: 1 = round cross-sections, less = flatter, more like a relief
HOLE = 300          # holes in her alpha smaller than this (full-size pixels) are filled for the distance
SDF_MAX = 16        # alpha: distance inside her outline in regular-atlas pixels / this (lighting.js reads the same)


def inflate(alpha: np.ndarray, flat: float) -> np.ndarray:
    """alpha (h, w) in 0..1 -> unit normals (h, w, 3); outside the silhouette the nearest edge normal."""
    inside = alpha > 0.5
    inside = ndimage.binary_opening(inside, iterations=1)       # no 1-px whiskers
    h, w = inside.shape
    idx = -np.ones((h, w), np.int64)
    n = int(inside.sum())
    if n == 0:
        out = np.zeros((h, w, 3), np.float32); out[..., 2] = 1
        return out
    idx[inside] = np.arange(n)
    ys, xs = np.nonzero(inside)
    rows, cols, vals = [np.arange(n)], [np.arange(n)], [np.full(n, 4.0)]
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        yy, xx = ys + dy, xs + dx
        ok = (yy >= 0) & (yy < h) & (xx >= 0) & (xx < w)
        nb = np.full(n, -1)
        nb[ok] = idx[yy[ok], xx[ok]]
        m = nb >= 0                                            # neighbours outside are u = 0 (Dirichlet)
        rows.append(np.arange(n)[m]); cols.append(nb[m]); vals.append(np.full(m.sum(), -1.0))
    A = sparse.csr_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(n, n))
    u = np.zeros((h, w))
    u[inside] = spsolve(A, np.full(n, 4.0))
    height = np.sqrt(np.maximum(u, 0)) * flat
    height = ndimage.gaussian_filter(height, 0.8)
    gy, gx = np.gradient(height)                               # gy: down the rows
    nrm = np.dstack([-gx, gy, np.ones_like(gx)])               # green = up in the picture
    return extend(nrm, inside)


def extend(nrm: np.ndarray, inside: np.ndarray) -> np.ndarray:
    """Outside the silhouette: the nearest edge normal (filtering at the cut-out edge never mixes in a flat one)."""
    nrm = nrm / np.maximum(np.linalg.norm(nrm, axis=2, keepdims=True), 1e-6)
    _, (iy, ix) = ndimage.distance_transform_edt(~inside, return_indices=True)
    return nrm[iy, ix].astype(np.float32)


def cells(meta: dict, a: dict) -> list[Image.Image]:
    """The frames of an animation, from its hi-res atlas when there is one."""
    lo_cols = a.get("cols", meta["cols"])
    src = a.get("hi") or {"file": a["file"], "w": a["w"], "h": a["h"], "cols": lo_cols, "rows": a["rows"]}
    sheet = Image.open(OUT / src["file"]).convert("RGBA")
    return [sheet.crop(((f % src["cols"]) * src["w"], (f // src["cols"]) * src["h"],
                        (f % src["cols"] + 1) * src["w"], (f // src["cols"] + 1) * src["h"])) for f in range(a["frames"])]


def outline_distance(cell: Image.Image, size: tuple[int, int]) -> np.ndarray:
    """Alpha channel for the map: how far each pixel is inside her outline, in pixels of the map (regular-atlas
    pixels), / SDF_MAX. Measured on the full-size frame for precision, then scaled down (a distance field scales
    smoothly). The rim light (lighting.js) reads it: the width of its band, and the way out (its slope)."""
    inside = ndimage.binary_opening(np.asarray(cell)[..., 3] > 127)
    # small holes are keying flaws (a badge keyed out), not outline: fill them, or the rim would ring them
    holes, n = ndimage.label(ndimage.binary_fill_holes(inside) & ~inside)
    if n:
        area = ndimage.sum(np.ones_like(holes), holes, index=np.arange(1, n + 1))
        inside |= np.isin(holes, np.flatnonzero(area < HOLE) + 1)
    d = ndimage.distance_transform_edt(inside) * (size[0] / cell.width)
    d = np.asarray(Image.fromarray(d.astype(np.float32), "F").resize(size, Image.BILINEAR))
    return np.round(np.clip(d / SDF_MAX, 0, 1) * 255).astype(np.uint8)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("ids", nargs="+", help="animation ids in sprites.json, e.g. new_idle")
    ap.add_argument("--flat", type=float, default=FLAT, help="inflate: height scale")
    how = ap.add_mutually_exclusive_group()
    how.add_argument("--ai", action="store_true",
                     help="NormalCrafter instead of inflating (run with the ComfyUI Python, see fish_normals_ai.py)")
    how.add_argument("--none", action="store_true",
                     help="flat normals (as without a map), only the outline distance: the rim light for every clip")
    how.add_argument("--keep", action="store_true",
                     help="keep the normals of the clip's current map, only (re)write the outline distance")
    args = ap.parse_args()
    meta = json.loads((OUT / "sprites.json").read_text(encoding="utf-8"))
    for id_ in args.ids:
        a = meta["anims"][id_]
        lo_cols = a.get("cols", meta["cols"])
        frames = cells(meta, a)
        old = Image.open(OUT / a["normal"]).convert("RGB") if args.keep else None
        if args.ai:
            sys.path.insert(0, str(Path(__file__).parent))     # the embedded Python doesn't add it
            from fish_normals_ai import normals_ai
            normals = normals_ai(frames)                      # (T, R, R, 3), three.js tangent space
        lo = Image.new("RGBA", (lo_cols * a["w"], a["rows"] * a["h"]), (128, 128, 255, 0))
        size = (a["w"], a["h"])
        for f, cell in enumerate(frames):
            at = ((f % lo_cols) * a["w"], (f // lo_cols) * a["h"])
            if args.keep:
                rgb = old.crop((*at, at[0] + size[0], at[1] + size[1]))
            elif args.none:
                rgb = Image.new("RGB", size, (128, 128, 255))
            else:
                if args.ai:
                    n = normals[f]
                    alpha = np.asarray(cell.resize(n.shape[1::-1], Image.LANCZOS))[..., 3] / 255.0
                    nrm = extend(n, ndimage.binary_opening(alpha > 0.5))
                else:
                    work = (round(cell.width * WORK), round(cell.height * WORK))
                    nrm = inflate(np.asarray(cell.resize(work, Image.LANCZOS))[..., 3] / 255.0, args.flat)
                rgb = Image.fromarray(np.round((nrm * 0.5 + 0.5) * 255).astype(np.uint8)).resize(size, Image.LANCZOS)
            rgba = rgb.convert("RGBA")
            rgba.putalpha(Image.fromarray(outline_distance(cell, size)))
            lo.paste(rgba, at)
            print(f"\r{id_}: {f + 1}/{a['frames']}", end="", flush=True)
        name = a["normal"] if args.keep else f"{id_}_n{'_ai' if args.ai else '_flat' if args.none else ''}.webp"
        lo.save(OUT / name, lossless=True, exact=True, method=6)    # exact: keep the normals under alpha 0
        a["normal"] = name
        if args.none:
            a["flatNormals"] = True                   # the viewer lights these clips as flat ones
        else:
            a.pop("flatNormals", None)
        print(f"\r{id_}: {a['frames']} frames -> {name} ({(OUT / name).stat().st_size // 1024} KB)", flush=True)
        # after every clip: a long run that stops halfway keeps what it made
        (OUT / "sprites.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
