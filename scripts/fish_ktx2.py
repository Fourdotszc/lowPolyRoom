"""The new character's atlases as the viewer loads them: every frame cropped to itself, packed, GPU-compressed.

    python scripts/fish_ktx2.py                 # every new_* clip
    python scripts/fish_ktx2.py new_idle new_walk

The grid atlases stay the source (build_sprites.py: <id>.webp and the sharp <id>_hi.webp; fish_normals.py: the
normal map <id>_n_ai.webp). In those every frame has a cell of the same size, the box that holds the clip's largest
pose; here every frame is cut down to its own box and the boxes are packed tightly (~20% less area):

    <id>.ktx2           regular atlas, Basis ETC1S (the browser transcodes it to BC7 on desktop GPUs)
    <id>_hi.ktx2        sharp atlas, the same frames
    <id>_n_pack.webp    normal map, packed like <id>.ktx2 (lossless webp: normals need the precision)

ETC1S keeps the atlases compressed in video memory (~4x less than decoded images: all 36 sharp atlases ~1 GB, not
~4) and downloads smaller than the webp. At its best quality (-q 255) it is hard to tell from the webp in the room;
up close the large dark areas of her hair get a faint mottling (renders/ktx_test).

A frame's box: where any of the three (regular, sharp, normal alpha) has something, plus PAD regular-atlas pixels of
nothing all round, so the quad's edge only ever samples nothing. Each box sits on a 4 px grid in the packed atlas and
takes up whole 4 x 4 blocks, so no compressed block holds two frames. In sprites.json, per clip:

    "pack": {"lo": [[ax, ay, cx, cy, w, h], ...],   per frame: at ax, ay in the packed atlas, a w x h box that sits
             "hi": [[...], ...],                    at cx, cy in the frame's cell (that atlas's own pixels; the sharp
             "normal": "<id>_n_pack.webp"}          box is the regular one scaled up, rounded outwards)

The viewer draws each frame as a quad of its regular box (fish.js). Re-run this after build_sprites.py or
fish_normals.py changes a clip. Needs Node and basisu (scripts/basisu_wasi.mjs).
"""

from __future__ import annotations

import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "fish"
RUNNER = ROOT / "scripts" / "basisu_wasi.mjs"
JOBS = 8
PAD = 2                 # regular-atlas pixels of nothing around each frame's box
BLOCK = 4               # compressed block size: boxes are placed and sized in whole blocks
MAX_SIDE = 8192         # largest packed atlas side
FLAT = (128, 128, 255, 0)   # the normal map's "nothing"


def cells(im: np.ndarray, w: int, h: int, cols: int, n: int):
    for f in range(n):
        r, c = divmod(f, cols)
        yield im[r * h:(r + 1) * h, c * w:(c + 1) * w]


def bbox(mask: np.ndarray):
    ys, xs = np.nonzero(mask)
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1) if len(xs) else None


