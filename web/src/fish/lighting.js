import * as THREE from 'three';

/**
 * How the flat sprite takes part in the room's lighting.
 *
 * 1. Wrapped diffuse: a quad that faces the camera has its normal pointing at the camera, so lamps beside or behind
 *    her would give dot(N, L) ≈ 0 and not light her at all. Wrapped lighting (N·L × 0.5 + 0.5) lets light from the
 *    side reach her fully and light from behind still about half: she reads as a small round figure, not a card.
 * 2. Real shadows: she is drawn into the shadow maps of the room's own shadow-casting lights, so her shadow has the
 *    same darkness, softness and colour as the window bars' or the chair's, and only exists where that light reaches.
 *    For each light the quad is turned to face the light while its shadow is drawn (a quad facing the camera would be
 *    seen edge-on by a light from the side and cast a thin line).
 *    The room's shadow maps are static (renderer.shadowMap.autoUpdate = false), so only the maps of the lights that
 *    actually reach her are redrawn, and only when she moved or her frame changed, at most UPDATE_HZ times a second.
 */

const WRAP = 0.5;
const UPDATE_HZ = 24;
const REACH = 0.03;            // lights giving her less than this (three.js units, ~ lux) are not worth a shadow redraw
const SELF_GAP = 0.06;         // in the shadow maps her quad stands this far behind her centre line (away from the light)

export function wrapLighting(material) {
  material.onBeforeCompile = (shader) => {
    const chunk = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
      'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
      `float dotNL = saturate( ( dot( geometryNormal, directLight.direction ) + ${WRAP.toFixed(2)} ) / ${(1 + WRAP).toFixed(2)} );`,
    );
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_pars_fragment>', chunk);
    // Look up the room's shadows on her centre line (her feet's x / z, this vertex's height), not on the quad itself:
    // in the shadow maps she stands turned toward each light, so the camera-facing quad would partly lie behind her own
    // shadow-casting quad and shade itself. The centre line is just in front of that quad (see SELF_GAP).
    shader.vertexShader = shader.vertexShader.replace('#include <shadowmap_vertex>', `
      vec4 fishWorldPos = worldPosition;
      worldPosition = vec4( modelMatrix[ 3 ].x, worldPosition.y, modelMatrix[ 3 ].z, 1.0 );
      #include <shadowmap_vertex>
      worldPosition = fishWorldPos;`);
  };
  material.customProgramCacheKey = () => 'fish-wrap';
}

export function castShadows({ renderer, sprite, lights, charHeight }) {
  const casters = lights.filter((l) => l.castShadow && (l.isSpotLight || l.isDirectionalLight));
  sprite.castShadow = true;

  // while a light draws its shadow map: turn the quad to face that light (around Y only)
  const P = new THREE.Vector3(), T = new THREE.Vector3(), feet = new THREE.Vector3();
  const facing = new THREE.Matrix4(), rot = new THREE.Matrix4(), scl = new THREE.Matrix4();
  sprite.onBeforeShadow = (r, object, camera, shadowCamera) => {
    sprite.getWorldPosition(feet);
    shadowCamera.getWorldPosition(P);                       // spot: the lamp; directional: a point up the sun's ray
    const angle = Math.atan2(P.x - feet.x, P.z - feet.z);
    facing.makeTranslation(feet.x - Math.sin(angle) * SELF_GAP, feet.y, feet.z - Math.cos(angle) * SELF_GAP)
      .multiply(rot.makeRotationY(angle))
      .multiply(scl.makeScale(sprite.scale.x, 1, 1));
    object.modelViewMatrix.multiplyMatrices(shadowCamera.matrixWorldInverse, facing);
  };

  function reaches(l, at) {
    if (!(l.intensity > 0)) return false;
    if (l.isDirectionalLight) return true;
    l.getWorldPosition(P);
    const chest = feet.set(at.x, at.y + charHeight * 0.5, at.z);
    const to = chest.sub(P);
    const d2 = to.lengthSq();
    l.target.getWorldPosition(T);
    const cosA = to.normalize().dot(T.sub(P).normalize());
    // a bit wider than the cone: her head can be in the light while her chest is not
    const k = THREE.MathUtils.smoothstep(cosA, Math.cos(Math.min(l.angle * 1.15, Math.PI / 2)), Math.cos(l.angle * (1 - l.penumbra)));
    return (l.intensity * k) / Math.max(d2, 0.25) > REACH;
  }

  const inMap = new Set();             // lights whose shadow map currently has her drawn into it
  let wait = 0;
  let lastKey = '';
  const restore = [];

  function update(dt, pos, frameKey) {
    // put back the per-light flags changed for the previous frame's render
    for (const l of restore) l.shadow.autoUpdate = true;
    restore.length = 0;

    wait -= dt;
    const key = `${pos.x.toFixed(3)},${pos.z.toFixed(3)},${frameKey}`;
    if (renderer.shadowMap.needsUpdate) {      // somebody else (a lamp switch, the scene bake) redraws every map this frame
      for (const l of casters) inMap.add(l);    // ... and she gets drawn into all of them: erase her later where needed
      return;
    }
    if (wait > 0) return;

    const want = casters.filter((l) => reaches(l, pos));
    // redraw: lights she is in (if she changed), and lights she just left (to erase her)
    const redraw = casters.filter((l) => (want.includes(l) && (key !== lastKey || !inMap.has(l))) || (!want.includes(l) && inMap.has(l)));
    if (!redraw.length) return;
    wait = 1 / UPDATE_HZ;
    lastKey = key;
    for (const l of casters) {
      if (redraw.includes(l)) continue;
      l.shadow.autoUpdate = false;          // keep its map as it is
      restore.push(l);
    }
    renderer.shadowMap.needsUpdate = true;
    for (const l of redraw) { if (want.includes(l)) inMap.add(l); else inMap.delete(l); }
  }

  return { update, debug: () => ({ casters: casters.map((l) => l.userData.key), inMap: [...inMap].map((l) => l.userData.key) }) };
}
