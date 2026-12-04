"""Generate green-screen pet animations of the whale girl with the local MiniMax H3 (ComfyUI).

    python scripts/fish_h3.py anchor                      # build the standing anchor frame only
    python scripts/fish_h3.py run 点击回应-开心跃动         # generate one action (ComfyUI must be running)
    python scripts/fish_h3.py run 待机呼吸休闲 --size 1344x768 --seconds 10 --seed 7
    python scripts/fish_h3.py list                        # list the actions below
    python scripts/fish_h3.py api idle                    # through the Comfy.org MiniMax H3 API node (paid)

Follows the dsh-pet recipe (prompts/桌面宠物 10 秒动作提示词.md in PC2005-cloud/dsh-pet): 16:9, pure #00FF00
green screen, character fixed in the middle (head ~20 % of the frame height, feet ~85 %), every clip starts and
ends on the same front-facing standing pose. dsh-pet has to ask the video model for that pose in words; H3's
first/last-frame inputs let us pin it instead: the front view of the character sheet, cut out and placed on the
green canvas at that position, is fed as both the first and the last frame.

Output: renders/fish_h3/<action>_<WxH>_s<seed>.mp4 (+ the anchor PNG). Those mp4s are the "video/" stage of the
dsh-pet asset chain: key them (chroma_step02.py, or by hand), normalise (normalize_step03.py), encode
(encode_thumbs.py), then scripts/build_sprites.py turns the webm into sprite atlases for the room.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
SHEET = ROOT / "0d75b0b8-3826-4690-89f4-e2f87370ee62.webp"   # front / side / back character sheet
OUT = ROOT / "renders" / "fish_h3"
COMFY = "http://127.0.0.1:8188"
COMFY_OUTPUT = Path(r"D:\ComfyUI\ComfyUI_windows_portable\ComfyUI\output")

GREEN = (0, 177, 64)            # broadcast chroma green: #00FF00 anchors lost the background within a second
BOX_X, BOX_Y = (0.22, 0.78), (0.03, 0.97)   # region H3 may redraw when the background is pinned (--free-bg off)
HEAD_Y, FEET_Y = 0.20, 0.85     # fractions of the frame height (dsh-pet layout)

# ---------------------------------------------------------------------------------------------------------------
# Prompts. The shared prefix is the dsh-pet 通用前缀 cut down to what the first/last frames don't already enforce,
# with the maid outfit replaced by this sheet's varsity jacket. Written in English: with a Chinese "纯色绿幕" line the
# first test (happy jump, seed 42) dimmed the green into a dark stage with a spotlight after one second. Listing
# what the background must not do ("no spotlight, no stage lighting...") made it worse (black stage, green spot),
# so the background gets one short positive sentence, as in the earlier sprite runs that kept their backdrop, and
# by default the background is also pinned with the Fun ControlNet inpaint mask (see workflow()).
# Action names stay in Chinese so they match the dsh-pet animation names.

CHARACTER = (
    "A chibi whale girl, exactly the same character as in the first frame: long wavy dark-blue hair fading to light "
    "blue at the tips, one curled ahoge strand on top of her head, a pair of dark-blue whale-fin ears with a small "
    "blue bow on each, big blue eyes. She wears a navy varsity jacket with beige sleeves, red-and-white striped "
    "ribbed cuffs and hem, white snap buttons and a round badge on the left chest, navy trousers and dark-blue "
    "round-toe shoes, and has a blue whale tail behind her."
)

PREFIX = (
    CHARACTER
    + " Clean Japanese chibi anime cel animation: crisp dark outlines, flat colours, exactly the art style of the "
    "first frame; her design, outfit and colours never change."
    " The flat solid green background never changes. No text, no watermark."
    " Static locked-off camera, no zoom, no pan, no cuts."
    " She stays in the horizontal centre of the frame, the top of her head at about 20% of the frame height and her "
    "feet at about 85%. Her feet stay on the same spot: she never slides sideways or moves forward or back, and any "
    "turn happens on the spot. Every part of her (ahoge, fins, tail, hands, feet) and every effect stays at least 10% "
    "away from the frame edges and is never cropped."
    " The first and the last frame are the same standard front-facing standing pose: feet together, arms relaxed at "
    "her sides, looking straight ahead, calm face, tail hanging down, no props, no effects."
    " Any effect or prop condenses out of thin air from a faint outline, and dissolves into a few small sparkles "
    "before the end; nothing is left in the last frame."
    " The video ends exactly on the first frame."
    " Audio: soft cute sound effects only, no music."
)

ACTIONS = {
    "待机呼吸休闲": (
        "Action: she stands on the spot, idle and relaxed, her body rising and falling very slightly with a calm "
        "breathing rhythm, looking straight ahead and blinking lightly every 3 to 5 seconds; the ahoge and the whale "
        "tail sway very gently from side to side. No movement across the frame. "
        "0-3 s: very slight breathing motion, a blink about every 2 seconds, arms relaxed at her sides. "
        "3-7 s: she turns her head very slightly and slowly to the left, then to the right, as if looking around; the "
        "ahoge sways softly with it; her body stays exactly where it is. "
        "7-10 s: her head slowly returns to the front, breathing settles, and at 10 s she is back in exactly the "
        "standing pose of the first frame."
    ),
    "点击回应-开心跃动": (
        "Action: she suddenly does a light, happy jump straight up on the spot, both arms thrown up high in a cheer, "
        "with a big bright smile, and a small flat cartoon red heart pops up above her head; she lands and settles "
        "back. At the top of the jump her ahoge is still well below the top edge of the frame. "
        "0-2 s: she crouches a little to get ready, looking up, arms slightly open. "
        "2-5 s: she jumps straight up; at the highest point both hands are raised in a cheer and a translucent red "
        "heart pops up above her head. "
        "5-7 s: she falls back down onto the same spot, knees bending a little to cushion the landing; the heart "
        "breaks into small sparkles and disappears. "
        "7-10 s: she steadies herself and lowers her arms, and at 10 s she is back in exactly the standing pose of "
        "the first frame."
    ),
    "点击回应-害羞惊讶": (
        "Action: she leans back very slightly, quickly covers her cheeks with both hands, her eyes turn into "
        "squeezed-shut '> <' eyes and her cheeks blush pink; then she twists shyly a little from side to side, her "
        "feet staying firmly on the same spot. "
        "0-3 s: a tiny startled lean back, both hands fly up to cover her cheeks, '> <' eyes, pink blush. "
        "3-7 s: she wiggles shyly from side to side on the spot, now and then peeking out through her fingers with "
        "one eye; her feet never leave the spot. "
        "7-10 s: she slowly lowers her hands, the blush fades, her face calms down, and at 10 s she is back in "
        "exactly the standing pose of the first frame."
    ),
}

# Minimal prompts, written like the earlier H3 sprite runs whose backdrop held (idle01, walk_s07cn, run_s07cn):
# one short paragraph, one positive sentence about the background, no effects, no staging words. Used to find
# out which ingredient makes H3 replace the green screen.

def minimal_prompt(action: str) -> str:
    return (
        f"2D chibi anime animation of the girl from the first frame, {VIEW.get(action, 'front view')}, "
        f"{MINIMAL[action]} "
        f"{STAY.get(action, 'Her feet stay planted in the same place; she never moves across the screen.')} "
        "The camera is completely fixed, no zoom, no pan, no cut. "
        "The flat solid green background never changes. "
        "Same character, same outfit and same colors as the first frame, clean line art, flat colors, "
        f"no shading changes. {END.get(action, 'The video ends exactly on the first frame.')}\nAudio: silence."
    )


MINIMAL = {
    "idle": (
        "standing idle in place. A calm, relaxed breathing loop: her shoulders rise and fall gently, she blinks "
        "now and then, her ahoge and her whale tail sway softly. Her arms hang relaxed."
    ),
    "jump": (
        "doing one happy jump in place: she crouches a little, jumps straight up with both arms raised and a big "
        "smile, lands softly on the same spot and settles back into her calm standing pose."
    ),
    "jump_heart": (
        "doing one happy jump in place: she crouches a little, jumps straight up with both arms raised and a big "
        "smile, lands softly on the same spot and settles back into her calm standing pose. At the top of the jump "
        "a small red cartoon heart pops up above her head and fades away before she lands."
    ),
    # a walk toward the viewer, done on the spot: the room moves the sprite, the clip only has to step.
    # The gait follows exampleWalk.mp4 (the user's reference), measured by tracking the feet frame by frame: short,
    # quick pitter-patter steps, a step every ~0.4 s (~2.5 steps/s), shoes lifting only a little, knees barely
    # bending, and the upper body perfectly still (no side-to-side rocking, no bobbing), arms still at her sides.
    # v1 ("cheerful walk cycle, arms swinging") was a jog with uneven timing; v2 (a "slow waddle that rocks side to
    # side, two steps per second") came out at ~1.1 steps/s and rocking, both wrong. H3 delivered about half the
    # cadence asked for in v2, so this asks for three steps per second to land near the reference.
    "walk": (
        "walking toward the viewer on the spot, like on a treadmill, with quick tiny pitter-patter steps: her legs "
        "are so short that every step is very short and fast. Her little feet alternate rapidly, left, right, left, "
        "right, about three steps per second, each shoe lifting only slightly off the ground, her knees barely "
        "bending. Her upper body stays completely still and upright: no rocking from side to side, no bobbing up "
        "and down, only her legs move. Her arms stay still at her sides, her hands slightly away from her body. "
        "She looks straight ahead with a blank, happy, open-mouthed expression. A perfectly even rhythm with no "
        "pauses. Her hair and whale tail barely move."
    ),
}
MINIMAL.update({
    # Pose transitions between the three core poses (stand / sit / lie). They don't return to the first frame:
    # sit_down starts from the standing anchor; lie_down starts from the last, settled frame of sit_down
    # (--first), so each pose is the previous clip's end. Both end by holding the new pose still.
    "sit_down": (
        "sitting down on the floor right where she stands: she bends her knees and plops down softly onto her "
        "bottom, her legs stretched out straight in front of her, her hands resting on her lap, her whale tail lying "
        "on the floor beside her. She keeps looking at the viewer with her happy expression."
    ),
    "lie_down": (
        "lying down on the floor from her seated pose: she leans over to her right side (screen left) and lies down "
        "on her side, her head resting on her arm at the left, her body and legs stretched out horizontally along "
        "the floor towards the right, her face still turned towards the viewer, her whale tail resting on the floor "
        "at her feet. She looks relaxed and content."
    ),
})
STAY = {
    "walk": "She walks on the spot: she stays in the centre of the frame at the same size and never moves across "
            "the screen or closer to the camera.",
    "sit_down": "She sits down on the very spot where she stands; she does not move across the screen and stays the "
                "same size.",
    "lie_down": "She lies down on the very spot where she sits; she does not move across the screen and stays the "
                "same size.",
}
END = {
    "sit_down": "She is fully seated before the last second and then holds the seated pose completely still, only "
                "blinking, until the video ends.",
    "lie_down": "She is fully lying down before the last second and then holds the lying pose completely still, only "
                "blinking, until the video ends.",
}

# ---------------------------------------------------------------------------------------------------------------
# The NewSetting character's state machine set (scripts/fish_batch.py runs them; web/src/fish/states.js plays them).
# Poses: stand (front), back (stand seen from behind), sit (on the floor / a seat, legs out), lie (on her side, head
# at the screen left), prone (on her tummy, head at the screen left), sleep (curled up), hold_* (holding the phone).
# "_r" poses are the mirror images: only one turn per view is generated, the viewer mirrors it for the other way.

_GAIT = (
    "with quick tiny pitter-patter steps: her legs are so short that every step is very short and fast. Her little "
    "feet alternate rapidly, left, right, left, right, about three steps per second, each shoe lifting only "
    "slightly off the ground, her knees barely bending. Her upper body stays completely still and upright: no "
    "rocking from side to side, no bobbing up and down, only her legs move. Her arms stay still at her sides. A "
    "perfectly even rhythm with no pauses. Her hair and whale tail barely move."
)
_TO_LAST = ("The motion takes about {t}; afterwards she holds still, only blinking, and the video ends exactly on the "
            "last frame.")


def _hold(pose: str) -> str:
    return (f"She is {pose} before the last second and then holds that pose completely still, only blinking, until "
            "the video ends.")


# Seen from behind, the front walk's gait (_GAIT: feet only lifting, body frozen) read as stamping on the spot: her
# hair hides the knees, so a shoe going straight up and down is all there is to see. v2 asks for what makes a walk
# read from behind: the heel peeling up so the sole shows, the foot reaching forward (higher in the frame, away from
# the camera) and sliding back under her, and the weight shifting from side to side with the tail swaying along.
_GAIT_BACK = (
    "with small, soft, gliding steps, like a little girl strolling away. With every step her rear heel peels up so "
    "the sole of that shoe turns towards the viewer, the foot swings forward and sets down a little further ahead, "
    "slightly higher in the frame, then slides back under her as the other foot steps forward, so her feet keep "
    "rolling heel to toe in a smooth alternating cycle, left, right, left, right, about two steps per second. Her "
    "hips shift gently from side to side with each step, her whale tail swings softly left and right in rhythm "
    "with her steps, the ends of her long hair sway a little, and her arms swing slightly at her sides. A relaxed, "
    "even rhythm with no pauses."
)

MINIMAL.update({
    "walk_back": f"walking away from the viewer on the spot, like on a treadmill, {_GAIT_BACK}",
    "turn_lr": (
        "turning on the spot: she shifts her weight and turns her body from facing slightly to the screen left to "
        "facing slightly to the screen right, her whale tail swinging over to the other side, in one quick, smooth "
        "motion."
    ),
    "turn_back_lr": (
        "turning on the spot while facing away from the viewer: she turns her body from facing slightly to the "
        "screen left to facing slightly to the screen right, her whale tail swinging over to the other side, in one "
        "quick, smooth motion."
    ),
    "turn_to_back": (
        "turning around on the spot to face away from the viewer: in one quick, smooth motion she turns her whole "
        "body around until her back is to the viewer, with small steps."
    ),
    "turn_to_front": (
        "turning around on the spot to face the viewer: in one quick, smooth motion she turns her whole body around "
        "from facing away until she faces the viewer, with small steps."
    ),
    "hop": (
        "doing quick happy little hops straight up and down on the spot: four or five quick hops in a row, about "
        "three hops per second, her legs staying straight with no knee bending and no crouching, her arms raised in "
        "joy and a big happy smile, then she stands calmly again."
    ),
    "stand_up": (
        "getting up from sitting on the floor: she puts her hands down beside her, pushes herself up and stands up "
        "on the very spot into her calm standing pose."
    ),
    "get_up": (
        "getting up from lying on her side on the floor: she pushes herself up with her arms, gets onto her knees "
        "and stands up on the very spot into her calm standing pose."
    ),
    "lie_down_stand": (
        "lying down on the floor from standing: she kneels down, then lies down on her side, her head resting on "
        "her arm at the screen left and her legs towards the screen right, as in the last frame."
    ),
    "sit_idle": (
        "sitting on the floor, idle. A calm, relaxed breathing loop: her shoulders rise and fall gently, she blinks "
        "now and then, she tilts her head a tiny bit, her ahoge and whale tail move softly. Her legs and hands stay "
        "where they are."
    ),
    "lie_idle": (
        "lying on her side on the floor, resting. A calm breathing loop: her body rises and falls gently, she "
        "blinks slowly now and then, her whale tail moves softly. Her arms and legs stay where they are."
    ),
    "sit_up": (
        "sitting up from lying on her side: she pushes herself up with her arm and sits up on the very spot, her "
        "legs stretched out in front of her and her hands on her lap, as in the last frame."
    ),
    "fall_asleep": (
        "falling asleep: lying on her side, her eyes slowly close and she yawns, then she curls up like a little "
        "sleeping animal: her knees pulled up to her chest, her arms tucked in, her whale tail curled around her "
        "legs, and she sleeps peacefully, breathing slowly."
    ),
    "sleep": (
        "sleeping curled up like a little animal: slow, peaceful breathing, her body rising and falling gently, an "
        "ear fin twitches once, the tip of her tail moves softly, her eyes stay closed."
    ),
    "wake_up": (
        "waking up: she stirs, stretches a little, uncurls and opens her eyes sleepily, lying on her side as in the "
        "last frame."
    ),
    "roll_prone": (
        "rolling over onto her tummy: from lying on her side she rolls onto her stomach with her head staying at "
        "the screen left; she props herself up on her elbows with her chin raised, facing the viewer, and bends her "
        "knees so her feet are up in the air behind her at the screen right, her whale tail resting behind her."
    ),
    "roll_side": "rolling back from lying on her tummy onto her side, as in the last frame.",
    "phone_out_stand": (
        "taking out her smartphone: she takes a small smartphone out of her jacket pocket, holds it in both hands in "
        "front of her chest and looks down at the screen with a happy face."
    ),
    "phone_stand": (
        "looking at the smartphone in her hands: she scrolls the screen with her thumb, reacts with small smiles "
        "and a little giggle, and blinks now and then. Her pose stays the same."
    ),
    "phone_in_stand": "putting her smartphone away into her jacket pocket and returning to her calm standing pose.",
    "phone_out_sit": (
        "sitting on the floor, she takes a small smartphone out of her jacket pocket, holds it in both hands above "
        "her lap and looks down at the screen with a happy face."
    ),
    "phone_sit": (
        "sitting on the floor, looking at the smartphone in her hands: she scrolls the screen with her thumb, "
        "reacts with small smiles and a little giggle, and blinks now and then. Her pose stays the same."
    ),
    "phone_in_sit": (
        "sitting on the floor, she puts her smartphone away into her jacket pocket and rests her hands on her lap "
        "again."
    ),
    "phone_out_prone": (
        "lying on her tummy, propped up on her elbows, she takes out a small smartphone and holds it in both hands "
        "in front of her face, looking at the screen happily, her feet swinging slowly in the air."
    ),
    "phone_prone": (
        "lying on her tummy, propped up on her elbows, looking at the smartphone in her hands: she scrolls with her "
        "thumb, smiles, giggles a little, and her feet swing slowly in the air behind her. Her pose stays the same."
    ),
    "phone_in_prone": "lying on her tummy, she puts her smartphone away and props her chin up on her hands again.",
    "jump_up_sit": (
        "jumping up onto a seat and sitting down: facing away from the viewer, she crouches a little and jumps "
        "straight up, turns around in the air to face the viewer and lands sitting down, her legs stretched out in "
        "front of her and her hands on her lap."
    ),
    "jump_down": (
        "hopping down from a seat: from sitting, she scoots forward, hops down and lands on her feet, standing in "
        "her calm standing pose."
    ),
    "pet_cat": (
        "crouching down to pet a small cat: she squats down, reaches out to the screen right at floor level and "
        "gently strokes a little cat that is not shown, smiling softly, then she stands back up into her calm "
        "standing pose."
    ),
    "petted": (
        "being patted on the head: she closes her eyes into happy curves, smiles blissfully and leans into the pat, "
        "her cheeks blush, her head dips slightly a few times as if patted by a hand that is not shown, her ahoge "
        "and tail wiggle with joy, then she opens her eyes again."
    ),
    "pinched": (
        "having her cheeks pinched: her cheeks are gently pulled and stretched sideways as if pinched by fingers "
        "that are not shown; she squirms and pouts a little at first, then gives in, narrows her eyes and smiles at "
        "the viewer, blushing, then her cheeks spring back."
    ),
    # the same two reactions while seated (sit -> sit), for clicks on her head / face when she sits on the floor or
    # a seat: only her head, face, hands and tail move, the seated pose (legs out, hands on her lap) stays put
    # v1 (with "legs stretched out", "blissfully", "leans into the pat", "blush") was refused twice by MiniMax's text
    # filter (1026 "input text sensitive"): kept to the plain words of the standing clip
    "sit_petted": (
        "being gently patted on the top of her head while she sits: she closes her eyes into happy curves and "
        "smiles, her head dips slightly a few times as if patted by a hand that is not shown, her ahoge and the tip "
        "of her whale tail wiggle with joy, then she opens her eyes again. She stays sitting in the same pose the "
        "whole time."
    ),
    "sit_pinched": (
        "having her cheeks pinched while sitting on the floor with her legs stretched out in front of her: her "
        "cheeks are gently pulled and stretched sideways as if pinched by fingers that are not shown; she squirms "
        "and pouts a little at first, her hands patting her lap, then gives in, narrows her eyes and smiles at the "
        "viewer, blushing, then her cheeks spring back. She stays seated the whole time, her legs do not move."
    ),
    "eat": (
        "eating a rice ball: she bends down, picks up a small rice ball (onigiri) from the floor in front of her, "
        "holds it in both hands, takes a few happy bites, chewing with puffed cheeks, finishes it and stands in her "
        "calm standing pose again with empty hands."
    ),
})
VIEW = {"walk_back": "seen from behind", "turn_back_lr": "seen from behind",
        "turn_to_back": "front view at the start", "turn_to_front": "seen from behind at the start",
        "jump_up_sit": "seen from behind at the start"}
STAY.update({a: "She stays on the very spot; she does not move across the screen and stays the same size."
             for a in MINIMAL if a not in STAY and a not in ("idle", "jump", "jump_heart")})
STAY["walk_back"] = ("She walks on the spot: she stays in the centre of the frame at the same size and never moves "
                     "across the screen or away from the camera.")
STAY["jump_up_sit"] = STAY["jump_down"] = (
    "She jumps on the very spot and lands where she started; the seat is not shown, she does not move across the "
    "screen and stays the same size.")
END.update({
    # loops (first frame = last frame) keep the default: "The video ends exactly on the first frame."
    # transitions into a known pose (last frame given): the motion early, then hold
    **{a: _TO_LAST.format(t=t) for a, t in (
        ("turn_lr", "one second"), ("turn_back_lr", "one second"), ("turn_to_back", "one second"),
        ("turn_to_front", "one second"), ("stand_up", "one and a half seconds"), ("get_up", "two seconds"),
        ("lie_down_stand", "two seconds"), ("sit_up", "one and a half seconds"), ("wake_up", "two seconds"),
        ("roll_side", "one second"), ("phone_in_stand", "one and a half seconds"),
        ("phone_in_sit", "one and a half seconds"), ("phone_in_prone", "one and a half seconds"),
        ("jump_up_sit", "one and a half seconds"), ("jump_down", "one and a half seconds"))},
    # transitions into a new pose (no last frame): hold it at the end
    "fall_asleep": ("She is curled up asleep before the last second and then stays completely still, only breathing "
                    "slowly, until the video ends."),
    "roll_prone": _hold("lying on her tummy, propped up on her elbows"),
    "phone_out_stand": _hold("holding the phone and looking at it"),
    "phone_out_sit": _hold("holding the phone and looking at it"),
    "phone_out_prone": _hold("holding the phone and looking at it"),
})

# Walking diagonally away (up the screen and to the left; mirrored for the right): a three-quarter back view, the
# pose `back_diag`. The pure back walk read as sliding sideways whenever her path leaned left or right. The pose is
# made by the turn from the back view (no last frame), then the walk loops on it and the turn back ends on `back`.
_DIAG = ("turned three-quarters away from the viewer, facing away and to the left at a 45-degree angle: we see "
         "her back and a little of her left side, and only the soft edge of her left cheek peeks out past her hair "
         "at the screen left")
MINIMAL.update({
    "turn_back_to_diag": (
        "turning a little on the spot while facing away from the viewer: in one quick, smooth motion she turns her "
        f"whole body about 45 degrees towards the screen left, with small steps, until she is {_DIAG}. Her whale "
        "tail swings round behind her."
    ),
    # v1 used _GAIT_BACK ("her arms swing slightly"): seen three-quarters, H3 swung each arm with the leg on its own
    # side (the near hand forward with the near foot), which looked badly wrong. v2: the arms hang still, as in the
    # front walk; steps, hips and tail carry the walk.
    "walk_back_diag": (
        f"{_DIAG}, walking on the spot in that direction, like on a treadmill, with small, soft, gliding steps, "
        "like a little girl strolling away. With every step her rear heel peels up so the sole of that shoe turns "
        "towards the viewer, the foot swings forward and sets down a little further ahead, then slides back under "
        "her as the other foot steps forward, so her feet keep rolling heel to toe in a smooth alternating cycle, "
        "left, right, left, right, about two steps per second. Her arms hang still and relaxed at her sides and do "
        "not swing at all. Her hips shift gently with each step, her whale tail swings softly in rhythm with her "
        "steps and the ends of her long hair sway a little. A relaxed, even rhythm with no pauses."
    ),
    "turn_diag_to_back": (
        "turning a little on the spot while facing away from the viewer: in one quick, smooth motion she turns her "
        "whole body about 45 degrees towards the screen right, with small steps, from facing away and to the "
        "left until her back is straight to the viewer. Her whale tail swings round behind her."
    ),
    # direct turns, so walking diagonally away doesn't need a detour through the back view (each one ~1 s instead
    # of two or three turns): front <-> three-quarter back, and three-quarter back left -> right (mirrored: right ->
    # left). The front view faces slightly to the screen left, so she turns through her left profile.
    "turn_to_diag": (
        "turning around on the spot to walk away: in one quick, smooth motion she turns her whole body towards the "
        f"screen left with small steps, past her left profile, until she is {_DIAG}. Her whale tail swings round "
        "behind her."
    ),
    "turn_diag_to_front": (
        "turning around on the spot to face the viewer: in one quick, smooth motion she turns her whole body with "
        "small steps from facing away and to the left, past her left profile, until she faces the viewer. Her "
        "whale tail swings round behind her."
    ),
    "turn_diag_lr": (
        "turning on the spot while facing away from the viewer: in one quick, smooth motion she turns her whole "
        "body with small steps from facing away and to the left, past facing straight away, to facing away and to "
        "the right. Her whale tail swings over to the other side."
    ),
})
VIEW.update({"turn_back_to_diag": "seen from behind at the start", "walk_back_diag": "seen from behind",
             "turn_diag_to_back": "seen from behind", "turn_to_diag": "front view at the start",
             "turn_diag_to_front": "seen from behind at the start", "turn_diag_lr": "seen from behind"})
STAY.update({a: "She stays on the very spot; she does not move across the screen and stays the same size."
             for a in ("turn_back_to_diag", "turn_diag_to_back", "turn_to_diag", "turn_diag_to_front",
                       "turn_diag_lr")})
STAY["walk_back_diag"] = ("She walks on the spot: she stays in the centre of the frame at the same size and never "
                          "moves across the screen or away from the camera.")
END.update({"turn_back_to_diag": "She has finished the turn before the last second and then holds that pose "
                                  "completely still, only blinking, until the video ends.",
            **{a: _TO_LAST.format(t="one second")
               for a in ("turn_diag_to_back", "turn_to_diag", "turn_diag_to_front", "turn_diag_lr")}})

# ---------------------------------------------------------------------------------------------------------------
# Anchor frame


def cut_front_view(sheet: Path) -> Image.Image:
    """Front view (leftmost figure) of the sheet as RGBA, white background removed."""
    return cut_view(sheet, 0)


def cut_view(sheet: Path, index: int) -> Image.Image:
    """View `index` of the sheet (0 = leftmost: front; 2 = back on NewSetting.png) as RGBA, background removed."""
    rgb = np.asarray(Image.open(sheet).convert("RGB")).astype(np.int16)
    ink = rgb.min(axis=2) < 225
    cols = np.where(ink.sum(axis=0) > 2)[0]
    gaps = np.where(np.diff(cols) > 8)[0]               # white gutters between the three views
    starts = [cols[0]] + [cols[g + 1] for g in gaps]
    ends = [cols[g] for g in gaps] + [cols[-1]]
    x0, x1 = starts[index], ends[index]
    rows = np.where(ink[:, x0:x1 + 1].sum(axis=1) > 1)[0]
    y0, y1 = rows[0], rows[-1]
    pad = 6
    crop = rgb[max(0, y0 - pad):y1 + pad + 1, max(0, x0 - pad):x1 + pad + 1]

    # Background = near-white regions connected to the crop border. White parts of the character (eye highlights,
    # jacket stripes, buttons) sit inside the dark outline, so they are never connected to the border.
    whiteish = (crop.min(axis=2) > 200) & ((crop.max(axis=2) - crop.min(axis=2)) < 30)
    labels, _ = ndimage.label(whiteish)
    border = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    bg = np.isin(labels, border[border > 0])

    # Slivers of background trapped between the outer hair locks: enclosed white regions away from the middle of
    # the figure, ringed by hair blue or by the dark hair outline. Kept: eye highlights and jacket stripes (central,
    # or ringed by red / beige) and the white undersides of the ear fins (ringed by *light* blue).
    w = crop.shape[1]
    cx = np.median(np.where(~bg)[1])
    for lab in np.setdiff1d(np.unique(labels[whiteish]), border):
        comp = labels == lab
        ys, xs = np.nonzero(comp)
        ring = ndimage.binary_dilation(comp, iterations=2) & ~comp & ~whiteish
        if not ring.any() or abs(xs.mean() - cx) < 0.22 * w:
            continue
        r, g, b = crop[ring].mean(axis=0)
        far = abs(xs.mean() - cx) >= 0.3 * w
        if (b - r > 15 and ((r + g + b) / 3 < 115 or b - r > 40)) or (far and (r + g + b) / 3 < 80):
            # the second case: far out (between the tail and the hair tips) inside a neutral dark outline, as on
            # NewSetting.png, whose line art is grey-black rather than blue
            bg |= comp

    bg = ndimage.binary_dilation(bg, iterations=1)       # eat the 1 px light fringe left by anti-aliasing
    alpha = np.where(bg, 0, 255).astype(np.uint8)
    rgba = np.dstack([crop.astype(np.uint8), alpha])
    return Image.fromarray(rgba, "RGBA")


def build_anchor(width: int, height: int, sheet: Path = SHEET, char: str = "", view: int = 0) -> Path:
    """The sheet's front view on the green canvas, top of the head at HEAD_Y and feet at FEET_Y. view=2: the back
    view at the front view's scale (same sheet, same size), feet on the same line."""
    front = np.asarray(cut_front_view(sheet))[..., 3] > 0
    fys = np.where(front)[0]
    scale = (FEET_Y - HEAD_Y) * height / (fys.max() - fys.min() + 1)
    fig = cut_view(sheet, view)
    a = np.asarray(fig)[..., 3] > 0
    ys, xs = np.where(a)
    bottom = ys.max()
    body_cx = float(np.median(xs))                       # median, so the tail doesn't pull the centre sideways

    fig = fig.resize((round(fig.width * scale), round(fig.height * scale)), Image.LANCZOS)
    canvas = Image.new("RGB", (width, height), GREEN)
    ox = round(width / 2 - body_cx * scale)
    oy = round(FEET_Y * height - bottom * scale)
    canvas.paste(fig, (ox, oy), fig)

    OUT.mkdir(parents=True, exist_ok=True)
    vname = {0: "", 1: "_side", 2: "_back"}[view]
    path = OUT / f"anchor{'_' + char if char else ''}{vname}_{width}x{height}.png"
    canvas.save(path)
    return path


