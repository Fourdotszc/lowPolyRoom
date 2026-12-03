import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * The last step of the picture, done the way a film is finished:
 *
 *   render (linear light)  ->  "flat" log image  ->  3D LUT  ->  screen
 *
 * 1. The finished frame is log-encoded: 18 % grey lands at 0.40, everything up to LOG_MAX times white still fits
 *    below 1. Shown as it is, this is the flat, grey-looking image a camera records in log (the "灰片" button).
 * 2. The colour grade is a 3D LUT that maps a flat colour to the colour on screen. It is rebuilt on the CPU
 *    whenever a grade value changes (LUT_SIZE³ colours, a few milliseconds) from the parameters below, so the
 *    shader only does one texture lookup however complicated the grade is, and the same table can be saved as a
 *    .cube file and used on a flat frame in any grading software.
 *
 * The grade (one per scene, see `grade` in SCENES; every value is a number so scenes can blend):
 *   in scene light, before the tone curve
 *     exposure       stops
 *     temperature / tint, offset wheel     colour balance (a gain per channel)
 *     contrast / pivot                     around `pivot` (linear grey level); < 1 lifts the darks and holds back the lights
 *     saturation
 *   tone curve: Khronos PBR Neutral + sRGB (the same curve the viewer always had)
 *   on the finished picture
 *     lift / gamma / gain wheels           colour and level of the shadows / midtones / highlights (`m` = level)
 *     shadowSat / highlightSat             saturation of the dark / bright half only
 * A wheel is a point { x, y } in the unit disc: the direction is the hue (red to the right, green upper left,
 * blue lower left), the distance the amount.
 *
 * The character has a grade of her own (`fishGrade` of a scene): a second LUT, used where the mask says "her".
 * The mask is the alpha channel of the untouched render: her material writes 0 there, everything else 1.
 */
export const GRADE_DEFAULT = {
  exposure: 0,
  temperature: 0, tint: 0,
  contrast: 1, pivot: 0.18,
  saturation: 1,
  offset: { x: 0, y: 0 },
  lift: { x: 0, y: 0, m: 0 },
  gamma: { x: 0, y: 0, m: 0 },
  gain: { x: 0, y: 0, m: 0 },
  shadowSat: 1, highlightSat: 1,
};

export const LUT_SIZE = 33;
const LOG_A = 100;                    // steepness of the log curve
const LOG_MAX = 16;                   // brightest linear value that still fits (× white)
const LOG_K = Math.log2(LOG_MAX * LOG_A + 1);
const S3 = Math.sqrt(3) / 2;

/** Wheel point -> zero-sum [r, g, b]. */
const wheel = (w) => [w.x, -w.x / 2 + w.y * S3, -w.x / 2 - w.y * S3];
const srgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Fill `out` (Float32Array, LUT_SIZE³ × 3, red changes fastest) with the display colour of every flat colour. */
export function bakeLut(g, out) {
  const N = LUT_SIZE;
  const lin = new Float32Array(N);
  for (let i = 0; i < N; i++) lin[i] = (Math.pow(2, (i / (N - 1)) * LOG_K) - 1) / LOG_A;

  const off = wheel(g.offset);
  const balance = [off[0] + g.temperature * 0.5 + g.tint * 0.25, off[1] - g.tint * 0.5, off[2] - g.temperature * 0.5 + g.tint * 0.25];
  const gainIn = balance.map((b) => Math.pow(2, g.exposure + b));
  const contrast = g.contrast, pivot = Math.max(1e-4, g.pivot), sat = g.saturation;
  const wl = wheel(g.lift), wg = wheel(g.gamma), wn = wheel(g.gain);
  const lift = wl.map((v) => (g.lift.m + v) * 0.3);
  const invGamma = wg.map((v) => Math.pow(2, -(g.gamma.m + v)));
  const gain = wn.map((v) => Math.pow(2, g.gain.m + v));
  const sSat = g.shadowSat - 1, hSat = g.highlightSat - 1;
  const identityEnd = lift.every((v) => v === 0) && invGamma.every((v) => v === 1) && gain.every((v) => v === 1) && !sSat && !hSat;

  let o = 0;
  for (let bi = 0; bi < N; bi++) for (let gi = 0; gi < N; gi++) for (let ri = 0; ri < N; ri++) {
    // ---- scene light: balance, contrast, saturation ----
    let r = lin[ri] * gainIn[0], gr = lin[gi] * gainIn[1], b = lin[bi] * gainIn[2];
    if (contrast !== 1) {
      r = pivot * Math.pow(r / pivot, contrast); gr = pivot * Math.pow(gr / pivot, contrast); b = pivot * Math.pow(b / pivot, contrast);
    }
    if (sat !== 1) {
      const l = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      r = Math.max(0, l + (r - l) * sat); gr = Math.max(0, l + (gr - l) * sat); b = Math.max(0, l + (b - l) * sat);
    }
    // ---- tone curve: Khronos PBR Neutral ----
    const x = Math.min(r, gr, b);
    const offs = x < 0.08 ? x - 6.25 * x * x : 0.04;
    r -= offs; gr -= offs; b -= offs;
    const peak = Math.max(r, gr, b);
    if (peak >= 0.76) {
      const d = 0.24;
      const newPeak = 1 - (d * d) / (peak + d - 0.76);
      const s = newPeak / peak;
      const k = 1 - 1 / (0.15 * (peak - newPeak) + 1);
      r = r * s + (newPeak - r * s) * k; gr = gr * s + (newPeak - gr * s) * k; b = b * s + (newPeak - b * s) * k;
    }
    r = srgb(Math.min(1, Math.max(0, r))); gr = srgb(Math.min(1, Math.max(0, gr))); b = srgb(Math.min(1, Math.max(0, b)));
    // ---- finished picture: lift / gamma / gain, saturation by tone ----
    if (!identityEnd) {
      r = Math.pow(Math.max(0, gain[0] * (r + lift[0] * (1 - r))), invGamma[0]);
      gr = Math.pow(Math.max(0, gain[1] * (gr + lift[1] * (1 - gr))), invGamma[1]);
      b = Math.pow(Math.max(0, gain[2] * (b + lift[2] * (1 - b))), invGamma[2]);
      if (sSat || hSat) {
        const l = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
        const k = 1 + sSat * (1 - smooth(0, 0.5, l)) + hSat * smooth(0.5, 1, l);
        r = l + (r - l) * k; gr = l + (gr - l) * k; b = l + (b - l) * k;
      }
      r = Math.min(1, Math.max(0, r)); gr = Math.min(1, Math.max(0, gr)); b = Math.min(1, Math.max(0, b));
    }
    out[o++] = r; out[o++] = gr; out[o++] = b;
  }
  return out;
}

