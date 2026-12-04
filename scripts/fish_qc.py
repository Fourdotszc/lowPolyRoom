"""Check that a generated clip is a usable green screen on every frame.

    python scripts/fish_qc.py renders/fish_h3/<tag>/            # folder of PNG frames
    python scripts/fish_qc.py renders/fish_h3/<tag>.mp4

The key colour is the median of those bands on the first frame (H3 may shift the anchor's green as a whole,
which doesn't matter for keying; what matters is that it stays flat and constant). A frame passes when
  1. the bands where the character never goes (left / right 18 % of the width, top 8 % of the height) stay on the
     key colour: 95th-percentile RGB distance below BAND_TOL, and
  2. the key-coloured area of the whole frame doesn't shrink: at least KEEP of what it is on the first frame. This
     catches a background that changes behind / around the character (stage lights, frames, vignettes), not only
     at the edges.
One failing frame fails the clip. Writes <name>_qc.png: every 10th frame, failing ones marked red.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

BAND_TOL = 30.0     # RGB distance
KEY_TOL = 40.0      # a pixel counts as key-coloured within this distance
KEEP = 0.85


def load(path: Path) -> list[np.ndarray]:
    if path.is_dir():
        return [np.asarray(Image.open(p).convert("RGB")) for p in sorted(path.glob("*.png"))]
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                        "-of", "json", str(path)], capture_output=True, text=True, check=True)
    s = json.loads(r.stdout)["streams"][0]
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return list(np.frombuffer(raw, np.uint8).reshape(-1, s["height"], s["width"], 3))


def check(frames: list[np.ndarray]) -> list[dict]:
    h, w, _ = frames[0].shape
    band = np.zeros((h, w), bool)
    band[:, : round(0.18 * w)] = band[:, round(0.82 * w):] = True
    band[: round(0.08 * h)] = True
    key = np.median(frames[0][band].astype(np.float32), axis=0)
    rows, key0 = [], None
    for i, f in enumerate(frames):
        d = np.linalg.norm(f.astype(np.float32) - key, axis=2)
        p95 = float(np.percentile(d[band], 95))
        keyfrac = float((d < KEY_TOL).mean())
        key0 = key0 or keyfrac
        rows.append({"frame": i, "key": key.round().astype(int).tolist(), "band_p95": round(p95, 1), "key_frac": round(keyfrac / key0, 3),
                     "ok": p95 < BAND_TOL and keyfrac >= KEEP * key0})
    return rows


def sheet(frames: list[np.ndarray], rows: list[dict], dst: Path) -> None:
    pick = list(range(0, len(frames), 10))
    if pick[-1] != len(frames) - 1:
        pick.append(len(frames) - 1)
    tw, th = 216, 120
    cols = 8
    img = Image.new("RGB", (cols * tw, -(-len(pick) // cols) * th), (30, 30, 30))
    dr = ImageDraw.Draw(img)
    for k, i in enumerate(pick):
        x, y = (k % cols) * tw, (k // cols) * th
        img.paste(Image.fromarray(frames[i]).resize((tw - 4, th - 4)), (x + 2, y + 2))
        if not rows[i]["ok"]:
            dr.rectangle((x, y, x + tw - 1, y + th - 1), outline=(255, 0, 0), width=3)
        dr.text((x + 6, y + 4), str(i), fill=(255, 255, 255))
    img.save(dst)


def report(path: Path) -> bool:
    frames = load(path)
    rows = check(frames)
    bad = [r for r in rows if not r["ok"]]
    dst = path.parent / f"{path.stem if path.is_file() else path.name}_qc.png"
    sheet(frames, rows, dst)
    worst = max(rows, key=lambda r: r["band_p95"])
    least = min(rows, key=lambda r: r["key_frac"])
    verdict = "PASS" if not bad else f"FAIL: {len(bad)}/{len(rows)} frames, first bad frame {bad[0]['frame']}"
    print(f"{path.name}: {verdict} | key {rows[0]['key']} | worst band p95 {worst['band_p95']} @ {worst['frame']} | "
          f"min key area {least['key_frac']:.0%} @ {least['frame']} | sheet {dst.name}")
    return not bad


if __name__ == "__main__":
    ok = all([report(Path(p)) for p in sys.argv[1:]])
    sys.exit(0 if ok else 1)