def build_plate_and_mask(width: int, height: int) -> tuple[Path, Path]:
    """Flat green plate (what the background is held to) and the inpaint mask (white = H3 may redraw)."""
    OUT.mkdir(parents=True, exist_ok=True)
    plate = OUT / f"plate_{width}x{height}.png"
    Image.new("RGB", (width, height), GREEN).save(plate)
    m = np.zeros((height, width), np.uint8)
    m[round(BOX_Y[0] * height):round(BOX_Y[1] * height), round(BOX_X[0] * width):round(BOX_X[1] * width)] = 255
    mask = OUT / f"mask_{width}x{height}.png"
    Image.fromarray(m, "L").convert("RGB").save(mask)
    return plate, mask


# ---------------------------------------------------------------------------------------------------------------
# ComfyUI


def http(path: str, data: bytes | None = None, headers: dict | None = None) -> bytes:
    req = urllib.request.Request(COMFY + path, data=data, headers=headers or {})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def wait_for_server(timeout: float = 600) -> None:
    """ComfyUI takes a minute or two to start (custom nodes, model scan)."""
    t0 = time.time()
    while True:
        try:
            http("/system_stats")
            return
        except OSError:
            if time.time() - t0 > timeout:
                sys.exit(f"ComfyUI not reachable at {COMFY}")
            time.sleep(5)


