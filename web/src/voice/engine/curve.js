// 控制点 → 逐帧曲线（与 Python 端 perform.py 的 to_frames 一致：PCHIP 插值，首尾各留静音帧）
export const PH = ["sil", "o", "j", "in"];
export const LEAD = 3, TAIL = 4, FPS = 100;

export function pchip(xs, ys) {
  const n = xs.length, h = [], d = [], m = new Array(n).fill(0);
  for (let k = 0; k < n - 1; k++) { h[k] = xs[k + 1] - xs[k]; d[k] = (ys[k + 1] - ys[k]) / h[k]; }
  if (n === 2) { m[0] = m[1] = d[0]; }
  else {
    for (let k = 1; k < n - 1; k++) {
      if (d[k - 1] * d[k] <= 0) m[k] = 0;
      else { const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1]; m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k]); }
    }
    const edge = (h0, h1, d0, d1) => {
      let v = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
      if (Math.sign(v) !== Math.sign(d0)) v = 0;
      else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(v) > 3 * Math.abs(d0)) v = 3 * d0;
      return v;
    };
    m[0] = edge(h[0], h[1], d[0], d[1]);
    m[n - 1] = edge(h[n - 2], h[n - 3], d[n - 2], d[n - 3]);
  }
  return t => {
    t = Math.min(xs[n - 1], Math.max(xs[0], t));
    let k = 0;
    while (k < n - 2 && t > xs[k + 1]) k++;
    const s = (t - xs[k]) / h[k], s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * ys[k] + (s3 - 2 * s2 + s) * h[k] * m[k] + (-2 * s3 + 3 * s2) * ys[k + 1] + (s3 - s2) * h[k] * m[k + 1];
  };
}

export const dur = u => Math.max(2, Math.round(u.n));

export function layout(us) {
  const starts = [];
  let t0 = LEAD;
  for (const u of us) { starts.push(t0); t0 += dur(u); }
  return {starts, T: t0 + TAIL};
}

/** units: [{ph, n, f0[4] 半音(相对 A4), ld[3] dB}] → 逐帧 {phone, pos, semi, loud, f0(Hz), T, starts} */
export function frames(us, meta) {
  const {starts, T} = layout(us);
  const ft = [], fv = [], lt = [], lv = [], phone = [], unit = [];
  for (let i = 0; i < LEAD; i++) { phone.push(0); unit.push(0); }
  us.forEach((u, k) => {
    const n = dur(u);
    meta.f0_pts.forEach((q, j) => { ft.push(starts[k] + q * n); fv.push(u.f0[j]); });
    meta.ld_pts.forEach((q, j) => { lt.push(starts[k] + q * n); lv.push(u.ld[j]); });
    for (let i = 0; i < n; i++) { phone.push(PH.indexOf(u.ph)); unit.push(k + 1); }
  });
  for (let i = 0; i < TAIL; i++) { phone.push(0); unit.push(us.length + 1); }
  const pf = pchip(ft, fv), pl = pchip(lt, lv);
  const semi = [], loud = [];
  for (let i = 0; i < T; i++) { semi.push(pf(i + 0.5)); loud.push(pl(i + 0.5)); }
  for (let i = 0; i < LEAD; i++) loud[i] = loud[LEAD] - 30 * (1 - i / LEAD);
  for (let j = 0; j < TAIL; j++) loud[T - TAIL + j] = loud[T - TAIL - 1] - 30 * ((j + 1) / TAIL);
  const pos = new Array(T).fill(0), cnt = {}, seen = {};
  unit.forEach(u => cnt[u] = (cnt[u] || 0) + 1);
  unit.forEach((u, i) => { seen[u] = (seen[u] || 0) + 1; pos[i] = (seen[u] - 0.5) / cnt[u]; });
  return {phone, pos, semi, loud, f0: semi.map(s => 440 * 2 ** (s / 12)), T, starts};
}
