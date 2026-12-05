import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * The security-camera look, the very last step of the picture (after the colour grade):
 *   on-screen display              corner brackets, camera name, timecode, blinking LIVE dot: burned into the picture
 *                                  before the glass, so it bends, fringes and flickers along with it
 *   focus blur                     `blur` -1..1 (the sign: which side of the focus): soft, and the picture breathes a
 *                                  little with the focus; bright spots spread into bright discs, like a lens (bokeh).
 *                                  The OSD stays sharp
 *   motion blur                    `motion`: the smear along the view's movement while panning
 *   shake                          `shake`: the pan / tilt motors' vibration, the picture jittering under the OSD
 *   autofocus box                  `af` (middle, half size; uv), `afColor` (rgb, strength): corner brackets on her face,
 *                                  part of the OSD
 *   render stats                   `stats` ({ fps, tris, calls, pr }): bottom left the pixel ratio as a filled tag over
 *                                  FPS, bottom right TRIS over CALLS, like a camcorder's viewfinder
 *   data panels                    `panels` ({ left, right }: [{ title, rows: [[label, value, filled?]] }]): columns
 *                                  of boxed headings and label / value rows down the sides, like a monitoring HUD
 *   zoom scale                     a ruler along the bottom: 1x ... `zoomMax` x in fine ticks, and a pointer at `zoom`
 *   curvature / barrel distortion  the screen bulges: the picture is pulled in toward the edges, the corners go black
 *   chromatic aberration           red / blue drift apart toward the edges
 *   vignette                       darker toward the edges
 *   auto exposure                  a tiny pass meters the picture (centre-weighted) into a 1x1 target and adapts to it,
 *                                  stopping down fast when it gets brighter and opening up slowly when it gets darker:
 *                                  turn to the lamp and the room sinks, turn away and it comes back
 *   sensor                         the gain from the exposure, the shadows crushed onto a dirty dark floor, highlights
 *                                  bleaching to white and clipping flat; noise grows in the dark and with the gain,
 *                                  with colour speckles in the shadows
 *   noise / flicker                faint scanlines, a slow rolling band, a small brightness wobble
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
  blurRadius: 0.014,    // focus blur at |blur| = 1, as a fraction of the screen height
  breathing: 0.008,     // the picture grows / shrinks this much as the focus moves (focus breathing)
  bokeh: 4,             // out of focus, bright spots weigh this much more: they spread into bright discs
  bokehRim: 0.6,        // the discs' rims this much brighter than their middles
  // auto exposure: gain = (key / metered) ^ strength, within [min, max]; seconds to adapt to a darker / brighter view.
  // The key is per scene, what the meter reads at the scene's own view, so each grade is left as it was made there
  exposure: { keys: { night: 0.26, dusk: 0.41, day: 0.42, fog: 0.35 }, key: 0.3, strength: 0.85, min: 0.55, max: 1.8, open: 1.6, close: 0.45 },
  black: 0.035,         // the sensor's black clip: shadow detail below this is gone ...
  pedestal: 0.028,      // ... and black sits this far up, a dirty dark grey rather than black
  bleach: 0.75,         // near clipping, colours wash toward white this much
  chromaNoise: 0.7,     // colour speckles in the shadows, relative to the grain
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
    this.arm = 12 * vmin;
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
    // the zoom ruler, along the bottom in the middle, just above the button panel: fine ticks rising from
    // a base line, 1x and the top zoom at its ends, and a small pointer above it at the current zoom
    const panel = document.getElementById('ui')?.getBoundingClientRect();
    const base = Math.round(Math.min(H - this.inY - this.padY, panel?.height ? panel.top - 16 : Infinity)) + 0.5;
    const span = Math.round(Math.min(W * 0.36, 420));
    this.zs = { font: this.font * 0.62, left: Math.round(W / 2 - span / 2), right: Math.round(W / 2 + span / 2), base,
      tip: base - 12 - 4, markW: 8, markH: 6 };             // the pointer: its tip, width and height (CSS px)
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
    this.drawZoomScale(ctx);
    // labels
    this.text(ctx, 'CAM 2', inX + padX, inY + padY, font);
    this.text(ctx, 'LIVE', W - inX - padX, inY + padY, font, 'right');
    this.drawStats(ctx);
    this.drawPanels(ctx);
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

  /** The render stats in the bottom corners, two lines each (redrawn with the blinking dot, twice a second). */
  drawStats(ctx) {
    const s = this.stats;
    if (!s) return;
    const { W, H, inX, inY, padX, padY } = this;
    const px = this.font * 0.8, low = H - inY - padY - px, high = low - px * 1.55;   // the two lines' tops
    const x = inX + padX, xr = W - inX - padX;
    // bottom left: the pixel ratio as a filled tag, its letters cut out of it; the frame rate under it
    const tag = `${s.pr.toFixed(2)}x`, sp = px * 0.08, bx = px * 0.3, by = px * 0.2;
    ctx.font = this.fontCss(px); ctx.letterSpacing = `${sp.toFixed(1)}px`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    const tw = ctx.measureText(tag).width - sp;
    ctx.fillStyle = INK; ctx.shadowColor = GLOW; ctx.shadowBlur = 4;
    ctx.fillRect(x, high - by, tw + bx * 2, px + by * 2);
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out'; ctx.shadowBlur = 0; ctx.fillStyle = '#000';
    ctx.fillText(tag, x + bx, high + px * 0.04);
    ctx.restore();
    this.text(ctx, `FPS ${s.fps}`, x, low, px);
    // bottom right: what the GPU draws each frame
    this.text(ctx, `TRIS ${s.tris}K`, xr, high, px, 'right');
    this.text(ctx, `CALLS ${s.calls}`, xr, low, px, 'right');
  }

  /**
   * The data panels down the left (under the timecode) and the right (under LIVE): each section a heading in an
   * outlined box, then label / value rows, a value either plain or as a filled tag with its letters cut out. Flat,
   * with only a faint dark shadow so it still reads over the bright day scene. Redrawn with the dot, twice a second.
   */
  drawPanels(ctx) {
    const p = this.panels;
    if (!p) return;
    const { W, inX, inY, padX, padY, font } = this;
    const px = Math.max(10, font * 0.56), row = Math.round(px * 1.75), w = Math.round(Math.min(250, Math.max(170, W * 0.2)));
    const top = Math.round(inY + padY + font * 3.8);
    ctx.save();
    ctx.font = this.fontCss(px); ctx.letterSpacing = `${(px * 0.06).toFixed(1)}px`;
    ctx.textBaseline = 'middle'; ctx.lineWidth = 1;
    const column = (sections, x0) => {
      let y = top;
      for (const sec of sections) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'; ctx.shadowBlur = 2;
        ctx.strokeStyle = INK; ctx.strokeRect(x0 + 0.5, y + 0.5, w, row - 3);
        ctx.fillStyle = INK; ctx.textAlign = 'left';
        ctx.fillText(sec.title, x0 + px * 0.6, y + (row - 3) / 2 + 1);
        y += row + 3;
        for (const [label, value, filled] of sec.rows) {
          const mid = y + row / 2;
          ctx.fillStyle = 'rgba(240, 244, 255, 0.72)'; ctx.textAlign = 'left';
          ctx.fillText(label, x0 + px * 0.6, mid);
          const v = String(value);
          if (filled) {
            const tw = ctx.measureText(v).width, bx = px * 0.4;
            ctx.fillStyle = INK;
            ctx.fillRect(x0 + w - tw - bx * 2, mid - px * 0.72, tw + bx * 2, px * 1.44);
            ctx.save();
            ctx.globalCompositeOperation = 'destination-out'; ctx.shadowBlur = 0; ctx.fillStyle = '#000'; ctx.textAlign = 'right';
            ctx.fillText(v, x0 + w - bx, mid + 1);
            ctx.restore();
          } else {
            ctx.fillStyle = INK; ctx.textAlign = 'right';
            ctx.fillText(v, x0 + w, mid + 1);
          }
          y += row;
        }
        y += row * 0.7;
      }
    };
    if (p.left) column(p.left, Math.round(inX + padX));
    if (p.right) column(p.right, Math.round(W - inX - padX - w));
    ctx.restore();
  }

  /** Where zoom `z` sits on the ruler (CSS px from the left). */
  zoomX(z) {
    const k = (z - 1) / Math.max(this.zoomMax - 1, 1e-3);
    return this.zs.left + (this.zs.right - this.zs.left) * k;
  }

  drawZoomScale(ctx) {
    const { zs } = this, step = 0.05, n = Math.round((this.zoomMax - 1) / step);
    ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.shadowBlur = 0;       // flat, no glow
    ctx.beginPath();
    ctx.moveTo(zs.left, zs.base); ctx.lineTo(zs.right + 1, zs.base);
    for (let i = 0; i <= n; i++) {                       // tall at whole steps, medium at halves, short between
      const x = Math.round(this.zoomX(1 + i * step)) + 0.5;
      ctx.moveTo(x, zs.base); ctx.lineTo(x, zs.base - (i % 20 === 0 ? 12 : i % 10 === 0 ? 8 : 4));
    }
    ctx.stroke();
    ctx.font = this.fontCss(zs.font);
    ctx.textBaseline = 'alphabetic';
    ctx.letterSpacing = `${(zs.font * 0.08).toFixed(1)}px`;
    ctx.fillStyle = INK;
    const gap = zs.font * 0.7;
    ctx.textAlign = 'right'; ctx.fillText('1x', zs.left - gap, zs.base);
    ctx.textAlign = 'left'; ctx.fillText(`${this.zoomMax}x`, zs.right + gap, zs.base);
  }

  update(now, zoomMax = 4) {
    if (zoomMax !== this.zoomMax) { this.zoomMax = zoomMax; this.size = ''; }   // a new scale: redraw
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
    this.blur = 0;                                 // focus error -1..1 (0 = sharp), set from outside every frame
    this.motion = new THREE.Vector2();             // motion blur: the smear along the view's movement (uv), set from outside
    this.shake = new THREE.Vector2();              // the picture's offset from motor vibration (uv), set from outside
    this.af = new THREE.Vector4();                 // the autofocus box: middle x, y, half width, half height (uv, y up)
    this.afColor = new THREE.Vector4();            // ... its colour and strength (w = 0: no box)
    this.zoom = 1;                                 // the zoom now, for the marker on the zoom scale
    this.zoomMax = 4;                              // ... and the top of the scale
    this.stats = null;                             // { fps, tris (thousands), calls, pr }, shown in the bottom corners
    this.panels = null;                            // { left, right }: the data panels down the sides (see drawPanels)
    this.osd = new Osd();
    this.metered = 0;                              // when the exposure was last metered (ms)
    this.exposureKey = CRT.exposure.key;           // the brightness the auto exposure aims for (set from outside, per scene)
    // the auto exposure meter: centre-weighted average brightness (in linear light) of the picture, adapted over time, in a 1x1
    // float target (two, ping-ponged: each frame reads the last one)
    this.meter = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false }));
    this.meterMaterial = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, tPrev: { value: null }, uOpen: { value: 0 }, uClose: { value: 0 } },
      vertexShader: /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse, tPrev; uniform float uOpen, uClose;
        void main() {
          float s = 0.0, ws = 0.0;
          for (int i = 0; i < 12; i++) for (int j = 0; j < 12; j++) {
            vec2 p = (vec2(float(i), float(j)) + 0.5) / 12.0;
            float w = exp(-dot(p - 0.5, p - 0.5) * 6.0);        // centre-weighted, like a camera's meter
            vec3 c = texture2D(tDiffuse, p).rgb;
            s += pow(dot(c, vec3(0.3, 0.59, 0.11)), 2.2) * w; ws += w;   // in linear light: a lamp pulls hard
          }
          float now = pow(s / ws, 1.0 / 2.2), prev = texture2D(tPrev, vec2(0.5)).r;
          gl_FragColor = vec4(prev <= 0.0 ? now : mix(prev, now, now > prev ? uClose : uOpen), 0.0, 0.0, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.meterQuad = new FullScreenQuad(this.meterMaterial);
    const ae = CRT.exposure;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null }, tOsd: { value: this.osd.texture }, tTc: { value: this.osd.tcTexture }, uTcRect: { value: this.osd.tcRect },
        uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uBlur: { value: 0 }, uMotion: { value: this.motion }, uShake: { value: this.shake },
        uAf: { value: this.af }, uAfColor: { value: this.afColor }, uZoomMark: { value: new THREE.Vector4() },
        uCurve: { value: CRT.curve }, uZoom: { value: ZOOM }, uAberration: { value: CRT.aberration },
        uVignette: { value: CRT.vignette }, uNoise: { value: CRT.noise }, uScan: { value: CRT.scanlines }, uFlicker: { value: CRT.flicker },
        tExposure: { value: this.meter[0].texture }, uKey: { value: CRT.exposure.key },
      },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse, tOsd, tTc; uniform vec4 uTcRect, uAf, uAfColor, uZoomMark; uniform vec2 uRes, uMotion, uShake;
        uniform float uTime, uBlur, uCurve, uZoom, uAberration, uVignette, uNoise, uScan, uFlicker;
        uniform sampler2D tExposure; uniform float uKey;
        varying vec2 vUv;

        float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }

        vec2 warp(vec2 c) { return c * (1.0 + uCurve * dot(c, c)) * uZoom; }   // c: -1..1

        // the room, the three channels a little apart. Out of focus: averaged over a disc, and the picture breathes
        // with the focus. Moving: smeared along a line.
        vec3 room(vec2 uv, vec2 ca) {
          uv += uShake;
          float b = abs(uBlur);
          if (b < 0.002 && dot(uMotion, uMotion) < 1e-8)
            return vec3(texture2D(tDiffuse, uv - ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv + ca).b);
          uv = 0.5 + (uv - 0.5) * (1.0 - uBlur * ${CRT.breathing.toFixed(4)});
          vec2 radius = vec2(uRes.y / uRes.x, 1.0) * b * ${CRT.blurRadius.toFixed(4)};
          float spin = hash(gl_FragCoord.xy) * 6.2832, shift = hash(gl_FragCoord.yx + 7.0);
          // bokeh, the way a lens blurs: a bright point spreads into a disc and stays bright (its light is spread, not
          // lost), and the disc's rim is a little brighter than its middle
          float bokeh = ${CRT.bokeh.toFixed(2)} * min(1.0, b * 3.0), ring = ${CRT.bokehRim.toFixed(2)} * min(1.0, b * 3.0);
          vec3 s = vec3(0.0); float ws = 0.0;
          for (int i = 0; i < 24; i++) {
            float k = (float(i) + 0.5) / 24.0;
            float a = float(i) * 2.39996 + spin;
            vec2 o = vec2(cos(a), sin(a)) * sqrt(k) * radius + uMotion * (fract(float(i) * 0.618034 + shift) - 0.5);
            vec3 c = vec3(texture2D(tDiffuse, uv - ca + o).r, texture2D(tDiffuse, uv + o).g, texture2D(tDiffuse, uv + ca + o).b);
            float w = (1.0 + bokeh * smoothstep(0.55, 1.0, dot(c, vec3(0.3, 0.59, 0.11)))) * (1.0 + ring * (k - 0.5));
            s += c * w; ws += w;
          }
          return s / ws;
        }

        // the on-screen display (premultiplied): the static layer with the timecode on top
        vec4 osd(vec2 uv) {
          vec4 o = texture2D(tOsd, uv);
          vec2 t = (uv - uTcRect.xy) / (uTcRect.zw - uTcRect.xy);
          if (t.x >= 0.0 && t.y >= 0.0 && t.x <= 1.0 && t.y <= 1.0) { vec4 q = texture2D(tTc, t); o = q + o * (1.0 - q.a); }
          return o;
        }

        // the zoom ruler's pointer (premultiplied): a small solid triangle pointing down at the ruler, no glow
        vec4 zoomMark(vec2 uv) {
          vec2 q = (uv - uZoomMark.xy) * uRes, s = uZoomMark.zw * uRes;   // from the tip (px), half width / height
          float side = (abs(q.x) * s.y - s.x * q.y) / length(s.yx);
          float a = 1.0 - smoothstep(-0.6, 0.6, max(q.y - s.y, side));
          return vec4(vec3(0.94, 0.96, 1.0) * a, a);
        }

        // the autofocus box (premultiplied): four corner brackets with a faint glow
        vec4 afBox(vec2 uv) {
          if (uAfColor.a <= 0.0) return vec4(0.0);
          vec2 p = abs(uv - uAf.xy) * uRes, hs = uAf.zw * uRes;     // device pixels from its middle; half size
          vec2 d = p - hs;
          float sd = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);   // distance to the rectangle's outline
          float lw = max(1.5, uRes.y * 0.0021), arm = min(hs.x, hs.y) * 0.38;
          float corner = step(hs.x - arm, p.x) * step(hs.y - arm, p.y);
          float a = (1.0 - smoothstep(lw * 0.5 - 0.7, lw * 0.5 + 0.7, abs(sd))) + 0.3 * exp(-abs(sd) / (lw * 1.5));
          a = clamp(a, 0.0, 1.0) * corner * uAfColor.a;
          return vec4(uAfColor.rgb * a, a);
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

          // the sensor. The auto exposure's gain ...
          float metered = max(texture2D(tExposure, vec2(0.5)).r, 1e-3);
          float gain = clamp(pow(uKey / metered, ${ae.strength.toFixed(3)}), ${ae.min.toFixed(3)}, ${ae.max.toFixed(3)});
          col *= gain;
          // ... highlights washing out to white, then clipping flat ...
          float peak = max(max(col.r, col.g), col.b);
          col = min(mix(col, vec3(peak), smoothstep(0.8, 1.05, peak) * ${CRT.bleach.toFixed(3)}), 1.0);
          // ... the shadows crushed onto a dirty dark floor ...
          col = ${CRT.pedestal.toFixed(4)} + (1.0 - ${CRT.pedestal.toFixed(4)}) * max(col - ${CRT.black.toFixed(4)}, 0.0) / (1.0 - ${CRT.black.toFixed(4)});
          // ... and noise: worst in the dark and the more it amplifies, colour speckles in the shadows, in cells of
          // about one pixel of a 1080-line camera
          float luma = dot(col, vec3(0.3, 0.59, 0.11));
          vec2 cell = floor(gl_FragCoord.xy / max(1.0, uRes.y / 1080.0)) + fract(uTime * 7.31) * 913.0;
          float dark = (1.0 - luma) * (1.0 - luma);
          float amp = uNoise * (0.3 + 1.3 * dark) * sqrt(gain);
          vec3 speck = vec3(hash(cell + 1.7), hash(cell + 5.3), hash(cell + 9.1)) - 0.5;
          col += (hash(cell) - 0.5) * amp + speck * amp * ${CRT.chromaNoise.toFixed(3)} * dark;

          // the OSD, burned in: same warp (no colour fringes), now and then a little dimmer
          float dim = 1.0 - 0.16 * step(0.94, hash(vec2(floor(uTime * 9.0), 3.0)));
          vec4 o = osd(uv), f = afBox(uv), m = zoomMark(uv);
          o = f + o * (1.0 - f.a);
          o = (m + o * (1.0 - m.a)) * dim;
          col = col * (1.0 - o.a) + o.rgb;

          // scanlines + a slow bright band rolling down
          float scan = 1.0 - uScan * (0.5 + 0.5 * sin(vUv.y * uRes.y * 3.14159));
          float band = smoothstep(0.0, 0.08, 0.08 - abs(fract(vUv.y * 0.6 - uTime * 0.07) - 0.5)) * 0.035;
          col = col * scan + band;

          // a small brightness flicker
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
    this.osd.stats = this.stats; this.osd.panels = this.panels;
    this.osd.update(now, this.zoomMax);
    const { zs, W, H } = this.osd;               // the pointer: its tip at the zoom on the ruler (uv, y up)
    u.uZoomMark.value.set(this.osd.zoomX(Math.min(this.zoom, this.zoomMax)) / W, 1 - zs.tip / H,
      zs.markW / 2 / W, zs.markH / H);
    u.tDiffuse.value = readBuffer.texture;
    // meter the exposure: blend toward this frame's brightness, at the rate for the direction it moved
    const dt = Math.min(0.1, (now - (this.metered || now)) / 1000);
    this.metered = now;
    const [prev, next] = this.meter;
    const mu = this.meterMaterial.uniforms;
    mu.tDiffuse.value = readBuffer.texture; mu.tPrev.value = prev.texture;
    mu.uOpen.value = 1 - Math.exp(-dt / CRT.exposure.open); mu.uClose.value = 1 - Math.exp(-dt / CRT.exposure.close);
    renderer.setRenderTarget(next);
    this.meterQuad.render(renderer);
    this.meter = [next, prev];
    u.tExposure.value = next.texture;
    u.uKey.value = this.exposureKey;
    u.uTime.value = now / 1000 % 1000;
    u.uBlur.value = this.blur;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  /** Debug: the metered brightness and the gain it gives (reads the GPU back; not for every frame). */
  exposure(renderer) {
    const px = new Float32Array(4);
    renderer.readRenderTargetPixels(this.meter[0], 0, 0, 1, 1, px);
    const ae = CRT.exposure;
    return { metered: px[0], gain: Math.min(ae.max, Math.max(ae.min, (this.exposureKey / Math.max(px[0], 1e-3)) ** ae.strength)) };
  }

  dispose() {
    for (const t of this.meter) t.dispose();
    this.meterMaterial.dispose(); this.meterQuad.dispose();
    this.osd.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