def upload_image(path: Path) -> str:
    boundary = uuid.uuid4().hex
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{path.name}\"\r\n"
        f"Content-Type: image/png\r\n\r\n"
    ).encode() + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    res = json.loads(http("/upload/image", body, {"Content-Type": f"multipart/form-data; boundary={boundary}"}))
    return res["name"]


def frames_for(seconds: float) -> int:
    """H3 wants 17k + 5 frames at 24 fps."""
    return 17 * math.ceil((seconds * 24 - 5) / 17) + 5


def submit(wf: dict, extra_data: dict | None = None) -> str:
    body = {"prompt": wf, "client_id": uuid.uuid4().hex}
    if extra_data:
        body["extra_data"] = extra_data
    try:
        res = json.loads(http("/prompt", json.dumps(body).encode(), {"Content-Type": "application/json"}))
    except urllib.error.HTTPError as e:
        sys.exit(f"ComfyUI refused the prompt: {e.read().decode('utf-8', 'replace')[:2000]}")
    return res["prompt_id"]


def wait_history(pid: str, every: float = 15) -> dict:
    while True:
        time.sleep(every)
        hist = json.loads(http(f"/history/{pid}")).get(pid)
        if not hist:
            continue
        status = hist.get("status", {})
        if status.get("status_str") == "error":
            msgs = [m for m in status.get("messages", []) if m[0] == "execution_error"]
            sys.exit(f"ComfyUI error: {json.dumps(msgs, ensure_ascii=False)[:2000]}")
        if status.get("completed"):
            return hist


