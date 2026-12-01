import * as THREE from 'three';

/**
 * Makes the sky whale swim: a travelling sine wave bends the body (strongest at the tail) in the vertex
 * shader, while the whole animal bobs and drifts slowly.
 * In the whale's local space the body runs along X (nose at -X, flukes at +X) and Y is up.
 * Returns { update(t), materials } -- the whale gets its own material copies.
 */
export function animateWhale(whale) {
  const uTime = { value: 0 };
  const materials = [];
  whale.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const cloned = mats.map((m) => {
      const c = m.clone();                 // materials such as the eye are shared with other props
      c.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = uTime;
        shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
          '#include <begin_vertex>',
          /* glsl */ `#include <begin_vertex>
          float wTail = smoothstep(-1.2, 2.9, position.x);
          float wave = sin(position.x * 0.85 - uTime * 1.5);
          transformed.y += wave * 0.20 * wTail * wTail;
          transformed.x -= wave * 0.03 * wTail;`,
        );
      };
      c.customProgramCacheKey = () => 'sky-whale-swim';
      materials.push(c);
      return c;
    });
    o.material = Array.isArray(o.material) ? cloned : cloned[0];
    o.frustumCulled = false;
  });

  const base = whale.position.clone();
  const baseRot = whale.rotation.clone();
  const forward = new THREE.Vector3(-1, 0, 0).applyQuaternion(whale.quaternion).normalize();
  const update = (t) => {
    uTime.value = t;
    const drift = Math.sin(t * 0.07) * 1.3;                    // slow glide back and forth along its heading
    whale.position.copy(base).addScaledVector(forward, drift);
    whale.position.y += Math.sin(t * 0.45) * 0.18;
    whale.rotation.set(baseRot.x + Math.sin(t * 0.3) * 0.035, baseRot.y, baseRot.z + Math.sin(t * 0.45 + 1.0) * 0.03);
  };
  return { update, materials };
}
