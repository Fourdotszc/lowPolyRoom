"""AI super-resolution of the green-screen clips from fish_h3.py, before keying.

    D:/ComfyUI/ComfyUI_windows_portable/python_embeded/python.exe scripts/fish_upscale.py \
        renders/fish_h3/new_sit_idle_mm_MiniMax-H3_768P_5s
        -> renders/fish_h3/new_sit_idle_mm_MiniMax-H3_768P_5s_x2/0001.png ...
    ... scripts/fish_upscale.py --list renders/fish_h3/upscale_list.txt     # many clips; finished ones are skipped

Runs with the ComfyUI portable Python (it has PyTorch with CUDA and spandrel). Model: Real-ESRGAN
realesr-animevideov3 (x4, made for anime video: steadier from frame to frame than the still-image models), from
ComfyUI/models/upscale_models. Each frame is upscaled x4 and brought down to --scale (default x2) on the GPU
(antialiased bicubic): the x4 detail, sampled down, is sharper and cleaner than a plain x2 resize. The output is a frame folder like the input,
so scripts/fish_qc.py and scripts/fish_key.py (--res) take it as they take the original.

Upscaling before keying, not after: the model sees the edges against the flat green it was trained on, not against
transparency, and the keyer then pulls its matte at the higher resolution.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from spandrel import ModelLoader

MODEL = Path("D:/ComfyUI/ComfyUI_windows_portable/ComfyUI/models/upscale_models/realesr-animevideov3.pth")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("clips", type=Path, nargs="*",
                    help="PNG frame folders from fish_h3.py, or single images (e.g. an anchor)")
    ap.add_argument("--list", type=Path, help="a text file with one clip folder per line, added to the clips")
    ap.add_argument("--scale", type=float, default=2.0, help="output size relative to the input")
    args = ap.parse_args()
    clips = args.clips + ([Path(l) for l in args.list.read_text().split() if l] if args.list else [])

    # weights only: the .pth is a plain state dict, no pickled code is run
    sd = torch.load(MODEL, map_location="cpu", weights_only=True)
    model = ModelLoader().load_from_state_dict(sd.get("params", sd)).cuda().eval().half()
    print(f"{MODEL.name}: x{model.scale}, {model.architecture.name}")
    for n, clip in enumerate(clips):
        out = clip.with_name(f"{clip.stem}_x{args.scale:g}{clip.suffix}")
        files = sorted(clip.glob("*.png")) if clip.is_dir() else [clip]
        if clip.is_dir():
            if out.is_dir() and len(list(out.glob("*.png"))) == len(files):
                print(f"[{n + 1}/{len(clips)}] {out.name}: done already")
                continue
            out.mkdir(parents=True, exist_ok=True)
        for f in files:
            upscale(model, f, out / f.name if clip.is_dir() else out, args.scale)
        print(f"[{n + 1}/{len(clips)}] {out.name}: {len(files)} frames", flush=True)


def upscale(model, src: Path, dst: Path, scale: float) -> None:
    """x4 with the model, then down to `scale` on the GPU (antialiased bicubic): only the final size comes back."""
    img = Image.open(src).convert("RGB")
    x = torch.from_numpy(np.asarray(img)).cuda().permute(2, 0, 1)[None].half().div(255)
    size = (round(img.height * scale), round(img.width * scale))
    with torch.inference_mode():
        y = F.interpolate(model(x).float(), size=size, mode="bicubic", antialias=True)
        y = (y.clamp(0, 1)[0].permute(1, 2, 0) * 255).round().byte().cpu().numpy()
    Image.fromarray(y).save(dst, compress_level=1)


if __name__ == "__main__":
    sys.exit(main())
