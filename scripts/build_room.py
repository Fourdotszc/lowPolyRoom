"""
Cozy whale room -- procedural build script for Blender 5.x (detailed version, PBR materials, lighting)

Run:
    blender -b -P scripts/build_room.py            (build + save + export + render previews)
    blender -b -P scripts/build_room.py -- --no-render --no-export

Outputs (project root):
    room.blend, room.glb, renders/iso.png, renders/interior.png, renders/window.png

Units: metres, Z up.  Room interior: x in [0, W] (left -> right), y in [0, D] (front -> back).
"""
import bpy
import math
import os
import random
import sys
from contextlib import contextmanager
from mathutils import Vector, Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import roomlib  # noqa: E402
from roomlib import MB, M4, R, hexc, pbr, leaf_bush, leaf_vine, pot  # noqa: E402

ROOT = roomlib.ROOT
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []

W, D, H, T = 5.2, 6.0, 2.7, 0.15          # room width / depth / height / wall thickness
CUT_H = 0.30                               # height of the low "cutaway" stubs (front + right walls)
WY0, WY1, WZ0, WZ1 = 0.90, 4.20, 0.95, 2.30   # window opening on the left wall


@contextmanager
def at(mb, loc=(0, 0, 0), rot=(0, 0, 0), scale=1.0, M=None):
    old = mb.base
    mb.base = old @ (M if M is not None else M4(loc, rot)) @ Matrix.Scale(scale, 4)
    try:
        yield
    finally:
        mb.base = old


def aim(d):
    """Rotation matrix taking local +Z to direction d."""
    return Vector((0, 0, 1)).rotation_difference(Vector(d).normalized()).to_matrix().to_4x4()


def rot2(v, a):
    c, s = math.cos(a), math.sin(a)
    return (c * v[0] - s * v[1], s * v[0] + c * v[1])


# --------------------------------------------------------------------------------------
# scene reset, collections, materials
# --------------------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def new_col(name):
    c = bpy.data.collections.new(name)
    scene.collection.children.link(c)
    return c


class C:
    room = new_col("Room")
    cut = new_col("Cutaway_Hide")        # upper front/right walls + ceiling (hide for the dollhouse view)
    furn = new_col("Furniture")
    props = new_col("Props")
    lights = new_col("Lights")
    cams = new_col("Cameras")
    out = new_col("Outside")             # everything beyond the window


FAB = dict(nrm="fabric_n.png", sheen=0.35, tile=3.0)
FUZ = dict(nrm="fuzz_n.png", sheen=0.5, tile=2.0)


class M:
    # --- full PBR sets: base colour + normal + AO/roughness/metallic (see scripts/gen_textures.py) ---
    floor = pbr("Floor_Wood", "#92503f", tex="floor_wood.png", nrm="floor_wood_n.png", orm="floor_wood_orm.png", coat=0.4)
    wall = pbr("Wall_Wood", "#7a4250", tex="wall_wood.png", nrm="wall_wood_n.png", orm="wall_wood_orm.png")
    wood = pbr("Furniture_Wood", "#9a5a40", tex="furniture_wood.png", nrm="furniture_wood_n.png",
               orm="furniture_wood_orm.png", nstr=0.6)
    desk = pbr("Desk_Wood", "#a8623f", tex="desk_wood.png", nrm="desk_wood_n.png", orm="desk_wood_orm.png", coat=0.35,
               nstr=0.6)
    uphol = pbr("Upholstery", "#8f7fb5", tex="upholstery.png", nrm="upholstery_n.png", orm="upholstery_orm.png",
                sheen=0.5)
    uphol_d = pbr("Upholstery_Dark", "#7a6aa3", tex="upholstery.png", nrm="upholstery_n.png",
                  orm="upholstery_orm.png", sheen=0.5, tint="#cfc6e2")
    book_atlas = pbr("Books", "#8a6fb5", tex="book_spines.png", nrm="book_spines_n.png", orm="book_spines_orm.png",
                     clamp=True)
    plaid = pbr("Plaid_Purple", "#9a86d8", tex="plaid_purple.png", nrm="plaid_purple_n.png",
                orm="plaid_purple_orm.png", sheen=0.3)
    knit = pbr("Knit_Cream", "#f3dccd", tex="knit_cream.png", nrm="knit_cream_n.png", orm="knit_cream_orm.png",
               sheen=0.3)
    curtain = pbr("Curtain_Whale", "#8b6fd0", tex="curtain_whale.png", nrm="curtain_whale_n.png",
                  orm="curtain_whale_orm.png", sheen=0.3)
    rug_fuzzy = pbr("Rug_Fuzzy", "#b79ad6", tex="rug_fuzzy.png", nrm="rug_fuzzy_n.png", orm="rug_fuzzy_orm.png",
                    sheen=0.5)
    rug_whale = pbr("Rug_Whale", "#7c5fb6", tex="rug_whale.png", nrm="rug_whale_n.png", orm="rug_whale_orm.png",
                    clamp=True, sheen=0.4)
    paint1 = pbr("Painting_Whale_1", "#4a4fb0", tex="painting_whale_1.png", nrm="painting_whale_1_n.png",
                 orm="painting_whale_1_orm.png", clamp=True)
    paint2 = pbr("Painting_Whale_2", "#4a4fb0", tex="painting_whale_2.png", nrm="painting_whale_2_n.png",
                 orm="painting_whale_2_orm.png", clamp=True)
    screen = pbr("Monitor_Screen", "#6a5fd0", tex="monitor_wallpaper.png", emit=0.7, clamp=True, rough=0.12)
    sky = pbr("Sky_Night", "#2a2a7a", tex="sky_night.png", emit=1.5, clamp=True, rough=1.0)
    moon = pbr("Moon", "#e9b4f5", tex="moon_pink.png", emit=2.0, clamp=True, rough=1.0)
    whale_back = pbr("SkyWhale_Back", "#3a4396", rough=0.45, emit=0.2, nrm="fuzz_n.png", tile=0.5)
    whale_under = pbr("SkyWhale_Belly", "#cfc8f2", rough=0.5, emit=0.28)
    whale_pleat = pbr("SkyWhale_Pleat", "#8f88cc", rough=0.6, emit=0.18)
    rain = pbr("Rain", "#cfd8ff", emit=0.5, alpha=0.2, rough=0.2)
    ridge_near = pbr("Ridge_Near", "#1b2460", rough=1.0, emit=0.12)
    ridge_far = pbr("Ridge_Far", "#6a58b8", rough=1.0, emit=0.6)
    fog_card = pbr("Fog_Card", "#b08fe0", tex="fog_card.png", emit=0.9, clamp=True, rough=1.0, tex_alpha=True)
    ground = pbr("Lake", "#0f1642", rough=0.1)
    street = pbr("Far_Light", "#ffb35a", emit=6.0)
    plush_navy = pbr("Plush_Navy", "#2f3a78", rough=0.95, **FUZ)
    plush_orange = pbr("Plush_Orange", "#ffa64d", rough=0.9, **FUZ)
    plush_pink = pbr("Plush_Pink", "#f2a6cf", rough=0.95, **FUZ)
    radio = pbr("Radio_Body", "#d9c9ef", rough=0.4)
    cork = pbr("Cork", "#b98a5e", rough=0.9, nrm="plaster_n.png")
    note_y = pbr("Note_Yellow", "#ffe38a", rough=0.9)
    note_p = pbr("Note_Pink", "#ffb3d1", rough=0.9)
    succulent = pbr("Succulent", "#7fc7a8", rough=0.5)
    shade_glass = pbr("Lamp_Shade_Glass", "#ffc27d", emit=0.75, rough=0.35)
    fairy = pbr("Fairy_Light", "#ffd08a", emit=6.0)
    aq_bg = pbr("Aquarium_Backdrop", "#2f8cff", tex="aquarium_bg.png", emit=1.0, clamp=True, rough=0.5)
    # --- flat-colour PBR (scalar roughness / metallic, shared detail normal maps) ---
    wood_dark = pbr("Wood_Dark", "#5a2f38", nrm="furniture_wood_n.png", rough=0.42, nstr=0.6)
    # boarded ceiling in the same wood as the walls (its own material, so the two can be told apart later)
    ceiling = pbr("Ceiling_Wood", "#7a4250", tex="wall_wood.png", nrm="wall_wood_n.png", orm="wall_wood_orm.png")
    cream = pbr("Cream_Fabric", "#f3e2d3", rough=0.9, **FAB)
    yarn = pbr("Knit_Yarn", "#f5dfd0", rough=0.95, **FUZ)
    fringe = pbr("Fringe_Lavender", "#d2c2f0", rough=0.9, **FAB)
    fringe_p = pbr("Fringe_Purple", "#8f76d6", rough=0.9, **FAB)
    lantern_glow = pbr("Lantern_Glow", "#ffa94d", emit=1.3)
    curtain_tie = pbr("Curtain_Tie", "#6f55b8", rough=0.8, **FAB)
    brass = pbr("Brass", "#c98a3a", rough=0.28, metal=1.0)
    brass_dark = pbr("Brass_Dark", "#8a5a34", rough=0.4, metal=1.0)
    black = pbr("Dark_Plastic", "#2b2438", rough=0.42)
    metal_dark = pbr("Dark_Metal", "#3a3344", rough=0.35, metal=1.0)
    rubber = pbr("Rubber", "#1d1826", rough=0.7)
    armfab = pbr("Armchair_Fabric", "#8f7fb5", rough=0.85, nrm="fabric_n.png", sheen=0.6, tile=3.0)
    armfab_d = pbr("Armchair_Fabric_Dark", "#7a6aa3", rough=0.85, nrm="fabric_n.png", sheen=0.6, tile=3.0)
    leaf_a = pbr("Leaf_Green", "#7fae3a", rough=0.45)
    leaf_b = pbr("Leaf_Lime", "#b7c94a", rough=0.45)
    leaf_c = pbr("Leaf_Dark", "#4e7d33", rough=0.45)
    stem = pbr("Stem_Green", "#5c8a3a", rough=0.6)
    terracotta = pbr("Terracotta", "#b5653f", rough=0.8, nrm="plaster_n.png")
    soil = pbr("Soil", "#3a2a2a", rough=1.0)
    whale = pbr("Plush_Blue", "#8e97dc", rough=0.95, nstr=0.55, **FUZ)
    whale_belly = pbr("Plush_Belly", "#dcdcf8", rough=0.95, nstr=0.55, **FUZ)
    cheek = pbr("Plush_Cheek", "#f2a3b8", rough=0.95, **FUZ)
    eye = pbr("Eye_Dark", "#1a1428", rough=0.08, coat=1.0)
    white = pbr("White_Ceramic", "#f6f1f5", rough=0.25, coat=0.5)
    glass = pbr("Glass", "#0a1228", rough=0.12, alpha=0.10, ior=1.45)
    aq_glass = pbr("Aquarium_Glass", "#6fb8ff", rough=0.03, alpha=0.10, emit=0.1, ior=1.33)
    aq_light = pbr("Aquarium_Light", "#bfe6ff", emit=4.0)
    fish = pbr("Fish_Cyan", "#7fe6f5", rough=0.3, emit=0.6)
    fish_b = pbr("Fish_Lilac", "#b9c4ff", rough=0.3, emit=0.5)
    coral = pbr("Coral_Pink", "#ff5fa5", rough=0.6, emit=0.25)
    coral2 = pbr("Coral_Magenta", "#b944c8", rough=0.6, emit=0.2)
    weed = pbr("Seaweed", "#3fbf8a", rough=0.5, emit=0.15)
    rock = pbr("Rock", "#4a4470", rough=0.85, nrm="plaster_n.png")
    rock2 = pbr("Rock_Light", "#6a628f", rough=0.85, nrm="plaster_n.png")
    gravel = pbr("Gravel", "#2e2a55", rough=0.9, nrm="fuzz_n.png")
    box_beige = pbr("Storage_Box", "#c9a58a", rough=0.8, nrm="fabric_n.png", tile=3.0)
    keys = pbr("Keys_Pink", "#f3a8d0", rough=0.4, emit=0.12)
    keys2 = pbr("Keys_Lilac", "#cdb0f2", rough=0.4, emit=0.12)
    keys3 = pbr("Keys_White", "#f7eef7", rough=0.4, emit=0.12)
    kb_base = pbr("Keyboard_Case", "#5d4585", rough=0.35)
    deskmat = pbr("Desk_Mat", "#3b2f52", rough=0.9, nrm="fabric_n.png", tile=4.0)
    fan = pbr("Fan_Glow", "#ff6fc8", emit=1.6, rough=0.4)
    fan_blade = pbr("Fan_Blade", "#c9a6ff", emit=0.35, rough=0.3, alpha=0.75)
    pc = pbr("PC_Case", "#3a3050", rough=0.35, metal=0.6)
    pc_glass = pbr("PC_Glass", "#8f7fc0", rough=0.03, alpha=0.22)
    lamp_glow = pbr("Lamp_Glow", "#ffd27a", emit=7.0)
    lamp_inner = pbr("Lamp_Inner", "#ffe2a8", emit=1.5, rough=0.5)
    candle = pbr("Candle_Wax", "#ffb45a", emit=2.5, rough=0.6)
    amber = pbr("Amber_Glass", "#ffb07a", rough=0.05, alpha=0.38, emit=0.9)
    globe_whale = pbr("Globe_Whale", "#fff1e0", rough=0.4, emit=0.9)
    globe = pbr("Globe_Glass", "#ffc9a0", rough=0.03, alpha=0.12, emit=0.1, ior=1.45)
    pencil = pbr("Pencil_Blue", "#4a6fd0", rough=0.4)
    cup = pbr("Glaze_Lavender", "#8f9be6", rough=0.2, coat=0.6)
    coffee = pbr("Coffee", "#5a3324", rough=0.1)
    flower_a = pbr("Flower_Purple", "#9a7fe0", rough=0.7)
    flower_b = pbr("Flower_Lilac", "#c3aef2", rough=0.7)
    flower_c = pbr("Flower_Violet", "#7f6fd6", rough=0.7)
    lens = pbr("Lens", "#0d0d18", rough=0.03, coat=1.0)
    led = pbr("LED_Blue", "#6fd0ff", emit=4.0)
    gold = pbr("Gold_Foil", "#e6c27a", rough=0.3, metal=1.0)
    paper = pbr("Paper", "#f1e6d4", rough=0.9)
    leaves = None


M.leaves = [M.leaf_a, M.leaf_a, M.leaf_b, M.leaf_c]


# --------------------------------------------------------------------------------------
# room shell
# --------------------------------------------------------------------------------------
def build_room():
    mb = MB("Floor", wn=False)
    mb.bx(M.floor, (0, W), (0, D), (-0.1, 0), uv=2.7)
    mb.done(C.room)

    wuv = 3.4
    mb = MB("Wall_Left", wn=False)
    mb.bx(M.wall, (-T, 0), (-T, D + T), (0, WZ0), uv=wuv)
    mb.bx(M.wall, (-T, 0), (-T, D + T), (WZ1, H), uv=wuv)
    mb.bx(M.wall, (-T, 0), (-T, WY0), (WZ0, WZ1), uv=wuv)
    mb.bx(M.wall, (-T, 0), (WY1, D + T), (WZ0, WZ1), uv=wuv)
    mb.done(C.room)

    mb = MB("Wall_Back", wn=False)
    mb.bx(M.wall, (0, W), (D, D + T), (0, H), uv=wuv)
    mb.done(C.room)

    # right + front walls: low stub always visible, upper part lives in the cutaway collection
    mb = MB("Wall_Right_Low", wn=False)
    mb.bx(M.wall, (W, W + T), (-T, D + T), (0, CUT_H), uv=wuv)
    mb.done(C.room)
    mb = MB("Wall_Front_Low", wn=False)
    mb.bx(M.wall, (0, W), (-T, 0), (0, CUT_H), uv=wuv)
    mb.done(C.room)
    mb = MB("Wall_Right_Upper")
    mb.bx(M.wall, (W, W + T), (-T, D + T), (CUT_H, H), uv=wuv)
    mb.bx(M.wood_dark, (W - 0.03, W), (0, D), (2.47, 2.53), bevel=0.006)
    mb.done(C.cut)
    mb = MB("Wall_Front_Upper")
    mb.bx(M.wall, (0, W), (-T, 0), (CUT_H, H), uv=wuv)
    mb.bx(M.wood_dark, (0, W), (0, 0.03), (2.47, 2.53), bevel=0.006)
    mb.done(C.cut)
    mb = MB("Ceiling", wn=False)
    mb.bx(M.ceiling, (-T, W + T), (-T, D + T), (H, H + 0.1), uv=wuv)       # boards run from the front wall to the back
    nb, bw, bh = 4, 0.13, 0.13                                              # exposed beams across them, from window wall to bookshelf wall
    for i in range(nb):
        y = D * (i + 0.5) / nb
        mb.bx(M.wood_dark, (0, W), (y - bw / 2, y + bw / 2), (H - bh, H + 0.01), bevel=0.014, seg=3)
    mb.done(C.cut)
    mb = MB("Ceiling_Cornice")
    cs = 0.07
    for xr, yr in (((0, cs), (0, D)), ((0, W), (D - cs, D)), ((W - cs, W), (0, D)), ((0, W), (0, cs))):
        mb.bx(M.wood_dark, xr, yr, (H - cs, H), bevel=0.02, seg=3)
    mb.done(C.cut)

    # trims: skirting boards with a rounded top + picture rail
    mb = MB("Trim")
    bh, bd = 0.11, 0.022
    for xr, yr in (((0, bd), (0, D)), ((0, W), (D - bd, D)), ((W - bd, W), (0, D)), ((0, W), (0, bd))):
        mb.bx(M.wood_dark, xr, yr, (0, bh), bevel=0.008)
    mb.bx(M.wood_dark, (0, 0.03), (0, D), (2.47, 2.53), bevel=0.006)
    mb.bx(M.wood_dark, (0, W), (D - 0.03, D), (2.47, 2.53), bevel=0.006)
    mb.done(C.room)


def build_window():
    mb = MB("Window")
    fw = 0.055
    xr = (-0.11, 0.015)
    bv = 0.006
    mb.bx(M.wood_dark, xr, (WY0, WY1), (WZ0, WZ0 + fw), bevel=bv)
    mb.bx(M.wood_dark, xr, (WY0, WY1), (WZ1 - fw, WZ1), bevel=bv)
    mb.bx(M.wood_dark, xr, (WY0, WY0 + fw), (WZ0, WZ1), bevel=bv)
    mb.bx(M.wood_dark, xr, (WY1 - fw, WY1), (WZ0, WZ1), bevel=bv)
    third = (WY1 - WY0) / 3
    for i in (1, 2):
        y = WY0 + third * i
        mb.bx(M.wood_dark, (-0.10, 0.012), (y - 0.03, y + 0.03), (WZ0, WZ1), bevel=bv)
    zb = WZ0 + (WZ1 - WZ0) * 0.62
    mb.bx(M.wood_dark, (-0.085, 0.004), (WY0, WY1), (zb - 0.022, zb + 0.022), bevel=bv)
    # casing on the inner wall face
    cw = 0.085
    mb.bx(M.wood, (0, 0.022), (WY0 - cw, WY0), (WZ0 - 0.05, WZ1 + cw), bevel=0.007, uv=1.2, uvrot=True)
    mb.bx(M.wood, (0, 0.022), (WY1, WY1 + cw), (WZ0 - 0.05, WZ1 + cw), bevel=0.007, uv=1.2, uvrot=True)
    mb.bx(M.wood, (0, 0.03), (WY0 - cw - 0.03, WY1 + cw + 0.03), (WZ1, WZ1 + cw + 0.02), bevel=0.008, uv=1.2)
    # sill with a rounded nose + apron
    mb.bx(M.wood, (-0.02, 0.21), (WY0 - 0.13, WY1 + 0.13), (WZ0 - 0.05, WZ0), bevel=0.014, seg=3, uv=1.2)
    mb.bx(M.wood, (0, 0.02), (WY0 - 0.09, WY1 + 0.09), (WZ0 - 0.13, WZ0 - 0.05), bevel=0.006, uv=1.2)
    mb.done(C.room)

    mb = MB("Window_Glass", wn=False)
    mb.bx(M.glass, (-0.062, -0.054), (WY0 + 0.02, WY1 - 0.02), (WZ0 + 0.02, WZ1 - 0.02))
    mb.done(C.room).visible_shadow = False


