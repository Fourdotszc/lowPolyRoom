import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * HD-2D style depth of field (+ vignette).
 *
 * 1. Depth pre-pass: the scene is rendered once more into a depth texture. Glass, rain, fog cards and other
 *    see-through things are hidden for that pass, so what lies behind them keeps its own depth.
 * 2. Gather blur at HALF resolution: every pixel looks at a disc of neighbours (golden-angle spiral). A neighbour
 *    contributes when its own circle of confusion is large enough to reach this pixel, so blurry foreground
 *    objects bleed over sharp ones and bright points turn into soft bokeh discs. Alpha stores how blurry the result is.
 * 3. Composite at full resolution: sharp image where things are in focus, the blurred one elsewhere, then the
 *    vignette. (The colour grade of the scene comes last, after the bloom: see effects/grade.js.)
 *    In toon mode (`toon` > 0, see effects/toon.js) this pass also draws the ink outline (wherever the depth has a
 *    step or a crease, and only where the image is in focus) and adds the toon grade: more saturation, tinted darks.
 *
 * Focus is defined in metres from the camera: everything within `range` of `focus` is sharp, blur then grows
 * to its maximum over `falloff` metres.
 */
const COMMON = /* glsl */ `
  #include <packing>
  uniform sampler2D tDepth, tCutMask;
  uniform float uNear, uFar, uFocus, uRange, uFalloff;
  varying vec2 vUv;
  // a cut-out drawn nearer than it is (the character and her rice balls, see fish.js NEAR_PULL) writes by how much into
  // tCutMask's alpha (its view-space position times that): its real distance comes back by dividing by it
  float dist(vec2 uv) {
    float z = -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar);
    float k = texture2D(tCutMask, uv).a;
    return k > 0.004 ? z / k : z;
  }
  float coc(float z) { return clamp((abs(z - uFocus) - uRange) / uFalloff, 0.0, 1.0); }
`;
const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export class DofPass extends Pass {
  constructor(scene, camera, { maxBlur = 0.016, vignette = 0.55 } = {}, toon = {}) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.hidden = [];                       // objects skipped in the depth pre-pass
    this.cutouts = [];                      // alpha-tested sprites: drawn into the depth pre-pass with userData.depthMaterial
    this.depthTarget = new THREE.WebGLRenderTarget(1, 1, { depthTexture: new THREE.DepthTexture(1, 1), depthBuffer: true });
    this.blurTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.depthMaterial = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.focus = { focus: 3, range: 0.8, falloff: 2.5 };
    this.blurEnabled = true;
    this.toon = 0;                          // 0 = PBR ... 1 = toon: outline + toon grade (set every frame)
    this.source = null;                     // the untouched render this pass last read (its alpha is the sprite mask, see effects/grade.js)

    const shared = {
      tDepth: { value: this.depthTarget.depthTexture },
      uNear: { value: camera.near }, uFar: { value: camera.far },
      uFocus: { value: 3 }, uRange: { value: 0.8 }, uFalloff: { value: 2.5 },
      uAspect: { value: 1 },
      // cut-outs with a colour-writing depthMaterial write into the pre-pass's alpha the factor their view-space
      // position was scaled by to draw them nearer (1: not pulled), so that is undone when their depth is read
      tCutMask: { value: this.depthTarget.texture },
    };
    this.shared = shared;

    this.gatherMaterial = new THREE.ShaderMaterial({
      uniforms: { ...shared, tColor: { value: null }, uMaxBlur: { value: maxBlur } },   // blur radius as a fraction of the screen height
      vertexShader: VERT,
      fragmentShader: COMMON + /* glsl */ `
        uniform sampler2D tColor; uniform float uMaxBlur, uAspect;
        void main() {
          float zc = dist(vUv);
          float cc = coc(zc);
          vec3 acc = texture2D(tColor, vUv).rgb;
          float wsum = 1.0;
          float blur = cc;
          // per-pixel rotation of the sample spiral hides banding
          float rot = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          const int N = 48;
          for (int i = 1; i <= N; i++) {
            float fi = float(i);
            float r = sqrt(fi / float(N));
            float a = fi * 2.39996323 + rot;
            vec2 uv = vUv + vec2(cos(a) / uAspect, sin(a)) * r * uMaxBlur;
            float zs = dist(uv);
            float cs = coc(zs);
            // the neighbour's blur disc must reach this pixel; things behind a sharp pixel must not leak over it
            float w = smoothstep(r - 0.08, r + 0.08, cs);
            w *= zs > zc + 0.05 ? smoothstep(r - 0.08, r + 0.08, cc) : 1.0;
            vec3 s = texture2D(tColor, uv).rgb;
            w *= 1.0 + 0.6 * max(max(s.r, s.g), s.b);            // let highlights dominate -> rounder bokeh
            acc += s * w;
            blur += cs * w;
            wsum += w;
          }
          gl_FragColor = vec4(acc / wsum, blur / wsum);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.gatherQuad = new FullScreenQuad(this.gatherMaterial);

    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: { ...shared, tColor: { value: null }, tBlur: { value: this.blurTarget.texture }, uBlurOn: { value: 1 },
        uTexel: { value: new THREE.Vector2(1, 1) }, uVignette: { value: vignette },
        uToon: { value: 0 }, uPixel: { value: new THREE.Vector2(1, 1) },
        uOutline: { value: toon.outline ?? 0 }, uOutlineWidth: { value: toon.outlineWidth ?? 1 },
        uOutlineNear: { value: toon.outlineNear ?? 1e6 }, uOutlineMin: { value: toon.outlineMin ?? 1 }, uMinWidth: { value: 1 }, uOutlineColor: { value: new THREE.Color(toon.outlineColor ?? '#000000') },
        uToonSaturation: { value: toon.saturation ?? 1 }, uToonShadow: { value: new THREE.Color(toon.shadowTint ?? '#000000') }, uToonLift: { value: toon.shadowLift ?? 0 } },
      vertexShader: VERT,
      fragmentShader: COMMON + /* glsl */ `
        uniform sampler2D tColor; uniform sampler2D tBlur;
        uniform float uBlurOn, uVignette; uniform vec2 uTexel;
        uniform float uToon, uOutline, uOutlineWidth, uOutlineNear, uOutlineMin, uMinWidth, uToonSaturation, uToonLift; uniform vec2 uPixel; uniform vec3 uOutlineColor, uToonShadow;
        // 1 / distance is linear across a flat surface on screen, so its second difference is zero there and
        // jumps at silhouettes (a step) and at creases (a kink)
        // The line gets thinner with distance: full width up to uOutlineNear metres, then in proportion to 1 / distance
        // (like a line of fixed size in the scene), down to uOutlineMin of the width. A line cannot be drawn thinner
        // than one screen pixel, so beyond that point it fades instead.
        float edge(vec2 uv) {
          vec2 o = uPixel * uOutlineWidth;
          float zc = dist(uv);
          // the line belongs to the nearest surface around this pixel: that one's distance sets the width
          float zn = min(zc, min(min(dist(uv - vec2(o.x, 0.0)), dist(uv + vec2(o.x, 0.0))), min(dist(uv - vec2(0.0, o.y)), dist(uv + vec2(0.0, o.y)))));
          float w = uOutlineWidth * clamp(uOutlineNear / zn, uOutlineMin, 1.0);
          float fade = min(1.0, w / uMinWidth);
          o = uPixel * max(w, uMinWidth);
          float c = 1.0 / zc;
          float h = 1.0 / dist(uv - vec2(o.x, 0.0)) + 1.0 / dist(uv + vec2(o.x, 0.0)) - 2.0 * c;
          float v = 1.0 / dist(uv - vec2(0.0, o.y)) + 1.0 / dist(uv + vec2(0.0, o.y)) - 2.0 * c;
          float e = (abs(h) + abs(v)) / c;
          return smoothstep(0.012, 0.045, e) * fade * (1.0 - smoothstep(25.0, 60.0, zc));
        }
        void main() {
          vec3 col = texture2D(tColor, vUv).rgb;
          float sharp = 1.0;
          if (uBlurOn > 0.5) {
            // 5-tap tent over the half-resolution blur removes the remaining sampling grain
            vec4 b = texture2D(tBlur, vUv) * 2.0;
            b += texture2D(tBlur, vUv + uTexel * vec2( 1.0,  1.0));
            b += texture2D(tBlur, vUv + uTexel * vec2(-1.0,  1.0));
            b += texture2D(tBlur, vUv + uTexel * vec2( 1.0, -1.0));
            b += texture2D(tBlur, vUv + uTexel * vec2(-1.0, -1.0));
            b /= 6.0;
            // mild blur keeps most of the full-resolution image; only strong blur relies on the half-res one
            float k = smoothstep(0.02, 0.4, max(coc(dist(vUv)), b.a));
            col = mix(col, b.rgb, k);
            sharp = 1.0 - smoothstep(0.0, 0.5, k);
          }
          if (uToon > 0.0) col *= mix(vec3(1.0), uOutlineColor, edge(vUv) * uOutline * uToon * sharp);
          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(vec3(lum), col, mix(1.0, uToonSaturation, uToon));
          col += uToonShadow * (uToonLift * uToon * exp(-lum * 8.0));
          vec2 q = vUv - 0.5;
          float v = 1.0 - smoothstep(0.32, 0.86, length(q * vec2(1.0, 1.15)));
          col *= mix(1.0, v, uVignette);
          gl_FragColor = vec4(col, 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.compositeQuad = new FullScreenQuad(this.compositeMaterial);
  }

  setSize(width, height) {
    const hw = Math.max(1, Math.ceil(width / 2)), hh = Math.max(1, Math.ceil(height / 2));
    this.depthTarget.setSize(width, height);
    this.blurTarget.setSize(hw, hh);
    this.shared.uAspect.value = width / height;
    this.compositeMaterial.uniforms.uTexel.value.set(1 / hw, 1 / hh);
    const px = Math.max(1, height / 900);                                     // one "outline pixel": 1 px on a 900 px high screen
    this.compositeMaterial.uniforms.uPixel.value.set(px / width, px / height);
    this.compositeMaterial.uniforms.uMinWidth.value = 1 / px;                 // one real pixel, in outline pixels
  }

  /** Smoothly approach the wanted focus settings. */
  update(dt, wanted) {
    const k = 1 - Math.exp(-dt * 5);
    for (const key of ['focus', 'range', 'falloff']) this.focus[key] += (wanted[key] - this.focus[key]) * k;
  }

  render(renderer, writeBuffer, readBuffer) {
    const s = this.shared;
    const { scene, camera } = this;
    this.source = readBuffer.texture;
    s.uNear.value = camera.near;
    s.uFar.value = camera.far;
    s.uFocus.value = this.focus.focus;
    s.uRange.value = this.focus.range;
    s.uFalloff.value = this.focus.falloff;
    const outline = this.toon > 0 && this.compositeMaterial.uniforms.uOutline.value > 0;
    if (this.blurEnabled || outline) {            // both need the depth of the scene
      const prev = { override: scene.overrideMaterial, vis: this.hidden.map((o) => o.visible), background: scene.background };
      for (const o of this.hidden) o.visible = false;
      scene.overrideMaterial = this.depthMaterial;
      scene.background = null;                       // it would fill the colour (tCutMask) with alpha 1 everywhere
      renderer.setRenderTarget(this.depthTarget);
      renderer.getClearColor(this._clear ||= new THREE.Color());
      const clearAlpha = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);           // alpha 0: no cut-out here (tCutMask); render() clears again with it
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setClearColor(this._clear, clearAlpha);
      scene.overrideMaterial = prev.override;
      scene.background = prev.background;
      this.hidden.forEach((o, i) => { o.visible = prev.vis[i]; });
      if (this.cutouts.length) {               // the override material has no alpha: cut-out sprites would be rectangles
        const autoClear = renderer.autoClear;
        renderer.autoClear = false;
        for (const o of this.cutouts) {
          if (!o.visible) continue;
          const m = o.material;
          o.material = o.userData.depthMaterial;
          renderer.render(o, camera);
          o.material = m;
        }
        renderer.autoClear = autoClear;
      }
    }
    if (this.blurEnabled) {
      this.gatherMaterial.uniforms.tColor.value = readBuffer.texture;
      renderer.setRenderTarget(this.blurTarget);
      this.gatherQuad.render(renderer);
    }
    this.compositeMaterial.uniforms.tColor.value = readBuffer.texture;
    this.compositeMaterial.uniforms.uBlurOn.value = this.blurEnabled ? 1 : 0;
    this.compositeMaterial.uniforms.uToon.value = this.toon;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.compositeQuad.render(renderer);
  }

  dispose() {
    this.depthTarget.dispose();
    this.blurTarget.dispose();
    this.gatherMaterial.dispose();
    this.compositeMaterial.dispose();
    this.gatherQuad.dispose();
    this.compositeQuad.dispose();
  }
}
