"""Turn the dsh-pet character animations (transparent VP9 webm) into sprite atlases for the viewer.

    python scripts/build_sprites.py <dsh-pet>/dsh-pet/assets/webm
    python scripts/build_sprites.py --only happy_h3          # rebuild some animations, keep the rest of sprites.json

Writes web/public/fish/<id>.webp (one atlas per animation) and web/public/fish/sprites.json.
Animations with a `src` option come from that folder (relative to the repo) instead of the dsh-pet one: the
whale girl's own clips, made with scripts/fish_h3.py and keyed into the same layout by scripts/fish_key.py.
Needs ffmpeg (with libvpx, to decode the alpha channel), numpy and Pillow.

All dsh-pet animations share one layout (character centred, feet on the same line), so every animation is cut
with the same crop box and the feet stay on the same pixel row: the viewer only needs one anchor.
Looping animations (walks) are trimmed to the stretch whose first and last frames match best, so they loop
without a jump.
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "fish"

SRC_W, SRC_H = 640, 360
CROP = (150, 5, 490, 335)       # x0, y0, x1, y1 in the 640x360 source: covers every animation below
                                # (was 170, 20, 470, 335 until the H3 jumps, whose peak reaches y=9, and the
                                # NewSetting character, whose hair and tail reach x=179..485)
SCALE = 0.8                     # frame size = crop size × SCALE
CHAR_PX = 0.86 * 252            # how tall she is in frame pixels (the viewer was tuned to 0.86 of a 252 px frame)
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
    # her own varsity-jacket version: MiniMax H3 through the MiniMax API (`fish_h3.py minimax ...`, 768P), keyed by
    # scripts/fish_key.py --name <action>_mm (renders/ is not in git: regenerate both before rebuilding these)
    "idle_h3": ("idle_mm", "loop", {"src": "renders/fish_h3/keyed", "search": (0.0, 5.2), "min": 4.5, "max": 5.2}),
    "jump_h3": ("jump_mm", "once", {"src": "renders/fish_h3/keyed"}),
    "jump_heart_h3": ("jump_heart_mm", "once", {"src": "renders/fish_h3/keyed"}),
    # NewSetting.png character (`fish_h3.py minimax idle|walk --sheet NewSetting.png --char new`, keyed as new_*_mm).
    # The walk clip starts and ends standing: the loop is cut from the steps in between.
    "new_idle": ("new_idle_mm", "loop", {"src": "renders/fish_h3/keyed", "search": (0.0, 5.2), "min": 4.5, "max": 5.2}),
    # front walk, but her tail sticks out on the right: treated as facing left, so the viewer mirrors it when she
    # walks right and the tail always trails behind her
    # quick pitter-patter steps: every frame of the 24 fps clip is kept (12 would make them stutter) and played
    # faster: H3 stepped at ~2 steps/s, the reference (exampleWalk.mp4) at ~2.5
    "new_walk": ("new_walk_mm", "loop", {"src": "renders/fish_h3/keyed", "search": (0.8, 5.2), "min": 0.6, "max": 2.5,
                                         "faces": "left", "fps": 24, "play": 45}),
}

# The NewSetting character's state-machine set (scripts/fish_batch.py -> scripts/fish_key.py --name new_<job>_mm
# --norm-from the standing anchor; web/src/fish/machine.js plays them). Loops are cut to their best loop; every other
# clip is a transition or a one-shot and is trimmed to its motion (`trim`): the clips hold the end pose for seconds,
# which in the room would only be her freezing. Jumps get their airborne frames measured (`air`).
_NEW_LOOPS = {
    "walk_back": {"search": (0.6, 2.1), "min": 1.1, "max": 1.4, "fps": 24, "play": 36},   # v2 gait, ~1.6 steps/s from H3: the stride where both soles show clearly
    # three-quarter back walk (away and to the left, mirrored for the right): same gait and pace as walk_back
    "walk_back_diag": {"search": (0.8, 5.2), "min": 1.3, "max": 1.9, "fps": 24, "play": 43},   # v2 (arms still): a stride ~1.45 s from H3
    "sit_idle": {"search": (0.0, 5.2), "min": 4.5, "max": 5.2},
    "lie_idle": {"search": (0.0, 5.2), "min": 4.5, "max": 5.2},
    "sleep": {"search": (0.0, 6.2), "min": 5.5, "max": 6.2},
    "phone_stand": {"search": (0.0, 6.2), "min": 5.5, "max": 6.2},
    "phone_sit": {"search": (0.0, 6.2), "min": 5.5, "max": 6.2},
    "phone_prone": {"search": (0.0, 6.2), "min": 5.5, "max": 6.2},
}
_NEW_ONCE = ["sit_down", "lie_down", "turn_lr", "turn_back_lr", "turn_to_back", "turn_to_front", "stand_up", "get_up",
             "lie_down_stand", "sit_up", "fall_asleep", "wake_up", "roll_prone", "roll_side", "phone_out_stand",
             "phone_in_stand", "phone_out_sit", "phone_in_sit", "phone_out_prone", "phone_in_prone", "jump_up_sit",
             "jump_down", "hop", "pet_cat", "petted", "pinched", "eat", "sit_petted", "sit_pinched",
             "turn_back_to_diag", "turn_diag_to_back",
             "turn_to_diag", "turn_diag_to_front", "turn_diag_lr"]
for _j, _o in _NEW_LOOPS.items():
    ANIMS[f"new_{_j}"] = (f"new_{_j}_mm", "loop", {"src": "renders/fish_h3/keyed", **_o})
for _j in _NEW_ONCE:
    ANIMS[f"new_{_j}"] = (f"new_{_j}_mm", "once", {"src": "renders/fish_h3/keyed", "trim": True,
                                                   **({"air": "up"} if _j == "jump_up_sit" else {}),
                                                   **({"air": "down"} if _j == "jump_down" else {})})
# All of the new character's clips are keyed on a taller canvas (scripts/fish_key_batch.py PAD: 48 rows above, 64
# below the 640x360 layout) and each animation gets its own box: the union of where she is in that clip, so lying
# clips are wide and low, standing ones narrow and tall, and none is cut off (one shared box big enough for every
# pose would triple the texture memory). `ground`: how far below the standing foot line her lowest point is at the
# start and at the end (canvas px); the viewer lifts her by that so lying / sitting poses rest on the floor instead
# of sinking into it.
NEW_PAD = (48, 64)
# AI-upscaled clips (scripts/fish_upscale.py -> fish_key.py --res HI_RES, keyed as new_<job>_mm_hi): the canvas is
# HI_RES times the layout above. Their box / ground stay in res-1 canvas px (the room's sizes don't change). Each gets
# two atlases of the very same frames: <id>.webp at the usual size (loaded up front, always ready) and <id>_hi.webp at
# HI_SCALE of the keyed canvas (~720 px tall standing, HI_COLS to a row so it stays under the texture size limit),
# which the viewer streams in when she is close enough to the camera for it to show.
HI_RES, HI_SCALE, HI_COLS = 3, 0.9, 8
HI = set(_NEW_LOOPS) | set(_NEW_ONCE) | {"idle", "walk"}
# H3 took its time over most transitions (a "one second" turn came out at ~2.5 s, standing up at ~4 s): played faster
# so walking, turning and changing pose don't drag. The performances (hop, being patted...) keep their own pace.
_FAST = {**{j: 24 for j in ("turn_lr", "turn_back_lr", "turn_to_back", "turn_to_front", "turn_back_to_diag",
                            "turn_diag_to_back", "turn_to_diag", "turn_diag_to_front", "turn_diag_lr")},
         **{j: 18 for j in ("stand_up", "get_up", "lie_down_stand", "sit_up", "wake_up", "roll_prone", "roll_side",
                            "phone_out_stand", "phone_in_stand", "phone_out_sit", "phone_in_sit", "phone_out_prone",
                            "phone_in_prone", "lie_down", "fall_asleep")},
         # jumps: at 18 fps she hung ~1 s in the air (air frames 11..28) and seemed to float up onto the seat
         **{j: 30 for j in ("jump_up_sit", "jump_down")}}
for _j, _play in _FAST.items():
    ANIMS[f"new_{_j}"][2]["play"] = _play
# turn_back_to_diag: done turning by frame ~22 (after trim), then ~0.5 s of her standing nearly still before the tail
# settles: that stretch is cut so a 45-degree turn doesn't take as long as turning all the way round
ANIMS["new_turn_back_to_diag"][2]["skip"] = (23, 35)
# turn_to_diag: H3's own clip (front -> diagonal back) spun the long way round, past her right side and her back
# (225 degrees). turn_diag_to_front turns the short way past her left profile, so played backwards it is the turn we
# want: front -> left profile -> three-quarter back, starting and ending on the very same pose frames.
# Both hold the front pose for ~1.3 s around the turn (H3 frames 26..40 at 12 fps: she settles, blinks, smiles): cut,
# so the reversed one doesn't stand there before it starts turning. The splice (frame 25 <-> 41/42) differs less than
# one frame of the turn itself does. Indices are after trim (diag_to_front keeps 4..41, the reversed one 42..5).
ANIMS["new_turn_diag_to_front"][2]["skip"] = (22, 37)
ANIMS["new_turn_to_diag"] = ("new_turn_diag_to_front_mm", "once", {**ANIMS["new_turn_diag_to_front"][2], "reverse": True,
                                                                  "skip": (1, 17)})
for _id, (_f, _m, _o) in ANIMS.items():
    if _id.startswith("new_"):
        _o.update({"pad": NEW_PAD, "box": True})
for _j in HI:
    _f, _m, _o = ANIMS[f"new_{_j}"]
    ANIMS[f"new_{_j}"] = (f"{_f}_hi", _m, {**_o, "res": HI_RES})
STAND_PX = 900 * SRC_H / 1215           # standing height on the canvas (the dsh-pet layout scaled to 640x360)


def trim(frames: np.ndarray) -> np.ndarray:
    """Cut the still lead-in and hold-out of a transition: find the first / last frames that clearly differ from
    the start / end pose (a quarter of the whole change), then widen to where the picture is within 6 % of it, so
    the clip still begins on its first pose and ends on (almost exactly) its last. Blinks in the hold don't count."""
    s = frames[:, ::4, ::4].astype(np.float32)
    d0 = np.array([np.abs(f - s[0]).mean() for f in s])
    d1 = np.array([np.abs(f - s[-1]).mean() for f in s])
    big = max(d0.max(), d1.max(), 1e-6)
    hi, lo = 0.25 * big, 0.06 * big
    moving0 = np.nonzero(d0 > hi)[0]
    moving1 = np.nonzero(d1 > hi)[0]
    if not len(moving0) or not len(moving1):
        return frames
    a = moving0[0]
    while a > 0 and d0[a - 1] > lo:
        a -= 1
    a = max(a - 1, 0)
    b = moving1[-1]
    while b < len(s) - 1 and d1[b] > lo:
        b += 1
    print(f"    trim {len(frames)} -> frames {a}..{b} ({b - a + 1})")
    return frames[a:b + 1]