ROD_X, ROD_Z = 0.085, 2.445


def build_curtain(name, y_out, y_in, z_top, z_bot, z_tie):
    mb = MB(name, sharp=80, wn=False)
    keys = [(z_top, 1.0), (z_top - 0.35, 0.97), (z_tie + 0.38, 0.76), (z_tie + 0.12, 0.48),
            (z_tie, 0.36), (z_tie - 0.12, 0.46), (z_tie - 0.50, 0.64), (z_tie - 1.2, 0.76)]
    keys = [k for k in keys if k[0] > z_bot + 0.05]
    keys.append((z_bot, min(0.78, keys[-1][1] + 0.08)))
    rows = []
    for (za, wa), (zb, wb) in zip(keys[:-1], keys[1:]):
        n = max(1, int(round((za - zb) / 0.07)))
        for i in range(n):
            t = i / n
            ts = t * t * (3 - 2 * t)
            rows.append((za + (zb - za) * t, wa + (wb - wa) * ts))
    rows.append(keys[-1])
    pleats, per = 7, 10
    nc = pleats * per + 1
    dy = y_in - y_out
    tile = 2.0
    P, UV = [], []
    for z, w in rows:
        pr, ur = [], []
        tight = 1.0 - min(1.0, abs(z - z_tie) / 0.45)            # 1 at the tie-back
        for c in range(nc):
            t = c / (nc - 1)
            ph = math.tau * c / per
            amp = 0.05 * (0.55 + 0.45 * w)
            x = 0.045 + amp * (0.5 - 0.5 * math.cos(ph)) + 0.012 * math.sin(ph * 0.5 + z * 3.0) * (1 - tight)
            y = y_out + dy * t * w + 0.004 * math.sin(ph * 2 + z * 5)
            zz = z + (0.012 * math.sin(ph) if z == z_bot else 0.0)
            pr.append((x, y, zz))
            ur.append((t * 1.7 * abs(dy) / tile, z / tile))
        P.append(pr)
        UV.append(ur)
    mb.grid(M.curtain, P, UV)
    # rings on the rod, one per pleat
    for k in range(pleats + 1):
        y = y_out + dy * (k * per) / (nc - 1)
        ring = [(ROD_X + 0.03 * math.cos(a), y, ROD_Z + 0.03 * math.sin(a)) for a in
                [i * math.tau / 12 for i in range(12)]]
        mb.tube(M.brass, ring, 0.005, segs=6, closed=True)
    # tie-back band + wall hook
    wt = 0.36 * abs(dy)
    yc = y_out + dy * 0.18
    band = [(0.078 + 0.062 * math.cos(a), yc + (wt / 2 + 0.02) * math.sin(a), z_tie + 0.012 * math.sin(a))
            for a in [i * math.tau / 20 for i in range(20)]]
    mb.tube(M.curtain_tie, band, 0.02, segs=8, closed=True)
    mb.sph(M.brass, 0.022, (0.02, y_out - math.copysign(0.03, dy), z_tie), sub=2)
    mb.done(C.furn)


def build_curtains():
    build_curtain("Curtain_Front", 0.30, 1.15, 2.415, 0.82, 1.30)
    build_curtain("Curtain_Back", 4.80, 3.95, 2.415, 0.12, 1.30)
    mb = MB("Curtain_Rod")
    mb.tube(M.brass_dark, [(ROD_X, 0.15, ROD_Z), (ROD_X, 4.95, ROD_Z)], 0.016, segs=14)
    for y in (0.15, 4.95):
        mb.sph(M.brass, 0.036, (ROD_X, y, ROD_Z), sub=2)
    for y in (0.22, 2.55, 4.88):
        mb.tube(M.brass_dark, [(0.0, y, ROD_Z - 0.03), (0.05, y, ROD_Z - 0.03), (ROD_X, y, ROD_Z - 0.012)], 0.009, segs=8)
        mb.cyl(M.brass_dark, 0.03, 0.008, (0.0, y, ROD_Z - 0.03), segs=14, rot=(0, R(90), 0))
    mb.done(C.furn)


# --------------------------------------------------------------------------------------
# bed
# --------------------------------------------------------------------------------------
def build_plush(mb):
    """Whale plush lying on its belly, facing local -Y, resting on z=0.

    The body is one smooth skin lofted along the spine (blunt round head, tapering to the tail, flattened where it
    rests on the bed); the pale belly is a colour split on that same surface, not a second shape.
    """
    Y0, Y1 = -0.33, 0.33                       # nose ... tail base
    BW, BH = 0.25, 0.165                       # largest half width / half height
    SW, SH = 0.044, 0.034                      # the same at the tail base
    U0 = 0.40                                  # where the body is fattest (0 = nose, 1 = tail base)
    EXP = 2.0 / 2.4                            # cross-section: slightly boxy, like a stuffed pillow

    def section(u):
        """-> (y, half width, half height, centre height) of the cross-section at u."""
        if u < U0:
            s_ = (U0 - u) / U0
            k = max(0.0, 1.0 - s_ ** 2.3) ** 0.5
            w, h = BW * k, BH * k
            zc = 0.80 * h + 0.012 + 0.085 * s_ ** 3          # the chin lifts off the bed toward the nose
        else:
            t = (u - U0) / (1.0 - U0)
            e = (0.5 + 0.5 * math.cos(math.pi * t)) ** 0.85
            w, h = SW + (BW - SW) * e, SH + (BH - SH) * e
            zc = 0.80 * h + 0.012 + 0.075 * t ** 2.2          # the tail curls up
        return Y0 + (Y1 - Y0) * u, w, h, zc

    def skin(u, a):
        """Point on the body: a = angle around the spine, 0 = straight down, 90 deg = +x, 180 deg = up."""
        y, w, h, zc = section(u)
        cx, cz = math.sin(a), -math.cos(a)
        x = w * math.copysign(abs(cx) ** EXP, cx)
        z = h * math.copysign(abs(cz) ** EXP, cz) * (0.80 if cz < 0 else 1.0)     # flattened underneath
        return Vector((x, y, zc + z))

    def spine(p):
        u = min(max((p.y - Y0) / (Y1 - Y0), 0.02), 1.0)
        return Vector((0, min(max(p.y, Y0 + 0.02), Y1), section(u)[3]))

    def normal(u, a):
        n = (skin(u + 0.004, a) - skin(u - 0.004, a)).cross(skin(u, a + 0.02) - skin(u, a - 0.02)).normalized()
        return n if n.dot(skin(u, a) - spine(skin(u, a))) > 0 else -n

    def belly(u):
        """Half angle (from straight down) of the pale belly: high under the face, narrowing to a point at the tail."""
        pts = ((0.0, 93), (0.25, 87), (0.5, 73), (0.75, 46), (0.9, 16), (1.0, 10))
        for (u0, v0), (u1, v1) in zip(pts, pts[1:]):
            if u <= u1:
                k = (u - u0) / (u1 - u0)
                return R(v0 + (v1 - v0) * (k * k * (3 - 2 * k)))
        return R(pts[-1][1])

    NB, NT = 14, 26                            # columns on the belly / on the back
    us = [U0 * (1 - math.cos(0.20 + (math.pi / 2 - 0.20) * i / 10)) for i in range(11)]
    us += [U0 + (1 - U0) * i / 12 for i in range(1, 13)]
    rings = []
    for u in us:
        f = belly(u)
        angs = [-f + 2 * f * j / NB for j in range(NB)] + [f + (2 * math.pi - 2 * f) * j / NT for j in range(NT)]
        rings.append([skin(u, a) for a in angs])
    nose = Vector((0, Y0, section(0.0)[3]))
    tail_y, _, _, tail_z = section(1.0)
    mb.loft(rings, M.whale, spine, tip0=nose, tip1=(0, tail_y, tail_z),
            matfn=lambda i, j: M.whale_belly if j < NB and us[max(i, 0)] < 0.86 else None)

    # ---- face: glossy eyes with a highlight, blush, a small pink mouth at the tip of the nose ----
    for s in (-1, 1):
        u, a = 0.085, s * R(110)
        p, n = skin(u, a), normal(u, a)
        with at(mb, M=Matrix.Translation(p - n * 0.004) @ aim(n)):
            mb.sph(M.eye, 1.0, (0, 0, 0), scale=(0.021, 0.021, 0.013), sub=3)
        mb.sph(M.white, 0.0055, p + n * 0.0075 + Vector((s * -0.004, -0.002, 0.008)), sub=2)
        u, a = 0.135, s * R(91)
        p, n = skin(u, a), normal(u, a)
        with at(mb, M=Matrix.Translation(p - n * 0.003) @ aim(n)):
            mb.sph(M.cheek, 1.0, (0, 0, 0), scale=(0.030, 0.024, 0.008), sub=3)
    mb.sph(M.cheek, 1.0, nose + Vector((0, 0.008, -0.004)), scale=(0.021, 0.011, 0.012), sub=3)

    # ---- three little petals on top of the head ----
    top = skin(0.36, math.pi)
    for (dx, dy, dz, ry, sc) in ((-0.040, 0.0, 0.012, -30, 0.9), (0.0, 0.012, 0.022, 0, 1.0), (0.040, 0.0, 0.012, 30, 0.9)):
        mb.sph(M.whale, 1.0, top + Vector((dx, dy, dz)), scale=(0.030 * sc, 0.024 * sc, 0.036 * sc),
               rot=(0, R(ry), 0), sub=3)

    # ---- tail: the stem curls up into a three-lobed fluke ----
    mb.tube(M.whale, [(0, tail_y - 0.03, tail_z - 0.005), (0, tail_y + 0.035, tail_z + 0.02),
                      (0, tail_y + 0.075, tail_z + 0.065)], 0.036, segs=14)
    fy, fz = tail_y + 0.085, tail_z + 0.075
    for (dx, dy, dz, rz_, rx_) in ((-0.078, 0.035, 0.035, 48, 32), (0.0, 0.072, 0.062, 0, 42), (0.078, 0.035, 0.035, -48, 32)):
        mb.sph(M.whale, 1.0, (dx, fy + dy, fz + dz), scale=(0.067, 0.082, 0.030), rot=(R(rx_), 0, R(rz_)), sub=3)

    # ---- flippers resting on the bed ----
    for s in (-1, 1):
        mb.sph(M.whale, 1.0, (s * 0.248, 0.03, 0.05), scale=(0.088, 0.056, 0.026),
               rot=(0, R(s * 18), R(s * 28)), sub=3)


