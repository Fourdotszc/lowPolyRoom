"""Verification helper: which desk props fall inside the frame of the webcam (and the two render cameras)?"""
import bpy
import os
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bpy.ops.wm.open_mainfile(filepath=os.path.join(ROOT, "room.blend"))
scene = bpy.context.scene
scene.render.resolution_x, scene.render.resolution_y = 1600, 900
cams = [bpy.data.objects[n] for n in ("Cam_Webcam", "Cam_Interior", "Cam_Window")]
rows = []
for ob in bpy.data.collections["Props"].objects:
    if ob.type != "MESH":
        continue
    corners = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
    ctr = sum(corners, Vector()) / 8
    if not (ctr.x < 3.2 and ctr.y < 3.6 and 0.7 < ctr.z < 1.6):      # things on / around the desk only
        continue
    res = []
    for cam in cams:
        inside = 0
        for c in corners:
            v = world_to_camera_view(scene, cam, c)
            if 0.0 <= v.x <= 1.0 and 0.0 <= v.y <= 1.0 and v.z > 0:
                inside += 1
        res.append(inside)
    rows.append((ob.name, res))
print("[views] object: corners in frame (of 8) for Cam_Webcam / Cam_Interior / Cam_Window")
for name, res in sorted(rows):
    flag = "" if res[0] == 8 else ("  <-- partly cut for the webcam" if res[0] > 0 else "  <-- outside the webcam frame")
    print("[views] %-22s %d / %d / %d%s" % (name, res[0], res[1], res[2], flag))