def workflow(prompt: str, image: str, width: int, height: int, length: int, seed: int, prefix: str,
             pin: tuple[str, str] | None) -> dict:
    # Same graph as the earlier H3 runs in D:\ComfyUI (fl2va model + 8-step turbo LoRA), with the anchor frame
    # as both the first and the last frame. Frames are saved as PNG (SaveImage): SaveVideo's h264 yuv420p at
    # ~350 kbps shares one colour per 2x2 pixels and turned the 1-2 px dark outline green next to the backdrop.
    # pin = (plate, mask): Fun ControlNet inpaint holding everything outside the mask to the plate. Off by default:
    # H3 then redrew a darker green box with a black rim inside the mask (a visible frame, not a green screen).
    wf = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "minimax_h3_fl2va_pruned_w6a8.safetensors", "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "type": "minimax", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_video_vae_fp16.safetensors"}},
        "5": {"class_type": "LoadImage", "inputs": {"image": image}},
        "7": {"class_type": "MiniMaxH3ImageToVideo", "inputs": {
            "clip": ["2", 0], "vae": ["3", 0], "prompt": prompt, "width": width, "height": height, "length": length,
            "first_frame": ["5", 0], "last_frame": ["5", 0]}},
        "8": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["1", 0], "lora_name": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", "strength_model": 1.0}},
        "9": {"class_type": "BasicGuider", "inputs": {"model": ["8", 0], "conditioning": ["7", 0]}},
        "10": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "11": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "res_multistep"}},
        "12": {"class_type": "BasicScheduler", "inputs": {"model": ["8", 0], "scheduler": "simple", "steps": 8, "denoise": 1.0}},
        "13": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["10", 0], "guider": ["9", 0], "sampler": ["11", 0], "sigmas": ["12", 0], "latent_image": ["7", 1]}},
        "14": {"class_type": "VAEDecode", "inputs": {"samples": ["13", 0], "vae": ["3", 0]}},
        "17": {"class_type": "SaveImage", "inputs": {"images": ["14", 0], "filename_prefix": prefix}},
    }
    if pin:
        wf["20"] = {"class_type": "ModelPatchLoader", "inputs": {"name": "minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors"}}
        wf["21"] = {"class_type": "LoadImage", "inputs": {"image": pin[0]}}
        wf["22"] = {"class_type": "LoadImageMask", "inputs": {"image": pin[1], "channel": "red"}}
        wf["23"] = {"class_type": "MiniMaxH3FunControlNetApply", "inputs": {
            "model": ["8", 0], "model_patch": ["20", 0], "vae": ["3", 0], "strength": 1.0,
            "start_percent": 0.0, "end_percent": 1.0, "mask": ["22", 0], "source_video": ["21", 0]}}
        wf["9"]["inputs"]["model"] = ["23", 0]
        wf["12"]["inputs"]["model"] = ["23", 0]
    return wf


