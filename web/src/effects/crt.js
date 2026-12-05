import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * The security-camera look, the very last step of the picture (after the colour grade):
 *   on-screen display              corner brackets, camera name, timecode, blinking LIVE dot: burned into the picture
 *                                  before the glass, so it bends, fringes and flickers along with it
 *   focus blur                     `blur` 0..1: the lens hunting for focus after a zoom (the OSD stays sharp)
 *   motion blur                    `motion`: the smear along the view's movement while panning zoomed in
 *   curvature / barrel distortion  the screen bulges: the picture is pulled in toward the edges, the corners go black
 *   chromatic aberration           red / blue drift apart toward the edges
 *   vignette                       darker toward the edges
 *   noise / flicker                grain, faint scanlines, a slow rolling band, a small brightness wobble
 *
 * `lens` maps between where something is on the screen and where it is in the undistorted render, so that clicks
 * and things placed over the picture (her speech bubble) still line up with the room.
 */
export const CRT = {
  curve: 0.03,          // barrel strength (0 = flat)
  aberration: 0.0045,   // RGB split at the corners (in uv)
  vignette: 0.42,
  noise: 0.055,
  scanlines: 0.05,
  flicker: 0.018,
  blurRadius: 0.014,    // focus blur at blur = 1, as a fraction of the screen height
};

const ZOOM = 1 / (1 + CRT.curve);    // the middle of each edge stays on the edge

export const lens = {
  on: true,
  /** screen NDC (-1..1) -> NDC in the render (in place). */
  toScene(v) {
    if (!this.on) return v;
    const s = (1 + CRT.curve * (v.x * v.x + v.y * v.y)) * ZOOM;
    v.x *= s; v.y *= s;
    return v;
  },
  /** NDC in the render -> screen NDC (in place): the inverse of toScene, by fixed-point iteration. */
  toScreen(v) {
    if (!this.on) return v;
    let x = v.x, y = v.y;
    for (let i = 0; i < 6; i++) {
      const s = (1 + CRT.curve * (x * x + y * y)) * ZOOM;
      x = v.x / s; y = v.y / s;
    }
    v.x = x; v.y = y;
    return v;
  },
};

const pad = (n) => String(n).padStart(2, '0');
const GLOW = 'rgba(200, 220, 255, 0.55)';
const INK = 'rgba(240, 244, 255, 0.92)';

/**
 * The on-screen display, drawn with a 2D canvas. The static part (brackets, labels, LIVE dot) is redrawn only on a
 * resize or when the dot blinks; the running timecode has a small canvas of its own, so the per-frame upload is tiny.
 */
class Osd {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.tcCanvas = document.createElement('canvas');
    this.tcCtx = this.tcCanvas.getContext('2d');
    this.tcTexture = new THREE.CanvasTexture(this.tcCanvas);
    for (const t of [this.texture, this.tcTexture]) { t.premultiplyAlpha = true; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
    this.tcRect = new THREE.Vector4();          // where the timecode goes, in uv (x0, y0, x1, y1; y up)
    this.start = performance.now() - (33 * 60 + 20) * 1000;    // the tape has been running a while
    this.size = '';
    this.dot = null;
    this.tc = '';
  }

