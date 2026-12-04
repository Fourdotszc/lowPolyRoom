import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Fewer draw calls: the room has ~310 meshes (every book, pot, leaf cluster and screw of the glb is its own), and each
 * one is a draw call in every pass (the picture, the depth pre-pass, each shadow map). Static meshes that share a
 * material (and shadow flags and vertex layout) are baked into one mesh in the room's space, which is drawn instead.
 * One mesh per material for the whole room: it is culled less often than its parts were (~8% more triangles drawn),
 * but splitting it by place in the room left most groups with one mesh and gave back most of the draw calls.
 *
 * The originals stay in the scene, hidden: everything that finds things by name or casts rays at them (her walkable
 * floor, the seats she jumps onto, the lamp switches) still finds them. Three.js casts rays at hidden meshes too; the
 * lamp click ignores hidden ones and so hits the merged copy, which is no lamp, as it should.
 *
 * `skip(mesh)`: meshes that must stay their own (they move, hide, change material, or are looked at one by one).
 * Returns the merged meshes.
 */
export function mergeStatic(root, skip) {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.morphTargetInfluences || Array.isArray(o.material)) return;
    if (!o.visible || skip(o)) return;
    const g = o.geometry;
    if (Object.keys(g.morphAttributes).length || g.groups.length > 1) return;
    const layout = Object.entries(g.attributes).map(([n, a]) => `${n}:${a.itemSize}:${a.normalized}:${a.array.constructor.name}`).sort();
    const key = `${o.material.uuid}|${o.castShadow}|${o.receiveShadow}|${g.index ? 'i' : 'n'}|${layout.join(',')}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  });

  const made = [];
  const m = new THREE.Matrix4();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const parts = list.map((o) => {
      const g = o.geometry.clone();
      m.multiplyMatrices(toRoot, o.matrixWorld);
      g.applyMatrix4(m);
      if (m.determinant() < 0) flipWinding(g);           // mirrored: the triangles would face the other way
      return g;
    });
    const geometry = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geometry) continue;
    const src = list[0];
    const mesh = new THREE.Mesh(geometry, src.material);
    mesh.name = `Merged_${src.material.name || 'material'}`;
    mesh.castShadow = src.castShadow;
    mesh.receiveShadow = src.receiveShadow;
    mesh.userData.merged = list.map((o) => o.name);
    root.add(mesh);
    for (const o of list) o.visible = false;
    made.push(mesh);
  }
  return made;
}

function flipWinding(g) {
  if (g.index) {
    const a = g.index.array;
    for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; }
    g.index.needsUpdate = true;
    return;
  }
  for (const attr of Object.values(g.attributes)) {
    const s = attr.itemSize, a = attr.array;
    for (let i = 0; i < attr.count; i += 3) {
      for (let c = 0; c < s; c++) { const t = a[(i + 1) * s + c]; a[(i + 1) * s + c] = a[(i + 2) * s + c]; a[(i + 2) * s + c] = t; }
    }
    attr.needsUpdate = true;
  }
}
