"""Debug helper: render close-up views of room.blend into renders/closeups/.  VIEWS=a,b env var selects views."""
import bpy
import os
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bpy.ops.wm.open_mainfile(filepath=os.path.join(ROOT, "room.blend"))
scene = bpy.context.scene
VIEWS = {
    "desk":       ((2.2, 2.6, 1.75), (0.75, 1.3, 0.9), 24),
    "desk_top":   ((1.7, 0.6, 2.8), (0.95, 0.95, 0.8), 22),
    "desk_items": ((1.35, -0.75, 1.30), (0.62, 0.62, 0.95), 30),
    "decor":      ((2.1, 1.75, 1.45), (1.95, 0.35, 0.85), 26),
    "bed":        ((2.5, 2.5, 1.9), (1.3, 5.2, 0.9), 24),
    "nightstand": ((1.7, 3.0, 1.45), (0.45, 4.5, 0.85), 28),
    "corner":     ((2.6, 2.9, 1.8), (4.0, 5.1, 0.65), 28),
    "shelf":      ((3.1, 2.6, 1.5), (5.0, 3.9, 0.6), 30),
    "whale":      ((1.4, 1.6, 1.45), (-5.3, 6.6, 2.9), 30),
}
cd = bpy.data.cameras.new("dbg")
cd.clip_start = 0.05
cd.clip_end = 200
cam = bpy.data.objects.new("dbg", cd)
scene.collection.objects.link(cam)
scene.camera = cam
scene.render.resolution_x, scene.render.resolution_y = 1100, 800
bpy.data.collections["Cutaway_Hide"].hide_render = True
os.makedirs(os.path.join(ROOT, "renders", "closeups"), exist_ok=True)
only = [a for a in os.environ.get("VIEWS", "").split(",") if a]
for name, (loc, tgt, lens) in VIEWS.items():
    if only and name not in only:
        continue
    cam.location = loc
    cd.lens = lens
    cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = os.path.join(ROOT, "renders", "closeups", name + ".png")
    bpy.ops.render.render(write_still=True)