def run(action: str, width: int, height: int, seconds: float, seed: int, style: str = "minimal",
        pin_bg: bool = False) -> Path:
    prompts = MINIMAL if style == "minimal" else ACTIONS
    if action not in prompts:
        sys.exit(f"unknown {style} action {action!r}; known: {', '.join(prompts)}")
    anchor = build_anchor(width, height)
    wait_for_server()
    name = upload_image(anchor)
    pin = tuple(upload_image(p) for p in build_plate_and_mask(width, height)) if pin_bg else None
    length = frames_for(seconds)
    prompt = minimal_prompt(action) if style == "minimal" else PREFIX + "\n\n" + ACTIONS[action]
    tag = f"{action}_{style}_{width}x{height}_{length}f_s{seed}" + ("_pin" if pin_bg else "")
    wf = workflow(prompt, name, width, height, length, seed, f"fish_h3/{tag}/f", pin)
    pid = submit(wf)
    print(f"queued {tag}: {length} frames ({length / 24:.1f}s), prompt_id={pid}", flush=True)

    t0 = time.time()
    hist = wait_history(pid)
    items = [i for node in hist["outputs"].values() for i in node.get("images", [])]
    if not items:
        sys.exit(f"finished but no frames in outputs: {json.dumps(hist['outputs'])[:1000]}")
    dst = OUT / tag
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True)
    for k, item in enumerate(items):
        shutil.copy2(COMFY_OUTPUT / item.get("subfolder", "") / item["filename"], dst / f"{k:04d}.png")
    (OUT / f"{tag}_prompt.txt").write_text(prompt, encoding="utf-8")
    # viewing copy only (lossy); the PNG frames are the master
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-framerate", "24", "-i", str(dst / "%04d.png"),
                    "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", str(OUT / f"{tag}.mp4")], check=True)
    print(f"done in {(time.time() - t0) / 60:.1f} min -> {dst} ({len(items)} PNG frames)", flush=True)
    from fish_qc import report
    report(dst)
    return dst