  layout() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth, H = window.innerHeight;
    const key = `${W}x${H}@${dpr}`;
    if (key === this.size) return;
    this.size = key;
    const vmin = Math.min(W, H) / 100;
    this.dpr = dpr;
    this.W = W; this.H = H;
    this.inX = Math.max(46, 7 * vmin); this.inY = Math.max(34, 5.5 * vmin);
    this.arm = 7 * vmin;
    this.font = Math.min(22, Math.max(14, 2.2 * vmin));
    this.padX = 2.4 * vmin; this.padY = 2.6 * vmin;
    this.canvas.width = Math.round(W * dpr); this.canvas.height = Math.round(H * dpr);
    this.texture.dispose();                      // the size changed: a new GPU texture
    // the timecode's own canvas, below the camera name
    const tcFont = this.font * 0.8, glow = 8;
    this.tcFont = tcFont;
    this.ctx.font = this.fontCss(tcFont);
    this.ctx.letterSpacing = `${(tcFont * 0.08).toFixed(1)}px`;     // as text() draws it
    const tw = this.ctx.measureText('00:00:00:00').width + glow * 2 + 4, th = tcFont * 1.2 + glow * 2;
    this.tcCanvas.width = Math.ceil(tw * dpr); this.tcCanvas.height = Math.ceil(th * dpr);
    this.tcTexture.dispose();
    const x0 = this.inX + this.padX - glow, y0 = this.inY + this.padY + this.font * 1.55 - glow;
    this.tcRect.set(x0 / W, 1 - (y0 + th) / H, (x0 + tw) / W, 1 - y0 / H);
    this.dot = null; this.tc = '';
  }

  fontCss(px) { return `600 ${px}px ui-monospace, "Cascadia Mono", Consolas, monospace`; }

  text(ctx, str, x, y, px, align = 'left') {
    ctx.font = this.fontCss(px);
    ctx.textAlign = align;
    ctx.textBaseline = 'top';
    ctx.letterSpacing = `${(px * 0.08).toFixed(1)}px`;
    ctx.fillStyle = INK;
    ctx.shadowColor = GLOW; ctx.shadowBlur = 6;
    ctx.fillText(str, x, y);
  }

  drawStatic(dotOn) {
    const { ctx, W, H, inX, inY, arm, padX, padY, font } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // corner brackets
    ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.shadowColor = GLOW; ctx.shadowBlur = 4;
    const l = inX + 1, r = W - inX - 1, t = inY + 1, b = H - inY - 1;
    ctx.beginPath();
    ctx.moveTo(l, t + arm); ctx.lineTo(l, t); ctx.lineTo(l + arm, t);
    ctx.moveTo(r - arm, t); ctx.lineTo(r, t); ctx.lineTo(r, t + arm);
    ctx.moveTo(l, b - arm); ctx.lineTo(l, b); ctx.lineTo(l + arm, b);
    ctx.moveTo(r - arm, b); ctx.lineTo(r, b); ctx.lineTo(r, b - arm);
    ctx.stroke();
    // labels
    this.text(ctx, 'CAM 2', inX + padX, inY + padY, font);
    this.text(ctx, 'LIVE', W - inX - padX, inY + padY, font, 'right');
    if (dotOn) {
      ctx.font = this.fontCss(font);
      const recW = ctx.measureText('LIVE').width + font * 0.24;
      const rad = font * 0.35;
      ctx.beginPath();
      ctx.arc(W - inX - padX - recW - font * 0.5 - rad, inY + padY + font * 0.45, rad, 0, Math.PI * 2);
      ctx.fillStyle = '#ff3b30'; ctx.shadowColor = '#ff3b30'; ctx.shadowBlur = 8;
      ctx.fill();
    }
    this.texture.needsUpdate = true;
  }

  drawTimecode(str) {
    const { tcCtx: ctx, tcCanvas: c, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    this.text(ctx, str, 10, 8, this.tcFont);
    this.tcTexture.needsUpdate = true;
  }

  update(now) {
    this.layout();
    const dot = now % 1000 < 500;
    if (dot !== this.dot) { this.dot = dot; this.drawStatic(dot); }
    const ms = now - this.start, s = Math.floor(ms / 1000);
    const tc = `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(Math.floor((ms % 1000) / 40))}`;
    if (tc !== this.tc) { this.tc = tc; this.drawTimecode(tc); }
  }

  dispose() { this.texture.dispose(); this.tcTexture.dispose(); }
}

