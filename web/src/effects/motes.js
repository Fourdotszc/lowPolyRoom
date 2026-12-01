import * as THREE from 'three';
import { B, ROOM } from '../config.js';

/** Dust motes drifting in the room air (soft additive points) -- the classic HD-2D "living air". */
export function createMotes({ count = 260 } = {}) {
  const min = B(0.2, ROOM.D - 0.3, 0.3);
  const max = B(ROOM.W - 0.2, 0.3, ROOM.H - 0.2);
  const position = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    position.set([THREE.MathUtils.lerp(min.x, max.x, Math.random()), THREE.MathUtils.lerp(min.y, max.y, Math.random()),
      THREE.MathUtils.lerp(min.z, max.z, Math.random())], i * 3);
    seed[i] = Math.random() * 100;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(0xffd9a8) }, uStrength: { value: 0.55 }, uScale: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute float aSeed; uniform float uTime; uniform float uScale; varying float vTwinkle;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.11 + aSeed) * 0.22;
        p.y += sin(uTime * 0.07 + aSeed * 1.7) * 0.18 + fract(aSeed) * 0.0;
        p.z += cos(uTime * 0.09 + aSeed * 2.3) * 0.22;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = uScale * (5.0 + 5.0 * fract(aSeed * 3.1)) / max(-mv.z, 0.3);
        vTwinkle = 0.55 + 0.45 * sin(uTime * 0.9 + aSeed * 5.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uStrength; varying float vTwinkle;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = 1.0 - smoothstep(0.0, 0.5, d);
        gl_FragColor = vec4(uColor * uStrength * vTwinkle * a * a, 1.0);
      }`,
  });
  const points = new THREE.Points(geo, mat);
  points.name = 'Dust_Motes';
  points.frustumCulled = false;
  points.userData.update = (t) => { mat.uniforms.uTime.value = t; };
  points.userData.resize = (pixelHeight) => { mat.uniforms.uScale.value = pixelHeight / 900; };
  return points;
}
