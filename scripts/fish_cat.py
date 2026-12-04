"""Her cat: a pixel-art GIF (8 screen px per art pixel) -> web/public/fish/cat.png + cat.json.

    python scripts/fish_cat.py path/to/cat.gif

Every frame is brought back to one pixel per art pixel and cropped to the box all frames share, then the frames are
laid side by side (web/src/fish/cat.js plays them, drawn with nearest filtering so the pixels stay sharp).
cat.json, in art pixels of one frame (x right, y down from its top left):
  w, h        frame size
  frames      count; durations: ms per frame
  foot        [x, y]: the middle of her body where it sits on the floor (the tail is off to one side)
  head        [x, y]: where a hand petting her lands (the middle of the top of her head)
  petting     frames shown while she is being petted (eyes shut)
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageSequence

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "public" / "fish"
CELL = 8                          # screen px per art pixel in the GIF


def main(src: str) -> None:
    gif = Image.open(src)
    frames = [f.convert("RGBA") for f in ImageSequence.Iterator(gif)]
    durations = [f.info.get("duration", gif.info.get("duration", 100)) for f in ImageSequence.Iterator(Image.open(src))]
    for f in frames:                                   # nothing finer than the art grid
        assert f.width % CELL == 0 and f.height % CELL == 0
    small = [f.resize((f.width // CELL, f.height // CELL), Image.NEAREST) for f in frames]
    boxes = [f.getbbox() for f in small]
    box = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
    w, h = box[2] - box[0], box[3] - box[1]
    sheet = Image.new("RGBA", (w * len(small), h))
    for i, f in enumerate(small):
        sheet.paste(f.crop(box), (i * w, 0))
    sheet.save(OUT / "cat.png")

    # the body: the widest run of the head outline (whiskers and tail left out) in the first frame. Its middle is
    # where she sits and where the hand goes; the top of the head is the first row with outline between the ears.
    f0 = small[0].crop(box)
    px = f0.load()
    dark = lambda x, y: px[x, y][3] > 0 and sum(px[x, y][:3]) < 300
    opaque = lambda x, y: px[x, y][3] > 0
    mid_row = h // 2
    # the head: the longest run of opaque pixels through the middle row (the tail's run is short)
    runs, run = [], []
    for x in range(w):
        if opaque(x, mid_row):
            run.append(x)
        elif run:
            runs.append(run); run = []
    if run:
        runs.append(run)
    body = max(runs, key=len)
    cx = (body[0] + body[-1] + 1) / 2
    top = next(y for y in range(h) if dark(int(cx), y))
    bottom = max(y for y in range(h) if opaque(int(cx), y)) + 1
    closed = [i for i, f in enumerate(small) if not _eyes_open(f.crop(box), cx, top, bottom)]
    meta = {
        "file": "cat.png", "w": w, "h": h, "frames": len(small), "durations": durations,
        "foot": [cx, bottom], "head": [cx, top + 2], "petting": closed or [0],
    }
    (OUT / "cat.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(f"{len(small)} frames of {w}x{h} art px, body middle x={cx}, head top y={top}, bottom y={bottom}, eyes shut: {closed}")


def _eyes_open(f: Image.Image, cx: float, top: int, bottom: int) -> bool:
    """Open eyes are big dark blobs (with a white glint) on both sides of the middle; shut ones a thin dark line."""
    px = f.load()
    y0, y1 = top + 6, top + (bottom - top) // 2
    rows = 0
    for y in range(y0, y1):
        if any(px[x, y][3] > 0 and sum(px[x, y][:3]) < 300 for x in range(int(cx) - 8, int(cx) - 3)):
            rows += 1
    return rows >= 4


if __name__ == "__main__":
    main(sys.argv[1])
