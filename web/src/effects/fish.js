import * as THREE from 'three';
import { B } from '../config.js';

/**
 * Fish swim lazy figure-eights inside the aquarium and wag their tails.
 * The fish objects are called Fish_1..n in the glb; in their local space the nose points to -X.
 * Tank interior (Blender coords): x 2.60..3.46, y 5.56..5.88, z 0.80..1.14.
 */
export function animateFish(world) {
  const centre = B(3.03, 5.72, 0.97);
  const fish = [];
  world.traverse((o) => { if (/^Fish_\d+$/.test(o.name)) fish.push(o); });
  const actors = fish.map((obj, i) => {
    const uTime = { value: 0 };
    const phase = i * 1.9 + 0.4;
    obj.traverse((m) => {
      if (!m.isMesh) return;
      const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((src) => {
        const c = src.clone();
        c.onBeforeCompile = (shader) => {
          shader.uniforms.uTime = uTime;
          shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
            '#include <begin_vertex>',
            /* glsl */ `#include <begin_vertex>
            float wTail = smoothstep(-0.05, 0.11, position.x);
            transformed.z += sin(position.x * 28.0 - uTime) * 0.02 * wTail;`,
          );
        };
        c.customProgramCacheKey = () => 'fish-wag';
        return c;
      });
      m.material = Array.isArray(m.material) ? mats : mats[0];
      m.frustumCulled = false;
    });
    return {
      obj, uTime, phase,
      speed: 0.42 + 0.11 * ((i * 7) % 5) / 4,                       // rad/s along the path
      ax: 0.33 - 0.04 * (i % 3), az: 0.085 - 0.02 * (i % 2),      // half-extents of the figure eight
      y: centre.y + [0.07, 0.11, -0.06, -0.11][i % 4],
      scale: obj.scale.x,
    };
  });

  const pos = new THREE.Vector3();
  return (t) => {
    for (const f of actors) {
      const a = t * f.speed + f.phase;
      pos.set(centre.x + f.ax * Math.sin(a), f.y + 0.025 * Math.sin(t * 0.8 + f.phase), centre.z + f.az * Math.sin(2 * a));
      const vx = f.ax * Math.cos(a);
      const vz = 2 * f.az * Math.cos(2 * a);
      f.obj.position.copy(pos);
      f.obj.rotation.set(0, Math.atan2(vz, -vx), 0.12 * Math.sin(t * 0.8 + f.phase));   // local -X follows the velocity
      f.uTime.value = t * (7.0 + f.speed * 6.0) + f.phase;
    }
  };
}
