// 一声叫声的「谱子」：每个音的控制点 + 整体参数。桌面程序、网页、DSH 插件都用这一份。
//   {units: [{ph, n, f0[4], ld[3]}], shift, speed, vib, breath, reverb, vol, seed}
// 谱子只有几百字节，可以存下来、经网络发给别的机器，在那边用同一个发声器唱出一模一样的一声。
import {FPS, LEAD, TAIL, dur} from "./curve.js";

/** 各参数的范围（界面上旋钮、滑块的范围）和默认值 */
export const RANGE = {
  shift: [-12, 12, 0],        // 半音
  speed: [0.5, 2, 1],
  vib: [0, 1.2, 0],           // 半音
  breath: [0, 2.5, 1],
  reverb: [0, 3, 1],
  vol: [0, 32, 21],           // dB
  f0: [-14, 22],              // 半音（相对 A4）
  ld: [-65, 0],               // dB
  n: [2, 200],                // 帧
};
export const MAX_UNITS = 12;
export const MAX_SECS = 4;
const PHONES = ["o", "j", "in"];

const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));
export const clampF = v => clamp(v, RANGE.f0);
export const clampL = v => clamp(v, RANGE.ld);
const param = (v, r) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, r) : r[2]);

/** 旋钮的「音高 / 速度」不改动原始数据，只在显示和发声时叠加上去 */
export function effUnits(units, {shift = 0, speed = 1} = {}) {
  return units.map(u => ({ph: u.ph, n: u.n / speed, f0: u.f0.map(v => v + shift), ld: u.ld}));
}

/** 颤音：在逐帧音高上叠一个 5.5 Hz 的正弦，开头 0.08 秒后渐入。直接改 fr */
export function vibrato(fr, vib) {
  if (!(vib > 0)) return fr;
  for (let i = 0; i < fr.T; i++) {
    const t = i / FPS, env = Math.max(0, Math.min(1, (t - 0.08) / 0.15));
    fr.semi[i] += vib * env * Math.sin(2 * Math.PI * 5.5 * t);
    fr.f0[i] = 440 * 2 ** (fr.semi[i] / 12);
  }
  return fr;
}

/** 音量：整体放大 volDb，超过 0.8 的部分柔和地压住，不会爆音 */
export function loudness(w, volDb = RANGE.vol[2]) {
  const k = 10 ** (volDb / 20), y = new Float32Array(w.length);
  for (let i = 0; i < w.length; i++) {
    const v = w[i] * k, a = Math.abs(v);
    y[i] = a <= 0.8 ? v : Math.sign(v) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  }
  return y;
}

/** 波形（已经调好音量的）→ 16 位单声道 wav 文件的字节 */
export function wavBytes(w, sr) {
  const n = w.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const s = (o, str) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, w[i])) * 32767, true);
  return new Uint8Array(buf);
}

/** 谱子有多长（秒），算上速度和首尾的静音帧 */
export function scoreSecs(score) {
  const us = effUnits(score.units, score);
  return (LEAD + TAIL + us.reduce((s, u) => s + dur(u), 0)) / FPS;
}

// ---------- 一键操作：直接改 units，返回操作之后选中的是第几个音 ----------
const copy = us => JSON.parse(JSON.stringify(us));
const ramp = (u, amt, pts) => pts.forEach((q, j) => u.f0[j] = clampF(u.f0[j] + amt * (q - pts[0]) / (pts.at(-1) - pts[0])));
export const OPS = {
  longer: (us, k) => { us[k].n = Math.min(RANGE.n[1], Math.round(dur(us[k]) * 1.4)); return k; },
  shorter: (us, k) => { us[k].n = Math.max(RANGE.n[0], Math.round(dur(us[k]) * 0.7)); return k; },
  stress: (us, k) => { const u = us[k]; u.f0 = u.f0.map(v => clampF(v + 2)); u.ld = u.ld.map(v => clampL(v + 4)); return k; },
  soft: (us, k) => { const u = us[k]; u.f0 = u.f0.map(v => clampF(v - 1.5)); u.ld = u.ld.map(v => clampL(v - 4)); return k; },
  rise: (us, k, meta) => { ramp(us[k], 5, meta.f0_pts); return k; },
  fall: (us, k, meta) => { ramp(us[k], -5, meta.f0_pts); return k; },
  del: (us, k) => { if (us.length > 1) { us.splice(k, 1); k = Math.min(k, us.length - 1); } return k; },
  /** 加个鲸：把最后一个「鲸」（j + in）再来一遍 */
  addjin: (us) => {
    let j = -1;
    for (let k = us.length - 2; k >= 0; k--) if (us[k].ph === "j" && us[k + 1].ph === "in") { j = k; break; }
    const pair = j >= 0 ? copy(us.slice(j, j + 2)) : [
      {ph: "j", n: 15, f0: [6, 6, 6, 6], ld: [-35, -30, -20]}, {ph: "in", n: 16, f0: [6, 6, 6, 5], ld: [-20, -22, -26]}];
    us.push(...pair);
    return us.length - 1;
  },
  /** 加 / 去开头的「哦」 */
  toggleo: (us, k) => {
    if (us[0].ph === "o") { if (us.length > 1) { us.shift(); k = Math.max(0, k - 1); } return k; }
    const f = us[0].f0[0];
    us.unshift({ph: "o", n: 23, f0: [f - 2, f - 1, f, f], ld: [-24, -18, -20]});
    return 0;
  },
};

/**
 * 检查一份不知道哪来的谱子（网络上收到的、文件里读的），数值都收进范围里，返回一份干净的；
 * 不像谱子（没有音、音素不认识、控制点个数不对、太长）返回 null。
 */
export function cleanScore(raw, meta) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.units)) return null;
  if (!raw.units.length || raw.units.length > MAX_UNITS) return null;
  const nf = meta.f0_pts.length, nl = meta.ld_pts.length;
  const nums = (a, n) => Array.isArray(a) && a.length === n && a.every(v => typeof v === "number" && Number.isFinite(v));
  const units = [];
  for (const u of raw.units) {
    if (!u || !PHONES.includes(u.ph) || typeof u.n !== "number" || !Number.isFinite(u.n)) return null;
    if (!nums(u.f0, nf) || !nums(u.ld, nl)) return null;
    units.push({ph: u.ph, n: clamp(u.n, RANGE.n), f0: u.f0.map(clampF), ld: u.ld.map(clampL)});
  }
  const score = {units, seed: Number.isFinite(raw.seed) ? raw.seed >>> 0 : 0};
  for (const k of ["shift", "speed", "vib", "breath", "reverb", "vol"]) score[k] = param(raw[k], RANGE[k]);
  return scoreSecs(score) <= MAX_SECS ? score : null;
}

/** 发出去之前把数值取整到够用的位数，谱子更短 */
export function packScore(score) {
  const r = (v, k) => Math.round(v * k) / k;
  const out = {units: score.units.map(u => ({ph: u.ph, n: r(u.n, 10), f0: u.f0.map(v => r(v, 100)), ld: u.ld.map(v => r(v, 10))})), seed: score.seed >>> 0};
  for (const k of ["shift", "speed", "vib", "breath", "reverb", "vol"]) if (score[k] != null && score[k] !== RANGE[k][2]) out[k] = r(score[k], 100);
  return out;
}