export class CrtPass extends Pass {
  constructor() {
    super();
    this.blur = 0;                                 // focus blur 0..1, set from outside every frame
    this.motion = new THREE.Vector2();             // motion blur: the smear along the view's movement (uv), set from outside
    this.osd = new Osd();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null }, tOsd: { value: this.osd.texture }, tTc: { value: this.osd.tcTexture }, uTcRect: { value: this.osd.tcRect },
        uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uBlur: { value: 0 }, uMotion: { value: this.motion },
        uCurve: { value: CRT.curve }, uZoom: { value: ZOOM }, uAberration: { value: CRT.aberration },
        uVignette: { value: CRT.vignette }, uNoise: { value: CRT.noise }, uScan: { value: CRT.scanlines }, uFlicker: { value: CRT.flicker },
      },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse, tOsd, tTc; uniform vec4 uTcRect; uniform vec2 uRes, uMotion;
        uniform float uTime, uBlur, uCurve, uZoom, uAberration, uVignette, uNoise, uScan, uFlicker;
        varying vec2 vUv;

        float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }

        vec2 warp(vec2 c) { return c * (1.0 + uCurve * dot(c, c)) * uZoom; }   // c: -1..1

        // the room, the three channels a little apart; out of focus: averaged over a disc; moving: along a line
        vec3 room(vec2 uv, vec2 ca) {
          if (uBlur < 0.002 && dot(uMotion, uMotion) < 1e-8)
            return vec3(texture2D(tDiffuse, uv - ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv + ca).b);
          vec2 radius = vec2(uRes.y / uRes.x, 1.0) * uBlur * ${CRT.blurRadius.toFixed(4)};
          float spin = hash(gl_FragCoord.xy) * 6.2832, shift = hash(gl_FragCoord.yx + 7.0);
          vec3 s = vec3(0.0);
          for (int i = 0; i < 16; i++) {
            float k = (float(i) + 0.5) / 16.0;
            float a = float(i) * 2.39996 + spin;
            vec2 o = vec2(cos(a), sin(a)) * sqrt(k) * radius + uMotion * (fract(float(i) * 0.618034 + shift) - 0.5);
            s += vec3(texture2D(tDiffuse, uv - ca + o).r, texture2D(tDiffuse, uv + o).g, texture2D(tDiffuse, uv + ca + o).b);
          }
          return s / 16.0;
        }

        // the on-screen display (premultiplied): the static layer with the timecode on top
        vec4 osd(vec2 uv) {
          vec4 o = texture2D(tOsd, uv);
          vec2 t = (uv - uTcRect.xy) / (uTcRect.zw - uTcRect.xy);
          if (t.x >= 0.0 && t.y >= 0.0 && t.x <= 1.0 && t.y <= 1.0) { vec4 q = texture2D(tTc, t); o = q + o * (1.0 - q.a); }
          return o;
        }

        void main() {
          vec2 c = vUv * 2.0 - 1.0;
          vec2 w = warp(c);

          // curved screen edge: black outside, a soft rounded rim
          vec2 edge = 1.0 - abs(w);
          float px = 2.0 / min(uRes.x, uRes.y);
          float rim = smoothstep(0.0, px * 3.0, edge.x) * smoothstep(0.0, px * 3.0, edge.y);

          // the occasional line of signal jitter
          float line = floor(vUv.y * uRes.y / 3.0);
          float jitter = step(0.996, hash(vec2(line, floor(uTime * 12.0)))) * (hash(vec2(line, uTime)) - 0.5) * 0.006;
          w.x += jitter;

          // chromatic aberration: the channels are scaled apart, more toward the edges
          vec2 ca = w * dot(w, w) * uAberration;
          vec2 uv = w * 0.5 + 0.5;
          vec3 col = room(uv, ca);

          // vignette
          float v = 1.0 - uVignette * pow(dot(c * vec2(0.85, 1.0), c * vec2(0.85, 1.0)) * 0.5, 1.4);
          col *= clamp(v, 0.0, 1.0);

          // the OSD, burned in: same warp (no colour fringes), now and then a little dimmer
          float dim = 1.0 - 0.16 * step(0.94, hash(vec2(floor(uTime * 9.0), 3.0)));
          vec4 o = osd(uv) * dim;
          col = col * (1.0 - o.a) + o.rgb;

          // scanlines + a slow bright band rolling down
          float scan = 1.0 - uScan * (0.5 + 0.5 * sin(vUv.y * uRes.y * 3.14159));
          float band = smoothstep(0.0, 0.08, 0.08 - abs(fract(vUv.y * 0.6 - uTime * 0.07) - 0.5)) * 0.035;
          col = col * scan + band;

          // grain (changes every frame) and a small brightness flicker
          float n = hash(gl_FragCoord.xy + fract(uTime * 7.31) * 913.0) - 0.5;
          col += n * uNoise;
          col *= 1.0 + uFlicker * (sin(uTime * 61.0) * 0.5 + (hash(vec2(floor(uTime * 24.0), 7.0)) - 0.5));

          gl_FragColor = vec4(clamp(col, 0.0, 1.0) * rim, 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width, height) { this.material.uniforms.uRes.value.set(width, height); }

  render(renderer, writeBuffer, readBuffer /* , deltaTime, maskActive */) {
    const u = this.material.uniforms;
    const now = performance.now();
    this.osd.update(now);
    u.tDiffuse.value = readBuffer.texture;
    u.uTime.value = now / 1000 % 1000;
    u.uBlur.value = this.blur;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.osd.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