# ---------------------------------------------------------------------------------------------------------------
# Cloud backend: the same recipe (anchor as first and last frame, minimal prompt) through ComfyUI's built-in Comfy.org
# API node for MiniMax H3, so the GPU work happens on MiniMax's side. Paid per second of video (Comfy.org credits).
# The API key comes from the COMFY_API_KEY environment variable or, failing that, API_KEY_FILE (outside the repo).
# It is only passed to the local ComfyUI in extra_data; never printed or written anywhere.
# The cloud returns a compressed mp4, not lossless frames: QC and keying run on frames decoded from it, so check
# that the dark outline survives (the local runs lost it to h264 yuv420p at ~350 kbps).

API_KEY_FILE = Path.home() / ".comfy_org_api_key"
API_MODELS = {   # model: {resolution: $ per second of video (node price badge), None = not checked}
    "MiniMax H3": {"768P": 0.1287, "2K": None},
    "MiniMax H3 Max": {"480P": None, "768P": 0.1144},
    "MiniMax H3 Max Turbo": {"480P": None, "768P": 0.0572},
}


def api_key() -> str:
    import os
    key = os.environ.get("COMFY_API_KEY", "").strip()
    if not key and API_KEY_FILE.exists():
        key = API_KEY_FILE.read_text(encoding="utf-8").strip()
    return key