def boxes(a: dict, cols: int, lo: np.ndarray, hi: np.ndarray | None, nrm: np.ndarray | None):
    """Per frame, the box (x0, y0, x1, y1) in regular-cell pixels."""
    w, h, n = a["w"], a["h"], a["frames"]
    his = list(cells(hi, a["hi"]["w"], a["hi"]["h"], a["hi"]["cols"], n)) if hi is not None else [None] * n
    nrms = list(cells(nrm, w, h, cols, n)) if nrm is not None else [None] * n
    sx, sy = (a["hi"]["w"] / w, a["hi"]["h"] / h) if hi is not None else (1, 1)
    out = []
    for f, cell in enumerate(cells(lo, w, h, cols, n)):
        found = [b for b in (bbox(cell[..., 3] > 0), nrms[f] is not None and bbox(nrms[f][..., 3] > 0)) if b]
        if his[f] is not None and (b := bbox(his[f][..., 3] > 0)):
            found.append((math.floor(b[0] / sx), math.floor(b[1] / sy), math.ceil(b[2] / sx), math.ceil(b[3] / sy)))
        if not found:
            found = [(w // 2 - 2, h // 2 - 2, w // 2 + 2, h // 2 + 2)]
        x0, y0 = min(b[0] for b in found), min(b[1] for b in found)
        x1, y1 = max(b[2] for b in found), max(b[3] for b in found)
        out.append((max(0, x0 - PAD), max(0, y0 - PAD), min(w, x1 + PAD), min(h, y1 + PAD)))
    return out


def up(v: int) -> int:
    return (v + BLOCK - 1) // BLOCK * BLOCK


def pack(sizes: list[tuple[int, int]]):
    """Shelf packing (tallest first) of block-rounded sizes: the atlas size and each box's place. Tries a range of
    widths and keeps the smallest atlas."""
    order = sorted(range(len(sizes)), key=lambda i: (-up(sizes[i][1]), -up(sizes[i][0])))
    area = sum(up(w) * up(h) for w, h in sizes)
    widest = max(up(w) for w, _ in sizes)
    best = None
    for width in range(max(widest, up(int(math.sqrt(area) * 0.7))), min(MAX_SIDE, up(int(math.sqrt(area) * 2))) + 1, BLOCK * 4):
        x = y = shelf = 0
        at, used = [None] * len(sizes), 0
        for i in order:
            bw, bh = up(sizes[i][0]), up(sizes[i][1])
            if x + bw > width:
                y += shelf; x = shelf = 0
            at[i] = (x, y)
            x += bw; shelf = max(shelf, bh); used = max(used, x)
        height = y + shelf
        if height > MAX_SIDE:
            continue
        size = (up(used), up(height))
        if best is None or size[0] * size[1] < best[0][0] * best[0][1]:
            best = (size, at)
    if best is None:
        raise RuntimeError("frames don't fit in a MAX_SIDE atlas")
    return best


def compose(src_cells, rects, size, fill):
    out = np.zeros((size[1], size[0], 4), np.uint8)
    out[:] = fill
    for cell, (ax, ay, cx, cy, w, h) in zip(src_cells, rects):
        out[ay:ay + h, ax:ax + w] = cell[cy:cy + h, cx:cx + w]
    return out


def encode(png: Path, dst: Path) -> str:
    """packed PNG -> ETC1S KTX2 (basisu only sees the PNG's folder)."""
    with tempfile.TemporaryDirectory() as tmp:
        shutil.copy(png, Path(tmp) / "in.png")
        r = subprocess.run(["node", str(RUNNER), tmp, "-q", "255", "-ktx2", "-output_file", "out.ktx2", "in.png"],
                           capture_output=True, text=True)
        if r.returncode != 0 or not (Path(tmp) / "out.ktx2").exists():
            raise RuntimeError(f"{dst.name}: basisu failed\n{r.stdout[-800:]}{r.stderr[-800:]}")
        shutil.move(Path(tmp) / "out.ktx2", dst)      # across drives (the temp dir may be on another one)
    return f"{dst.name}: {dst.stat().st_size // 1024} KB"


def main() -> None:
    meta = json.loads((OUT / "sprites.json").read_text(encoding="utf-8"))
    ids = sys.argv[1:] or [k for k in meta["anims"] if k.startswith("new_")]
    with tempfile.TemporaryDirectory() as work:
        jobs, before, after = [], 0, 0
        for id_ in ids:
            a = meta["anims"][id_]
            cols = a.get("cols") or meta["cols"]
            rgba = lambda f: np.array(Image.open(OUT / f).convert("RGBA"))
            lo = rgba(a["file"])
            hi = rgba(a["hi"]["file"]) if a.get("hi") else None
            nrm = rgba(a["normal"]) if a.get("normal") else None
            bx = boxes(a, cols, lo, hi, nrm)
            n = a["frames"]

            size, at = pack([(x1 - x0, y1 - y0) for x0, y0, x1, y1 in bx])
            rects = [[*at[f], x0, y0, x1 - x0, y1 - y0] for f, (x0, y0, x1, y1) in enumerate(bx)]
            Image.fromarray(compose(cells(lo, a["w"], a["h"], cols, n), rects, size, 0)).save(Path(work) / f"{id_}.png", compress_level=1)
            jobs.append((Path(work) / f"{id_}.png", OUT / f"{id_}.ktx2"))
            a["ktx2"] = f"{id_}.ktx2"
            a["pack"] = {"lo": rects}
            before += lo.shape[0] * lo.shape[1]; after += size[0] * size[1]
            if nrm is not None:
                name = f"{id_}_n_pack.webp"
                Image.fromarray(compose(cells(nrm, a["w"], a["h"], cols, n), rects, size, FLAT)).save(
                    OUT / name, lossless=True, exact=True, method=4)
                a["pack"]["normal"] = name
            if hi is not None:
                H = a["hi"]
                sx, sy = H["w"] / a["w"], H["h"] / a["h"]
                hb = [(math.floor(x0 * sx), math.floor(y0 * sy), min(H["w"], math.ceil(x1 * sx)), min(H["h"], math.ceil(y1 * sy)))
                      for x0, y0, x1, y1 in bx]
                hsize, hat = pack([(x1 - x0, y1 - y0) for x0, y0, x1, y1 in hb])
                hrects = [[*hat[f], x0, y0, x1 - x0, y1 - y0] for f, (x0, y0, x1, y1) in enumerate(hb)]
                Image.fromarray(compose(cells(hi, H["w"], H["h"], H["cols"], n), hrects, hsize, 0)).save(
                    Path(work) / f"{id_}_hi.png", compress_level=1)
                jobs.append((Path(work) / f"{id_}_hi.png", OUT / f"{id_}_hi.ktx2"))
                H["ktx2"] = f"{id_}_hi.ktx2"
                a["pack"]["hi"] = hrects
                before += hi.shape[0] * hi.shape[1]; after += hsize[0] * hsize[1]
                print(f"{id_}: {size[0]}x{size[1]} (grid {lo.shape[1]}x{lo.shape[0]}), sharp {hsize[0]}x{hsize[1]} (grid {hi.shape[1]}x{hi.shape[0]})", flush=True)
            del lo, hi, nrm
        print(f"packed: {after / before:.0%} of the grid atlases' area", flush=True)

        # the big sharp atlases first, so the pool isn't left with one long job at the end
        jobs.sort(key=lambda j: -j[0].stat().st_size)
        with ThreadPoolExecutor(JOBS) as pool:
            for k, line in enumerate(pool.map(lambda j: encode(*j), jobs), 1):
                print(f"[{k}/{len(jobs)}] {line}", flush=True)
    text = json.dumps(meta, ensure_ascii=False, indent=2)
    text = re.sub(r"\[\s*(-?[\d.]+(?:,\s*-?[\d.]+)*)\s*\]", lambda m: "[" + " ".join(m.group(1).split()) + "]", text)  # number lists on one line
    (OUT / "sprites.json").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
