// 合成引擎：表演模型（编一声）+ 发声器（唱出来）。全部在本地跑，不需要 Python。
// ort 由调用方传入（浏览器里用 onnxruntime-web，测试时在 Node 里也用它）。
import {frames} from "./curve.js";
import {frameInputs, rng, synth} from "./dsp.js";
import {effUnits, loudness, vibrato} from "./score.js";

export class Engine {
  /** opts.perform = false：只要发声器，不加载表演模型（只播放别处编好的谱子时用，generate 不能用） */
  static async load(ort, base, fetchBytes, opts = {}) {
    const get = fetchBytes || (async p => new Uint8Array(await (await fetch(base + p)).arrayBuffer()));
    const e = new Engine();
    e.ort = ort;
    e.meta = JSON.parse(new TextDecoder().decode(await get("meta.json")));
    const opt = {executionProviders: ["wasm"]};
    e.dec = opts.perform === false ? null : await ort.InferenceSession.create(await get("perform_dec.onnx"), opt);
    e.ren = await ort.InferenceSession.create(await get("renderer.onnx"), opt);
    return e;
  }

  get moods() { return this.meta.moods; }

  cond(moods, intensity, text) {
    const ml = this.meta.moods, v = new Float32Array(ml.length + 2);
    moods.forEach((m, i) => { const j = ml.indexOf(m); if (j >= 0) v[j] = Math.max(v[j], i === 0 ? 1 : 0.5); });
    v[ml.length] = intensity - 2;
    v[ml.length + 1] = text === "哦津津" ? 1 : 0;
    return v;
  }

  /** 标准化前的 40 维向量 → [{ph, n, f0[4], ld[3]}]（与 playground.py 的 vec_to_units 一致） */
  toUnits(x, text) {
    const {units, per, f0_pts} = this.meta, nf = f0_pts.length, out = [];
    for (let u = text === "哦津津" ? 0 : 1; u < units.length; u++) {
      const b = u * per;
      out.push({ph: units[u], n: Math.max(2, Math.round(Math.exp(x[b]))),
        f0: Array.from(x.slice(b + 1, b + 1 + nf), v => Math.round(v * 1000) / 1000),
        ld: Array.from(x.slice(b + 1 + nf, b + per), v => Math.round(v * 100) / 100)});
    }
    return out;
  }

  /** 编一声：{mood, mood2, intensity 1~3, text "哦津津"|"津津", temp 随机度, seed} 或直接给 z */
  async generate({mood, mood2, intensity = 3, text = "哦津津", temp = 1, seed = 0, z}) {
    const {zdim, mu, sd} = this.meta;
    if (!z) {
      const r = rng(seed);
      z = new Float32Array(zdim);
      for (let i = 0; i < zdim; i++) {
        const u1 = Math.max(1e-12, r()), u2 = r();
        z[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * temp;
      }
    }
    const c = this.cond([mood, mood2].filter(Boolean), intensity, text);
    const T = this.ort.Tensor;
    const res = await this.dec.run({z: new T("float32", Float32Array.from(z), [1, zdim]), c: new T("float32", c, [1, c.length])});
    const xn = res.x.data, x = new Float32Array(xn.length);
    for (let i = 0; i < xn.length; i++) x[i] = xn[i] * sd[i] + mu[i];
    return {units: this.toUnits(x, text), x};
  }

  /** 神经网络部分：逐帧特征 → 谐波 / 噪声控制量 */
  async controls(fr) {
    const x = frameInputs(fr);
    const r = await this.ren.run({x: new this.ort.Tensor("float32", x, [1, fr.T, 7])});
    return {amp: r.amp.data, harm: r.harm.data, noise: r.noise.data};
  }

  frames(units) { return frames(units, this.meta); }

  /** 谱子（score.js）→ 逐帧曲线：叠上整体的音高、速度、颤音 */
  scoreFrames(score) {
    return vibrato(this.frames(effUnits(score.units, score)), score.vib);
  }

  /** 谱子 → 调好音量的 24 kHz 波形。同一份谱子（连同 seed）在哪台机器上唱出来都一样 */
  async sing(score) {
    const raw = await this.render(this.scoreFrames(score), {seed: score.seed, breath: score.breath, reverb: score.reverb});
    return loudness(raw, score.vol);
  }

  /** 逐帧曲线 → 24 kHz 波形 */
  async render(fr, opts = {}) {
    const {amp, harm, noise} = await this.controls(fr);
    return synth(this.meta, Float64Array.from(fr.f0), amp, harm, noise, opts).out;
  }
}