def build_bed():
    ox, oy = 1.34, 5.15
    lx, ly = 1.06, 0.75
    rng = random.Random(21)
    bv = 0.008

    # ---------------- wooden frame ----------------
    mb = MB("Bed_Frame")
    for (px, py, ph) in ((-lx - 0.04, -ly, 1.06), (-lx - 0.04, ly, 1.06), (lx - 0.03, -ly + 0.03, 0.32), (lx, ly, 0.90)):
        mb.box(M.wood, (0.09, 0.09, ph), (px, py, ph / 2), bevel=0.012, seg=3, uv=0.8, uvrot=True)
        if ph > 0.5:
            mb.box(M.wood_dark, (0.105, 0.105, 0.025), (px, py, ph + 0.008), bevel=0.008, seg=3)
            mb.puff(M.wood_dark, (0.08, 0.08, 0.05), (px, py, ph + 0.04), e=0.85, n=4)
    # headboard: top / bottom rails + recessed panel of vertical boards
    mb.box(M.wood, (0.075, 2 * ly - 0.09, 0.10), (-lx - 0.04, 0, 0.97), bevel=0.014, seg=3, uv=1.0)
    mb.box(M.wood, (0.07, 2 * ly - 0.09, 0.08), (-lx - 0.04, 0, 0.36), bevel=bv, uv=1.0)
    n = 6
    pw = (2 * ly - 0.09) / n
    for i in range(n):
        y = -ly + 0.045 + pw * (i + 0.5)
        mb.box(M.wood, (0.032, pw - 0.004, 0.54), (-lx - 0.04, y, 0.66), bevel=0.006, uv=0.9, uvrot=True)
    # back rail along the wall
    mb.box(M.wood, (2 * lx - 0.05, 0.065, 0.08), (0, ly, 0.80), bevel=0.014, seg=3, uv=1.0)
    n = 11
    pw = (2 * lx - 0.05) / n
    for i in range(n):
        x = -lx + 0.025 + pw * (i + 0.5)
        mb.box(M.wood, (pw - 0.004, 0.03, 0.46), (x, ly, 0.55), bevel=0.006, uv=0.9, uvrot=True)
    # side rails + slat base
    for sy in (-1, 1):
        mb.box(M.wood, (2 * lx - 0.05, 0.045, 0.17), (0, sy * (ly - 0.008), 0.24), bevel=0.012, seg=3, uv=1.0)
    mb.box(M.wood, (0.045, 2 * ly - 0.09, 0.17), (lx - 0.008, 0, 0.24), bevel=0.012, seg=3, uv=1.0, uvrot=True)
    mb.box(M.wood_dark, (2 * lx - 0.08, 2 * ly - 0.08, 0.03), (0, 0, 0.31))
    mb.done(C.furn, loc=(ox, oy, 0))

    # ---------------- mattress with fitted plaid sheet ----------------
    mb = MB("Bed_Mattress", sharp=80, wn=False)
    mb.puff(M.plaid, (2 * lx - 0.05, 2 * ly - 0.06, 0.24), (0.0, -0.005, 0.425), e=0.16, n=10, uv=0.9)
    mb.done(C.furn, loc=(ox, oy, 0))

    # ---------------- two plump pillows side by side ----------------
    for i, (py, tilt, rz_) in enumerate(((-0.36, 26, 5), (0.36, 33, -6))):
        mb = MB("Bed_Pillow_%d" % (i + 1), sharp=80, wn=False)
        mb.cushion(M.plaid, 0.50, 0.66, 0.24, (0, 0, 0), rot=(0, R(tilt), 0), p=2.8, pinch=0.06, uv=0.55, res=24)
        mb.done(C.furn, loc=(ox - 0.79, oy + py, 0.735 + 0.03 * i), rotz=R(rz_))

    # ---------------- duvet: a thick, soft comforter (billowy top + plump edge + skirt over the front and foot sides) ----------------
    zt, r = 0.615, 0.11                       # height of the top, radius of the plump edge where it rolls over the mattress
    xh, X1, Y0, yb = -0.50, lx - 0.05, -ly + 0.06, ly - 0.05
    tx0, tx1 = 0.15, 0.77                    # span of the knit throw: it presses the duvet flat underneath
    tile = 0.9
    plush_xy, plush_dir = (-0.02, 0.12), (math.sin(R(62)), math.cos(R(62)))   # where the whale lies, and its long axis
    # soft wrinkles on the top: (x0, y0, x1, y1, height, half width); negative height = a shallow valley
    creases = ((-0.44, -0.50, 0.02, -0.68, 0.019, 0.035), (-0.42, -0.20, -0.10, -0.52, 0.016, 0.040),
               (-0.30, -0.02, 0.10, -0.30, -0.013, 0.050), (-0.45, 0.42, -0.15, 0.62, 0.014, 0.040),
               (-0.36, -0.36, -0.20, -0.70, -0.011, 0.045),
               (0.82, -0.55, 1.01, -0.05, 0.019, 0.040), (0.80, 0.10, 1.00, 0.50, 0.016, 0.040),
               (0.88, -0.20, 1.01, 0.25, -0.012, 0.050))

    def crown(y):                             # the filling piles up toward the middle of the bed
        return 0.03 * (1 - ((2 * y - Y0 - yb) / (yb - Y0)) ** 2)

    def smooth(a, b, v):
        t = min(1.0, max(0.0, (v - a) / (b - a)))
        return t * t * (3 - 2 * t)

    def free(x):                              # 0 under the knit throw, 1 where the duvet is free to puff up
        return 1.0 - smooth(tx0 - 0.08, tx0 + 0.02, x) * (1.0 - smooth(tx1 - 0.02, tx1 + 0.08, x))

    def crease(x, y, x0, y0, x1, y1, amp, w):
        dx, dy = x1 - x0, y1 - y0
        t = min(1.0, max(0.0, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)))
        d2 = (x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2
        return amp * math.sin(math.pi * t) ** 0.8 * math.exp(-d2 / (w * w))

    def puff(x, y):                           # how far the top rises above / sinks below zt
        b = (0.024 * math.sin(2.3 * x + 0.7) * math.cos(2.7 * y + 0.4) + 0.015 * math.sin(4.9 * x - 3.3 * y + 1.3) +
             0.007 * math.sin(9.7 * x + 6.1 * y + 0.5))                       # big lazy billows of the filling
        b += sum(crease(x, y, *c) for c in creases)
        # the plush sinks in a little and pushes up a soft rim around itself
        px, py = x - plush_xy[0], y - plush_xy[1]
        q = math.hypot((px * plush_dir[0] + py * plush_dir[1]) / 0.30, (py * plush_dir[0] - px * plush_dir[1]) / 0.21)
        g = math.exp(-q * q)
        b = b * (1 - 0.85 * g) - 0.022 * g + 0.012 * math.exp(-((q - 1.35) / 0.35) ** 2)
        # the throw presses a flat band into the duvet, which bulges up on both sides of it
        fr = free(x)
        side = math.exp(-((x - (tx0 - 0.07)) / 0.05) ** 2) + math.exp(-((x - (tx1 + 0.07)) / 0.05) ** 2)
        return b * fr - 0.004 * (1 - fr) + 0.012 * side + crown(y)

    def head(x):                              # folded-back roll at the head edge of the duvet
        t = x - xh
        return 0.06 * math.exp(-((t - 0.09) / 0.07) ** 2) - 0.085 * max(0.0, 1 - t / 0.03)

    mb = MB("Bed_Duvet", sharp=80, wn=False)
    nxg, nyg = 96, 72
    P, UV = [], []
    for j in range(nyg + 1):
        y = Y0 + (yb - Y0) * j / nyg
        pr, ur = [], []
        for i in range(nxg + 1):
            x = xh + (X1 - xh) * i / nxg
            pr.append((x, y, zt + puff(x, y) + head(x)))
            ur.append((x / tile, y / tile))
        P.append(pr)
        UV.append(ur)
    mb.grid(M.plaid, P, UV)

    step = 0.02
    path = []                                 # (qx, qy, nx, ny, corner weight)
    x = xh
    while x < X1 - 1e-6:
        path.append((x, Y0, 0.0, -1.0, 0.0))
        x += step
    for k in range(9):
        a = R(-90 + k * 11.25)
        path.append((X1, Y0, math.cos(a), math.sin(a), math.sin(math.pi * k / 8)))
    y = Y0 + step
    while y < yb + 1e-6:
        path.append((X1, y, 1.0, 0.0, 0.0))
        y += step
    S = [0.0]
    for i in range(1, len(path)):
        S.append(S[-1] + ((r + 0.16) * R(11.25) if path[i][4] > 0 or path[i - 1][4] > 0 else step))
    arc = math.pi / 2 * r
    Ldrop = (zt - r) - 0.17
    hr = 0.016                                # the hem is rolled under: the duvet is thick, not a sheet
    # rows of the skirt, from the top edge down: over the plump edge, down the side, around the rolled hem
    rows = ([("arc", arc * k / 8) for k in range(9)] + [("drop", Ldrop * k / 20) for k in range(1, 21)] +
            [("hem", math.pi * k / 6) for k in range(1, 7)])
    P, UV = [], []
    for kind, v in rows:
        pr, ur = [], []
        for (qx, qy, nx, ny, cwt), s in zip(path, S):
            wt = free(qx)

            def side(dd):                     # distance from the bed's edge and height, `dd` below the plump edge
                f = dd / Ldrop
                fold = (0.042 * (0.65 * math.sin(math.tau * s / 0.38 + 0.9 * math.sin(2.3 * s)) +
                                 0.25 * math.sin(math.tau * s / 0.16 + 1.0)) + 0.014) * f ** 0.7 * wt
                belly = 0.016 * math.sin(math.pi * f) * (0.4 + 0.6 * wt)
                return (r + fold + belly + 0.055 * cwt * f,
                        zt - r - dd * (1 + 0.05 * math.sin(math.tau * s / 0.43) * wt))

            if kind == "arc":
                d = v
                out, z = r * math.sin(d / r), zt - r * (1 - math.cos(d / r))
            elif kind == "drop":
                d = arc + v
                out, z = side(v)
            else:
                d = arc + Ldrop + hr * v
                out, z = side(Ldrop)
                out, z = out - hr * (1 - math.cos(v)), z - hr * math.sin(v)
            z += puff(qx, qy) * (1 - smooth(0.0, 0.26, d)) + head(qx) * max(0.0, 1 - d / 0.16)
            pr.append((qx + nx * out, qy + ny * out, z))
            ur.append(((qx + nx * d) / tile, (qy + ny * d) / tile))
        P.append(pr)
        UV.append(ur)
    mb.grid(M.plaid, P, UV, flip=True)
    mb.done(C.furn, loc=(ox, oy, 0))

    mb = MB("Bed_Fringe", wn=False)
    hem = P[[k for k, (kind, v) in enumerate(rows) if kind == "hem"][2]]      # the lowest line of the rolled hem
    for i, (hx, hy, hz) in enumerate(hem):
        _, _, nx, ny, _ = path[i]
        ang = math.atan2(nx, -ny)
        for off in (-0.005, 0.005):
            ln = rng.uniform(0.06, 0.08)
            mb.box(M.fringe_p, (0.007, 0.004, ln), (hx - ny * off, hy + nx * off, hz - ln / 2 + 0.004),
                   rot=(rng.uniform(-0.12, 0.12), 0, ang))
    mb.done(C.furn, loc=(ox, oy, 0))

    # ---------------- chunky hand-knit throw: fat V stitches following the bed's edge ----------------
    mb = MB("Knit_Throw", sharp=80, wn=False)
    cols, cw = 10, 0.05
    x0 = tx0 + 0.06
    y_start, rk, ztk = yb - 0.03, r + 0.02, zt + 0.02
    L1 = y_start - Y0
    arck = math.pi / 2 * rk
    Ld = (ztk - rk) - 0.15
    total = L1 + arck + Ld

    def kpath(s):
        if s < L1:
            return (y_start - s, ztk + crown(y_start - s), (-1.0, 0.0))
        s2 = s - L1
        if s2 < arck:
            a = s2 / rk
            return (Y0 - rk * math.sin(a), ztk - rk + rk * math.cos(a), (-math.cos(a), -math.sin(a)))
        return (Y0 - rk, ztk - rk - (s2 - arck), (0.0, -1.0))

    n = int(total / 0.03)
    P, UV = [], []
    for i in range(n + 1):
        s = total * i / n
        y, z, _ = kpath(s)
        P.append([(x0 - 0.006, y, z), (x0 + cols * cw + 0.006, y, z)])
        UV.append([(0, s / 0.6), (1.0, s / 0.6)])
    mb.grid(M.knit, P, UV)
    rows = int(total / 0.058)
    for r_ in range(rows):
        s = 0.03 + r_ * 0.058
        y, z, (ty, tz) = kpath(s)
        ez = (0.0, tz, -ty)
        B = Matrix(((1, 0, 0, 0), (0, -ty, ez[1], 0), (0, -tz, ez[2], 0), (0, 0, 0, 1)))
        for c in range(cols):
            x = x0 + (c + 0.5) * cw
            a = R(30) if c % 2 else R(-30)
            Mst = Matrix.Translation((x, y + ez[1] * 0.02, z + ez[2] * 0.02)) @ B @ Matrix.Rotation(a, 4, "Z")
            with at(mb, M=Mst):
                mb.sph(M.yarn, 1.0, (0, 0, 0), scale=(0.029, 0.058, 0.026), sub=2)
    yb_, zb_, _ = kpath(total)
    for i in range(cols):
        x = x0 + (i + 0.5) * cw
        mb.sph(M.yarn, 1.0, (x, yb_ - 0.02, zb_ - 0.045), scale=(0.022, 0.022, 0.06), sub=2)
    mb.done(C.furn, loc=(ox, oy, 0))

    mb = MB("Whale_Plush", sharp=80, wn=False)
    with at(mb, scale=1.08):
        build_plush(mb)
    mb.done(C.props, loc=(ox + plush_xy[0], oy + plush_xy[1], zt - 0.007 + crown(plush_xy[1])), rotz=R(-62))   # nestled into the duvet


def build_paintings():
    # shifted to the right of the wall shelf, hung at slightly different heights
    for i, (x, zc, mat) in enumerate(((1.42, 1.99, M.paint1), (2.22, 1.80, M.paint2))):
        mb = MB("Painting_%d" % (i + 1))
        w, h, bw, dp = 0.74, 0.62, 0.05, 0.035
        mb.box(M.wood_dark, (w, dp, bw), (0, -dp / 2, h / 2 - bw / 2), bevel=0.008)
        mb.box(M.wood_dark, (w, dp, bw), (0, -dp / 2, -h / 2 + bw / 2), bevel=0.008)
        mb.box(M.wood_dark, (bw, dp, h - 2 * bw), (-w / 2 + bw / 2, -dp / 2, 0), bevel=0.008)
        mb.box(M.wood_dark, (bw, dp, h - 2 * bw), (w / 2 - bw / 2, -dp / 2, 0), bevel=0.008)
        mb.box(M.gold, (w - 2 * bw + 0.012, 0.012, h - 2 * bw + 0.012), (0, -0.012, 0))
        y = -0.0185
        cw_, ch_ = w / 2 - bw, h / 2 - bw
        mb.face(mat, [(-cw_, y, -ch_), (cw_, y, -ch_), (cw_, y, ch_), (-cw_, y, ch_)],
                uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
        mb.done(C.props, loc=(x, D, zc))


# --------------------------------------------------------------------------------------
# books
# --------------------------------------------------------------------------------------
def book(mb, idx, d, t, h):
    """Hardcover book (atlas-textured): spine facing -X, thickness along Y, standing on z=0."""
    roomlib.book(mb, M.book_atlas, M.paper, idx, d, t, h)


# --------------------------------------------------------------------------------------
# aquarium + stand
# --------------------------------------------------------------------------------------
def build_fish(mb, pos, rotz, s=1.0, mat=None):
    mat = mat or M.fish
    with at(mb, pos, (0, 0, rotz), scale=s):
        mb.sph(mat, 1.0, (0, 0, 0), scale=(0.075, 0.02, 0.036), sub=2)
        mb.face(mat, [(0.06, 0, 0), (0.12, 0, 0.045), (0.10, 0, 0.0)])
        mb.face(mat, [(0.06, 0, 0), (0.10, 0, 0.0), (0.12, 0, -0.045)])
        mb.face(mat, [(-0.02, 0, 0.03), (0.035, 0, 0.03), (0.02, 0, 0.065)])
        for sy in (-1, 1):
            mb.face(mat, [(-0.01, sy * 0.018, -0.01), (0.03, sy * 0.04, -0.03), (0.02, sy * 0.018, -0.012)])
            mb.sph(M.eye, 0.006, (-0.05, sy * 0.014, 0.008), sub=1)


def build_aquarium():
    ox, oy = 3.125, 5.72
    hw, hd = 0.625, 0.225
    rng = random.Random(7)
    bv = 0.007
    mb = MB("Aquarium_Stand")
    mb.box(M.wood, (2 * hw + 0.02, 2 * hd + 0.02, 0.04), (0, 0, 0.60), bevel=0.01, uv=1.0)
    mb.box(M.wood, (2 * hw - 0.04, 2 * hd - 0.02, 0.035), (0, 0, 0.12), bevel=bv, uv=1.0)
    for sx in (-1, 0, 1):
        mb.box(M.wood, (0.04, 2 * hd - 0.02, 0.58), (sx * (hw - 0.03), 0, 0.29), bevel=bv, uv=0.8, uvrot=True)
    mb.box(M.wood_dark, (2 * hw - 0.06, 0.02, 0.46), (0, hd - 0.02, 0.36))
    mb.done(C.furn, loc=(ox, oy, 0))

    mb = MB("Stand_Storage")
    mb.box(M.box_beige, (0.36, 0.30, 0.22), (-0.30, -0.02, 0.25), bevel=0.012, seg=2)
    mb.box(M.box_beige, (0.385, 0.325, 0.06), (-0.30, -0.02, 0.385), bevel=0.012, seg=2)
    mb.box(M.brass_dark, (0.13, 0.008, 0.065), (-0.30, -0.172, 0.26), bevel=0.003, seg=1)
    mb.box(M.paper, (0.105, 0.004, 0.042), (-0.30, -0.177, 0.26))
    x = 0.08
    for i in range(6):
        t = rng.uniform(0.035, 0.055)
        h = rng.uniform(0.24, 0.32)
        with at(mb, (x + t / 2, -0.03, 0.138), (0, 0, R(90))):
            book(mb, rng.randrange(8), 0.24, t, h)
        x += t + 0.004
    mb.done(C.props, loc=(ox, oy, 0))

    tx0, tx1 = -0.57, 0.38       # tank extents in x
    tc = (tx0 + tx1) / 2
    tw = tx1 - tx0
    td = 0.38
    z0, z1 = 0.62, 1.20
    mb = MB("Aquarium_Tank")
    mb.box(M.black, (tw + 0.024, td + 0.024, 0.05), (tc, 0, z0 + 0.025), bevel=0.008)
    mb.box(M.black, (tw + 0.03, td + 0.03, 0.065), (tc, 0, z1 + 0.03), bevel=0.012, seg=3)
    mb.box(M.metal_dark, (tw * 0.5, td * 0.5, 0.012), (tc, 0, z1 + 0.066), bevel=0.004)
    for sx in (tx0, tx1):
        for sy in (-td / 2, td / 2):
            mb.box(M.black, (0.014, 0.014, z1 - z0), (sx, sy, (z0 + z1) / 2))
    mb.box(M.aq_light, (tw - 0.12, 0.05, 0.008), (tc, 0, z1 - 0.004))
    # backdrop (emissive) + sand bed
    yb = td / 2 - 0.012
    mb.face(M.aq_bg, [(tx0 + 0.01, yb, z0 + 0.05), (tx1 - 0.01, yb, z0 + 0.05), (tx1 - 0.01, yb, z1), (tx0 + 0.01, yb, z1)],
            uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
    gz = z0 + 0.05
    P = []
    for j in range(7):
        row = []
        for i in range(15):
            x = tx0 + 0.012 + (tw - 0.024) * i / 14
            y = -td / 2 + 0.012 + (td - 0.03) * j / 6
            row.append((x, y, gz + 0.03 + 0.018 * math.sin(i * 0.9 + j) * math.cos(j * 1.3 + i * 0.4) + 0.02 * (j / 6)))
        P.append(row)
    mb.grid(M.gravel, P, uv=0.3)
    for _ in range(70):
        x = rng.uniform(tx0 + 0.03, tx1 - 0.03)
        y = rng.uniform(-td / 2 + 0.03, td / 2 - 0.04)
        r = rng.uniform(0.008, 0.016)
        mb.sph(rng.choice((M.rock, M.rock2, M.gravel, M.fringe)), r, (x, y, gz + 0.045), scale=(1, 1, 0.6), sub=1)
    # rocks
    for (x, y, r, mat) in ((-0.44, 0.03, 0.09, M.rock), (-0.34, -0.05, 0.062, M.rock2), (-0.40, 0.09, 0.055, M.rock2),
                           (0.02, 0.07, 0.05, M.rock), (0.30, 0.08, 0.06, M.rock)):
        mb.puff(mat, (r * 2.4, r * 2.0, r * 1.7), (x, y, gz + 0.03 + r * 0.6), rot=(0.3, 0.2, x * 5), e=0.75, n=3)
    # branching corals
    for (x, y, mat, h) in ((0.18, 0.03, M.coral, 0.21), (0.27, -0.05, M.coral2, 0.15), (-0.18, 0.08, M.coral2, 0.13),
                           (-0.27, -0.06, M.coral, 0.10)):
        nb = 7
        for k in range(nb):
            a = k * math.tau / nb + rng.uniform(-0.3, 0.3)
            hh = h * rng.uniform(0.65, 1.0)
            out = rng.uniform(0.25, 0.5) * h
            pts = [(x, y, gz + 0.02), (x + 0.3 * out * math.cos(a), y + 0.3 * out * math.sin(a), gz + 0.02 + hh * 0.5),
                   (x + out * math.cos(a), y + out * math.sin(a), gz + 0.02 + hh)]
            mb.tube(mat, pts, [0.011, 0.008, 0.005], segs=6)
            mb.sph(mat, 0.008, pts[-1], sub=1)
    # seaweed ribbons
    for (x, y, h) in ((-0.50, 0.10, 0.34), (-0.05, 0.11, 0.28), (0.33, 0.10, 0.30), (0.10, 0.12, 0.22), (-0.24, 0.12, 0.25)):
        ph = rng.uniform(0, 6)
        P = []
        for i in range(9):
            t = i / 8
            sw = 0.025 * math.sin(ph + t * 5.0) * t
            wv = 0.016 * (1 - t * 0.8)
            P.append([(x - wv + sw, y, gz + 0.02 + h * t), (x + wv + sw, y + 0.004, gz + 0.02 + h * t)])
        mb.grid(M.weed, P)
    # fish + bubbles
    # the fish are separate objects (Fish_1..4) so that a viewer / game engine can animate them
    for i, (fp, frz, fs, fmat) in enumerate((((-0.25, 0.0, 1.03), 170, 1.0, None), ((0.10, -0.05, 1.06), 175, 1.0, M.fish_b),
                                             ((-0.06, 0.05, 0.90), 10, 0.85, None), ((0.22, 0.02, 0.86), 165, 0.7, M.fish_b))):
        fm = MB("Fish_%d" % (i + 1), sharp=80, wn=False)
        build_fish(fm, (0, 0, 0), 0.0, fs, fmat)
        fm.done(C.props, loc=(ox + fp[0], oy + fp[1], fp[2]), rotz=R(frz))
    for i in range(9):
        mb.sph(M.white, rng.uniform(0.004, 0.008), (0.31 + rng.uniform(-0.015, 0.015), 0.06, gz + 0.1 + i * 0.045), sub=1)
    mb.done(C.props, loc=(ox, oy, 0))

    mb = MB("Aquarium_Glass", wn=False)
    mb.box(M.aq_glass, (tw - 0.004, td - 0.004, z1 - z0 - 0.05), (tc, 0, (z0 + 0.05 + z1) / 2))
    mb.done(C.props, loc=(ox, oy, 0))

    mb = MB("Plant_Aquarium", wn=False)
    pot(mb, M.terracotta, M.soil, (0, 0, 0), r=0.075, h=0.11)
    leaf_bush(mb, M.leaves, M.stem, (0, 0, 0.20), 0.17, 30, rng, size=0.085, root=(0, 0, 0.1))
    leaf_vine(mb, M.leaves, M.stem, [(0.03, -0.05, 0.11), (0.05, -0.11, 0.10), (0.06, -0.15, -0.10), (0.08, -0.17, -0.42)], 18, rng)
    leaf_vine(mb, M.leaves, M.stem, [(0.05, 0.0, 0.11), (0.11, -0.02, 0.09), (0.14, -0.04, -0.12), (0.15, -0.06, -0.30)], 12, rng)
    mb.done(C.props, loc=(ox + 0.52, oy - 0.02, 0.62))


# --------------------------------------------------------------------------------------
# reading corner: side table, floor lamp, armchair, round rug
# --------------------------------------------------------------------------------------
def make_mug(mb, body, accent, coffee=True):
    """Mug with a little whale print, standing on z=0, handle toward +X, print facing -Y."""
    mb.lathe(body, [(0, 0), (0.035, 0), (0.04, 0.006), (0.042, 0.088), (0.037, 0.088), (0.036, 0.012), (0, 0.012)], segs=28)
    if coffee:
        mb.cyl(M.coffee, 0.0365, 0.002, (0, 0, 0.072), segs=24)
    handle = [(0.04 + 0.027 * math.cos(a), 0, 0.046 + 0.027 * math.sin(a)) for a in [R(-80 + i * 20) for i in range(9)]]
    mb.tube(body, handle, 0.0065, segs=8)
    mb.sph(accent, 1.0, (0, -0.0415, 0.048), scale=(0.018, 0.003, 0.012), sub=2)
    mb.sph(accent, 1.0, (0.017, -0.039, 0.054), scale=(0.007, 0.003, 0.007), sub=1)
    mb.cyl(accent, 0.0425, 0.004, (0, 0, 0.012), segs=28)


def build_wall_shelf():
    """Bracketed wall shelf above the bed head with a trailing pothos, books and a candle."""
    loc = (0.62, D, 1.72)
    rng = random.Random(31)
    mb = MB("Wall_Shelf")
    mb.box(M.wood, (0.68, 0.21, 0.035), (0, -0.105, 0), bevel=0.01, seg=3, uv=1.0)
    for sx in (-1, 1):
        x = sx * 0.25
        mb.box(M.wood, (0.035, 0.022, 0.24), (x, -0.011, -0.135), bevel=0.005, uv=0.8, uvrot=True)
        mb.box(M.wood, (0.035, 0.17, 0.022), (x, -0.095, -0.028), bevel=0.005, uv=0.8)
        arc = [(x, -0.022 - 0.15 * math.sin(a), -0.235 + 0.195 * (1 - math.cos(a))) for a in [R(k * 15) for k in range(7)]]
        mb.tube(M.wood_dark, arc, 0.011, segs=8)
    mb.done(C.furn, loc=loc)

    top = loc[2] + 0.0175
    mb = MB("Plant_Shelf", wn=False)
    pot(mb, M.white, M.soil, (0, 0, 0), r=0.085, h=0.12, saucer=False)
    leaf_bush(mb, M.leaves, M.stem, (0, 0, 0.21), 0.19, 34, rng, size=0.095, root=(0, 0, 0.11))
    leaf_vine(mb, M.leaves, M.stem, [(0.02, -0.06, 0.12), (0.03, -0.125, 0.10), (0.04, -0.135, -0.15), (0.03, -0.14, -0.52)], 18, rng)
    leaf_vine(mb, M.leaves, M.stem, [(-0.05, -0.05, 0.12), (-0.09, -0.125, 0.10), (-0.11, -0.135, -0.10), (-0.12, -0.13, -0.36)], 12, rng)
    leaf_vine(mb, M.leaves, M.stem, [(0.07, -0.02, 0.12), (0.15, -0.09, 0.11), (0.19, -0.12, -0.08), (0.20, -0.12, -0.28)], 10, rng)
    mb.done(C.props, loc=(loc[0] + 0.15, D - 0.10, top))

    mb = MB("Shelf_Books")
    zz = 0.0
    for idx, t, rz_ in ((3, 0.04, 0.05), (2, 0.032, -0.12)):
        with at(mb, (0, 0, zz + t / 2), (R(90), 0, rz_)):
            with at(mb, (0, 0, -0.09)):
                book(mb, idx, 0.15, t, 0.18)
        zz += t + 0.001
    mb.lathe(M.amber, [(0, 0), (0.03, 0), (0.033, 0.006), (0.033, 0.06), (0.029, 0.064)], base=(0.005, 0, zz), segs=18)
    mb.cyl(M.candle, 0.027, 0.04, (0.005, 0, zz + 0.003), segs=16)
    mb.lathe(M.lamp_glow, [(0, 0), (0.006, 0.007), (0.005, 0.018), (0, 0.03)], base=(0.005, 0, zz + 0.046), segs=8)
    mb.done(C.props, loc=(loc[0] - 0.17, D - 0.105, top), rotz=R(90))


def build_nightstand():
    """Small round bedside table with a doily, a scalloped glass lamp and a whale mug."""
    ox, oy = NIGHTSTAND
    zt = 0.53
    mb = MB("Nightstand")
    mb.lathe(M.wood, [(0, zt - 0.035), (0.20, zt - 0.035), (0.212, zt - 0.03), (0.216, zt - 0.018), (0.212, zt - 0.005), (0.20, zt), (0, zt)], segs=40)
    mb.lathe(M.wood_dark, [(0, zt - 0.08), (0.15, zt - 0.08), (0.16, zt - 0.035), (0, zt - 0.035)], segs=40)
    mb.lathe(M.wood, [(0, 0.17), (0.13, 0.17), (0.138, 0.18), (0.13, 0.19), (0, 0.19)], segs=40)
    for k in range(3):
        a = k * math.tau / 3 + 0.9
        mb.tube(M.wood, [(0.14 * math.cos(a), 0.14 * math.sin(a), zt - 0.05), (0.165 * math.cos(a), 0.165 * math.sin(a), 0.24),
                         (0.195 * math.cos(a), 0.195 * math.sin(a), 0.0)], [0.021, 0.018, 0.012], segs=10)
    mb.done(C.furn, loc=(ox, oy, 0))

    mb = MB("Nightstand_Doily", wn=False)
    mb.lathe(M.cream, [(0, 0), (0.135, 0), (0.14, 0.0015), (0, 0.003)], segs=40)
    for k in range(20):
        a = k * math.tau / 20
        mb.sph(M.cream, 1.0, (0.142 * math.cos(a), 0.142 * math.sin(a), 0.0012), scale=(0.022, 0.022, 0.0012), sub=1)
    for k in range(10):
        a = k * math.tau / 10 + 0.3
        mb.sph(M.cream, 1.0, (0.09 * math.cos(a), 0.09 * math.sin(a), 0.0032), scale=(0.016, 0.016, 0.0008), sub=1)
    mb.done(C.props, loc=(ox, oy, zt))

    lx_, ly_ = ox - 0.04, oy + 0.035
    mb = MB("Nightstand_Lamp")
    mb.lathe(M.brass, [(0, 0), (0.062, 0), (0.067, 0.006), (0.062, 0.014), (0.03, 0.022), (0.018, 0.05), (0.027, 0.07),
                       (0.018, 0.092), (0.012, 0.14), (0.017, 0.152), (0.012, 0.165), (0, 0.165)], segs=32)
    for k in range(12):
        a = k * math.tau / 12
        mb.sph(M.brass_dark, 0.006, (0.064 * math.cos(a), 0.064 * math.sin(a), 0.008), sub=1)
    mb.cyl(M.brass, 0.02, 0.012, (0, 0, 0.325), segs=16)
    mb.sph(M.brass, 0.011, (0, 0, 0.343), sub=2)
    mb.sph(M.lamp_glow, 0.03, (0, 0, 0.215), sub=2)
    mb.done(C.props, loc=(lx_, ly_, zt + 0.003))
    # scalloped, fluted glass shade
    mb = MB("Nightstand_Lamp_Shade", sharp=80, wn=False)
    nseg, nrow, lobes = 60, 10, 10
    P, UV = [], []
    for r_ in range(nrow + 1):
        t = r_ / nrow
        pr, ur = [], []
        for c in range(nseg + 1):
            ph = math.tau * c / nseg
            rr_ = (0.03 + 0.105 * math.sin(t * math.pi / 2) ** 0.85) * (1 + 0.07 * t * math.cos(lobes * ph))
            zz = 0.325 - 0.165 * t ** 1.25 - (0.014 * (0.5 + 0.5 * math.cos(lobes * ph)) if r_ == nrow else 0.0)
            pr.append((rr_ * math.cos(ph), rr_ * math.sin(ph), zz))
            ur.append((c / nseg, t))
        P.append(pr)
        UV.append(ur)
    mb.grid(M.shade_glass, P, UV, flip=True)
    mb.done(C.props, loc=(lx_, ly_, zt + 0.003))

    mb = MB("Nightstand_Mug")
    make_mug(mb, M.white, M.cup)
    mb.done(C.props, loc=(ox + 0.095, oy - 0.075, zt + 0.003), rotz=R(75))


def build_side_table():
    ox, oy = 4.10, 5.38
    rng = random.Random(3)
    mb = MB("Side_Table")
    mb.lathe(M.wood, [(0, 0.55), (0.28, 0.55), (0.293, 0.556), (0.297, 0.568), (0.293, 0.58), (0.28, 0.586), (0, 0.586)], segs=40)
    mb.lathe(M.wood_dark, [(0, 0.50), (0.215, 0.50), (0.225, 0.55), (0, 0.55)], segs=40)
    mb.lathe(M.wood, [(0, 0.19), (0.185, 0.19), (0.195, 0.20), (0.185, 0.21), (0, 0.21)], segs=40)
    for k in range(3):
        a = k * math.tau / 3 + 0.5
        mb.tube(M.wood_dark, [(0.20 * math.cos(a), 0.20 * math.sin(a), 0.55),
                              (0.235 * math.cos(a), 0.235 * math.sin(a), 0.25),
                              (0.27 * math.cos(a), 0.27 * math.sin(a), 0.0)], [0.022, 0.019, 0.013], segs=10)
    mb.done(C.furn, loc=(ox, oy, 0))

    z = 0.586
    mb = MB("Vase_Hydrangea", sharp=80, wn=False)
    mb.lathe(M.cup, [(0, 0), (0.034, 0), (0.05, 0.02), (0.058, 0.07), (0.05, 0.12), (0.036, 0.155), (0.04, 0.175),
                     (0.033, 0.175), (0.03, 0.155), (0, 0.15)], segs=24)
    heads = ((0.0, 0.0, 0.33, 0.075), (-0.085, 0.03, 0.28, 0.066), (0.075, -0.045, 0.27, 0.066),
             (0.035, 0.08, 0.29, 0.06), (-0.035, -0.08, 0.255, 0.058))
    fl = (M.flower_a, M.flower_b, M.flower_b, M.flower_c)
    for (dx, dy, dz, r) in heads:
        mb.tube(M.stem, [(0, 0, 0.12), (dx * 0.5, dy * 0.5, dz * 0.7), (dx, dy, dz - 0.03)], 0.006, segs=5)
        mb.sph(M.flower_c, r * 0.82, (dx, dy, dz), sub=2)
        nfl = 46
        for i in range(nfl):
            zc = 1 - 1.75 * (i + 0.5) / nfl
            rr = math.sqrt(max(0, 1 - zc * zc))
            a = i * 2.39996
            d = Vector((rr * math.cos(a), rr * math.sin(a), zc))
            with at(mb, M=Matrix.Translation(Vector((dx, dy, dz)) + d * r) @ aim(d)):
                mb.sph(rng.choice(fl), 1.0, (0, 0, 0), scale=(0.02, 0.02, 0.008), sub=1)
    for k in range(6):
        a = k * 1.05 + 0.3
        mb.leaf(M.leaf_c, (0.02 * math.cos(a), 0.02 * math.sin(a), 0.165), (math.cos(a), math.sin(a), 0.35), 0.12)
    mb.done(C.props, loc=(ox - 0.07, oy + 0.10, z))

    mb = MB("Candle", wn=False)
    mb.cyl(M.candle, 0.036, 0.058, (0, 0, 0.004), segs=20)
    mb.cyl(M.black, 0.002, 0.012, (0, 0, 0.06), segs=5)
    mb.lathe(M.lamp_glow, [(0, 0), (0.007, 0.008), (0.006, 0.02), (0, 0.036)], base=(0, 0, 0.068), segs=10)
    mb.done(C.props, loc=(ox - 0.10, oy - 0.13, z))
    mb = MB("Candle_Jar", wn=False)
    mb.lathe(M.amber, [(0, 0), (0.04, 0), (0.044, 0.008), (0.044, 0.082), (0.039, 0.088)], segs=20)
    mb.done(C.props, loc=(ox - 0.10, oy - 0.13, z))

    mb = MB("Mug")
    mb.lathe(M.white, [(0, 0), (0.035, 0), (0.04, 0.006), (0.042, 0.088), (0.037, 0.088), (0.036, 0.012), (0, 0.012)], segs=24)
    mb.cyl(M.coffee, 0.0365, 0.002, (0, 0, 0.072), segs=24)
    handle = [(0.04 + 0.027 * math.cos(a), 0, 0.046 + 0.027 * math.sin(a)) for a in [R(-80 + i * 20) for i in range(9)]]
    mb.tube(M.white, handle, 0.0065, segs=8)
    mb.sph(M.cup, 1.0, (0, -0.0415, 0.048), scale=(0.018, 0.003, 0.012), sub=2)
    mb.sph(M.cup, 1.0, (0.017, -0.039, 0.054), scale=(0.007, 0.003, 0.007), sub=1)
    mb.done(C.props, loc=(ox + 0.12, oy - 0.03, z), rotz=R(-30))


def lamp_shade(mb, top_z, s=1.0):
    """Brass dome shade with a vented cap, hanging from (0, 0, top_z), opening downwards."""
    outer = [(0.036, 0.0), (0.07, -0.008), (0.105, -0.03), (0.135, -0.07), (0.15, -0.12), (0.153, -0.16), (0.158, -0.168)]
    inner = [(0.151, -0.165), (0.146, -0.12), (0.131, -0.07), (0.101, -0.032), (0.066, -0.012), (0.03, -0.006)]
    mb.lathe(M.brass, [(0, 0.0)] + [(r * s, z * s) for r, z in outer], base=(0, 0, top_z), segs=36)
    mb.lathe(M.lamp_inner, [(r * s, z * s) for r, z in inner], base=(0, 0, top_z), segs=36)
    mb.cyl(M.brass, 0.036 * s, 0.045 * s, (0, 0, top_z), segs=20)
    for k in range(3):
        mb.cyl(M.brass_dark, 0.0375 * s, 0.006 * s, (0, 0, top_z + (0.008 + k * 0.012) * s), segs=20)
    mb.lathe(M.brass, [(0.036 * s, 0.045 * s), (0.03 * s, 0.056 * s), (0.012 * s, 0.062 * s), (0, 0.062 * s)],
             base=(0, 0, top_z), segs=20)
    mb.cyl(M.brass_dark, 0.022 * s, 0.05 * s, (0, 0, top_z - 0.05 * s), segs=14)
    mb.sph(M.lamp_glow, 0.042 * s, (0, 0, top_z - 0.095 * s), sub=2)


def build_floor_lamp():
    mb = MB("Floor_Lamp")
    mb.lathe(M.brass_dark, [(0, 0), (0.17, 0), (0.176, 0.008), (0.176, 0.02), (0.16, 0.028), (0.06, 0.04), (0.022, 0.07), (0, 0.07)], segs=40)
    pts = [(0, 0, 0.05), (0, 0, 1.0), (0, 0, 1.78)]
    rr = 0.26
    for k in range(1, 12):
        a = math.pi * k / 12
        pts.append((-rr + rr * math.cos(a), 0, 1.78 + rr * math.sin(a)))
    pts.append((-2 * rr + 0.012, 0, 1.80))
    mb.tube(M.brass, pts, 0.014, segs=12)
    mb.cyl(M.brass_dark, 0.02, 0.03, (0, 0, 0.92), segs=14)
    with at(mb, (-2 * rr, 0, 1.80), (0, R(15), 0)):
        lamp_shade(mb, -0.062, s=1.0)
    mb.done(C.furn, loc=(4.74, 5.70, 0), rotz=R(24))


def place_local(ob, parent_loc, parent_rotz, local, local_rotz=0.0):
    """Place `ob` at a position given in a rotated parent's local space."""
    c, s = math.cos(parent_rotz), math.sin(parent_rotz)
    ob.location = (parent_loc[0] + c * local[0] - s * local[1],
                   parent_loc[1] + s * local[0] + c * local[1],
                   parent_loc[2] + local[2])
    ob.rotation_euler = (0, 0, parent_rotz + local_rotz)


def build_armchair():
    """Mid-century armchair: track arms, tufted back, piped seat cushion, splayed wooden legs."""
    loc, rz = (4.15, 4.45, 0), R(-35)
    mb = MB("Armchair", sharp=80, wn=False)
    U = dict(uv=0.5)
    mb.puff(M.uphol_d, (0.86, 0.80, 0.17), (0, 0, 0.275), e=0.2, n=8, **U)
    for sx in (-1, 1):
        mb.puff(M.uphol, (0.135, 0.82, 0.40), (sx * 0.365, -0.01, 0.43), e=0.2, n=10, **U)
    with at(mb, (0, 0.355, 0.60), (R(-7), 0, 0)):
        mb.puff(M.uphol, (0.86, 0.17, 0.70), (0, 0, 0), e=(0.2, 0.3, 0.2), n=12, **U)
    # seat cushion with piping
    mb.puff(M.uphol, (0.595, 0.67, 0.19), (0, -0.06, 0.44), e=(0.2, 0.2, 0.45), n=12, **U)
    hw, hd, cr = 0.294, 0.331, 0.06
    ring = []
    for (cx_, cy_, a0) in ((hw - cr, hd - cr, 0), (-hw + cr, hd - cr, 90), (-hw + cr, -hd + cr, 180), (hw - cr, -hd + cr, 270)):
        for k in range(6):
            a = R(a0 + k * 18)
            ring.append((cx_ + cr * math.cos(a), -0.06 + cy_ + cr * math.sin(a), 0.44))
    mb.tube(M.uphol_d, ring, 0.006, segs=6, closed=True)
    # tufted back cushion with buttons
    bw_, bh_, bt_, tuft = 0.585, 0.50, 0.17, 0.30
    with at(mb, (0, 0.245, 0.715), (R(83), 0, 0)):
        mb.cushion(M.uphol, bw_, bh_, bt_, (0, 0, 0), nx=3, ny=2, tuft=tuft, p=5.0, back=0.4, uv=0.5, res=36)
        for sx in (-1, 1):
            mb.sph(M.uphol_d, 0.015, (sx * bw_ / 6, 0, bt_ / 2 * (1 - tuft) * 0.97), scale=(1, 1, 0.6), sub=2)
    mb.done(C.furn, loc=loc, rotz=rz)

    mb = MB("Armchair_Legs")
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.tube(M.wood, [(sx * 0.33, sy * 0.30, 0.21), (sx * 0.375, sy * 0.345, 0.012)], [0.03, 0.016], segs=12)
            mb.cyl(M.brass, 0.017, 0.012, (sx * 0.376, sy * 0.346, 0.0), segs=12)
    mb.done(C.furn, loc=loc, rotz=rz)

    mb = MB("Armchair_Book")
    with at(mb, (0, 0, 0.02), (R(90), 0, 0)):
        with at(mb, (0, 0, -0.135)):
            book(mb, 0, 0.20, 0.04, 0.27)
    mb.sph(M.gold, 1.0, (-0.008, 0, 0.0405), scale=(0.042, 0.024, 0.001), sub=2)
    for s_ in (-1, 1):
        mb.sph(M.gold, 1.0, (0.043, s_ * 0.012, 0.0405), scale=(0.016, 0.008, 0.001), rot=(0, 0, s_ * 0.6), sub=1)
    ob = mb.done(C.props)
    place_local(ob, loc, rz, (-0.04, -0.12, 0.535), R(20))

    # knit throw draped over the chair's left arm (+x local): seat side -> over the arm -> down the outside
    mb = MB("Armchair_Throw", sharp=80, wn=False)
    y0, y1 = -0.44, 0.02
    prof = [(0.20, 0.538), (0.255, 0.545), (0.288, 0.56), (0.293, 0.60), (0.300, 0.630), (0.325, 0.645), (0.365, 0.648),
            (0.405, 0.645), (0.432, 0.630), (0.440, 0.60), (0.441, 0.55), (0.441, 0.48), (0.441, 0.41), (0.441, 0.34),
            (0.441, 0.28)]
    ny_ = 16
    P, UV = [], []
    s = 0.0
    for i, (px, pz) in enumerate(prof):
        if i:
            s += math.hypot(px - prof[i - 1][0], pz - prof[i - 1][1])
        pr, ur = [], []
        for j in range(ny_ + 1):
            v = j / ny_
            y = y0 + (y1 - y0) * v
            w = 0.006 * math.sin(v * 17 + i * 0.7) * min(1.0, i / 3)
            slant = -0.10 * s * (1 - v)                 # blanket hangs slightly askew
            pr.append((px + (w if i > 9 else 0.0), y + slant, pz + (w if i <= 9 else 0.0) + 0.012))
            ur.append((v * (y1 - y0) / 0.45, s / 0.45))
        P.append(pr)
        UV.append(ur)
    mb.grid(M.knit, P, UV)
    for row in (P[-1], P[0]):
        for j in range(0, ny_ + 1):
            px, py, pz = row[j]
            for k in range(2):
                yy = py + (k - 0.5) * 0.012
                if row is P[-1]:
                    mb.tube(M.yarn, [(px, yy, pz), (px + 0.004, yy, pz - 0.05), (px + 0.002, yy, pz - 0.11)],
                            [0.005, 0.0045, 0.003], segs=5)
                else:
                    mb.tube(M.yarn, [(px, yy, pz), (px - 0.03, yy + 0.004 * (j % 3 - 1), pz - 0.004),
                                     (px - 0.06, yy + 0.008 * (j % 3 - 1), pz - 0.010)],
                            [0.005, 0.0045, 0.003], segs=5)
    mb.done(C.props, loc=loc, rotz=rz)

    rng = random.Random(9)
    mb = MB("Rug_Round", sharp=60, wn=False)
    mb.lathe(M.rug_fuzzy, [(0, 0), (0.98, 0), (1.005, 0.008), (1.005, 0.022), (0.98, 0.032), (0, 0.032)], segs=80, uv=1.2)
    for k in range(150):
        a = k * math.tau / 150 + rng.uniform(-0.015, 0.015)
        rr_ = rng.uniform(0.985, 1.025)
        mb.sph(M.rug_fuzzy, rng.uniform(0.02, 0.032), (rr_ * math.cos(a), rr_ * math.sin(a), 0.016), scale=(1, 1, 0.6), sub=1, uv=1.2)
    mb.done(C.furn, loc=(4.10, 4.50, 0))


# --------------------------------------------------------------------------------------
# bookshelf (right wall)
# --------------------------------------------------------------------------------------
def build_bookshelf():
    ox, oy = W - 0.175, 3.75
    hx, hy, hh = 0.175, 1.25, 1.12
    rng = random.Random(11)
    bv = 0.007
    shelves = (0.05, 0.40, 0.75)
    mb = MB("Bookshelf")
    for z in shelves:
        mb.box(M.wood, (2 * hx, 2 * hy, 0.04), (0, 0, z), bevel=bv, uv=1.0, uvrot=True)
    mb.box(M.wood, (2 * hx + 0.03, 2 * hy + 0.05, 0.045), (-0.012, 0, hh - 0.02), bevel=0.012, seg=3, uv=1.0, uvrot=True)
    for sy in (-1, 0, 1):
        mb.box(M.wood, (2 * hx, 0.04, hh - 0.04), (0, sy * (hy - 0.02), (hh - 0.04) / 2), bevel=bv, uv=0.8, uvrot=True)
    mb.box(M.wood_dark, (0.02, 2 * hy, hh - 0.04), (hx - 0.01, 0, (hh - 0.04) / 2))
    mb.box(M.wood_dark, (2 * hx - 0.03, 2 * hy - 0.02, 0.03), (0.01, 0, 0.015))
    mb.done(C.furn, loc=(ox, oy, 0))

    mb = MB("Bookshelf_Books", wn=False)
    boxes = []
    for si, zs in enumerate(shelves):
        zb = zs + 0.02
        for bi, (ya, yb) in enumerate(((-hy + 0.05, -0.03), (0.03, hy - 0.05))):
            y = ya
            if si == 0 and bi == 0:                       # fabric storage boxes on the bottom-left shelf
                for k in range(2):
                    boxes.append((y + 0.27, zb))
                    y += 0.56
                continue
            while y < yb - 0.07:
                roll = rng.random()
                if roll < 0.05:                           # gap
                    y += rng.uniform(0.04, 0.09)
                    continue
                if roll < 0.13 and y < yb - 0.30:         # small horizontal stack
                    zz = zb
                    for k in range(rng.randint(2, 4)):
                        t = rng.uniform(0.03, 0.05)
                        with at(mb, (hx - 0.14, y + 0.12, zz + t / 2), (R(90), 0, R(rng.uniform(-6, 6)))):
                            with at(mb, (0, 0, -0.11)):
                                book(mb, rng.randrange(8), 0.19, t, 0.22)
                        zz += t + 0.001
                    y += 0.25
                    continue
                t = rng.uniform(0.028, 0.055)
                h = rng.uniform(0.20, 0.285)
                d = rng.uniform(0.18, 0.225)
                lean = R(rng.uniform(-9, -5)) if roll > 0.94 else 0.0
                with at(mb, (hx - 0.03 - d / 2, y + t / 2 + (0.02 if lean else 0), zb), (lean, 0, 0)):
                    book(mb, rng.randrange(8), d, t, h)
                y += t + 0.003 + (0.03 if lean else 0)
    mb.done(C.props, loc=(ox, oy, 0))

    mb = MB("Bookshelf_Boxes", sharp=70)
    for (y, zb) in boxes:
        mb.puff(M.box_beige, (0.30, 0.50, 0.27), (-0.005, y, zb + 0.135), e=0.12, n=4, uv=0.6)
        mb.box(M.cream, (0.008, 0.16, 0.07), (-0.158, y, zb + 0.15), bevel=0.003, seg=1)
        mb.tube(M.brass_dark, [(-0.162, y - 0.04, zb + 0.20), (-0.175, y - 0.02, zb + 0.195), (-0.175, y + 0.02, zb + 0.195),
                               (-0.162, y + 0.04, zb + 0.20)], 0.004, segs=6)
    mb.done(C.props, loc=(ox, oy, 0))

    mb = MB("Plant_Bookshelf", wn=False)
    pot(mb, M.terracotta, M.soil, (0, 0, 0), r=0.10, h=0.15)
    leaf_bush(mb, M.leaves, M.stem, (0, 0, 0.32), 0.28, 64, rng, size=0.12, root=(0, 0, 0.14))
    leaf_vine(mb, M.leaves, M.stem, [(-0.06, -0.02, 0.15), (-0.15, -0.03, 0.14), (-0.21, -0.04, -0.10), (-0.22, -0.06, -0.40)], 14, rng, size=0.1)
    mb.done(C.props, loc=(ox, oy + 1.02, hh))

    mb = MB("Shelf_Tin")
    mb.box(M.flower_a, (0.12, 0.12, 0.13), (0, 0, 0.065), bevel=0.012, seg=3)
    mb.box(M.flower_b, (0.128, 0.128, 0.03), (0, 0, 0.135), bevel=0.01, seg=3)
    mb.sph(M.gold, 0.012, (0, 0, 0.155), sub=2)
    mb.box(M.cream, (0.07, 0.003, 0.045), (0, -0.0615, 0.07))
    mb.done(C.props, loc=(ox, oy + 0.45, hh), rotz=R(15))

    # cube lantern with a glowing lattice
    mb = MB("Lantern")
    sz = 0.15
    mb.box(M.wood_dark, (sz, sz, 0.018), (0, 0, 0.009), bevel=0.005)
    mb.box(M.wood_dark, (sz, sz, 0.018), (0, 0, 0.191), bevel=0.005)
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box(M.wood_dark, (0.014, 0.014, 0.17), (sx * 0.066, sy * 0.066, 0.10), bevel=0.003, seg=1)
    for k in range(1, 4):                       # lattice bars on the four sides
        o = -0.066 + 0.033 * k
        for (ax, ay) in ((0, -0.068), (0, 0.068)):
            mb.box(M.wood_dark, (0.006, 0.006, 0.165), (o, ay, 0.10))
            mb.box(M.wood_dark, (0.125, 0.006, 0.006), (0, ay, 0.02 + 0.04 * k))
        for (ax, ay) in ((-0.068, 0), (0.068, 0)):
            mb.box(M.wood_dark, (0.006, 0.006, 0.165), (ax, o, 0.10))
            mb.box(M.wood_dark, (0.006, 0.125, 0.006), (ax, 0, 0.02 + 0.04 * k))
    mb.box(M.lantern_glow, (0.118, 0.118, 0.16), (0, 0, 0.10))
    mb.done(C.props, loc=(ox - 0.01, oy - 1.0, hh), rotz=R(8))


# --------------------------------------------------------------------------------------
# desk + everything on it
# --------------------------------------------------------------------------------------
DESK_Z = 0.79
DESK_LX, DESK_FY = 0.62, 0.92      # depth of the (narrow) left wing / front wing
DESK_LEN_Y, DESK_LEN_X = 3.50, 3.10
DESK_DX0, DESK_DY0 = 1.55, 0.92    # long diagonal inner edge: from the front wing ...
DESK_DX1, DESK_DY1 = 0.62, 2.25    # ... up to the left wing
MON_ROT = R(125)                   # the computer set is parallel to the diagonal edge and faces the chair
MAT_C = (0.888, 1.447)             # desk-mat centre, just inside the diagonal edge
LAMP = (0.34, 1.95)                # desk lamp base, joints (lamp-local) and aim direction
LAMP_J1 = (-0.07, 0.07, 0.40)
LAMP_J2 = (0.16, -0.10, 0.54)
LAMP_DIR = (0.60, -0.42, -0.68)
CHAIR = (1.64, 2.12)                # pushed back from the diagonal edge, as if someone just got up
NIGHTSTAND = (0.38, 3.98)
CAM_INTERIOR = (1.55, -0.35, 1.40)   # hero cameras: the desk is dressed for these two views
CAM_WINDOW = (2.45, 0.06, 1.46)
MOON = (-18.2, 17.4, 5.7)
WHALE = (-4.5, 6.54, 2.5)
WEBCAM = (2.82, 0.60)               # webcam on a tall stand on the side wing
WEBCAM_H = 0.45                     # lens height above the desk
WEBCAM_TARGET = (1.34, 5.15)        # the webcam looks at the bed
RUG = (1.85, 2.20, 0)


def build_desk():
    zt = DESK_Z - 0.05
    mid = ((DESK_DX0 + DESK_DX1) / 2, (DESK_DY0 + DESK_DY1) / 2)
    mb = MB("Desk_Top")
    front = [(0, 0), (DESK_LEN_X, 0), (DESK_LEN_X, DESK_FY), (DESK_DX0, DESK_DY0), mid]
    left = [(0, 0), mid, (DESK_DX1, DESK_DY1), (DESK_LX, DESK_LEN_Y), (0, DESK_LEN_Y)]
    mb.prism(M.desk, front, zt, DESK_Z, bevel=0.008, uv=1.8)
    mb.prism(M.desk, left, zt, DESK_Z, bevel=0.008, uv=1.8, uvrot=True)
    mb.done(C.furn)

    # base: core + vertical plank cladding along every visible face
    ins, th = 0.10, 0.02
    dvx, dvy = DESK_DX1 - DESK_DX0, DESK_DY1 - DESK_DY0
    dl = math.hypot(dvx, dvy)
    nxn, nyn = -dvy / dl, dvx / dl                       # normal of the diagonal pointing into the corner
    ax_, ay_ = DESK_DX0 + nxn * ins, DESK_DY0 + nyn * ins
    yi, xi = DESK_FY - ins, DESK_LX - ins
    p_front = (ax_ + (yi - ay_) / dvy * dvx, yi)
    p_left = (xi, ay_ + (xi - ax_) / dvx * dvy)
    xe, ye = DESK_LEN_X - 0.04, DESK_LEN_Y - 0.04
    outline = [(th, th), (xe, th), (xe, yi), p_front, p_left, (xi, ye), (th, ye)]
    mb = MB("Desk_Base")
    cx_ = sum(p[0] for p in outline) / len(outline)
    cy_ = sum(p[1] for p in outline) / len(outline)
    core = [(p[0] + (cx_ - p[0]) * 0.02, p[1] + (cy_ - p[1]) * 0.02) for p in outline]
    mb.prism(M.wood_dark, core, 0, zt)
    pw, pz0, pz1 = 0.15, 0.07, zt - 0.045
    for i in range(len(outline) - 1):                    # last edge (against the wall) stays bare
        (x0, y0), (x1, y1) = outline[i], outline[i + 1]
        ln = math.hypot(x1 - x0, y1 - y0)
        tx, ty = (x1 - x0) / ln, (y1 - y0) / ln
        ox_, oy_ = ty, -tx                               # outward normal (outline runs counter-clockwise)
        ang = math.atan2(ty, tx)
        n = max(1, round(ln / pw))
        w = ln / n
        for k in range(n):
            c = (k + 0.5) * w
            mb.box(M.wood, (w - 0.005, th, pz1 - pz0),
                   (x0 + tx * c + ox_ * th / 2, y0 + ty * c + oy_ * th / 2, (pz0 + pz1) / 2),
                   rot=(0, 0, ang), bevel=0.005, uv=0.9, uvrot=True)
        for (za, zb, ex) in ((0, pz0, 0.007), (pz1, zt, 0.005)):
            mb.box(M.wood_dark, (ln + 2 * th, th + ex, zb - za),
                   (x0 + tx * ln / 2 + ox_ * (th + ex) / 2, y0 + ty * ln / 2 + oy_ * (th + ex) / 2, (za + zb) / 2),
                   rot=(0, 0, ang), bevel=0.005)
    mb.done(C.furn)


def build_keyboard(mb):
    u = 0.0235
    rows = [[1] * 13 + [2], [1.5] + [1] * 12 + [1.5], [1.75] + [1] * 11 + [2.25], [2.25] + [1] * 10 + [2.75],
            [1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1.25, 1.25]]
    wk, dk = 15 * u, 5 * u
    mb.box(M.kb_base, (wk + 0.022, dk + 0.022, 0.022), (0, 0, 0.011), bevel=0.006, seg=3)
    for j, row in enumerate(rows):
        x = -wk / 2
        y = dk / 2 - (j + 0.5) * u
        for i, kw in enumerate(row):
            w = kw * u
            if kw > 5:
                mat = M.keys3
            elif kw > 1 or (j == 0 and i == 0):
                mat = M.keys2
            else:
                mat = M.keys3 if (i * 5 + j * 3) % 11 == 0 else M.keys
            mb.box(mat, (w - 0.0035, u - 0.0035, 0.011), (x + w / 2, y, 0.0275), bevel=0.0018, seg=1,
                   taper=(1 - 0.006 / w, 0.74))
            x += w


def build_desk_props():
    z = DESK_Z
    rng = random.Random(5)
    n = rot2((0, -1), MON_ROT)     # direction the screen faces (toward the user)
    wv = rot2((1, 0), MON_ROT)     # screen width axis
    matc = MAT_C
    mon = (matc[0] - 0.36 * n[0], matc[1] - 0.36 * n[1])

    mb = MB("Monitor")
    mb.box(M.black, (0.27, 0.19, 0.012), (0, 0.03, 0.006), bevel=0.005, seg=3)
    mb.box(M.metal_dark, (0.055, 0.02, 0.19), (0, 0.055, 0.10), rot=(R(-8), 0, 0), bevel=0.006)
    mb.box(M.black, (0.10, 0.03, 0.10), (0, 0.033, 0.30), bevel=0.01)
    mb.box(M.black, (0.72, 0.03, 0.43), (0, 0, 0.365), bevel=0.008, seg=3)
    mb.box(M.black, (0.50, 0.03, 0.26), (0, 0.018, 0.365), bevel=0.012, seg=3)
    y = -0.0155
    mb.face(M.screen, [(-0.348, y, 0.167), (0.348, y, 0.167), (0.348, y, 0.567), (-0.348, y, 0.567)],
            uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
    mb.sph(M.led, 0.003, (0.33, -0.015, 0.158), sub=1)
    mb.done(C.props, loc=(mon[0], mon[1], z), rotz=MON_ROT)

    mb = MB("Desk_Mat")
    mb.box(M.deskmat, (0.80, 0.34, 0.005), (0, 0, 0.0025), bevel=0.002, seg=1)
    mb.done(C.props, loc=(matc[0], matc[1], z), rotz=MON_ROT)

    kb = (matc[0] - 0.13 * wv[0] - 0.02 * n[0], matc[1] - 0.13 * wv[1] - 0.02 * n[1])
    mb = MB("Keyboard")
    for sx in (-1, 1):                 # flip-out feet -> the keyboard is slightly raised at the back
        mb.box(M.kb_base, (0.03, 0.012, 0.014), (sx * 0.15, 0.062, 0.006))
    with at(mb, (0, 0, 0.004), (R(4), 0, 0)):
        build_keyboard(mb)
    mb.done(C.props, loc=(kb[0], kb[1], z + 0.005), rotz=MON_ROT)

    ms = (matc[0] + 0.28 * wv[0] + 0.02 * n[0], matc[1] + 0.28 * wv[1] + 0.02 * n[1])
    mb = MB("Mouse", sharp=80, wn=False)
    mb.sph(M.keys2, 1.0, (0, 0, 0.006), scale=(0.031, 0.052, 0.03))
    mb.cyl(M.kb_base, 0.008, 0.007, (-0.0035, 0.024, 0.029), segs=10, rot=(0, R(90), 0))
    mb.box(M.kb_base, (0.0015, 0.04, 0.004), (0, 0.028, 0.031), rot=(R(-22), 0, 0))
    mb.done(C.props, loc=(ms[0], ms[1], z + 0.005), rotz=MON_ROT)

    # small PC with a glass side panel and two RGB fans (glass faces local -Y)
    pc_loc, pc_rot = (1.20, 0.78, z), facing(1.20, 0.78, CHAIR[0], CHAIR[1])
    mb = MB("PC_Case")
    cw, cd, ch, th = 0.24, 0.34, 0.40, 0.012
    mb.box(M.pc, (cw, cd, th), (0, 0, th / 2 + 0.012), bevel=0.004)
    mb.box(M.pc, (cw, cd, th), (0, 0, ch - th / 2), bevel=0.004)
    mb.box(M.pc, (th, cd, ch - 0.012), (-cw / 2 + th / 2, 0, ch / 2 + 0.006), bevel=0.004)
    mb.box(M.pc, (th, cd, ch - 0.012), (cw / 2 - th / 2, 0, ch / 2 + 0.006), bevel=0.004)
    mb.box(M.black, (cw - 0.02, th, ch - 0.03), (0, cd / 2 - th / 2, ch / 2 + 0.006))
    mb.box(M.black, (cw - 0.03, 0.01, ch - 0.04), (0, -0.07, ch / 2 + 0.006))
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.cyl(M.rubber, 0.016, 0.012, (sx * 0.085, sy * 0.13, 0), segs=12)
    for fz in (0.115, 0.29):
        with at(mb, (0, -0.10, fz), (R(90), 0, 0)):
            ring = [(0.062, 0), (0.068, 0.008), (0.082, 0.008), (0.088, 0), (0.082, -0.008), (0.068, -0.008), (0.062, 0)]
            mb.lathe(M.fan, ring, segs=28)
            mb.cyl(M.pc, 0.024, 0.014, (0, 0, -0.007), segs=16)
            mb.cyl(M.fan, 0.012, 0.016, (0, 0, -0.008), segs=12)
            for k in range(7):
                a = k * math.tau / 7
                r1, r2 = 0.024, 0.06
                mb.face(M.fan_blade, [(r1 * math.cos(a - 0.3), r1 * math.sin(a - 0.3), -0.004),
                                      (r2 * math.cos(a - 0.1), r2 * math.sin(a - 0.1), -0.006),
                                      (r2 * math.cos(a + 0.42), r2 * math.sin(a + 0.42), 0.006),
                                      (r1 * math.cos(a + 0.3), r1 * math.sin(a + 0.3), 0.004)])
    mb.sph(M.led, 0.005, (cw / 2 - 0.03, -cd / 2 + 0.002, ch - 0.03), sub=1)
    mb.done(C.props, loc=pc_loc, rotz=pc_rot)
    mb = MB("PC_Glass", wn=False)
    mb.box(M.pc_glass, (cw - 0.006, 0.006, ch - 0.02), (0, -cd / 2 + 0.003, ch / 2 + 0.006))
    mb.done(C.props, loc=pc_loc, rotz=pc_rot)

    mb = MB("Plant_Desk", wn=False)
    pot(mb, M.terracotta, M.soil, (0, 0, 0), r=0.09, h=0.13)
    leaf_bush(mb, M.leaves, M.stem, (0, 0, 0.27), 0.22, 50, rng, size=0.11, root=(0, 0, 0.12))
    leaf_vine(mb, M.leaves, M.stem, [(0.05, -0.03, 0.13), (0.11, -0.07, 0.12), (0.14, -0.10, 0.02)], 5, rng, size=0.09)
    mb.done(C.props, loc=(0.36, 3.33, z))

    # brass architect lamp: stepped base, two double-rod arms with joints, dome shade aimed at the keyboard
    mb = MB("Desk_Lamp")
    mb.lathe(M.brass, [(0, 0), (0.105, 0), (0.112, 0.008), (0.112, 0.02), (0.097, 0.026), (0.087, 0.04), (0.04, 0.05),
                       (0.03, 0.075), (0, 0.075)], segs=40)
    j0, j1, j2 = Vector((0, 0, 0.075)), Vector(LAMP_J1), Vector(LAMP_J2)
    for a, b in ((j0, j1), (j1, j2)):
        side = (b - a).cross(Vector((0, 0, 1))).normalized()
        for s in (-1, 1):
            mb.tube(M.brass, [a + side * (s * 0.013), b + side * (s * 0.013)], 0.0055, segs=8)
    for j, rj in ((j0, 0.022), (j1, 0.026), (j2, 0.024)):
        a, b = (j0, j1) if j is not j2 else (j1, j2)
        side = (b - a).cross(Vector((0, 0, 1))).normalized()
        with at(mb, M=Matrix.Translation(j) @ aim(side)):
            mb.cyl(M.brass_dark, rj, 0.046, (0, 0, -0.023), segs=18, bevel=0.004)
            mb.cyl(M.brass, 0.008, 0.06, (0, 0, -0.03), segs=10)
    d = Vector(LAMP_DIR).normalized()
    with at(mb, M=Matrix.Translation(j2) @ aim(-d)):
        lamp_shade(mb, -0.062 * 0.85, s=0.85)
    mb.done(C.props, loc=(LAMP[0], LAMP[1], z))

    # snow globe with a little whale inside
    gl = (0.36, 2.98, z)
    mb = MB("Snow_Globe")
    mb.lathe(M.brass, [(0, 0), (0.092, 0), (0.098, 0.008), (0.098, 0.018), (0.088, 0.024), (0.092, 0.034), (0.092, 0.044),
                       (0.08, 0.052), (0.074, 0.066), (0, 0.066)], segs=40)
    for k in range(24):
        a = k * math.tau / 24
        mb.box(M.brass_dark, (0.006, 0.006, 0.02), (0.092 * math.cos(a), 0.092 * math.sin(a), 0.039), rot=(0, 0, a))
    mb.sph(M.white, 1.0, (0, 0, 0.082), scale=(0.085, 0.085, 0.028), sub=2)
    with at(mb, (0, 0, 0.155), (0, R(-10), R(25))):
        mb.sph(M.globe_whale, 1.0, (0, 0, 0), scale=(0.062, 0.034, 0.036))
        mb.sph(M.globe_whale, 1.0, (0.058, 0, 0.014), scale=(0.025, 0.013, 0.013), sub=2)
        for s in (-1, 1):
            mb.sph(M.globe_whale, 1.0, (0.08, s * 0.016, 0.027), scale=(0.022, 0.016, 0.007), rot=(0, 0, s * 0.5), sub=2)
            mb.sph(M.globe_whale, 1.0, (-0.005, s * 0.034, -0.012), scale=(0.02, 0.01, 0.006), sub=1)
            mb.sph(M.eye, 0.0045, (-0.038, s * 0.022, 0.007), sub=1)
            mb.sph(M.cheek, 1.0, (-0.03, s * 0.027, -0.004), scale=(0.007, 0.003, 0.005), sub=1)
    for _ in range(26):
        a, rr_, zz = rng.uniform(0, 6.28), rng.uniform(0.01, 0.085), rng.uniform(0.10, 0.25)
        mb.sph(M.gold if rng.random() < 0.3 else M.white, 0.0035, (rr_ * math.cos(a), rr_ * math.sin(a), zz), sub=1)
    mb.sph(M.lamp_glow, 0.014, (0, 0, 0.10), sub=1)
    mb.done(C.props, loc=gl)
    mb = MB("Snow_Globe_Glass", sharp=80, wn=False)
    mb.sph(M.globe, 0.115, (0, 0, 0.17))
    mb.done(C.props, loc=gl)

    # pen cup with a whale print and gold-tipped pencils
    mb = MB("Pen_Cup")
    mb.lathe(M.cup, [(0, 0), (0.043, 0), (0.048, 0.004), (0.048, 0.125), (0.043, 0.125), (0.042, 0.01), (0, 0.01)], segs=28)
    mb.sph(M.white, 1.0, (0, -0.0475, 0.06), scale=(0.024, 0.003, 0.014), sub=2)
    mb.sph(M.white, 1.0, (0.022, -0.044, 0.069), scale=(0.009, 0.003, 0.009), sub=1)
    for (cx_, cz_) in ((-0.02, 0.025), (0.018, 0.022), (0.0, 0.1)):
        mb.sph(M.flower_b, 1.0, (cx_, -0.047 + abs(cx_) * 0.1, cz_), scale=(0.012, 0.002, 0.006), sub=1)
    for k in range(5):
        a = k * 1.3 + 0.4
        dx, dy = 0.022 * math.cos(a), 0.022 * math.sin(a)
        dvec = Vector((dx * 5.0, dy * 5.0, 1.0)).normalized()
        with at(mb, M=Matrix.Translation((dx, dy, 0.015)) @ aim(dvec)):
            mb.cyl(M.pencil if k % 2 else M.flower_c, 0.0052, 0.17, (0, 0, 0), segs=6)
            mb.cyl(M.gold, 0.0056, 0.014, (0, 0, 0.17), segs=8)
            mb.cyl(M.paper, 0.005, 0.014, (0, 0, 0.184), r2=0.0012, segs=6)
            mb.cyl(M.eye, 0.0013, 0.004, (0, 0, 0.197), r2=0.0, segs=6)
    mb.done(C.props, loc=(0.30, 1.66, z), rotz=toward_chair(0.30, 1.66, 12))

    # two stacked books with a whale emblem on top
    mb = MB("Book_Stack")
    zz = 0.0
    for i, (idx, rz_, t) in enumerate(((5, 0.0, 0.045), (0, 0.12, 0.04))):
        with at(mb, (0, 0, zz + t / 2), (R(90), 0, rz_)):
            with at(mb, (0, 0, -0.105)):
                book(mb, idx, 0.28, t, 0.21)
        zz += t + 0.001
    with at(mb, (0, 0, zz + 0.0004), (0, 0, 0.12)):
        mb.sph(M.gold, 1.0, (-0.008, 0, 0), scale=(0.042, 0.024, 0.001), sub=2)
        for s_ in (-1, 1):
            mb.sph(M.gold, 1.0, (0.043, s_ * 0.012, 0), scale=(0.016, 0.008, 0.001), rot=(0, 0, s_ * 0.6), sub=1)
        for (sx_, sy_) in ((-0.1, 0.07), (0.1, -0.07), (0.1, 0.07), (-0.1, -0.07)):
            mb.sph(M.gold, 1.0, (sx_, sy_, 0), scale=(0.006, 0.006, 0.001), sub=1)
    mb.done(C.props, loc=(2.50, 0.60, z), rotz=R(-17))

    # webcam on a small stand, looking at the bed
    aim_z = math.atan2(WEBCAM_TARGET[0] - WEBCAM[0], -(WEBCAM_TARGET[1] - WEBCAM[1]))
    mb = MB("Webcam")
    hz = WEBCAM_H
    mb.cyl(M.black, 0.07, 0.014, (0, 0, 0), segs=28, bevel=0.004)
    mb.cyl(M.metal_dark, 0.012, 0.22, (0, 0, 0.014), segs=14)
    mb.cyl(M.black, 0.016, 0.03, (0, 0, 0.215), segs=14, bevel=0.004)
    mb.cyl(M.metal_dark, 0.008, hz - 0.27, (0, 0, 0.235), segs=12)
    mb.sph(M.metal_dark, 0.016, (0, 0, hz - 0.04), sub=2)
    mb.box(M.black, (0.13, 0.05, 0.055), (0, 0, hz), bevel=0.016, seg=3)
    with at(mb, (0, -0.025, hz), (R(90), 0, 0)):
        mb.lathe(M.metal_dark, [(0, 0), (0.024, 0), (0.024, 0.012), (0.019, 0.016), (0.017, 0.012), (0.017, 0.004), (0, 0.004)], segs=24)
        mb.sph(M.lens, 1.0, (0, 0, 0.005), scale=(0.016, 0.016, 0.006), sub=2)
    mb.sph(M.led, 0.003, (0.045, -0.0255, hz + 0.015), sub=1)
    mb.done(C.props, loc=(WEBCAM[0], WEBCAM[1], z), rotz=aim_z)
    mb = MB("Webcam_Cable")
    wx, wy = WEBCAM
    mb.tube(M.rubber, [(wx + 0.03, wy - 0.03, z + WEBCAM_H - 0.01), (wx + 0.05, wy - 0.05, z + 0.22), (wx + 0.10, wy - 0.075, z + 0.012),
                       (wx + 0.16, wy - 0.08, z + 0.006), (DESK_LEN_X + 0.004, wy - 0.08, z + 0.004),
                       (DESK_LEN_X + 0.016, wy - 0.08, z - 0.03), (DESK_LEN_X + 0.02, wy - 0.085, 0.30),
                       (DESK_LEN_X + 0.03, wy - 0.10, 0.004)], 0.005, segs=6)
    mb.done(C.props)

    # trailing plant on the front-left corner
    mb = MB("Plant_Corner", wn=False)
    pot(mb, M.terracotta, M.soil, (0, 0, 0), r=0.075, h=0.11)
    leaf_bush(mb, M.leaves, M.stem, (0, 0, 0.2), 0.17, 34, rng, size=0.09, root=(0, 0, 0.1))
    leaf_vine(mb, M.leaves, M.stem, [(0, -0.05, 0.11), (-0.01, -0.10, 0.10), (-0.02, -0.155, -0.10), (-0.02, -0.165, -0.46)], 19, rng)
    leaf_vine(mb, M.leaves, M.stem, [(0.04, -0.05, 0.11), (0.07, -0.10, 0.10), (0.09, -0.155, -0.08), (0.10, -0.16, -0.30)], 12, rng)
    mb.done(C.props, loc=(0.14, 0.135, z))


def facing(x, y, tx, ty):
    """Yaw that turns an object's local -Y (its 'front') toward the point (tx, ty)."""
    return math.atan2(tx - x, -(ty - y))


def toward_chair(x, y, off=0.0):
    """Things on the desk face whoever sits in the chair (optionally a few degrees off, nothing is ever perfectly aligned)."""
    return facing(x, y, CHAIR[0], CHAIR[1]) + R(off)


def build_desk_decor():
    """Fill the desk like a lived-in workspace: organizer, plushies, radio, stationery, mug, headphones..."""
    z = DESK_Z
    rng = random.Random(77)

    # --- desk organizer against the left wall, behind the monitor ---
    oloc = (0.25, 0.51, z)
    mb = MB("Desk_Organizer")
    hl = 0.24
    mb.box(M.wood, (0.22, 2 * hl, 0.015), (0, 0, 0.0075), bevel=0.004, uv=0.8, uvrot=True)
    mb.box(M.wood, (0.22, 2 * hl, 0.012), (0, 0, 0.094), bevel=0.003, uv=0.8, uvrot=True)
    mb.box(M.wood, (0.235, 2 * hl + 0.015, 0.018), (0.004, 0, 0.341), bevel=0.006, seg=3, uv=0.8, uvrot=True)
    for sy in (-1, 1):
        mb.box(M.wood, (0.22, 0.015, 0.33), (0, sy * (hl - 0.0075), 0.17), bevel=0.004, uv=0.8, uvrot=True)
    mb.box(M.wood_dark, (0.012, 2 * hl - 0.02, 0.33), (-0.104, 0, 0.17))
    for sy in (-1, 1):                         # two small drawers
        mb.box(M.wood, (0.012, hl - 0.022, 0.066), (0.106, sy * hl / 2, 0.054), bevel=0.004, uv=0.8)
        mb.sph(M.brass, 0.008, (0.116, sy * hl / 2, 0.054), sub=2)
    y = -hl + 0.02
    k = 0
    while y < hl - 0.05:
        t = rng.uniform(0.022, 0.042)
        with at(mb, (0.0, y + t / 2, 0.1), (0, 0, R(180))):
            book(mb, (k * 3 + 1) % 8, 0.17, t, rng.uniform(0.17, 0.225))
        y += t + 0.003
        k += 1
    mb.done(C.props, loc=oloc)

    top = z + 0.35
    mb = MB("Reed_Diffuser")
    mb.lathe(M.amber, [(0, 0), (0.03, 0), (0.036, 0.008), (0.036, 0.06), (0.026, 0.085), (0.013, 0.095), (0.013, 0.118), (0.016, 0.122), (0.011, 0.126)], segs=24)
    mb.cyl(M.candle, 0.031, 0.045, (0, 0, 0.006), segs=20)
    for k in range(6):
        a = k * 1.05 + 0.2
        mb.tube(M.wood_dark, [(0, 0, 0.02), (0.012 * math.cos(a), 0.012 * math.sin(a), 0.12),
                              (0.06 * math.cos(a), 0.06 * math.sin(a), 0.27 + 0.02 * (k % 3))], 0.002, segs=5)
    mb.done(C.props, loc=(oloc[0], oloc[1] - 0.12, top))

    mb = MB("Sprout_Pot", wn=False)
    mb.box(M.white, (0.085, 0.085, 0.075), (0, 0, 0.0375), bevel=0.008, seg=3, taper=(1.18, 1.18))
    mb.box(M.soil, (0.088, 0.088, 0.004), (0, 0, 0.073))
    mb.sph(M.leaf_c, 1.0, (0, 0, 0.078), scale=(0.035, 0.035, 0.014), sub=2)
    mb.tube(M.stem, [(0, 0, 0.075), (0.004, 0.002, 0.115), (0.0, 0.0, 0.15)], 0.004, segs=6)
    for a in (0.3, 3.3):
        mb.leaf(M.leaf_a, (0, 0, 0.148), (math.cos(a), math.sin(a), 0.55), 0.075, width=0.75, droop=0.35)
    mb.leaf(M.leaf_b, (0, 0, 0.15), (0.2, -0.3, 1.0), 0.035, width=0.7, droop=0.1)
    mb.done(C.props, loc=(oloc[0] + 0.005, oloc[1] + 0.10, top))

    # --- penguin plush sitting in the corner ---
    mb = MB("Plush_Penguin", sharp=80, wn=False)
    mb.sph(M.plush_navy, 1.0, (0, 0, 0.14), scale=(0.115, 0.105, 0.15))
    mb.sph(M.whale_belly, 1.0, (0, -0.055, 0.125), scale=(0.088, 0.062, 0.118))
    mb.sph(M.plush_navy, 0.088, (0, -0.005, 0.305))
    mb.sph(M.whale_belly, 1.0, (0, -0.052, 0.295), scale=(0.062, 0.045, 0.052), sub=2)
    mb.cyl(M.plush_orange, 0.022, 0.045, (0, -0.088, 0.288), r2=0.004, segs=12, rot=(R(90), 0, 0))
    for s in (-1, 1):
        mb.sph(M.eye, 0.011, (s * 0.034, -0.082, 0.318), sub=2)
        mb.sph(M.cheek, 1.0, (s * 0.05, -0.078, 0.292), scale=(0.014, 0.008, 0.01), sub=1)
        mb.sph(M.plush_navy, 1.0, (s * 0.118, 0.0, 0.15), scale=(0.03, 0.05, 0.095), rot=(0, R(-s * 18), 0), sub=2)
        mb.sph(M.plush_orange, 1.0, (s * 0.052, -0.075, 0.014), scale=(0.042, 0.055, 0.016), sub=2)
    mb.done(C.props, loc=(1.20, 0.78, z + 0.40), rotz=toward_chair(1.20, 0.78, 8))

    # --- snug little jellyfish plush ---
    mb = MB("Plush_Jellyfish", sharp=80, wn=False)
    mb.sph(M.plush_pink, 1.0, (0, 0, 0.078), scale=(0.075, 0.075, 0.058))
    mb.sph(M.whale_belly, 1.0, (0, 0, 0.052), scale=(0.066, 0.066, 0.02), sub=2)
    for k in range(7):
        a = k * math.tau / 7
        mb.sph(M.plush_pink, 1.0, (0.045 * math.cos(a), 0.045 * math.sin(a), 0.026), scale=(0.018, 0.018, 0.03), sub=2)
    for s in (-1, 1):
        mb.sph(M.eye, 0.008, (s * 0.026, -0.066, 0.083), sub=2)
        mb.sph(M.cheek, 1.0, (s * 0.043, -0.057, 0.068), scale=(0.011, 0.006, 0.008), sub=1)
    mb.done(C.props, loc=(2.52, 0.61, z + 0.088), rotz=toward_chair(2.52, 0.61, -20))   # dropped on the book stack

    # --- retro radio ---
    mb = MB("Radio")
    mb.box(M.radio, (0.34, 0.11, 0.19), (0, 0, 0.1), bevel=0.02, seg=3)
    mb.box(M.black, (0.31, 0.004, 0.16), (0, -0.0545, 0.1), bevel=0.001, seg=1)
    with at(mb, (-0.082, -0.0575, 0.1), (R(90), 0, 0)):
        mb.cyl(M.metal_dark, 0.062, 0.004, (0, 0, 0), segs=32)
        for rr_ in (0.064, 0.048, 0.032, 0.016):
            mb.lathe(M.radio, [(rr_ - 0.004, 0.003), (rr_ - 0.002, 0.008), (rr_ + 0.002, 0.008), (rr_ + 0.004, 0.003)], segs=32)
        mb.sph(M.metal_dark, 1.0, (0, 0, 0.004), scale=(0.01, 0.01, 0.005), sub=1)
    mb.box(M.lens, (0.13, 0.004, 0.04), (0.085, -0.058, 0.142), bevel=0.001, seg=1)
    mb.box(M.cream, (0.14, 0.004, 0.075), (0.06, 0.0545, 0.07), bevel=0.001, seg=1)
    for k in range(6):
        mb.box(M.metal_dark, (0.09, 0.003, 0.005), (-0.09, 0.0555, 0.06 + k * 0.016))
    mb.box(M.lantern_glow, (0.118, 0.003, 0.006), (0.085, -0.0605, 0.136))
    mb.box(M.coral, (0.003, 0.003, 0.03), (0.105, -0.061, 0.142))
    for kx in (0.045, 0.125):
        mb.cyl(M.brass, 0.017, 0.016, (kx, -0.057, 0.07), segs=18, rot=(R(90), 0, 0), bevel=0.003)
    for k in range(5):
        mb.box(M.cream, (0.024, 0.03, 0.012), (0.0 + k * 0.03, 0.0, 0.2), bevel=0.003, seg=1)
    mb.tube(M.metal_dark, [(-0.15, 0, 0.185), (-0.15, 0, 0.228), (-0.13, 0, 0.243), (0.13, 0, 0.243), (0.15, 0, 0.228), (0.15, 0, 0.185)], 0.007, segs=8)
    mb.tube(M.metal_dark, [(0.14, 0.035, 0.19), (0.05, 0.05, 0.40)], [0.004, 0.0025], segs=6)
    mb.sph(M.metal_dark, 0.006, (0.05, 0.05, 0.40), sub=1)
    for sx in (-1, 1):
        mb.box(M.black, (0.04, 0.09, 0.008), (sx * 0.12, 0, 0.004))
    mb.done(C.props, loc=(0.40, 2.30, z), rotz=toward_chair(0.40, 2.30, -5))

    # --- picture book on a little stand + framed photo ---
    mb = MB("Picture_Book")
    mb.box(M.wood, (0.16, 0.07, 0.012), (0, 0.035, 0.006), bevel=0.003, uv=0.6)
    mb.box(M.wood, (0.16, 0.012, 0.02), (0, -0.002, 0.018), bevel=0.003, uv=0.6)
    with at(mb, (0, 0.012, 0.012), (R(-14), 0, 0)):
        mb.box(M.paper, (0.19, 0.016, 0.262), (0, 0.004, 0.135))
        mb.box(M.flower_c, (0.196, 0.004, 0.27), (0, -0.006, 0.135), bevel=0.001, seg=1)
        mb.box(M.flower_c, (0.196, 0.004, 0.27), (0, 0.014, 0.135), bevel=0.001, seg=1)
        yy = -0.0082
        mb.face(M.paint2, [(-0.094, yy, 0.004), (0.094, yy, 0.004), (0.094, yy, 0.266), (-0.094, yy, 0.266)],
                uvs=[(0.2, 0), (0.8, 0), (0.8, 1), (0.2, 1)])
        yb_ = 0.0162
        mb.face(M.paint1, [(0.094, yb_, 0.004), (-0.094, yb_, 0.004), (-0.094, yb_, 0.266), (0.094, yb_, 0.266)],
                uvs=[(0.2, 0), (0.8, 0), (0.8, 1), (0.2, 1)])
    mb.done(C.props, loc=(0.47, 0.60, z), rotz=toward_chair(0.47, 0.60, 10))

    mb = MB("Photo_Frame")
    with at(mb, (0, 0, 0), (R(-12), 0, 0)):
        mb.box(M.wood_dark, (0.17, 0.014, 0.14), (0, 0, 0.07), bevel=0.004)
        yy = -0.0075
        mb.face(M.paint1, [(-0.07, yy, 0.013), (0.07, yy, 0.013), (0.07, yy, 0.127), (-0.07, yy, 0.127)],
                uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
    mb.box(M.wood_dark, (0.03, 0.008, 0.12), (0, 0.045, 0.058), rot=(R(22), 0, 0))
    mb.done(C.props, loc=(0.115, 2.62, WZ0), rotz=toward_chair(0.115, 2.62, 6))

    # --- mug on a cork coaster ---
    mb = MB("Desk_Mug")
    mb.cyl(M.cork, 0.056, 0.006, (0, 0, 0), segs=28, bevel=0.0015)
    with at(mb, (0, 0, 0.006)):
        make_mug(mb, M.white, M.cup)
    mb.done(C.props, loc=(0.55, 1.84, z), rotz=toward_chair(0.55, 1.84, 30))

    # --- spiral notebook with a pen, sticky notes, loose paper ---
    mb = MB("Notebook")
    mb.box(M.flower_b, (0.30, 0.215, 0.005), (0, 0, 0.0025), bevel=0.002, seg=1)
    for sx in (-1, 1):
        mb.box(M.paper, (0.14, 0.205, 0.008), (sx * 0.075, 0, 0.009), bevel=0.002, seg=1)
        for ln in range(7):
            mb.box(M.flower_b, (0.11, 0.0012, 0.0004), (sx * 0.075, -0.075 + ln * 0.025, 0.0132))
    for k in range(13):
        yy = -0.09 + k * 0.015
        ring = [(0.008 * math.cos(a), yy, 0.012 + 0.008 * math.sin(a)) for a in [i * math.tau / 8 for i in range(8)]]
        mb.tube(M.metal_dark, ring, 0.0012, segs=4, closed=True)
    mb.tube(M.pencil, [(0.02, -0.06, 0.019), (0.13, 0.02, 0.019)], 0.0052, segs=8)
    mb.cyl(M.gold, 0.0056, 0.02, (0.02, -0.06, 0.019), segs=8, rot=(R(90), 0, R(-54)))
    mb.done(C.props, loc=(0.42, 2.66, z), rotz=toward_chair(0.42, 2.66, -12))

    mb = MB("Sticky_Notes")
    for (dx, dy, rz_, mat, hh_) in ((0, 0, 0.1, M.note_y, 0.014), (0.085, 0.02, -0.25, M.note_p, 0.009), (0.03, 0.09, 0.4, M.flower_b, 0.006)):
        mb.box(mat, (0.076, 0.076, hh_), (dx, dy, hh_ / 2), rot=(0, 0, rz_))
    mb.box(M.paper, (0.21, 0.297, 0.0008), (-0.26, 0.02, 0.0004), rot=(0, 0, 0.35))
    mb.box(M.paper, (0.21, 0.297, 0.0008), (-0.23, 0.0, 0.0012), rot=(0, 0, 0.12))
    mb.done(C.props, loc=(1.95, 0.72, z), rotz=R(15))

    # --- twin-bell alarm clock ---
    mb = MB("Alarm_Clock")
    with at(mb, (0, 0, 0.068), (R(90), 0, 0)):
        mb.lathe(M.radio, [(0, -0.026), (0.05, -0.026), (0.056, -0.02), (0.056, 0.02), (0.05, 0.026), (0, 0.026)], segs=32)
        mb.cyl(M.white, 0.047, 0.001, (0, 0, 0.0262), segs=32)
        mb.box(M.eye, (0.004, 0.03, 0.001), (0, 0.013, 0.028))
        mb.box(M.eye, (0.022, 0.003, 0.001), (0.009, 0.0, 0.028), rot=(0, 0, 0.5))
        mb.sph(M.gold, 0.004, (0, 0, 0.028), sub=1)
        for k in range(12):
            a = k * math.tau / 12
            mb.sph(M.eye, 0.002, (0.04 * math.cos(a), 0.04 * math.sin(a), 0.0275), sub=1)
    for sx in (-1, 1):
        mb.sph(M.brass, 1.0, (sx * 0.032, 0, 0.128), scale=(0.024, 0.024, 0.014), rot=(0, R(sx * 22), 0), sub=2)
        mb.tube(M.metal_dark, [(sx * 0.03, 0, 0.02), (sx * 0.045, 0, 0.0)], 0.004, segs=6)
    mb.tube(M.metal_dark, [(-0.03, 0, 0.14), (0, 0, 0.155), (0.03, 0, 0.14)], 0.003, segs=6)
    mb.done(C.props, loc=(NIGHTSTAND[0] - 0.02, NIGHTSTAND[1] - 0.12, 0.533),
            rotz=facing(NIGHTSTAND[0] - 0.02, NIGHTSTAND[1] - 0.12, 1.0, 5.0))

    # --- succulent ---
    mb = MB("Succulent", wn=False)
    mb.lathe(M.white, [(0, 0), (0.034, 0), (0.042, 0.05), (0.038, 0.05), (0.036, 0.042), (0, 0.042)], segs=24)
    mb.cyl(M.soil, 0.036, 0.003, (0, 0, 0.042), segs=20)
    for ring, (nl, sz, up) in enumerate(((9, 0.05, 0.25), (7, 0.04, 0.6), (5, 0.028, 1.2))):
        for k in range(nl):
            a = k * math.tau / nl + ring * 0.4
            mb.leaf(M.succulent, (0, 0, 0.046), (math.cos(a), math.sin(a), up), sz, width=0.6, droop=-0.25, fold=0.3)
    mb.done(C.props, loc=(0.10, 2.96, WZ0))

    # --- headphones lying next to the desk mat ---
    mb = MB("Headphones")
    band = [(0.085 * math.cos(a), 0.085 * math.sin(a) * 1.15, 0.04) for a in [R(k * 15) for k in range(13)]]
    mb.tube(M.flower_b, band, 0.009, segs=10)
    mb.tube(M.whale_belly, band[3:10], 0.012, segs=10)
    for sx in (-1, 1):
        with at(mb, (sx * 0.085, -0.012, 0.04), (0, R(sx * 90), 0)):
            mb.cyl(M.flower_b, 0.04, 0.026, (0, 0, -0.03), segs=28, bevel=0.006)
            mb.lathe(M.black, [(0.018, -0.004), (0.03, 0.006), (0.04, 0.006), (0.042, -0.004)], segs=28)
            mb.cyl(M.fan, 0.012, 0.002, (0, 0, -0.0315), segs=16)
    mb.done(C.props, loc=(1.60, 0.52, z), rotz=R(48))

    # --- phone lying next to the keyboard, lock screen glowing ---
    mb = MB("Phone")
    mb.box(M.black, (0.074, 0.154, 0.008), (0, 0, 0.004), bevel=0.003, seg=2)
    mb.face(M.screen, [(-0.033, -0.072, 0.0082), (0.033, -0.072, 0.0082), (0.033, 0.072, 0.0082), (-0.033, 0.072, 0.0082)],
            uvs=[(0.42, 0.1), (0.72, 0.1), (0.72, 0.9), (0.42, 0.9)])
    mb.done(C.props, loc=(1.21, 1.09, z), rotz=toward_chair(1.21, 1.09, -12))

    # --- slippers kicked off in front of the bed ---
    mb = MB("Slippers", sharp=80, wn=False)
    for (sx_, sy_, rz_) in ((0.0, 0.0, 0.12), (0.14, 0.04, -0.22)):
        with at(mb, (sx_, sy_, 0), (0, 0, rz_)):
            mb.puff(M.plush_pink, (0.10, 0.25, 0.035), (0, 0, 0.018), e=0.6, n=4)
            mb.puff(M.whale_belly, (0.105, 0.13, 0.07), (0, 0.06, 0.045), e=0.7, n=4)
    mb.done(C.props, loc=(1.05, 4.16, 0), rotz=R(-8))

    # --- little things on the window sill ---
    sz_ = WZ0
    mb = MB("Sill_Decor", wn=False)
    mb.lathe(M.terracotta, [(0, 0), (0.03, 0), (0.038, 0.045), (0.034, 0.045), (0.032, 0.038), (0, 0.038)], base=(0.10, 2.82, sz_), segs=20)
    mb.sph(M.succulent, 1.0, (0.10, 2.82, sz_ + 0.085), scale=(0.026, 0.026, 0.05), sub=2)
    mb.sph(M.succulent, 1.0, (0.10, 2.795, sz_ + 0.075), scale=(0.012, 0.012, 0.022), sub=2)
    mb.sph(M.plush_pink, 0.009, (0.10, 2.82, sz_ + 0.136), sub=1)
    with at(mb, (0.10, 3.45, sz_ + 0.03), (0, 0, R(100))):          # ceramic whale figurine
        mb.sph(M.cup, 1.0, (0, 0, 0), scale=(0.05, 0.03, 0.03))
        mb.sph(M.cup, 1.0, (0.048, 0, 0.012), scale=(0.02, 0.011, 0.011), sub=2)
        for s in (-1, 1):
            mb.sph(M.cup, 1.0, (0.066, s * 0.013, 0.022), scale=(0.018, 0.013, 0.006), rot=(0, 0, s * 0.5), sub=2)
            mb.sph(M.eye, 0.004, (-0.03, s * 0.02, 0.006), sub=1)
    mb.lathe(M.amber, [(0, 0), (0.028, 0), (0.031, 0.006), (0.031, 0.055), (0.027, 0.059)], base=(0.10, 3.93, sz_), segs=18)
    mb.cyl(M.candle, 0.025, 0.036, (0.10, 3.93, sz_ + 0.003), segs=16)
    mb.done(C.props)

    # --- warm fairy lights swagged along the top of the window ---
    mb = MB("Fairy_Lights", wn=False)
    xw, z0 = 0.036, WZ1 + 0.035
    swags = 6
    pts = []
    n = 72
    for i in range(n + 1):
        t = i / n
        yy = WY0 - 0.04 + (WY1 - WY0 + 0.08) * t
        pts.append((xw, yy, z0 - 0.085 * abs(math.sin(math.pi * swags * t))))
    mb.tube(M.rubber, pts, 0.0018, segs=4)
    for i in range(1, n, 2):
        px, py, pz = pts[i]
        mb.cyl(M.metal_dark, 0.004, 0.008, (px, py, pz - 0.01), segs=6)
        mb.sph(M.fairy, 1.0, (px, py, pz - 0.022), scale=(0.008, 0.008, 0.012), sub=1)
    mb.done(C.props)


def build_desk_chair():
    def rrect(hw, hh, cr, n=7):
        """Outline of a rounded rectangle (half width, half height, corner radius)."""
        pts = []
        for (cx_, cy_, a0) in ((hw - cr, hh - cr, 0), (-hw + cr, hh - cr, 90), (-hw + cr, -hh + cr, 180), (hw - cr, -hh + cr, 270)):
            for k in range(n):
                a = R(a0 + k * 90 / (n - 1))
                pts.append((cx_ + cr * math.cos(a), cy_ + cr * math.sin(a)))
        return pts

    aim_z = facing(CHAIR[0], CHAIR[1], MAT_C[0], MAT_C[1]) + R(24)   # at the keyboard, swivelled a little as if someone just got up
    mb = MB("Desk_Chair_Frame")
    for k in range(5):
        a = k * math.tau / 5 + 0.3
        ca, sa = math.cos(a), math.sin(a)
        mb.tube(M.black, [(0.03 * ca, 0.03 * sa, 0.115), (0.17 * ca, 0.17 * sa, 0.095), (0.30 * ca, 0.30 * sa, 0.07)],
                [0.026, 0.022, 0.017], segs=10)
        mb.cyl(M.metal_dark, 0.008, 0.03, (0.30 * ca, 0.30 * sa, 0.04), segs=8)
        for s in (-1, 1):
            with at(mb, (0.30 * ca - s * 0.016 * sa, 0.30 * sa + s * 0.016 * ca, 0.028), (0, 0, a)):
                mb.cyl(M.rubber, 0.028, 0.02, (0, -0.01, 0), segs=16, rot=(R(-90), 0, 0), bevel=0.005)
    mb.lathe(M.black, [(0, 0.085), (0.05, 0.085), (0.055, 0.10), (0.04, 0.135), (0.032, 0.14), (0.032, 0.30),
                       (0.022, 0.30), (0.022, 0.44), (0, 0.44)], segs=20)
    mb.box(M.metal_dark, (0.22, 0.26, 0.035), (0, 0.02, 0.447), bevel=0.01)
    mb.tube(M.metal_dark, [(0.11, -0.06, 0.447), (0.19, -0.06, 0.44)], 0.007, segs=8)
    mb.prism(M.black, rrect(0.25, 0.25, 0.125), 0.46, 0.49, bevel=0.008)        # seat shell, rounded like the cushion
    mb.tube(M.black, [(0, 0.10, 0.455), (0, 0.27, 0.46), (0, 0.335, 0.52), (0, 0.345, 0.66), (0, 0.325, 0.80)],
            [0.024, 0.024, 0.022, 0.02, 0.018], segs=10)
    # bent-wood rim around the back cushion
    with at(mb, (0, 0.285, 0.945), (R(-10), 0, 0)):
        mb.tube(M.wood_dark, [(x, 0, z) for x, z in rrect(0.275, 0.375, 0.15)], 0.02, segs=10, closed=True)
        with at(mb, rot=(R(90), 0, 0)):                                         # back board: outline in x / z
            mb.prism(M.black, rrect(0.25, 0.35, 0.125), -0.027, 0.003, bevel=0.008)
    mb.done(C.furn, loc=(CHAIR[0], CHAIR[1], 0), rotz=aim_z)
    # the armrests are objects of their own: when the whale girl sits in the chair, the web viewer draws the one on
    # the camera's side in front of her sprite (web/src/fish/fish.js, SEATS.chair.arms)
    for sx, side in ((-1, "L"), (1, "R")):
        mb = MB(f"Desk_Chair_Arm_{side}")
        x = sx * 0.305
        loop = [(x * 0.92, 0.26, 0.74), (x, 0.16, 0.755), (x, 0.0, 0.75), (x, -0.14, 0.735), (x, -0.235, 0.69),
                (x, -0.265, 0.61), (x * 0.97, -0.235, 0.52), (x * 0.9, -0.17, 0.475)]
        mb.tube(M.wood_dark, loop, 0.02, segs=10)
        mb.puff(M.wood_dark, (0.066, 0.29, 0.036), (x, -0.01, 0.768), rot=(R(3), 0, 0), e=0.6, n=4)
        mb.done(C.furn, loc=(CHAIR[0], CHAIR[1], 0), rotz=aim_z)

    mb = MB("Desk_Chair_Cushions", sharp=80, wn=False)
    # plump cushions with generously rounded corners; only lightly tufted
    mb.cushion(M.plaid, 0.55, 0.55, 0.21, (0, -0.005, 0.50), nx=3, ny=3, tuft=0.13, p=5.0, back=0.25, uv=0.6, res=48,
               corner=0.15)
    mb.cushion(M.plaid, 0.50, 0.70, 0.17, (0, 0.25, 0.945), rot=(R(80), 0, 0), nx=3, ny=4, tuft=0.20, p=6.0,
               back=0.35, uv=0.6, res=48, corner=0.125)
    mb.done(C.furn, loc=(CHAIR[0], CHAIR[1], 0), rotz=aim_z)

    mb = MB("Rug_Whale")
    rw, rd = 1.60, 1.78
    mb.box(M.fringe, (rw, rd, 0.012), (0, 0, 0.006), bevel=0.004, seg=2)
    zz = 0.0125
    mb.face(M.rug_whale, [(-rw / 2 + 0.01, -rd / 2 + 0.01, zz), (rw / 2 - 0.01, -rd / 2 + 0.01, zz),
                          (rw / 2 - 0.01, rd / 2 - 0.01, zz), (-rw / 2 + 0.01, rd / 2 - 0.01, zz)],
            uvs=[(0, 0), (1, 0), (1, 1), (0, 1)])
    mb.done(C.furn, loc=RUG)


# --------------------------------------------------------------------------------------
# lights, cameras, render
# --------------------------------------------------------------------------------------
def point(name, loc, hexcol, power, radius=0.15):
    ld = bpy.data.lights.new(name, "POINT")
    ld.color = hexc(hexcol)
    ld.energy = power
    ld.shadow_soft_size = radius
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    C.lights.objects.link(ob)
    return ob


def sky_whale(mb, L=5.2):
    """Stylised humpback, nose toward local -X, built as a lofted body + fins."""
    secs = [(0.00, 0.05, 0.05, -0.05), (0.04, 0.34, 0.30, -0.03), (0.12, 0.60, 0.52, 0.0), (0.25, 0.78, 0.70, 0.02),
            (0.38, 0.82, 0.74, 0.03), (0.52, 0.72, 0.68, 0.05), (0.66, 0.52, 0.52, 0.10), (0.78, 0.32, 0.36, 0.16),
            (0.88, 0.17, 0.22, 0.22), (0.95, 0.09, 0.13, 0.27), (1.0, 0.05, 0.07, 0.30)]

    def sample(u):
        for a, b in zip(secs[:-1], secs[1:]):
            if u <= b[0]:
                t = (u - a[0]) / (b[0] - a[0])
                t = t * t * (3 - 2 * t) * 0.5 + t * 0.5
                return tuple(a[k] + (b[k] - a[k]) * t for k in (1, 2, 3))
        return secs[-1][1:]

    def pt(u, phi, k=1.0):
        w, h, zc = sample(u)
        c, s = math.cos(phi), math.sin(phi)
        e = 0.9
        return ((u - 0.45) * L, k * w * math.copysign(abs(c) ** e, c), zc + k * h * (1.0 if s > 0 else 0.86) * math.copysign(abs(s) ** e, s))

    ns = 46
    us = [i / ns for i in range(ns + 1)]
    for mat, (p0, p1), nr in ((M.whale_back, (R(-22), R(202)), 30), (M.whale_under, (R(202), R(338)), 18)):
        P = [[pt(u, p0 + (p1 - p0) * c / nr) for c in range(nr + 1)] for u in us]
        mb.grid(mat, P, uv=1.0)
    mb.sph(M.whale_back, 0.06, pt(0.0, 0.0, 0.0), sub=2)
    # ventral pleats
    for k in range(-4, 5):
        phi = R(270 + k * 11.5)
        line = [pt(0.03 + 0.5 * i / 15, phi, 1.004) for i in range(16)]
        mb.tube(M.whale_pleat, line, [0.004] + [0.013] * 14 + [0.004], segs=5, caps=False)
    # mouth line + eyes
    for side in (-1, 1):
        phi = R(-27) if side > 0 else R(207)
        mb.tube(M.whale_pleat, [pt(0.012 + 0.2 * i / 10, phi, 1.004) for i in range(11)], 0.012, segs=5)
        ex, ey, ez = pt(0.105, R(4) if side > 0 else R(176), 1.0)
        mb.sph(M.eye, 0.055, (ex, ey, ez), sub=2)
        mb.sph(M.white, 0.014, (ex - 0.02, ey + side * 0.04, ez + 0.022), sub=1)
        # long flippers
        with at(mb, M=Matrix.Translation((-0.80, side * 0.66, -0.34)) @ aim((0.55, side * 0.72, -0.42))):
            mb.puff(M.whale_back, (0.44, 0.10, 1.55), (0, 0, 0.72), e=0.75, n=5)
        # tail flukes
        with at(mb, M=Matrix.Translation((0.55 * L - 0.04, 0, 0.30)) @ aim((0.42, side * 0.9, 0.06))):
            mb.puff(M.whale_back, (0.56, 0.09, 1.15), (0, 0, 0.52), e=0.7, n=5)
    mb.puff(M.whale_back, (0.55, 0.10, 0.24), ((0.67 - 0.45) * L, 0, 0.62), rot=(0, R(-12), 0), e=0.8, n=4)
    for (u, ph_) in ((0.03, 70), (0.05, 110), (0.08, 80), (0.10, 120), (0.13, 60), (0.15, 100)):
        mb.sph(M.whale_back, 0.045, pt(u, R(ph_), 1.0), sub=2)


def build_outside():
    """
    A calm scene beyond the window, built in clear depth layers so it reads at a glance:
    moon -> far hazy ridge -> near dark ridge -> lake, with one whale drifting in front of the moon.
    Atmospheric depth comes from fog cards between the layers plus a scattering volume.
    """
    rng = random.Random(101)
    cx_, cy_ = 0.0, 2.55                              # centre of the window on the wall plane
    a0, a1 = R(72), R(224)

    def arc(rad, a):
        return cx_ + rad * math.cos(a), cy_ + rad * math.sin(a)

    # --- sky panorama (emissive) ---
    mb = MB("Sky", wn=False)
    Rs, n = 40.0, 30
    P, UV = [], []
    for (zz, v) in ((-3.0, 0.03), (14.0, 0.55), (28.0, 1.0)):
        P.append([(*arc(Rs, a0 + (a1 - a0) * c / n), zz) for c in range(n + 1)])
        UV.append([(1.0 - c / n, v) for c in range(n + 1)])
    mb.grid(M.sky, P, UV, flip=True)
    mb.done(C.out)

    # --- still lake that mirrors the moon ---
    mb = MB("Outside_Lake", wn=False)
    mb.face(M.ground, [(*arc(42, R(60 + k * 6)), -0.15) for k in range(31)], uv=4.0)
    mb.done(C.out)

    # --- two ridge silhouettes, the far one already faded by the haze ---
    for name, mat, rad, base, amp, seed in (("Ridge_Far", M.ridge_far, 29.0, 3.3, 1.2, 3.1), ("Ridge_Near", M.ridge_near, 16.0, 1.7, 0.55, 0.7)):
        mb = MB(name, sharp=80, wn=False)
        nseg = 96
        top, bot = [], []
        for c in range(nseg + 1):
            a = a0 + (a1 - a0) * c / nseg
            h = base + amp * (0.6 * math.sin(a * 7.0 + seed) + 0.4 * math.sin(a * 17.0 + seed * 2.3))
            top.append((*arc(rad + 0.8, a), h))
            bot.append((*arc(rad, a), -0.3))
        mb.grid(mat, [bot, top], flip=True)
        mb.done(C.out)

    # --- a few conifers on the near ridge, grouped at the edges of the view ---
    mb = MB("Night_Conifers", sharp=80, wn=False)
    for (a_lo, a_hi, cnt) in ((99, 116, 6), (182, 203, 7)):
        for k in range(cnt):
            a = R(a_lo + (a_hi - a_lo) * (k + rng.uniform(0.1, 0.9)) / cnt)
            x, y = arc(rng.uniform(13.0, 15.0), a)
            h = rng.uniform(2.6, 4.2)
            mb.cyl(M.ridge_near, h * 0.30, h * 0.75, (x, y, 0.5), r2=0.0, segs=10)
            mb.cyl(M.ridge_near, h * 0.22, h * 0.6, (x, y, 0.5 + h * 0.42), r2=0.0, segs=10)
            mb.cyl(M.ridge_near, 0.09, 0.7, (x, y, -0.15), segs=6)
    mb.done(C.out)

    # --- four small warm lights on the far shore ---
    mb = MB("Far_Lights", wn=False)
    for a_deg in (128, 141, 152, 167):
        x, y = arc(15.2, R(a_deg + rng.uniform(-2, 2)))
        mb.sph(M.street, 0.07, (x, y, 0.55), sub=2)
    mb.done(C.out)

    # --- huge pink moon (emissive disc facing the room) ---
    mb = MB("Moon", wn=False)
    pm = Vector(MOON)
    Rm = 4.4
    with at(mb, M=Matrix.Translation(pm) @ aim(Vector((2.2, 0.3, 1.4)) - pm)):
        segs = 72
        mb.face(M.moon, [(Rm * math.cos(i * math.tau / segs), Rm * math.sin(i * math.tau / segs), 0) for i in range(segs)],
                uvs=[(0.5 + 0.485 * math.cos(i * math.tau / segs), 0.5 + 0.485 * math.sin(i * math.tau / segs)) for i in range(segs)])
    mb.done(C.out)

    # --- the whale ---
    mb = MB("Sky_Whale", sharp=80, wn=False)
    sky_whale(mb)
    ob = mb.done(C.out, loc=WHALE)
    ob.rotation_euler = (R(3), R(-5), R(47))

    # --- fog cards: translucent haze sheets between the depth layers (these also survive glTF export) ---
    mb = MB("Fog_Cards", wn=False, smooth=False)
    for rad, ztop in ((11.5, 2.6), (21.0, 6.5), (33.0, 11.0)):
        nseg = 40
        P = [[(*arc(rad, a0 + (a1 - a0) * c / nseg), zz) for c in range(nseg + 1)] for zz in (-0.2, ztop)]
        UV = [[(c / nseg, v) for c in range(nseg + 1)] for v in (0.0, 1.0)]
        mb.grid(M.fog_card, P, UV, flip=True)
    mb.done(C.out).visible_shadow = False

    # --- real atmospheric scattering for the Blender renders (a volume cannot be exported to glTF) ---
    try:
        vm = bpy.data.materials.new("Atmosphere_Volume")
        try:
            vm.use_nodes = True
        except Exception:
            pass
        nt = vm.node_tree
        for nd in list(nt.nodes):
            nt.nodes.remove(nd)
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        vol = nt.nodes.new("ShaderNodeVolumePrincipled")
        vol.inputs["Color"].default_value = (*hexc("#b79cf5"), 1.0)
        vol.inputs["Density"].default_value = 0.008
        vol.inputs["Anisotropy"].default_value = 0.35
        nt.links.new(vol.outputs[0], out.inputs["Volume"])
        mbv = MB("Atmosphere", wn=False, smooth=False)
        mbv.bx(vm, (-46.0, -0.5), (-34.0, 46.0), (-0.5, 30.0))
        ob = mbv.done(C.out)
        ob.visible_shadow = False
        ob.display_type = "WIRE"
    except Exception as e:
        print("[fog volume] skipped:", e)

    # --- light rain ---
    mb = MB("Rain", wn=False, smooth=False)
    for _ in range(420):
        x = -0.3 - 6.0 * rng.random() ** 1.5
        y = rng.uniform(-1.0, 10.5)
        z0 = rng.uniform(0.0, 5.2)
        ln = rng.uniform(0.14, 0.34)
        w = 0.0018
        dx, dy = 0.07 * ln, 0.05 * ln
        mb.face(M.rain, [(x, y - w, z0), (x, y + w, z0), (x + dx, y + w + dy, z0 + ln), (x + dx, y - w + dy, z0 + ln)])
    mb.done(C.out)

    # --- drops running down the pane ---
    mb = MB("Window_Drops", wn=False, smooth=False)
    for _ in range(90):
        y = rng.uniform(WY0 + 0.07, WY1 - 0.07)
        z0 = rng.uniform(WZ0 + 0.08, WZ1 - 0.1)
        ln = rng.uniform(0.012, 0.06)
        w = rng.uniform(0.0015, 0.003)
        mb.face(M.rain, [(-0.0535, y - w, z0), (-0.0535, y + w, z0), (-0.0535, y + w, z0 + ln), (-0.0535, y - w, z0 + ln)])
    mb.done(C.room).visible_shadow = False


def light(name, kind, loc, hexcol, power, radius=0.1, target=None, cone=100, blend=0.5, spec=1.0):
    ld = bpy.data.lights.new(name, kind)
    ld.color = hexc(hexcol)
    ld.energy = power
    ld.shadow_soft_size = radius
    ld.specular_factor = spec
    if kind == "SPOT":
        ld.spot_size = R(cone)
        ld.spot_blend = blend
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    if target is not None:
        look_at(ob, target)
    C.lights.objects.link(ob)
    return ob


def build_lights():
    """Night-time mood: warm practical lamps, blue aquarium, cool moonlight through the window, dim violet ambience."""
    world = bpy.data.worlds.new("World")
    scene.world = world
    try:
        world.use_nodes = True
    except Exception:
        pass
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs[0].default_value = (*hexc("#222a66"), 1.0)
    bg.inputs[1].default_value = 0.8

    z = DESK_Z
    d = Vector(LAMP_DIR).normalized()
    head = Vector((LAMP[0], LAMP[1], z)) + Vector(LAMP_J2)
    # desk lamp: spot through the shade + a small glow so the shade interior and the wall behind light up
    light("Key_DeskLamp", "SPOT", head + d * 0.215, "#ffb561", 150, radius=0.05, target=head + d, cone=125, blend=0.6)
    light("Glow_DeskLamp", "POINT", head + d * 0.30, "#ffb561", 12, radius=0.08, spec=0.2)
    # floor lamp over the reading corner
    fl = Vector((4.25, 5.48, 1.52))
    light("Key_FloorLamp", "SPOT", fl, "#ffb86b", 460, radius=0.07, target=fl + Vector((-0.22, -0.12, -1.0)), cone=135, blend=0.6)
    light("Glow_FloorLamp", "POINT", fl + Vector((-0.05, -0.03, -0.25)), "#ffb86b", 45, radius=0.1, spec=0.2)
    # small practicals
    light("Glow_Lantern", "POINT", (W - 0.42, 2.75, 1.36), "#ffa94d", 30, radius=0.07, spec=0.0)
    light("Glow_Candle", "POINT", (4.00, 5.25, 0.76), "#ffa94d", 9, radius=0.03)
    light("Glow_Globe", "POINT", (0.36, 2.98, z + 0.19), "#ffb07a", 9, radius=0.08, spec=0.3)
    # screens / aquarium
    light("Glow_Aquarium", "POINT", (2.96, 5.33, 0.98), "#3f9bff", 55, radius=0.25)
    n = rot2((0, -1), MON_ROT)
    light("Glow_Monitor", "SPOT", (MAT_C[0] - 0.30 * n[0], MAT_C[1] - 0.30 * n[1], z + 0.38), "#a99cff", 26, radius=0.25,
          target=(MAT_C[0] + 0.5 * n[0], MAT_C[1] + 0.5 * n[1], z + 0.1), cone=150, blend=0.8, spec=0.3)
    light("Glow_PC", "POINT", (1.27, 0.98, z + 0.22), "#ff7fd0", 5, radius=0.1, spec=0.3)
    # cool moonlight + street glow coming in through the window
    light("Moon_Window", "SPOT", (-2.6, 2.75, 2.25), "#b7a2ff", 1400, radius=0.6, target=(2.4, 2.45, 0.1), cone=62, blend=0.35, spec=0.6)
    # soft violet room fill so shadows never go black (kept as a point light so it survives glTF export)
    light("Fill_Room", "POINT", (2.4, 2.4, 1.85), "#c3a2f2", 170, radius=1.6, spec=0.0)
    light("Fill_Warm", "POINT", (3.1, 3.9, 1.85), "#ffb08a", 150, radius=1.4, spec=0.0)
    light("Glow_Nightstand", "POINT", (NIGHTSTAND[0] - 0.04, NIGHTSTAND[1] + 0.035, 0.80), "#ffb86b", 45, radius=0.09, spec=0.3)
    # moonlight on the whale outside
    light("Moon_Outside", "SPOT", (-12.5, 13.5, 8.0), "#e2b8ff", 22000, radius=1.0, target=WHALE, cone=46,
          blend=0.5, spec=0.5)
    for nm in ("Fill_Room", "Fill_Warm", "Glow_PC", "Glow_Globe", "Glow_Candle", "Glow_Lantern", "Glow_DeskLamp",
               "Glow_FloorLamp", "Glow_Monitor", "Glow_Aquarium", "Moon_Outside"):
        bpy.data.objects[nm].data.use_shadow = False
    try:                                  # reflection probe so metals / the glossy floor mirror the room
        pd = bpy.data.lightprobes.new("Room_Probe", "SPHERE")
        pd.influence_distance = 5.0
        pd.clip_start = 0.1
        pb = bpy.data.objects.new("Room_Probe", pd)
        pb.location = (2.6, 3.0, 1.4)
        C.lights.objects.link(pb)
    except Exception as e:
        print("[probe]", e)


def look_at(ob, target):
    d = Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def build_cameras():
    cd = bpy.data.cameras.new("Cam_Iso")
    cd.lens = 72
    cd.clip_end = 200
    iso = bpy.data.objects.new("Cam_Iso", cd)
    iso.location = (4.3, -9.6, 12.6)
    look_at(iso, (2.6, 2.85, 1.0))
    C.cams.objects.link(iso)

    # like the reference: seen from just outside the (hidden) front wall, over the desk
    cd = bpy.data.cameras.new("Cam_Interior")
    cd.lens = 12.5
    cd.clip_start = 0.05
    cd.clip_end = 200
    inter = bpy.data.objects.new("Cam_Interior", cd)
    inter.location = CAM_INTERIOR
    look_at(inter, (1.0, 4.5, 0.75))
    C.cams.objects.link(inter)

    # over the desk toward the window: the whale and the moon outside
    cd = bpy.data.cameras.new("Cam_Window")
    cd.lens = 17
    cd.clip_start = 0.05
    cd.clip_end = 200
    win = bpy.data.objects.new("Cam_Window", cd)
    win.location = CAM_WINDOW
    look_at(win, (0.0, 2.3, 1.33))
    C.cams.objects.link(win)
    cd = bpy.data.cameras.new("Cam_Webcam")
    cd.lens = 13.5                                   # ~106 degrees horizontally
    cd.clip_start = 0.05
    cd.clip_end = 200
    wc = bpy.data.objects.new("Cam_Webcam", cd)
    fwd = Vector((WEBCAM_TARGET[0] - WEBCAM[0], WEBCAM_TARGET[1] - WEBCAM[1], 0)).normalized()
    wc.location = Vector((WEBCAM[0], WEBCAM[1], DESK_Z + WEBCAM_H)) + fwd * 0.06
    look_at(wc, (WEBCAM_TARGET[0], WEBCAM_TARGET[1], 0.05))   # tilted down a little so the desk in front is in frame
    C.cams.objects.link(wc)
    scene.camera = iso
    return iso, inter, win


def setup_render():
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = eng
            break
        except Exception:
            continue
    for attr, val in (("taa_render_samples", 96), ("volumetric_end", 70.0), ("volumetric_samples", 96),
                      ("volumetric_tile_size", "4"), ("use_volumetric_shadows", False), ("use_raytracing", True), ("use_shadows", True),
                      ("use_fast_gi", True), ("shadow_ray_count", 2), ("shadow_step_count", 8), ("shadow_pool_size", "1024")):
        try:
            setattr(scene.eevee, attr, val)
        except Exception:
            pass
    for vt in ("Khronos PBR Neutral", "Standard"):
        try:
            scene.view_settings.view_transform = vt
            break
        except Exception:
            continue
    scene.view_settings.exposure = 0.25
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    setup_bloom()


def setup_bloom():
    """Soft glow around lamps / screens for the preview renders (compositor Glare node)."""
    try:
        tree = bpy.data.node_groups.new("Preview_Bloom", "CompositorNodeTree")
        tree.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
        rl = tree.nodes.new("CompositorNodeRLayers")
        gl = tree.nodes.new("CompositorNodeGlare")
        out = tree.nodes.new("NodeGroupOutput")
        for key, val in (("Type", "Bloom"), ("Threshold", 1.0), ("Strength", 0.22), ("Size", 0.5)):
            try:
                gl.inputs[key].default_value = val
            except Exception:
                pass
        try:
            gl.glare_type = "BLOOM"
        except Exception:
            pass
        tree.links.new(rl.outputs["Image"], gl.inputs["Image"])
        tree.links.new(gl.outputs["Image"], out.inputs["Image"])
        scene.compositing_node_group = tree
        scene.render.use_compositing = True
    except Exception as e:
        print("[bloom] skipped:", e)


def render(cam, path, res, hide_cut, hide=(), exposure=0.25, hide_outside=False):
    scene.camera = cam
    scene.view_settings.exposure = exposure
    C.cut.hide_render = hide_cut
    C.out.hide_render = hide_outside
    hidden = [bpy.data.objects[n] for n in hide if n in bpy.data.objects]
    for ob in hidden:
        ob.hide_render = True
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    for ob in hidden:
        ob.hide_render = False
    C.out.hide_render = False
    print("[render]", path)


# --------------------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------------------
build_room()
build_window()
build_curtains()
build_bed()
build_paintings()
build_wall_shelf()
build_nightstand()
build_aquarium()
build_side_table()
build_floor_lamp()
build_armchair()
build_bookshelf()
build_desk()
build_desk_props()
build_desk_decor()
build_desk_chair()
build_outside()
build_lights()
cam_iso, cam_int, cam_win = build_cameras()
setup_render()

# default state of the saved file: dollhouse / cutaway view
C.cut.hide_viewport = True
C.cut.hide_render = True

tris = 0
for ob in scene.objects:
    if ob.type == "MESH":
        tris += sum(len(p.vertices) - 2 for p in ob.data.polygons)
print("[stats] mesh objects:", sum(1 for o in scene.objects if o.type == "MESH"), " triangles:", tris)

os.makedirs(os.path.join(ROOT, "renders"), exist_ok=True)
try:
    bpy.ops.file.pack_all()
except Exception as e:
    print("[pack]", e)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ROOT, "room.blend"))

# ---------------- room.glb is for the web viewer: lighter than room.blend ----------------
# The soft cloth meshes are dense grids (folds, knit stitches, tufts): half their triangles are hardly missed once
# shaded, so they are decimated for the export only. Textures: normal and ORM maps at most WEB_DETAIL_MAX px (their
# detail is fine-grained and seen from a few metres), colour maps at most WEB_COLOUR_MAX except the big surfaces
# (WEB_COLOUR_FULL); every 2048 px texture costs the browser ~21 MB of video memory. Geometry is Draco-compressed and
# the images WebP (web/src/main.js decodes both). room.blend keeps everything at full quality.
WEB_DECIMATE = {"Knit_Throw": 0.5, "Bed_Duvet": 0.5, "Desk_Chair_Cushions": 0.5, "Armchair": 0.5}
WEB_DETAIL_MAX, WEB_COLOUR_MAX = 1024, 1024
WEB_COLOUR_FULL = ("floor_wood", "wall_wood", "desk_wood", "curtain_whale", "sky_night", "book_spines")


@contextmanager
def web_export():
    mods = []
    for name, ratio in WEB_DECIMATE.items():
        ob = bpy.data.objects.get(name)
        if ob and ob.type == "MESH":
            m = ob.modifiers.new("Web_Decimate", "DECIMATE")
            m.ratio = ratio
            mods.append((ob, m))
    scaled = []
    for img in bpy.data.images:
        w, h = img.size
        if not w or not h:
            continue
        stem = os.path.splitext(img.name)[0]
        detail = stem.endswith("_n") or stem.endswith("_orm")
        cap = WEB_DETAIL_MAX if detail else (None if stem in WEB_COLOUR_FULL else WEB_COLOUR_MAX)
        if cap and max(w, h) > cap:
            k = cap / max(w, h)
            img.scale(max(1, round(w * k)), max(1, round(h * k)))
            scaled.append(img)
    print(f"[web] decimated {len(mods)} meshes, scaled {len(scaled)} images")
    try:
        yield
    finally:
        for ob, m in mods:
            ob.modifiers.remove(m)
        for img in scaled:
            img.reload()                      # back to the packed full-size pixels (for the renders below)


if "--no-export" not in ARGS:
    fogv = bpy.data.objects.get("Atmosphere")
    if fogv:
        C.out.objects.unlink(fogv)                 # a volume cannot be represented in glTF
    try:
        with web_export():
            bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, "room.glb"), export_format="GLB",
                                      use_visible=False, export_apply=True, export_cameras=True, export_lights=True,
                                      export_image_format="WEBP", export_image_quality=85,
                                      export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6)
        print("[export] room.glb")
    except Exception as e:
        print("[export] failed:", e)
    if fogv:
        C.out.objects.link(fogv)

if "--no-render" not in ARGS:
    render(cam_iso, os.path.join(ROOT, "renders", "iso.png"), (1500, 1300), hide_cut=True, exposure=0.75,
           hide_outside=True)
    render(cam_int, os.path.join(ROOT, "renders", "interior.png"), (1600, 900), hide_cut=False,
           hide=("Wall_Front_Upper",))
    render(cam_win, os.path.join(ROOT, "renders", "window.png"), (1600, 900), hide_cut=False,
           hide=("Wall_Front_Upper", "Wall_Right_Upper"))
    C.cut.hide_render = True
