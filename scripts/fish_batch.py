"""Generate the NewSetting character's state-machine animation set with MiniMax H3, in dependency order.

    python scripts/fish_batch.py run              # submit everything that is ready, wait, repeat until done
    python scripts/fish_batch.py run --only hop   # just these jobs (their poses must exist)
    python scripts/fish_batch.py redo turn_lr     # forget a job's result so the next run makes it again
    python scripts/fish_batch.py status

Every job is one clip: a prompt from scripts/fish_h3.py (MINIMAL / STAY / END / VIEW), a first frame and either a
last frame or none. Frames are poses: PNGs on the 1344x768 green canvas. Some exist up front (the standing anchors
from the character sheet, the seated / lying frames cut from the first two transitions); the others are made by
jobs that end in a new pose without a last frame (`makes`): when such a clip passes QC its settled end frame is
saved as that pose, and the jobs that start or end there become ready. So every transition starts exactly where
the previous one ended, and loops start and end on the same frame.

Up to MAX_INFLIGHT tasks run at once (the H3 limit is 30). A clip that fails the green-screen QC is generated once
more; a second failure marks the job failed. State is kept in renders/fish_h3/batch_state.json, so a run can be
stopped and started again. The API key is read by fish_h3.minimax_key() and never printed.
"""

from __future__ import annotations

import argparse
import base64
import json
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fish_h3 as h3  # noqa: E402
from fish_qc import report  # noqa: E402

OUT = h3.OUT
STATE = OUT / "batch_state.json"
CHAR = "new"
MODEL, RES = "MiniMax-H3", "768P"
MAX_INFLIGHT = 24
MAX_ATTEMPTS = 2
BUDGET = 200.0                  # CNY: stop submitting past this (counted from the prices, not a bill)

POSES = {
    "stand": OUT / "anchor_new_1344x768.png",
    "stand_r": OUT / "anchor_new_mirror_1344x768.png",
    "back": OUT / "anchor_new_back_1344x768.png",
    "back_r": OUT / "anchor_new_back_mirror_1344x768.png",
    "sit": OUT / "pose_new_sit_1344x768.png",             # end of new_sit_down (stand -> sit)
    "lie": OUT / "pose_new_lie_1344x768.png",             # end of new_lie_down (sit -> lie)
    # three-quarter back: end of new_turn_back_to_diag; _r is its mirror image (made once with PIL)
}


def pose_path(name: str) -> Path:
    return POSES.get(name, OUT / f"pose_{CHAR}_{name}_1344x768.png")


# id: (seconds, first pose, last pose or None, pose this job makes or None)
JOBS = {
    # moving and turning
    "walk_back": (6, "back", "back", None),
    "turn_lr": (4, "stand", "stand_r", None),
    "turn_back_lr": (4, "back", "back_r", None),
    "turn_to_back": (4, "stand", "back", None),
    "turn_to_front": (4, "back", "stand", None),
    # walking diagonally away: three-quarter back pose back_diag (facing the far left; mirrored for the right)
    "turn_back_to_diag": (4, "back", None, "back_diag"),
    "walk_back_diag": (6, "back_diag", "back_diag", None),
    "turn_diag_to_back": (4, "back_diag", "back", None),
    "turn_to_diag": (4, "stand", "back_diag", None),
    "turn_diag_to_front": (4, "back_diag", "stand", None),
    "turn_diag_lr": (4, "back_diag", "back_diag_r", None),
    # core pose transitions (stand -> sit and sit -> lie exist: new_sit_down, new_lie_down)
    "stand_up": (5, "sit", "stand", None),
    "get_up": (5, "lie", "stand", None),
    "lie_down_stand": (5, "stand", "lie", None),
    "sit_up": (5, "lie", "sit", None),
    # idles
    "sit_idle": (5, "sit", "sit", None),
    "lie_idle": (5, "lie", "lie", None),
    # sleep
    "fall_asleep": (6, "lie", None, "sleep"),
    "sleep": (6, "sleep", "sleep", None),
    "wake_up": (5, "sleep", "lie", None),
    # on the tummy, for the phone
    "roll_prone": (5, "lie", None, "prone"),
    "roll_side": (4, "prone", "lie", None),
    # phone, in each pose: take out (ends holding it), loop, put away
    "phone_out_stand": (5, "stand", None, "hold_stand"),
    "phone_stand": (6, "hold_stand", "hold_stand", None),
    "phone_in_stand": (4, "hold_stand", "stand", None),
    "phone_out_sit": (5, "sit", None, "hold_sit"),
    "phone_sit": (6, "hold_sit", "hold_sit", None),
    "phone_in_sit": (4, "hold_sit", "sit", None),
    "phone_out_prone": (5, "prone", None, "hold_prone"),
    "phone_prone": (6, "hold_prone", "hold_prone", None),
    "phone_in_prone": (4, "hold_prone", "prone", None),
    # furniture: jump up from behind (facing the seat) and sit; hop down to standing
    "jump_up_sit": (5, "back", "sit", None),
    "jump_down": (5, "sit", "stand", None),
    # standing one-shots
    "hop": (4, "stand", "stand", None),
    "pet_cat": (6, "stand", "stand", None),
    "petted": (5, "stand", "stand", None),
    "pinched": (5, "stand", "stand", None),
    "eat": (6, "stand", "stand", None),
    # seated one-shots (clicks on her head / face while she sits)
    "sit_petted": (5, "sit", "sit", None),
    "sit_pinched": (5, "sit", "sit", None),
}


