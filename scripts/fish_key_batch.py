"""Key every finished clip of scripts/fish_batch.py that has no keyed WebM yet (or all of them with --all).

All of them are scaled and placed from the standing front anchor (--norm-from), so every pose keeps the size and
foot line it has in the room, whatever pose the clip starts or ends in. The canvas has PAD extra rows above and
below the dsh-pet 640x360 layout (feet at y = 330 + 48). --extra / --all: also the clips made before the batch. --hi: key the AI-upscaled frames (scripts/fish_upscale.py,
<clip>_x2) at HI_RES times the canvas instead, as new_<job>_mm_hi, JOBS of them at a time.
"""

import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fish_batch as b  # noqa: E402

KEYED = b.OUT / "keyed"


def main() -> None:
    redo = "--all" in sys.argv
    hi = "--hi" in sys.argv
    only = [a for a in sys.argv[1:] if not a.startswith("--")]
    st = json.loads(b.STATE.read_text(encoding="utf-8"))
    todo = [(b.OUT / b.tag(job), f"new_{job}_mm") for job, s in st["jobs"].items()
            if s.get("status") == "done" and (not only or job in only)]
    if "--all" in sys.argv or "--extra" in sys.argv or hi:
        todo += [(b.OUT / clip, name) for clip, name in EXTRA.items() if not only or name[4:-3] in only]
    if hi:
        todo = [(c.with_name(c.name + "_x2"), n + "_hi") for c, n in todo]
    todo = [(c, n) for c, n in todo if redo or only or not (KEYED / f"{n}.webm").exists()]
    with ThreadPoolExecutor(JOBS if hi else 1) as pool:
        list(pool.map(lambda cn: key(*cn, hi), todo))


PAD = ("--pad-top", "48", "--pad-bottom", "64")   # room for the high jumps and for lying poses / tails below the feet
# the new character's clips made before the batch (scripts/fish_h3.py minimax ...)
EXTRA = {"new_idle_mm_MiniMax-H3_768P_5s": "new_idle_mm", "new_walk_mm_MiniMax-H3_768P_6s": "new_walk_mm",
         "new_sit_down_mm_MiniMax-H3_768P_5s": "new_sit_down_mm", "new_lie_down_mm_MiniMax-H3_768P_5s": "new_lie_down_mm"}


HI_RES = 3        # scripts/build_sprites.py HI_RES
JOBS = 4          # keyers at once for --hi (each holds a clip's frames at 2x in memory)


def key(clip: Path, name: str, hi: bool = False) -> None:
    anchor = b.POSES["stand"]
    if hi:
        anchor = anchor.with_name(f"{anchor.stem}_x2{anchor.suffix}")   # upscaled the same way as the clips
    subprocess.run([sys.executable, str(Path(__file__).with_name("fish_key.py")), str(clip), "--name", name,
                    "--norm-from", str(anchor), *PAD, *(("--res", str(HI_RES)) if hi else ())], check=True)


if __name__ == "__main__":
    main()
