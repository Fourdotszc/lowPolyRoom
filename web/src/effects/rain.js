import * as THREE from 'three';

/**
 * GPU rain: every streak is a 2-vertex line that falls and wraps around inside a box, entirely in the
 * vertex shader. Box is given in three.js coordinates.
 */
export function createRain({ count = 1500, min = new THREE.Vector3(-7.0, 0.0, -10.5), max = new THREE.Vector3(-0.3, 5.6, 1.0) } = {}) {
  const position = new Float32Array(count * 2 * 3);
  const top = new Float32Array(count * 2);
  const len = new Float32Array(count * 2);
  const speed = new Float32Array(count * 2);
  const size = new THREE.Vector3().subVectors(max, min);
  for (let i = 0; i < count; i++) {
    // denser close to the window (x -> max.x)
    const x = max.x - size.x * Math.pow(Math.random(), 1.6);
    const y = min.y + size.y * Math.random();
    const z = min.z + size.z * Math.random();
    const l = 0.16 + Math.random() * 0.26;
    const s = 6.0 + Math.random() * 3.0;
    for (let k = 0; k < 2; k++) {
      const j = i * 2 + k;
      position.set([x, y, z], j * 3);
      top[j] = k;
      len[j] = l;
      speed[j] = s;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('aTop', new THREE.BufferAttribute(top, 1));
  geo.setAttribute('aLen', new THREE.BufferAttribute(len, 1));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3().addVectors(min, max).multiplyScalar(0.5), size.length());

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uMinY: { value: min.y },
      uHeight: { value: size.y },
      uColor: { value: new THREE.Color(0xcfd8ff) },
      uOpacity: { value: 0.32 },
    },
    vertexShader: /* glsl */ `
      attribute float aTop; attribute float aLen; attribute float aSpeed;
      uniform float uTime; uniform float uMinY; uniform float uHeight;
      varying float vAlpha;
      void main() {
        float y = uMinY + mod(position.y - uMinY - uTime * aSpeed, uHeight);
        vec3 p = vec3(position.x, y + aTop * aLen, position.z);
        p.x += aTop * aLen * 0.07;          // wind slant
        p.z -= aTop * aLen * 0.05;
        float h = (y - uMinY) / uHeight;
        // fade in / out at the top and bottom of the box (note: smoothstep needs edge0 < edge1)
        vAlpha = (0.35 + 0.65 * aTop) * smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(0.9, 1.0, h));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uOpacity; varying float vAlpha;
      void main() { gl_FragColor = vec4(uColor, uOpacity * vAlpha); }`,
  });
  const rain = new THREE.LineSegments(geo, mat);
  rain.name = 'Rain_FX';
  rain.frustumCulled = false;
  rain.userData.update = (t) => { mat.uniforms.uTime.value = t; };
  return rain;
}
