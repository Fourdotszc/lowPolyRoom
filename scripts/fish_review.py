"""Contact sheet of the batch clips for review: one row per clip, N evenly spaced frames (first and last included).

    python scripts/fish_review.py out.png turn_lr turn_to_back ...     # job ids from scripts/fish_batch.py
"""

import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fish_batch as b  # noqa: E402

N = 8
TW, TH = 224, 128


def main() -> None:
    dst, jobs = Path(sys.argv[1]), sys.argv[2:]
    rows = []
    for j in jobs:
        frames = sorted((b.OUT / b.tag(j)).glob("*.png"))
        if not frames:
            continue
        pick = [frames[round(i * (len(frames) - 1) / (N - 1))] for i in range(N)]
        rows.append((j, pick))
    sheet = Image.new("RGB", (N * TW, len(rows) * (TH + 14)), (25, 25, 25))
    d = ImageDraw.Draw(sheet)
    for r, (j, pick) in enumerate(rows):
        y = r * (TH + 14)
        d.text((4, y), j, fill=(255, 255, 255))
        for c, p in enumerate(pick):
            im = Image.open(p).convert("RGB").crop((224, 64, 1120, 768)).resize((TW - 2, TH - 2))
            sheet.paste(im, (c * TW + 1, y + 14))
    sheet.save(dst)


if __name__ == "__main__":
    main()