def api_workflow(prompt: str, image: str, model: str, resolution: str, seconds: int, seed: int,
                 prefix: str) -> dict:
    # MinimaxHailuo03FirstLastFrameNode: `model` is a DynamicCombo, its sub-inputs go in as "model.<name>".
    # The output aspect ratio follows the input images.
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": image}},
        "2": {"class_type": "MinimaxHailuo03FirstLastFrameNode", "inputs": {
            "model": model, "model.prompt": prompt, "model.resolution": resolution, "model.duration": seconds,
            "first_frame": ["1", 0], "last_frame": ["1", 0], "seed": seed, "watermark": False}},
        "3": {"class_type": "SaveVideo", "inputs": {"video": ["2", 0], "filename_prefix": prefix,
                                                    "format": "auto", "format.codec": "auto"}},
    }


def run_api(action: str, width: int, height: int, seconds: int, seed: int, model: str, resolution: str,
            dry: bool = False) -> Path | None:
    if action not in MINIMAL:
        sys.exit(f"unknown action {action!r}; known: {', '.join(MINIMAL)}")
    key = "" if dry else api_key()
    if not dry and not key:
        sys.exit(f"no API key: set COMFY_API_KEY or put the key in {API_KEY_FILE}")
    anchor = build_anchor(width, height)
    wait_for_server()
    name = upload_image(anchor)
    prompt = minimal_prompt(action)
    tag = f"{action}_api_{model.replace(' ', '')}_{resolution}_{seconds}s_s{seed}"
    wf = api_workflow(prompt, name, model, resolution, seconds, seed, f"fish_h3/{tag}")
    pid = submit(wf, None if dry else {"api_key_comfy_org": key})
    print(f"queued {tag} ({model}, {resolution}, {seconds}s), prompt_id={pid}", flush=True)
    t0 = time.time()
    hist = wait_history(pid, every=5 if dry else 15)
    items = [i for node in hist["outputs"].values() for i in node.get("images", []) + node.get("videos", [])]
    if not items:
        sys.exit(f"finished but no video in outputs: {json.dumps(hist['outputs'])[:1000]}")
    src = COMFY_OUTPUT / items[0].get("subfolder", "") / items[0]["filename"]
    OUT.mkdir(parents=True, exist_ok=True)
    video = OUT / f"{tag}{src.suffix}"
    shutil.copy2(src, video)
    (OUT / f"{tag}_prompt.txt").write_text(prompt, encoding="utf-8")
    dst = OUT / tag
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(video), str(dst / "%04d.png")], check=True)
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=codec_name,pix_fmt,width,height,r_frame_rate,bit_rate", "-of", "csv=p=0",
                            str(video)], capture_output=True, text=True).stdout.strip()
    print(f"done in {(time.time() - t0) / 60:.1f} min -> {video.name} [{probe}] -> {dst} "
          f"({len(list(dst.glob('*.png')))} frames)", flush=True)
    from fish_qc import report
    report(dst)
    return dst


# ---------------------------------------------------------------------------------------------------------------
# MiniMax backend: the same recipe straight against MiniMax's own H3 API (POST /v2/video_generation, model
# MiniMax-H3), with the user's MiniMax open-platform key. No ComfyUI involved. The anchor goes in as both the
# first_frame and the last_frame image (inline base64 PNG), audio off, ratio follows the image.
# Key: MINIMAX_API_KEY or MINIMAX_KEY_FILE; sent only to the MiniMax API host, never printed.
# The international (minimax.io) and China (minimaxi.com) platforms have separate accounts: the host is picked by
# asking both which one accepts the key (the task-list query, free).

MINIMAX_KEY_FILE = Path.home() / ".minimax_api_key"
MINIMAX_HOSTS = ("https://api.minimax.io", "https://api.minimaxi.com")
MINIMAX_PRICES = {   # host: {model: ({resolution: per output second}, per input image)}, from each site's pricing page
    "https://api.minimax.io": {   # USD
        "MiniMax-H3": ({"768P": 0.08, "2K": 0.13}, 0.04),
        "MiniMax-H3-Highspeed": ({"480P": 0.04, "768P": 0.06}, 0.03),
        "MiniMax-H3-Lite": ({"480P": 0.025, "768P": 0.04}, 0.02),
    },
    "https://api.minimaxi.com": {   # CNY
        "MiniMax-H3": ({"768P": 0.50, "2K": 0.80}, 0.20),
        "MiniMax-H3-Highspeed": ({"480P": 0.26, "768P": 0.40}, 0.20),
        "MiniMax-H3-Lite": ({"768P": 0.26}, 0.13),
    },
}
MINIMAX_MODELS = ("MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite")


def minimax_key() -> str:
    import os
    key = os.environ.get("MINIMAX_API_KEY", "").strip()
    if not key and MINIMAX_KEY_FILE.exists():
        key = MINIMAX_KEY_FILE.read_text(encoding="utf-8").strip()
    if not key:
        sys.exit(f"no MiniMax API key: set MINIMAX_API_KEY or put the key in {MINIMAX_KEY_FILE}")
    return key


def minimax_call(host: str, key: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    req = urllib.request.Request(host + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json",
                                          "User-Agent": "fish-h3/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"raw": raw[:1000]}


def minimax_host(key: str) -> str:
    for host in MINIMAX_HOSTS:
        code, _ = minimax_call(host, key, "/v2/query/video_generation?page_num=1&page_size=1")
        print(f"  {host}: {code}", flush=True)
        if code == 200:
            return host
    sys.exit("neither MiniMax platform accepts this key (expired, wrong key, or no video API access)")


def finish_video(video: Path, tag: str, prompt: str, t0: float) -> Path:
    """Decode a downloaded clip to PNG frames next to it and run the green-screen QC."""
    (OUT / f"{tag}_prompt.txt").write_text(prompt, encoding="utf-8")
    dst = OUT / tag
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(video), str(dst / "%04d.png")], check=True)
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=codec_name,pix_fmt,width,height,r_frame_rate,bit_rate", "-of", "csv=p=0",
                            str(video)], capture_output=True, text=True).stdout.strip()
    print(f"done in {(time.time() - t0) / 60:.1f} min -> {video.name} [{probe}] -> {dst} "
          f"({len(list(dst.glob('*.png')))} frames)", flush=True)
    from fish_qc import report
    report(dst)
    return dst