/** The LUT as an Adobe / Resolve .cube file: apply it to a flat frame of the viewer to get the graded picture. */
export function cubeFile(g, title = 'whale room') {
  const data = bakeLut(g, new Float32Array(LUT_SIZE ** 3 * 3));
  const lines = [`TITLE "${title}"`, '# input: the viewer\'s flat (log) picture, output: sRGB', `LUT_3D_SIZE ${LUT_SIZE}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0', ''];
  for (let i = 0; i < data.length; i += 3) lines.push(`${data[i].toFixed(6)} ${data[i + 1].toFixed(6)} ${data[i + 2].toFixed(6)}`);
  return lines.join('\n') + '\n';
}

/** A grade as a 3D texture; `set` rebuilds it only when the grade changed. */
class Lut {
  constructor() {
    const N = LUT_SIZE;
    this.rgb = new Float32Array(N ** 3 * 3);
    this.half = new Uint16Array(N ** 3 * 4);
    this.texture = new THREE.Data3DTexture(this.half, N, N, N);
    this.texture.format = THREE.RGBAFormat;
    this.texture.type = THREE.HalfFloatType;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.unpackAlignment = 1;
    this.key = '';
  }

  set(g) {
    const key = JSON.stringify(g);
    if (key === this.key) return;
    this.key = key;
    bakeLut(g, this.rgb);
    const { rgb, half } = this;
    for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
      half[j] = THREE.DataUtils.toHalfFloat(rgb[i]);
      half[j + 1] = THREE.DataUtils.toHalfFloat(rgb[i + 1]);
      half[j + 2] = THREE.DataUtils.toHalfFloat(rgb[i + 2]);
      half[j + 3] = 15360;                           // 1.0
    }
    this.texture.needsUpdate = true;
  }
}

/**
 * Replaces three.js' OutputPass: exposure -> flat log image -> LUT -> screen.
 * `mask()` returns the texture whose alpha marks the character (0 = her, 1 = everything else), or null.
 */
export class GradePass extends Pass {
  constructor(mask = () => null) {
    super();
    const N = LUT_SIZE;
    this.flat = false;                               // show the flat image without the grade
    this.mask = mask;
    this.room = new Lut();
    this.fish = new Lut();
    this.material = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, tMask: { value: null }, tLut: { value: this.room.texture }, tLutFish: { value: this.fish.texture },
        uExposure: { value: 1 }, uFlat: { value: 0 }, uMask: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        precision highp sampler3D;
        uniform sampler2D tDiffuse, tMask; uniform sampler3D tLut, tLutFish; uniform float uExposure, uFlat, uMask;
        varying vec2 vUv;
        void main() {
          vec3 c = max(texture2D(tDiffuse, vUv).rgb, 0.0) * uExposure;
          vec3 f = clamp(log2(c * ${LOG_A.toFixed(1)} + 1.0) / ${LOG_K.toFixed(6)}, 0.0, 1.0);
          vec3 at = f * ${((N - 1) / N).toFixed(6)} + ${(0.5 / N).toFixed(6)};
          vec3 graded = texture(tLut, at).rgb;
          if (uMask > 0.5) {
            float her = 1.0 - clamp(texture2D(tMask, vUv).a, 0.0, 1.0);
            if (her > 0.0) graded = mix(graded, texture(tLutFish, at).rgb, her);
          }
          gl_FragColor = vec4(mix(graded, f, uFlat), 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
    this.setGrade(GRADE_DEFAULT);
  }

  /** Rebuild the LUTs whose grade changed (cheap to call every frame). */
  setGrade(room, fish = room) {
    this.room.set(room);
    this.fish.set(fish);
  }

  render(renderer, writeBuffer, readBuffer) {
    const u = this.material.uniforms;
    const mask = this.room.key !== this.fish.key ? this.mask() : null;      // same grade for both: no need to look
    u.tDiffuse.value = readBuffer.texture;
    u.tMask.value = mask;
    u.uMask.value = mask ? 1 : 0;
    u.uExposure.value = renderer.toneMappingExposure;
    u.uFlat.value = this.flat ? 1 : 0;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.room.texture.dispose();
    this.fish.texture.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
