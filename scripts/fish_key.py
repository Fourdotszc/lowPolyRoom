"""Key the green-screen clips from fish_h3.py into transparent 640x360 WebM in the dsh-pet layout.

    python scripts/fish_key.py renders/fish_h3/jump_minimal_864x480_124f_s42 --name jump
        -> renders/fish_h3/keyed/jump.webm

Input: the PNG frame folder fish_h3.py writes (or a video). The clip must pass scripts/fish_qc.py first (one flat,
constant green on every frame); a clip that fails is refused, since no keyer can pull a clean matte off a background
that changes.

- key: a colour-difference matte, the principle Keylight and most keyers use. Screen colour = the background colour
  fish_qc measures on the first frame. For each pixel, d = g - max(r, b), divided by the same quantity of the screen
  colour: 1 on the screen, <= 0 on the character. alpha = 1 - that ratio, then clip black / clip white (CLIP_BLACK,
  CLIP_WHITE) for a solid core and a clean screen, with the soft range in between left for anti-aliased edges.
  Despill: green limited to max(r, b).
- normalise: standing height, centre and foot line measured on the first and last frames (both the standard
  standing pose) and mapped to the dsh-pet layout (normalize_step03.py): standing height 900 and feet at y=1115 on
  a 2160x1215 canvas, horizontally centred.
- encode: that canvas at 640x360, VP9 with alpha, 24 fps: the format of dsh-pet/assets/webm, so
  scripts/build_sprites.py cuts it with its existing crop box and foot line.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fish_qc import check, load  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "renders" / "fish_h3" / "keyed"

CLIP_BLACK = 0.10   # matte values below this become fully transparent
CLIP_WHITE = 0.90   # and above this fully opaque

# dsh-pet layout scaled from 2160x1215 to the 640x360 playback size
OUT_W, OUT_H = 640, 360
K = OUT_H / 1215
STAND_H = 900 * K
FEET_Y = 1115 * K
FPS = 24


def key(frame: np.ndarray, screen: np.ndarray) -> np.ndarray:
    f = frame.astype(np.float32)
    r, g, b = f[..., 0], f[..., 1], f[..., 2]
    screen_d = screen[1] - max(screen[0], screen[2])
    matte = 1.0 - np.clip((g - np.maximum(r, b)) / screen_d, 0.0, 1.0)
    alpha = np.clip((matte - CLIP_BLACK) / (CLIP_WHITE - CLIP_BLACK), 0.0, 1.0)
    f[..., 1] = np.minimum(g, np.maximum(r, b))     # despill
    return np.dstack([f, alpha * 255]).round().clip(0, 255).astype(np.uint8)


def standing(rgba: list[np.ndarray]) -> tuple[float, float, float]:
    """(height, centre x, foot y) of the standing pose, averaged over the given frames."""
    hs, cs, fs = [], [], []
    for fr in rgba:
        ys, xs = np.nonzero(fr[..., 3] > 127)
        hs.append(ys.max() - ys.min() + 1)
        cs.append(np.median(xs))          # median: the tail and hair don't pull the centre sideways
        fs.append(ys.max())
    return float(np.mean(hs)), float(np.mean(cs)), float(np.mean(fs))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("clip", type=Path, help="PNG frame folder from fish_h3.py (or a video)")
    ap.add_argument("--name", required=True, help="output name, e.g. jump -> keyed/jump.webm")
    ap.add_argument("--norm-from", type=Path,
                    help="measure the standing pose on this image (the anchor the clips were made from) instead of "
                         "the clip's first and last frames: for pose transitions that don't start and end standing")
    ap.add_argument("--pad-top", type=int, default=0,
                    help="extra canvas rows above the dsh-pet layout (high jumps), content moved down by as much")
    ap.add_argument("--pad-bottom", type=int, default=0,
                    help="extra canvas rows below it (lying poses and tails that reach below the foot line)")
    ap.add_argument("--res", type=int, default=1,
                    help="canvas resolution multiplier: the same layout (and pads, given at res 1) N times larger, "
                         "for upscaled clips (scripts/fish_upscale.py)")
    args = ap.parse_args()
    r = args.res
    out_w, out_h = OUT_W * r, (OUT_H + args.pad_top + args.pad_bottom) * r

    frames = load(args.clip)
    rows = check(frames)
    bad = [r for r in rows if not r["ok"]]
    if bad:
        sys.exit(f"{args.clip.name}: not a clean green screen ({len(bad)}/{len(rows)} frames fail fish_qc, "
                 f"first {bad[0]['frame']}); not keying it")
    screen = np.array(rows[0]["key"], np.float32)
    h, w, _ = frames[0].shape

    keyed = [key(f, screen) for f in frames]
    if args.norm_from:
        ref = np.asarray(Image.open(args.norm_from).convert("RGB"))
        if ref.shape != frames[0].shape:
            sys.exit(f"--norm-from image is {ref.shape[1]}x{ref.shape[0]}, the clip {w}x{h}")
        height, cx, feet = standing([key(ref, np.array(check([ref])[0]["key"], np.float32))])
    else:
        height, cx, feet = standing(keyed[:5] + keyed[-5:])
    s = STAND_H * r / height
    size = (round(w * s), round(h * s))
    ox, oy = round(out_w / 2 - cx * s), round((FEET_Y + args.pad_top) * r - feet * s)

    OUT.mkdir(parents=True, exist_ok=True)
    dst = OUT / f"{args.name}.webm"
    enc = subprocess.Popen(
        ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{out_w}x{out_h}", "-r", str(FPS),
         "-i", "-", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-crf", "20", "-b:v", "0", "-auto-alt-ref", "0",
         "-an", str(dst)], stdin=subprocess.PIPE)
    for fr in keyed:
        canvas = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))
        img = Image.fromarray(fr, "RGBA").resize(size, Image.LANCZOS)   # Pillow premultiplies RGBA when resampling
        canvas.paste(img, (ox, oy), img)
        enc.stdin.write(canvas.tobytes())
    enc.stdin.close()
    if enc.wait():
        raise SystemExit("ffmpeg failed")
    print(f"{dst}  ({len(keyed)} frames, screen {rows[0]['key']}, scale {s:.3f}, "
          f"standing height {height:.0f}px -> {STAND_H * r:.0f}px)")


if __name__ == "__main__":
    main()
