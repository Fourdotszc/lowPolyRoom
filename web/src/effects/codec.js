import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * The camera's video encoder, the very last step: what a cheap camera's stream does to the picture (OSD included,
 * it is burned in before the encoder), on the grid of a camera with `lines` lines whatever the screen's size:
 *   sharpening       the camera's edge enhancement: luma pushed away from its surroundings, a thin bright / dark halo
 *                    along every edge
 *   chroma           colour at a fraction of the resolution (`chroma` camera pixels across), smeared a little past edges
 *   macroblocks      in flat 8x8 blocks (walls, the dark) the detail and noise are thrown away, leaving each block a
 *                    flat tile with a step to the next one; worse while the picture moves (`motion` 0..1, set from
 *                    outside), the way a stream falls apart while it pans
 */
export const CODEC = {
  lines: 1080,          // the camera's resolution: the grid everything below is measured on
  sharpen: 0.65,        // edge enhancement (0 = none)
  sharpenRadius: 1.3,   // ... its reach, in camera pixels
  chroma: 4,            // colour cell size in camera pixels (2 = plain 4:2:0)
  block: 8,             // macroblock size in camera pixels
  flat: [0.018, 0.075], // a block whose brightness range is under the first is flat, over the second detailed
  blocky: 0.55,         // how far flat blocks collapse onto their mean, still ...
  blockyMoving: 0.95,   // ... and while moving
};

export class CodecPass extends Pass {
  constructor() {
    super();
    this.motion = 0;                               // 0..1: how hard the picture is moving (set from outside)
    const C = CODEC, f = (x) => x.toFixed(4);
    this.material = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uMotion: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform vec2 uRes; uniform float uMotion;
        varying vec2 vUv;

        // BT.601 YCbCr, chroma centred on 0
        vec3 yuv(vec3 c) { float y = dot(c, vec3(0.299, 0.587, 0.114)); return vec3(y, (c.b - y) * 0.564, (c.r - y) * 0.713); }
        vec3 rgb(vec3 v) { return vec3(v.x + 1.403 * v.z, v.x - 0.344 * v.y - 0.714 * v.z, v.x + 1.773 * v.y); }
        vec3 at(vec2 px) { return yuv(texture2D(tDiffuse, px / uRes).rgb); }

        void main() {
          vec2 frag = gl_FragCoord.xy;
          float s = uRes.y / ${f(C.lines)};                       // screen pixels per camera pixel
          vec3 here = at(frag);

          // macroblocks: the block's brightness from four points in it; flat blocks collapse onto their mean
          vec2 B = vec2(${f(C.block)} * s), b0 = floor(frag / B) * B;
          vec3 q1 = at(b0 + B * vec2(0.25, 0.25)), q2 = at(b0 + B * vec2(0.75, 0.25));
          vec3 q3 = at(b0 + B * vec2(0.25, 0.75)), q4 = at(b0 + B * vec2(0.75, 0.75));
          vec3 mean = (q1 + q2 + q3 + q4) * 0.25;
          float range = max(max(q1.x, q2.x), max(q3.x, q4.x)) - min(min(q1.x, q2.x), min(q3.x, q4.x));
          float flatness = 1.0 - smoothstep(${f(C.flat[0])}, ${f(C.flat[1])}, range);
          float k = flatness * mix(${f(C.blocky)}, ${f(C.blockyMoving)}, uMotion);

          // sharpening on the luma: away from its neighbours' average (only where the block keeps its detail)
          float r = ${f(C.sharpenRadius)} * s;
          float around = (at(frag + vec2(r, 0.0)).x + at(frag - vec2(r, 0.0)).x + at(frag + vec2(0.0, r)).x + at(frag - vec2(0.0, r)).x) * 0.25;
          float y = here.x + ${f(C.sharpen)} * (here.x - around) * (1.0 - k);

          // chroma: averaged over a cell of a few camera pixels, so colour smears past the edges it belongs to
          float h = ${f(C.chroma)} * s * 0.5;
          vec2 uvc = (at(frag + vec2(-h, -h)).yz + at(frag + vec2(h, -h)).yz + at(frag + vec2(-h, h)).yz + at(frag + vec2(h, h)).yz) * 0.25;

          vec3 v = vec3(y, uvc);
          v = mix(v, mean, k);
          gl_FragColor = vec4(clamp(rgb(v), 0.0, 1.0), 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width, height) { this.material.uniforms.uRes.value.set(width, height); }

  render(renderer, writeBuffer, readBuffer) {
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.uMotion.value = this.motion;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() { this.material.dispose(); this.quad.dispose(); }
}
