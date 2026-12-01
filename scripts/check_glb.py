"""Verification helper: re-import room.glb into an empty scene, report its contents and render it."""
import bpy
import json
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GLB = os.path.join(ROOT, "room.glb")

# --- raw glTF JSON stats ---
with open(GLB, "rb") as f:
    f.read(12)
    n, _ = struct.unpack("<I4s", f.read(8))
    js = json.loads(f.read(n))
mats = js.get("materials", [])
print("[glb] size MB:", round(os.path.getsize(GLB) / 1e6, 1))
print("[glb] nodes:", len(js.get("nodes", [])), "meshes:", len(js.get("meshes", [])), "materials:", len(mats),
      "textures:", len(js.get("textures", [])), "images:", len(js.get("images", [])))
print("[glb] extensions:", js.get("extensionsUsed"))
print("[glb] with baseColorTexture:", sum(1 for m in mats if "baseColorTexture" in m.get("pbrMetallicRoughness", {})),
      "| metallicRoughnessTexture:", sum(1 for m in mats if "metallicRoughnessTexture" in m.get("pbrMetallicRoughness", {})),
      "| normalTexture:", sum(1 for m in mats if "normalTexture" in m),
      "| occlusionTexture:", sum(1 for m in mats if "occlusionTexture" in m),
      "| emissive:", sum(1 for m in mats if "emissiveFactor" in m or "emissiveTexture" in m),
      "| blend:", sum(1 for m in mats if m.get("alphaMode") == "BLEND"))
tris = 0
for me in js.get("meshes", []):
    for p in me["primitives"]:
        tris += js["accessors"][p["indices"]]["count"] // 3
print("[glb] triangles:", tris)

# --- round trip: import and render ---
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=GLB)
scene = bpy.context.scene
for ob in scene.objects:
    if ob.name in ("Wall_Right_Upper", "Wall_Front_Upper", "Ceiling", "Ceiling_Cornice"):
        ob.hide_render = True
cam = next((o for o in scene.objects if o.type == "CAMERA" and "Iso" in o.name), None)
print("[glb] imported objects:", len(scene.objects), "camera:", cam.name if cam else None)
if cam:
    scene.camera = cam
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = eng
            break
        except Exception:
            continue
    w = bpy.data.worlds.new("W")
    scene.world = w
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = 1100, 950
    scene.render.filepath = os.path.join(ROOT, "renders", "closeups", "glb_roundtrip.png")
    bpy.ops.render.render(write_still=True)
    print("[glb] rendered round trip")
