"""Turn the dsh-pet character animations (transparent VP9 webm) into sprite atlases for the viewer.

    python scripts/build_sprites.py <dsh-pet>/dsh-pet/assets/webm

Writes web/public/fish/<id>.webp (one atlas per animation) and web/public/fish/sprites.json.
Needs ffmpeg (with libvpx, to decode the alpha channel), numpy and Pillow.

All dsh-pet animations share one layout (character centred, feet on the same line), so every animation is cut
with the same crop box and the feet stay on the same pixel row: the viewer only needs one anchor.
Looping animations (walks) are trimmed to the stretch whose first and last frames match best, so they loop
without a jump.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "fish"

SRC_W, SRC_H = 640, 360
CROP = (170, 20, 470, 335)      # x0, y0, x1, y1 in the 640x360 source: covers every animation below
SCALE = 0.8                     # frame size = crop size × SCALE
FEET_Y = 330                    # source row the feet stand on
FPS = 12
COLS = 16

# id: (file, mode, options)
#   loop  : plays over and over (`search` = trim to the best-matching loop inside [start, end] seconds)
#   once  : plays once, then the viewer goes back to idle
ANIMS = {
    "idle": ("待机呼吸休闲", "loop", {}),
    "walk_side": ("侧身急躁跑", "loop", {"search": (1.5, 9.0), "min": 1.0, "max": 3.0, "faces": "left"}),
    "walk_front": ("开心小跑", "loop", {"search": (1.0, 9.0), "min": 1.0, "max": 3.0}),
    "happy": ("点击回应-开心跃动", "once", {}),
    "shy": ("点击回应-害羞惊讶", "once", {}),
    "eat": ("吃饭团", "once", {}),
}


def decode(path: Path) -> np.ndarray:
    """All frames at FPS as an (n, H, W, 4) uint8 array."""
    cmd = ["ffmpeg", "-v", "error", "-c:v", "libvpx-vp9", "-i", str(path), "-vf", f"fps={FPS}",
           "-f", "rawvideo", "-pix_fmt", "rgba", "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, SRC_H, SRC_W, 4)


def best_loop(frames: np.ndarray, start: float, end: float, lo: float, hi: float) -> tuple[int, int]:
    """[a, b) with frame b ≈ frame a: the loop that jumps the least."""
    small = frames[:, ::4, ::4].astype(np.float32)
    a0, a1 = int(start * FPS), min(int(end * FPS), len(frames) - 1)
    best = (1e9, a0, a0 + int(lo * FPS))
    for a in range(a0, a1):
        for b in range(a + int(lo * FPS), min(a + int(hi * FPS), a1) + 1):
            d = float(np.abs(small[a] - small[b]).mean())
            if d < best[0]:
                best = (d, a, b)
    print(f"    loop {best[1] / FPS:.2f}s .. {best[2] / FPS:.2f}s  (diff {best[0]:.2f})")
    return best[1], best[2]


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    x0, y0, x1, y1 = CROP
    fw, fh = round((x1 - x0) * SCALE), round((y1 - y0) * SCALE)
    meta = {"frameW": fw, "frameH": fh, "cols": COLS, "fps": FPS,
            "feet": round((FEET_Y - y0) * SCALE) / fh,        # feet line, as a fraction of the frame height from the top
            "anims": {}}
    for aid, (name, mode, opt) in ANIMS.items():
        print(f"{aid}: {name}")
        frames = decode(src / f"{name}.webm")
        if "search" in opt:
            a, b = best_loop(frames, *opt["search"], opt["min"], opt["max"])
            frames = frames[a:b]
        n = len(frames)
        rows = (n + COLS - 1) // COLS
        atlas = Image.new("RGBA", (COLS * fw, rows * fh), (0, 0, 0, 0))
        for i, f in enumerate(frames):
            img = Image.fromarray(f[y0:y1, x0:x1]).resize((fw, fh), Image.LANCZOS)
            atlas.paste(img, ((i % COLS) * fw, (i // COLS) * fh))
        atlas.save(OUT / f"{aid}.webp", lossless=False, quality=88, alpha_quality=100, method=6)
        meta["anims"][aid] = {"file": f"{aid}.webp", "frames": n, "rows": rows, "loop": mode == "loop",
                              **({"faces": opt["faces"]} if "faces" in opt else {})}
        print(f"    {n} frames, atlas {atlas.width}x{atlas.height}")
    (OUT / "sprites.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
