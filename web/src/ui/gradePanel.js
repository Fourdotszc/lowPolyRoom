import { GRADE_DEFAULT } from '../effects/grade.js';

/**
 * The grading desk: a panel with four colour wheels (overall balance, shadows, midtones, highlights), each with a
 * level slider, and sliders for the rest of the grade (see effects/grade.js for what every value does).
 * It always edits a grade of the scene that is showing: the room's, or (second tab) the character's own.
 * Edits are applied live and kept in the browser.
 *
 * `host` connects it to the viewer (`target` is 'room' or 'fish'):
 *   scene()                 name of the current scene,   label(name)  its display name
 *   get(name, target)       the grade in use (a plain object shaped like GRADE_DEFAULT)
 *   original(name, target)  the grade from config.js
 *   apply(name, target, grade, keep)  show this grade; `keep` = also remember it (false while only comparing)
 *   reset(name, target)     forget the edits
 *   edited(name, target)    whether there are edits
 *   follows(name)           whether the character still uses the room's grade in this scene
 *   setFlat(on)             show the flat picture without the grade
 *   saveCube(name, target), saveFlat(name)   downloads
 */
const WHEELS = [
  { key: 'offset', label: '整体', hint: '画面整体偏色（曝光前的白平衡）', level: 'exposure', levelLabel: '曝光', min: -2, max: 2 },
  { key: 'lift', label: '暗部', hint: 'Lift：暗部的颜色和亮度', level: 'm', levelLabel: '亮度', min: -1, max: 1 },
  { key: 'gamma', label: '中间调', hint: 'Gamma：中间调的颜色和亮度', level: 'm', levelLabel: '亮度', min: -1, max: 1 },
  { key: 'gain', label: '亮部', hint: 'Gain：亮部的颜色和亮度', level: 'm', levelLabel: '亮度', min: -1, max: 1 },
];
const SLIDERS = [
  { key: 'temperature', label: '色温', min: -1, max: 1, hint: '左冷右暖' },
  { key: 'tint', label: '色调', min: -1, max: 1, hint: '左绿右品红' },
  { key: 'contrast', label: '对比度', min: 0.4, max: 1.8 },
  { key: 'pivot', label: '对比轴心', min: 0.03, max: 0.6, hint: '对比度围绕哪个亮度展开（0.18 = 中灰）' },
  { key: 'saturation', label: '饱和度', min: 0, max: 2 },
  { key: 'shadowSat', label: '暗部饱和度', min: 0, max: 2 },
  { key: 'highlightSat', label: '亮部饱和度', min: 0, max: 2 },
];

const CSS = `
#grade { position: fixed; right: 12px; top: 56px; bottom: 84px; width: 292px; padding: 12px; box-sizing: border-box; overflow-y: auto; z-index: 4;
  border-radius: 16px; background: rgba(20, 16, 48, .78); backdrop-filter: blur(12px); border: 1px solid rgba(190, 170, 255, .22);
  color: #e9e0ff; font-size: 12px; user-select: none; display: none; }
#grade.open { display: block; }
#grade h3 { margin: 0 0 8px; font-size: 14px; font-weight: 600; display: flex; justify-content: space-between; align-items: center; }
#grade h3 small { font-weight: 400; color: #ffcf8a; }
#grade h4 { margin: 12px 0 6px; font-size: 12px; font-weight: 600; color: rgba(233, 224, 255, .7); }
#grade .row { display: flex; flex-wrap: wrap; gap: 6px; }
#grade button { border: 0; border-radius: 8px; padding: 6px 9px; font-size: 12px; color: #e9e0ff; background: rgba(255,255,255,.1); cursor: pointer; }
#grade button:hover { background: rgba(255,255,255,.18); }
#grade button.on { background: #8f76d6; color: #fff; }
#grade .wheels { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; }
#grade .wheel { text-align: center; }
#grade .wheel .name { margin-bottom: 4px; }
#grade .disc { position: relative; width: 104px; height: 104px; margin: 0 auto 4px; border-radius: 50%; cursor: crosshair; touch-action: none;
  background: radial-gradient(circle, #6e6e78 0%, rgba(110,110,120,.75) 38%, rgba(110,110,120,0) 74%),
              conic-gradient(from 90deg, #f00, #f0f, #00f, #0ff, #0f0, #ff0, #f00);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.25); }
#grade .disc::before, #grade .disc::after { content: ''; position: absolute; background: rgba(255,255,255,.22); pointer-events: none; }
#grade .disc::before { left: 50%; top: 8%; bottom: 8%; width: 1px; }
#grade .disc::after { top: 50%; left: 8%; right: 8%; height: 1px; }
#grade .dot { position: absolute; width: 10px; height: 10px; margin: -6px 0 0 -6px; border-radius: 50%; border: 1px solid #fff; background: rgba(0,0,0,.45);
  box-shadow: 0 0 0 1px rgba(0,0,0,.6); pointer-events: none; }
#grade .slider { display: grid; grid-template-columns: 76px 1fr 40px; align-items: center; gap: 6px; margin: 3px 0; }
#grade .wheel .slider { grid-template-columns: 26px 1fr 32px; gap: 3px; }
#grade .slider label { cursor: pointer; white-space: nowrap; }
#grade .slider output { text-align: right; font: 11px ui-monospace, Consolas, monospace; color: rgba(233, 224, 255, .75); }
#grade input[type=range] { width: 100%; min-width: 0; margin: 0; accent-color: #b79cf5; }
#grade textarea { width: 100%; height: 64px; box-sizing: border-box; margin-top: 6px; border-radius: 8px; border: 1px solid rgba(190,170,255,.25); background: rgba(0,0,0,.3);
  color: #d9c9ff; font: 11px/1.4 ui-monospace, Consolas, monospace; resize: vertical; user-select: text; }
#grade .note { margin-top: 6px; color: rgba(233, 224, 255, .55); line-height: 1.5; }
`;

