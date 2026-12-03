"""NormalCrafter (video normal estimation, temporally stable) for the whale-girl frames; used by fish_normals.py --ai.

Setup (outside this repo, nothing installed into ComfyUI's own packages):
    weights   D:/ComfyUI/ComfyUI_windows_portable/ComfyUI/models/diffusers/NormalCrafter   (Hugging Face Yanrui95/NormalCrafter)
    code      D:/ComfyUI/NormalCrafter/normalcrafter/       (github.com/Binyr/NormalCrafter, MIT)
    diffusers D:/ComfyUI/NormalCrafter/libs                 (pip install --no-deps --target ... diffusers==0.43.0)
Runs with the ComfyUI portable Python (PyTorch + CUDA).

The keyed frames go in as a video: each on a flat grey ground, scaled to RES x RES (the model works on multiples of 64;
16 GB of VRAM is plenty at 512 with model offload). The output is a camera-space normal per pixel; AXES turns it into
the tangent space three.js reads on her camera-facing quad (x right, y up in the picture, z towards the camera).
"""

from __future__ import annotations

import sys
import types
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path("D:/ComfyUI/NormalCrafter")
WEIGHTS = Path("D:/ComfyUI/ComfyUI_windows_portable/ComfyUI/models/diffusers/NormalCrafter")
RES = 512
GROUND = (128, 128, 128)
WINDOW, STEP = 14, 10        # frames per window, and how far it moves (overlap = WINDOW - STEP: steadier from frame to frame)
AXES = np.array([1.0, 1.0, 1.0])   # sign per axis from the model's output to three.js tangent space (checked with --ai)

_pipe = None


def _load():
    global _pipe
    if _pipe is not None:
        return _pipe
    sys.path[:0] = [str(ROOT / "libs"), str(ROOT)]
    # the pipeline imports cv2 only to pad frames that are not a multiple of 64; ours always are
    cv2 = types.ModuleType("cv2")
    def _no_pad(*a, **k):
        raise RuntimeError("frames must be a multiple of 64")
    cv2.copyMakeBorder, cv2.BORDER_CONSTANT = _no_pad, 0
    sys.modules.setdefault("cv2", cv2)
    import torch
    from diffusers import AutoencoderKLTemporalDecoder
    from normalcrafter.normal_crafter_ppl import NormalCrafterPipeline
    from normalcrafter.unet import DiffusersUNetSpatioTemporalConditionModelNormalCrafter

    unet = DiffusersUNetSpatioTemporalConditionModelNormalCrafter.from_pretrained(WEIGHTS, subfolder="unet", low_cpu_mem_usage=True)
    vae = AutoencoderKLTemporalDecoder.from_pretrained(WEIGHTS, subfolder="vae")
    pipe = NormalCrafterPipeline.from_pretrained(WEIGHTS, unet=unet.to(torch.float16), vae=vae.to(torch.float16),
                                                 torch_dtype=torch.float16, variant="fp16")
    pipe.enable_model_cpu_offload()
    pipe.set_progress_bar_config(disable=True)
    _pipe = pipe
    return pipe


def normals_ai(cells: list[Image.Image]) -> np.ndarray:
    """RGBA frames -> (T, RES, RES, 3) unit normals in three.js tangent space."""
    import torch
    pipe = _load()
    frames = []
    for c in cells:
        ground = Image.new("RGBA", c.size, GROUND + (255,))
        frames.append(Image.alpha_composite(ground, c).convert("RGB").resize((RES, RES), Image.LANCZOS))
    with torch.inference_mode():
        out = pipe(frames, decode_chunk_size=4, time_step_size=STEP, window_size=min(WINDOW, len(frames))).frames[0]
    n = np.asarray(out, np.float32) * AXES
    return n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