def air_frames(frames: np.ndarray, way: str, res: int = 1) -> list[int]:
    """[takeoff, landing] of a jump done on the spot: frames where her lowest point is clearly above where she
    stands before (way=up) or after (way=down) it. The room moves her onto / off the seat between them."""
    bottom = np.array([np.nonzero((f[..., 3] > 127).any(axis=1))[0].max() for f in frames])
    base = bottom[0] if way == "up" else bottom[-1]
    up = np.nonzero(bottom < base - 6 * res)[0]
    if not len(up):
        n = len(frames)
        return [round(n * 0.25), round(n * 0.6)]
    print(f"    air frames {up[0]}..{up[-1] + 1}")
    return [int(up[0]), int(up[-1] + 1)]


def decode(path: Path, fps: int = FPS, h: int = SRC_H, w: int = SRC_W) -> np.ndarray:
    """All frames at `fps` as an (n, h, w, 4) uint8 array."""
    cmd = ["ffmpeg", "-v", "error", "-c:v", "libvpx-vp9", "-i", str(path), "-vf", f"fps={fps}",
           "-f", "rawvideo", "-pix_fmt", "rgba", "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 4)


def best_loop(frames: np.ndarray, start: float, end: float, lo: float, hi: float, fps: int = FPS) -> tuple[int, int]:
    """[a, b) with frame b ≈ frame a: the loop that jumps the least. Frames a-1, a, a+1 are compared with
    b-1, b, b+1, so the motion carries on across the seam too (two frames alike in pose but moving in opposite
    directions, a foot going up vs coming down, don't make a loop)."""
    small = frames[:, ::4, ::4].astype(np.float32)
    a0, a1 = max(int(start * fps), 1), min(int(end * fps), len(frames) - 2)
    best = (1e9, a0, a0 + int(lo * fps))
    for a in range(a0, a1):
        for b in range(a + int(lo * fps), min(a + int(hi * fps), a1) + 1):
            d = float(np.mean([np.abs(small[a + k] - small[b + k]).mean() for k in (-1, 0, 1)]))
            if d < best[0]:
                best = (d, a, b)
    print(f"    loop {best[1] / fps:.2f}s .. {best[2] / fps:.2f}s  (diff {best[0]:.2f})")
    return best[1], best[2]


def repad(old: dict, new: dict, keep: list[str]) -> None:
    """Re-lay atlases built with an older crop box into the new frame size without their source videos: the feet
    on the same row, transparent rows added at the top, columns added evenly on both sides (the box only ever
    grows symmetrically around the centred character)."""
    ow, oh, nw, nh = old["frameW"], old["frameH"], new["frameW"], new["frameH"]
    if (nw - ow) % 2 or nw < ow:
        raise SystemExit("the crop box width changed unevenly: rebuild every animation from its source instead")
    dx = (nw - ow) // 2
    dy = round(new["feet"] * nh) - round(old["feet"] * oh)          # how far the feet row moved down
    for aid in keep:
        a = old["anims"][aid]
        src = Image.open(OUT / a["file"]).convert("RGBA")
        atlas = Image.new("RGBA", (COLS * nw, a["rows"] * nh), (0, 0, 0, 0))
        for i in range(a["frames"]):
            c, r = i % COLS, i // COLS
            frame = src.crop((c * ow, r * oh, (c + 1) * ow, (r + 1) * oh))
            atlas.paste(frame, (c * nw + dx, r * nh + dy))
        atlas.save(OUT / a["file"], lossless=False, quality=95, alpha_quality=100, method=6)
        print(f"{aid}: re-laid {a['frames']} frames {ow}x{oh} -> {nw}x{nh} (+{dx} px each side, feet row +{dy})")


def write_atlas(crops: list[Image.Image], size: tuple[int, int], cols: int, path: Path) -> Image.Image:
    """Frames resized to `size`, `cols` to a row, saved as WebP."""
    rows = (len(crops) + cols - 1) // cols
    atlas = Image.new("RGBA", (cols * size[0], rows * size[1]), (0, 0, 0, 0))
    for i, c in enumerate(crops):
        atlas.paste(c.resize(size, Image.LANCZOS), ((i % cols) * size[0], (i // cols) * size[1]))
    atlas.save(path, lossless=False, quality=88, alpha_quality=100, method=6)
    return atlas


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("webm_dir", nargs="?", type=Path, help="dsh-pet/assets/webm (not needed for --only with src anims)")
    ap.add_argument("--only", nargs="+", choices=list(ANIMS), help="rebuild just these; keep the others in sprites.json")
    args = ap.parse_args()
    ids = args.only or list(ANIMS)
    if args.webm_dir is None and any("src" not in ANIMS[i][2] for i in ids):
        ap.error("webm_dir is required for animations that come from dsh-pet")

    OUT.mkdir(parents=True, exist_ok=True)
    x0, y0, x1, y1 = CROP
    fw, fh = round((x1 - x0) * SCALE), round((y1 - y0) * SCALE)
    meta = {"frameW": fw, "frameH": fh, "cols": COLS, "fps": FPS, "standPx": round(STAND_PX, 2),
            "feet": round((FEET_Y - y0) * SCALE) / fh,        # feet line, as a fraction of the frame height from the top
            "charFrac": round(CHAR_PX / fh, 4),               # character height, as a fraction of the frame height
            "anims": {}}
    if args.only:
        old = json.loads((OUT / "sprites.json").read_text(encoding="utf-8"))
        meta["anims"] = old["anims"]
        if (old["frameW"], old["frameH"]) != (fw, fh):
            repad(old, meta, keep=[a for a in old["anims"] if a not in ids])
    for aid in ids:
        name, mode, opt = ANIMS[aid]
        print(f"{aid}: {name}")
        src = ROOT / opt["src"] if "src" in opt else args.webm_dir
        fps = opt.get("fps", FPS)
        pad_top, pad_bottom = opt.get("pad", (0, 0))
        res = opt.get("res", 1)
        frames = decode(src / f"{name}.webm", fps, (SRC_H + pad_top + pad_bottom) * res, SRC_W * res)
        if "search" in opt:
            a, b = best_loop(frames, *opt["search"], opt["min"], opt["max"], fps)
            frames = frames[a:b]
        if opt.get("reverse"):
            frames = frames[::-1]
        if opt.get("trim"):
            frames = trim(frames)
        if "skip" in opt:                     # [a, b): a still stretch in the middle of a transition, cut out
            a, b = opt["skip"]
            frames = np.concatenate([frames[:a], frames[b:]])
            print(f"    skip {a}..{b - 1} -> {len(frames)} frames")
        air = air_frames(frames, opt["air"], res) if "air" in opt else None
        n = len(frames)
        rows = (n + COLS - 1) // COLS
        extra = {}
        bx0, by0, bx1, by1, afw, afh = x0, y0, x1, y1, fw, fh
        if opt.get("box"):
            # measured on the keyed canvas (res times the layout), recorded in layout px
            sw, feet = SRC_W * res, (FEET_Y + pad_top) * res
            opaque = frames[..., 3] > 8
            cols_ = np.nonzero(opaque.any(axis=(0, 1)))[0]
            rows_ = np.nonzero(opaque.any(axis=(0, 2)))[0]
            m = 3 * res
            bx0, bx1 = max(cols_[0] - m, 0), min(cols_[-1] + 1 + m, sw)
            by0, by1 = max(rows_[0] - m, 0), min(rows_[-1] + 1 + m, frames.shape[1])
            afw, afh = round((bx1 - bx0) / res * SCALE), round((by1 - by0) / res * SCALE)
            low = (np.array([np.nonzero((f[..., 3] > 127).any(axis=1))[0].max() for f in frames]) - feet) / res
            k = min(3, n)
            g = ([float(np.median(low))] * 2 if mode == "loop"
                 else [float(np.median(low[:k])), float(np.median(low[-k:]))])
            extra = {"w": afw, "h": afh, "box": [round((bx0 - sw / 2) / res, 1), round((by0 - feet) / res, 1),
                                                 round((bx1 - sw / 2) / res, 1), round((by1 - feet) / res, 1)],
                     "ground": [round(max(v, 0.0), 1) for v in g]}
            if bx0 == 0 or bx1 == sw or by0 == 0 or by1 == frames.shape[1]:
                print(f"    WARNING: she reaches the edge of the keyed canvas: box {bx0},{by0}..{bx1},{by1}")
        crops = [Image.fromarray(f[by0:by1, bx0:bx1]) for f in frames]
        atlas = write_atlas(crops, (afw, afh), COLS, OUT / f"{aid}.webp")
        if res > 1:
            # and the same frames at full resolution: the viewer streams this one in when she is close
            hw, hh = round((bx1 - bx0) * HI_SCALE), round((by1 - by0) * HI_SCALE)
            hi = write_atlas(crops, (hw, hh), HI_COLS, OUT / f"{aid}_hi.webp")
            extra["hi"] = {"file": f"{aid}_hi.webp", "w": hw, "h": hh, "cols": HI_COLS,
                           "rows": (n + HI_COLS - 1) // HI_COLS}
            print(f"    hi atlas {hi.width}x{hi.height}")
        meta["anims"][aid] = {"file": f"{aid}.webp", "frames": n, "rows": rows, "loop": mode == "loop",
                              **({"faces": opt["faces"]} if "faces" in opt else {}),
                              **({"fps": opt.get("play", fps)} if opt.get("play", fps) != FPS else {}),
                              **({"air": air} if air else {}), **extra}
        print(f"    {n} frames, atlas {atlas.width}x{atlas.height}")
    meta["anims"] = {a: meta["anims"][a] for a in ANIMS if a in meta["anims"]}   # keep the ANIMS order
    (OUT / "sprites.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
