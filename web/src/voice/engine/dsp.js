// DDSP 发声的信号处理部分（神经网络之后的固定公式），逐行对应 Python 端 ddsp.py 的 Renderer.forward：
//   谐波：80 个正弦振荡器，频率 = f0 的整数倍，超过奈奎斯特的去掉
//   噪声：白噪声做 STFT（n_fft 512，hop 240，hann 窗，reflect 补边），每帧乘上滤波器形状，再 iSTFT
//   混响：和一段可学习的脉冲响应做卷积，按 wet 比例加回去

// ---------- 原地复数 FFT（基 2） ----------
function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** 可复现的随机数（mulberry32） */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 神经网络的输入：每帧 [音素 one-hot ×4, 音素内位置, log2(f0/440), (响度+30)/20] */
export function frameInputs(fr) {
  const T = fr.T, x = new Float32Array(T * 7);
  for (let t = 0; t < T; t++) {
    const o = t * 7;
    x[o + fr.phone[t]] = 1;
    x[o + 4] = fr.pos[t];
    x[o + 5] = Math.log2(Math.max(50, fr.f0[t])) - Math.log2(440);
    x[o + 6] = (fr.loud[t] + 30) / 20;
  }
  return x;
}

/**
 * amp[T], harm[T*K], noise[T*M]：神经网络输出；f0[T]：Hz。
 * opts.phase0 / opts.wn 可以直接给定（核对用），否则由 opts.seed 生成。
 */
export function synth(meta, f0, amp, harm, noise, opts = {}) {
  const {sr: SR, hop: HOP, n_harm: K, n_noise: M} = meta;
  const T = f0.length, N = T * HOP;
  const rand = rng(opts.seed ?? 0);
  const phase0 = opts.phase0 ?? rand() * 2 * Math.PI;
  let wn = opts.wn;
  if (!wn) { wn = new Float32Array(N); for (let i = 0; i < N; i++) wn[i] = rand() * 2 - 1; }

  // 谐波幅度：去掉超过奈奎斯特的，重新归一化
  const ha = new Float64Array(T * K);
  for (let t = 0; t < T; t++) {
    let s = 0;
    for (let k = 0; k < K; k++) { const v = f0[t] * (k + 1) < SR / 2 - 200 ? harm[t * K + k] : 0; ha[t * K + k] = v; s += v; }
    for (let k = 0; k < K; k++) ha[t * K + k] = amp[t] * ha[t * K + k] / (s + 1e-7);
  }
  // 逐采样：线性插值（align_corners）+ 相位累加 + 谐波求和（用递推算 sin(kθ)）
  const y = new Float64Array(N);
  const scale = (T - 1) / (N - 1);
  let phase = 0;
  for (let n = 0; n < N; n++) {
    const s = n * scale, i0 = Math.floor(s), i1 = Math.min(i0 + 1, T - 1), a = s - i0;
    phase += 2 * Math.PI * (f0[i0] * (1 - a) + f0[i1] * a) / SR;
    const th = phase + phase0, c2 = 2 * Math.cos(th);
    let sPrev = 0, sCur = Math.sin(th), acc = 0;
    const b0 = i0 * K, b1 = i1 * K;
    for (let k = 0; k < K; k++) {
      acc += sCur * (ha[b0 + k] * (1 - a) + ha[b1 + k] * a);
      const sNext = c2 * sCur - sPrev; sPrev = sCur; sCur = sNext;
    }
    y[n] = acc;
  }

  // 噪声：STFT → 乘滤波器 → iSTFT
  const NF = 512, HALF = NF / 2, BINS = HALF + 1, F = T + 1;
  const breath = opts.breath ?? 1;      // 气声：噪声部分整体放大 / 缩小
  const win = new Float64Array(NF);
  for (let i = 0; i < NF; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NF);
  const padded = new Float64Array(N + NF);
  for (let i = 0; i < N + NF; i++) {
    let j = i - HALF;
    if (j < 0) j = -j; else if (j >= N) j = 2 * (N - 1) - j;   // reflect
    padded[i] = wn[j];
  }
  const ola = new Float64Array(N + NF), env = new Float64Array(N + NF);
  const re = new Float64Array(NF), im = new Float64Array(NF), mag = new Float64Array(BINS);
  for (let m = 0; m < F; m++) {
    const o = m * HOP;
    for (let i = 0; i < NF; i++) { re[i] = padded[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    // 滤波器：65 个频带线性插值到 257 个频点（align_corners），最后一帧沿用倒数第二帧
    const t = Math.min(m, T - 1), base = t * M;
    for (let b = 0; b < BINS; b++) {
      const s = b * (M - 1) / (BINS - 1), j0 = Math.floor(s), j1 = Math.min(j0 + 1, M - 1), a = s - j0;
      mag[b] = (noise[base + j0] * (1 - a) + noise[base + j1] * a) * breath;
    }
    for (let b = 0; b < BINS; b++) { re[b] *= mag[b]; im[b] *= mag[b]; }
    for (let b = 1; b < HALF; b++) { re[NF - b] = re[b]; im[NF - b] = -im[b]; }
    im[0] = 0; im[HALF] = 0;
    fft(re, im, true);
    for (let i = 0; i < NF; i++) { ola[o + i] += re[i] * win[i]; env[o + i] += win[i] * win[i]; }
  }
  for (let n = 0; n < N; n++) {
    const e = env[n + HALF];
    y[n] += e > 1e-11 ? ola[n + HALF] / e : 0;
  }

  // 混响：FFT 卷积
  const ir = meta.ir, L = ir.length;
  let nfft = 1;
  while (nfft < N + L) nfft <<= 1;
  const ar = new Float64Array(nfft), ai = new Float64Array(nfft), br = new Float64Array(nfft), bi = new Float64Array(nfft);
  ar.set(y);
  for (let i = 0; i < L; i++) br[i] = ir[i];
  fft(ar, ai); fft(br, bi);
  for (let i = 0; i < nfft; i++) { const r = ar[i] * br[i] - ai[i] * bi[i]; ai[i] = ar[i] * bi[i] + ai[i] * br[i]; ar[i] = r; }
  fft(ar, ai, true);
  const out = new Float32Array(N);
  const wet = meta.wet * (opts.reverb ?? 1);   // 混响量
  for (let n = 0; n < N; n++) out[n] = Math.max(-1, Math.min(1, y[n] + wet * ar[n]));
  return {out, phase0, wn};
}