def price(job: str) -> float:
    secs, _, last, _ = JOBS[job]
    per_s, per_img = h3.MINIMAX_PRICES["https://api.minimaxi.com"][MODEL]
    return secs * per_s[RES] + (1 if last is None else 2) * per_img


def tag(job: str) -> str:
    return f"{CHAR}_{job}_mm_{MODEL}_{RES}_{JOBS[job][0]}s"


def load_state() -> dict:
    return json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {"jobs": {}, "spent": 0.0}


def save_state(st: dict) -> None:
    STATE.write_text(json.dumps(st, indent=2, ensure_ascii=False), encoding="utf-8")


def data_url(path: Path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode()


def settled_end_frame(frames_dir: Path, last_n: int = 12) -> Path:
    """The frame of the final `last_n` closest to their median: the held pose without a blink or a twitch."""
    paths = sorted(frames_dir.glob("*.png"))[-last_n:]
    arr = np.stack([np.asarray(Image.open(p).convert("RGB")).astype(np.float32) for p in paths])
    med = np.median(arr, axis=0)
    return paths[int(np.argmin([np.abs(a - med).mean() for a in arr]))]


def finish(job: str, video: Path) -> bool:
    t = tag(job)
    dst = OUT / t
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(video), str(dst / "%04d.png")], check=True)
    (OUT / f"{t}_prompt.txt").write_text(h3.minimal_prompt(job), encoding="utf-8")
    ok = report(dst)
    makes = JOBS[job][3]
    if ok and makes:
        src = settled_end_frame(dst)
        shutil.copy2(src, pose_path(makes))
        print(f"  {job}: pose {makes} <- {src.name}", flush=True)
    return ok


def run(only: list[str] | None) -> None:
    st = load_state()
    key = h3.minimax_key()
    host = h3.minimax_host(key)
    todo = [j for j in JOBS if (not only or j in only)]
    inflight: dict[str, str] = {}          # job -> task id
    while True:
        js = st["jobs"]
        for j in todo:
            s = js.setdefault(j, {"status": "pending", "attempts": 0})
            if s["status"] != "pending" or j in inflight or len(inflight) >= MAX_INFLIGHT:
                continue
            secs, first, last, _ = JOBS[j]
            if not pose_path(first).exists() or (last and not pose_path(last).exists()):
                continue
            if st["spent"] + price(j) > BUDGET:
                print(f"  {j}: over the budget ({st['spent']:.2f} + {price(j):.2f} > {BUDGET}), not submitted")
                s["status"] = "skipped_budget"
                continue
            content = [{"type": "text", "text": h3.minimal_prompt(j)},
                       {"type": "image_url", "image_url": {"url": data_url(pose_path(first))}, "role": "first_frame"}]
            if last:
                content.append({"type": "image_url", "image_url": {"url": data_url(pose_path(last))},
                                "role": "last_frame"})
            body = {"model": MODEL, "resolution": RES, "duration": secs, "generate_audio": False, "content": content}
            code, res = h3.minimax_call(host, key, "/v2/video_generation", body)
            tid = res.get("task_id") or res.get("id")
            if code != 200 or not tid:
                print(f"  {j}: create failed ({code}): {json.dumps(res, ensure_ascii=False)[:500]}", flush=True)
                s["status"] = "failed"
                s["error"] = f"create {code}"
                continue
            s["attempts"] += 1
            s["status"] = "running"
            s["task"] = tid
            st["spent"] += price(j)
            inflight[j] = tid
            print(f"queued {j} ({secs}s, {first} -> {last or 'new pose'}) task {tid}, spent ~¥{st['spent']:.2f}",
                  flush=True)
        save_state(st)

        if not inflight:
            break
        time.sleep(20)
        for j, tid in list(inflight.items()):
            code, res = h3.minimax_call(host, key, f"/v2/query/video_generation/{tid}")
            task = res.get("task", res)
            status = task.get("status")
            if code == 200 and status in ("queued", "running"):
                continue
            del inflight[j]
            s = js[j]
            if status != "succeeded":
                print(f"  {j}: {status or code}: {json.dumps(task.get('error') or res, ensure_ascii=False)[:300]}",
                      flush=True)
                s["status"] = "pending" if s["attempts"] < MAX_ATTEMPTS else "failed"
                continue
            video = OUT / f"{tag(j)}.mp4"
            with urllib.request.urlopen(urllib.request.Request(task["content"]["url"],
                                                               headers={"User-Agent": "fish-h3/1.0"}),
                                        timeout=300) as r:
                video.write_bytes(r.read())
            if finish(j, video):
                s["status"] = "done"
            else:
                s["status"] = "pending" if s["attempts"] < MAX_ATTEMPTS else "failed_qc"
                print(f"  {j}: QC failed (attempt {s['attempts']})", flush=True)
        save_state(st)

    left = {j: js[j]["status"] for j in todo if js[j]["status"] != "done"}
    print(f"finished. spent ~¥{st['spent']:.2f}. not done: {left or 'none'}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--only", nargs="+", choices=list(JOBS))
    d = sub.add_parser("redo")
    d.add_argument("jobs", nargs="+", choices=list(JOBS))
    sub.add_parser("status")
    args = ap.parse_args()
    if args.cmd == "run":
        run(args.only)
    elif args.cmd == "redo":
        st = load_state()
        for j in args.jobs:
            st["jobs"][j] = {"status": "pending", "attempts": 0}
        save_state(st)
    else:
        st = load_state()
        for j in JOBS:
            s = st["jobs"].get(j, {})
            print(f"{j:18s} {s.get('status', 'pending'):14s} attempts {s.get('attempts', 0)}")
        print(f"spent ~¥{st['spent']:.2f}")


if __name__ == "__main__":
    main()