const clone = (g) => JSON.parse(JSON.stringify(g));
const round = (v) => Math.round(v * 1000) / 1000;

/** Only the values that differ from a neutral grade, as a line for SCENES in config.js. */
export function gradeToConfig(g, key = 'grade') {
  const parts = [];
  for (const [key, def] of Object.entries(GRADE_DEFAULT)) {
    const v = g[key];
    if (typeof def === 'number') { if (round(v) !== def) parts.push(`${key}: ${round(v)}`); continue; }
    const inner = Object.keys(def).filter((k) => round(v[k]) !== def[k]).map((k) => `${k}: ${round(v[k])}`);
    if (inner.length) parts.push(`${key}: { ${inner.join(', ')} }`);
  }
  return `${key}: { ${parts.join(', ')} },`;
}

export function createGradePanel(host) {
  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: CSS }));
  const el = Object.assign(document.createElement('div'), { id: 'grade' });
  document.body.appendChild(el);
  for (const type of ['pointerdown', 'pointerup', 'click', 'wheel']) el.addEventListener(type, (e) => e.stopPropagation());

  let grade = clone(GRADE_DEFAULT);
  let target = 'room';
  let flat = false;
  const refreshers = [];
  const h = (tag, props = {}, ...children) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...children);
    return n;
  };

  function changed() {
    host.apply(host.scene(), target, grade, true);
    update();
  }

  function slider(label, hint, min, max, get, set, neutral) {
    const input = h('input', { type: 'range', min, max, step: (max - min) / 400 });
    const out = h('output');
    const name = h('label', { textContent: label, title: (hint ? hint + '。' : '') + '双击复位' });
    input.addEventListener('input', () => { set(parseFloat(input.value)); changed(); });
    name.addEventListener('dblclick', () => { set(neutral); changed(); });
    refreshers.push(() => { input.value = get(); out.textContent = get().toFixed(2); });
    return h('div', { className: 'slider' }, name, input, out);
  }

  function wheel(def) {
    const dot = h('div', { className: 'dot' });
    const disc = h('div', { className: 'disc', title: def.hint + '。拖动改变颜色，越靠外越强；双击复位' }, dot);
    // the distance from the centre is squared, so that small tints near the centre are easy to set
    const place = (e) => {
      const r = disc.getBoundingClientRect();
      let x = ((e.clientX - r.left) / r.width) * 2 - 1, y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      const d = Math.min(1, Math.hypot(x, y));
      if (d > 1e-6) { const k = (d * d) / Math.hypot(x, y); x *= k; y *= k; } else { x = 0; y = 0; }
      grade[def.key].x = x; grade[def.key].y = y;
      changed();
    };
    disc.addEventListener('pointerdown', (e) => { disc.setPointerCapture(e.pointerId); place(e); });
    disc.addEventListener('pointermove', (e) => { if (disc.hasPointerCapture(e.pointerId)) place(e); });
    disc.addEventListener('dblclick', () => { grade[def.key].x = 0; grade[def.key].y = 0; changed(); });
    refreshers.push(() => {
      const { x, y } = grade[def.key];
      const a = Math.hypot(x, y), d = Math.sqrt(a), k = a > 1e-6 ? d / a : 0;
      dot.style.left = `${50 + x * k * 50}%`;
      dot.style.top = `${50 - y * k * 50}%`;
    });
    const level = def.level === 'm'
      ? slider(def.levelLabel, '', def.min, def.max, () => grade[def.key].m, (v) => { grade[def.key].m = v; }, 0)
      : slider(def.levelLabel, '', def.min, def.max, () => grade[def.level], (v) => { grade[def.level] = v; }, 0);
    return h('div', { className: 'wheel' }, h('div', { className: 'name', textContent: def.label }), disc, level);
  }

  // ---- layout ----
  const title = h('span');
  const mark = h('small');
  const flatBtn = h('button', { textContent: '灰片', title: '只看未调色的灰片（对数编码的原始画面）' });
  const compareBtn = h('button', { textContent: '按住对比', title: '按住时显示 config.js 里原来的调色' });
  const resetBtn = h('button', { textContent: '还原', title: '丢掉这个场景的改动，回到 config.js 里的调色' });
  const zeroBtn = h('button', { textContent: '归零', title: '所有参数回到中性：灰片只过基础曲线' });
  const cubeBtn = h('button', { textContent: '导出 LUT', title: '把当前调色存成 .cube 文件（输入是灰片）' });
  const shotBtn = h('button', { textContent: '保存灰片', title: '把当前画面的灰片存成 PNG，可以拿到别的调色软件里用' });
  const text = h('textarea', { readOnly: true, spellcheck: false });
  const copyBtn = h('button', { textContent: '复制参数' });

  flatBtn.addEventListener('click', () => { flat = !flat; flatBtn.classList.toggle('on', flat); host.setFlat(flat); });
  const compare = (on) => host.apply(host.scene(), target, on ? host.original(host.scene(), target) : grade, false);
  compareBtn.addEventListener('pointerdown', (e) => { compareBtn.setPointerCapture(e.pointerId); compare(true); });
  for (const type of ['pointerup', 'pointercancel']) compareBtn.addEventListener(type, () => compare(false));
  resetBtn.addEventListener('click', () => { host.reset(host.scene(), target); refresh(); });
  zeroBtn.addEventListener('click', () => { grade = clone(GRADE_DEFAULT); changed(); });
  cubeBtn.addEventListener('click', () => host.saveCube(host.scene(), target));
  shotBtn.addEventListener('click', () => host.saveFlat(host.scene()));
  copyBtn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text.value); copyBtn.textContent = '已复制'; } catch { text.select(); copyBtn.textContent = '已选中，按 Ctrl+C'; }
    setTimeout(() => { copyBtn.textContent = '复制参数'; }, 1500);
  });

  const targets = [['room', '房间', '整个画面的调色'], ['fish', '小肥鱼', '只调她自己，不影响房间']].map(([key, label, hint]) => {
    const b = h('button', { textContent: label, title: hint });
    b.addEventListener('click', () => { target = key; refresh(); });
    return [key, b];
  });
  const note = h('div', { className: 'note' });

  el.append(
    h('h3', {}, title, mark),
    h('div', { className: 'row', style: 'margin-bottom: 6px' }, ...targets.map(([, b]) => b)),
    h('div', { className: 'row' }, flatBtn, compareBtn, resetBtn, zeroBtn),
    h('h4', { textContent: '色轮' }),
    h('div', { className: 'wheels' }, ...WHEELS.map(wheel)),
    h('h4', { textContent: '基础' }),
    ...SLIDERS.map((s) => slider(s.label, s.hint, s.min, s.max, () => grade[s.key], (v) => { grade[s.key] = v; }, GRADE_DEFAULT[s.key])),
    h('h4', { textContent: '输出' }),
    h('div', { className: 'row' }, cubeBtn, shotBtn, copyBtn),
    text,
    note,
  );

  function update() {
    const scene = host.scene();
    title.textContent = `调色台 · ${host.label(scene)}`;
    mark.textContent = host.edited(scene, target) ? '已改动' : target === 'fish' && host.follows(scene) ? '跟随房间' : '';
    for (const [key, b] of targets) b.classList.toggle('on', key === target);
    text.value = gradeToConfig(grade, target === 'fish' ? 'fishGrade' : 'grade');
    note.textContent = target === 'fish'
      ? '小肥鱼在这个场景里的单独调色；没调过时她跟着房间走，一动就独立出来。要固定下来，把上面这一行贴到 config.js 里对应的场景。'
      : '改动会实时生效并记在这个浏览器里。要固定下来，把上面这一行贴到 config.js 里对应场景的 grade。';
    for (const f of refreshers) f();
  }

  /** Load the grade of the scene that is showing (call when the scene changes). */
  function refresh() {
    grade = clone(host.get(host.scene(), target));
    update();
  }

  return {
    refresh,
    toggle() { const open = el.classList.toggle('open'); if (open) refresh(); return open; },
  };
}