def run_minimax(actions: list[str], width: int, height: int, seconds: int, model: str, resolution: str,
                sheet: Path = SHEET, char: str = "", first: Path | None = None, last: Path | None = None,
                no_last: bool = False) -> None:
    """first / last: frames to start / end on (default: the standing anchor for both). no_last: give no last
    frame at all, for pose transitions that end somewhere new."""
    import base64
    for a in actions:
        if a not in MINIMAL:
            sys.exit(f"unknown action {a!r}; known: {', '.join(MINIMAL)}")
    key = minimax_key()
    host = minimax_host(key)
    per_s, per_img = MINIMAX_PRICES[host][model]
    if resolution not in per_s:
        sys.exit(f"{model} has no {resolution} here; options: {', '.join(per_s)}")
    cur = "$" if host.endswith(".io") else "¥"
    n_img = 1 if no_last else 2
    each = seconds * per_s[resolution] + n_img * per_img
    print(f"cost: {len(actions)} x ({seconds}s x {cur}{per_s[resolution]}/s + {n_img} images x {cur}{per_img}) "
          f"= {cur}{len(actions) * each:.2f}", flush=True)
    anchor = build_anchor(width, height, sheet, char)
    def data_url(path: Path) -> str:
        return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode()
    image = data_url(first or anchor)
    end_image = data_url(last or anchor)
    OUT.mkdir(parents=True, exist_ok=True)
    for action in actions:
        prompt = minimal_prompt(action)
        tag = f"{char + '_' if char else ''}{action}_mm_{model}_{resolution}_{seconds}s"
        content = [{"type": "text", "text": prompt},
                   {"type": "image_url", "image_url": {"url": image}, "role": "first_frame"}]
        if not no_last:
            content.append({"type": "image_url", "image_url": {"url": end_image}, "role": "last_frame"})
        body = {"model": model, "resolution": resolution, "duration": seconds, "generate_audio": False,
                "content": content}
        t0 = time.time()
        code, res = minimax_call(host, key, "/v2/video_generation", body)
        task_id = res.get("task_id") or res.get("id")
        if code != 200 or not task_id:
            sys.exit(f"{tag}: create failed ({code}): {json.dumps(res, ensure_ascii=False)[:1500]}")
        print(f"queued {tag}: task {task_id}", flush=True)
        while True:
            time.sleep(15)
            code, res = minimax_call(host, key, f"/v2/query/video_generation/{task_id}")
            task = res.get("task", res)
            status = task.get("status")
            if code != 200 or status in ("failed", "cancelled"):
                sys.exit(f"{tag}: {status or code}: {json.dumps(res, ensure_ascii=False)[:1500]}")
            if status == "succeeded":
                break
        print(f"  usage {json.dumps(task.get('usage'))}, ratio {task.get('ratio')}", flush=True)
        video = OUT / f"{tag}.mp4"
        with urllib.request.urlopen(urllib.request.Request(task["content"]["url"],
                                                           headers={"User-Agent": "fish-h3/1.0"}), timeout=300) as r:
            video.write_bytes(r.read())
        finish_video(video, tag, prompt, t0)


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("anchor")
    a.add_argument("--size", default="864x480")
    r = sub.add_parser("run")
    r.add_argument("action")
    r.add_argument("--style", choices=["minimal", "dsh"], default="minimal",
                   help="minimal: short prompt in the style of the earlier sprite runs; dsh: the dsh-pet recipe")
    r.add_argument("--size", default="864x480", help="WxH, multiples of 32 (1344x768 is the model default)")
    r.add_argument("--seconds", type=float, default=5.0)
    r.add_argument("--seed", type=int, default=42)
    r.add_argument("--pin-bg", action="store_true", help="hold the background with the inpaint mask (see workflow())")
    c = sub.add_parser("api", help="generate through the Comfy.org API node (paid) instead of the local model")
    c.add_argument("action")
    c.add_argument("--model", choices=list(API_MODELS), default="MiniMax H3")
    c.add_argument("--resolution", default="768P")
    c.add_argument("--size", default="1344x768", help="anchor size; the output aspect ratio follows it")
    c.add_argument("--seconds", type=int, default=5)
    c.add_argument("--seed", type=int, default=42)
    c.add_argument("--dry", action="store_true",
                   help="submit without the API key: checks the graph is accepted, fails at auth, costs nothing")
    m = sub.add_parser("minimax", help="generate straight through MiniMax's own H3 API (paid, your MiniMax key)")
    m.add_argument("actions", nargs="+")
    m.add_argument("--model", choices=MINIMAX_MODELS, default="MiniMax-H3")
    m.add_argument("--resolution", default="768P")
    m.add_argument("--size", default="1344x768", help="anchor size; the output aspect ratio follows it")
    m.add_argument("--seconds", type=int, default=5)
    m.add_argument("--sheet", type=Path, default=SHEET, help="character sheet (front view = leftmost figure)")
    m.add_argument("--char", default="", help="name prefixed to the outputs, e.g. new -> new_idle_mm_...")
    m.add_argument("--first", type=Path, help="first frame (default: the standing anchor), e.g. a frame cut from "
                                                 "the end of the previous transition")
    m.add_argument("--last", type=Path, help="last frame (default: the standing anchor)")
    m.add_argument("--no-last", action="store_true", help="no last frame: for transitions into a new pose")
    sub.add_parser("list")
    args = ap.parse_args()

    if args.cmd == "list":
        print("minimal:", ", ".join(MINIMAL))
        print("dsh:    ", ", ".join(ACTIONS))
        return
    w, h = (int(v) for v in args.size.lower().split("x"))
    if args.cmd == "anchor":
        print(build_anchor(w, h))
    elif args.cmd == "minimax":
        run_minimax(args.actions, w, h, args.seconds, args.model, args.resolution, args.sheet, args.char,
                    args.first, args.last, args.no_last)
    elif args.cmd == "api":
        if args.resolution not in API_MODELS[args.model]:
            sys.exit(f"{args.model} has no {args.resolution}; options: {', '.join(API_MODELS[args.model])}")
        price = API_MODELS[args.model][args.resolution]
        if price:
            print(f"cost: {args.seconds}s x ${price}/s = ${args.seconds * price:.2f}", flush=True)
        run_api(args.action, w, h, args.seconds, args.seed, args.model, args.resolution, dry=args.dry)
    else:
        run(args.action, w, h, args.seconds, args.seed, args.style, pin_bg=args.pin_bg)


if __name__ == "__main__":
    main()
