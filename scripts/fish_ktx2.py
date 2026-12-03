"""GPU-compressed copies (KTX2, Basis ETC1S) of the new character's atlases, for the viewer.

    python scripts/fish_ktx2.py                 # every new_* clip: <id>.webp -> <id>.ktx2, <id>_hi.webp -> <id>_hi.ktx2
    python scripts/fish_ktx2.py new_idle new_walk

The webp atlases from build_sprites.py stay the source; this turns them into textures the graphics card keeps
compressed (the browser transcodes ETC1S to BC7 on desktop GPUs): ~4x less video memory than the decoded webp (all
36 sharp atlases ~1 GB instead of ~4), uploaded in one go without the main-thread decode, and a smaller download.
ETC1S at its best quality (-q 255): compared in the room with the webp it is hard to tell apart; up close the large
dark areas of her hair get a faint mottling (renders/ktx_test). UASTC looked the same as webp but downloads ~3x more.

Each atlas is padded to a multiple of 4 px (the block size) at the right and bottom; the viewer reads the size from
the texture. sprites.json gets "ktx2" (regular) and hi.ktx2 (sharp). Needs Node and basisu (scripts/basisu_wasi.mjs).
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "fish"
RUNNER = ROOT / "scripts" / "basisu_wasi.mjs"
JOBS = 8


def encode(src: Path, dst: Path) -> str:
    """webp atlas -> padded PNG -> ETC1S KTX2 (in a temp dir: basisu only sees that dir)."""
    with tempfile.TemporaryDirectory() as tmp:
        im = Image.open(src).convert("RGBA")
        w, h = (im.width + 3) // 4 * 4, (im.height + 3) // 4 * 4
        if (w, h) != im.size:
            padded = Image.new("RGBA", (w, h), (0, 0, 0, 0)); padded.paste(im, (0, 0)); im = padded
        im.save(Path(tmp) / "in.png", compress_level=1)
        r = subprocess.run(["node", str(RUNNER), tmp, "-q", "255", "-ktx2", "-output_file", "out.ktx2", "in.png"],
                           capture_output=True, text=True)
        if r.returncode != 0 or not (Path(tmp) / "out.ktx2").exists():
            raise RuntimeError(f"{src.name}: basisu failed\n{r.stdout[-800:]}{r.stderr[-800:]}")
        shutil.move(Path(tmp) / "out.ktx2", dst)      # across drives (the temp dir may be on another one)
    return f"{dst.name}: {dst.stat().st_size // 1024} KB (webp {src.stat().st_size // 1024} KB)"


def main() -> None:
    meta = json.loads((OUT / "sprites.json").read_text(encoding="utf-8"))
    ids = sys.argv[1:] or [k for k in meta["anims"] if k.startswith("new_")]
    jobs = []
    for id_ in ids:
        a = meta["anims"][id_]
        jobs.append((OUT / a["file"], OUT / f"{id_}.ktx2"))
        if a.get("hi"):
            jobs.append((OUT / a["hi"]["file"], OUT / f"{id_}_hi.ktx2"))
    # the big sharp atlases first, so the pool isn't left with one long job at the end
    jobs.sort(key=lambda j: -j[0].stat().st_size)
    with ThreadPoolExecutor(JOBS) as pool:
        for n, line in enumerate(pool.map(lambda j: encode(*j), jobs), 1):
            print(f"[{n}/{len(jobs)}] {line}", flush=True)
    for id_ in ids:
        a = meta["anims"][id_]
        a["ktx2"] = f"{id_}.ktx2"
        if a.get("hi"):
            a["hi"]["ktx2"] = f"{id_}_hi.ktx2"
    (OUT / "sprites.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
