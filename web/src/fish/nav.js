import * as THREE from 'three';

/**
 * Walkable floor, measured from the room: a ray is cast straight down in every 10 cm cell; the cell is floor
 * when the first thing it hits is at floor height (floor, rugs). Cells within CLEARANCE of anything else are
 * dropped, so she does not clip into furniture. Paths: A* on the grid, then shortened by line of sight.
 */
const CELL = 0.1;
const CLEARANCE = 0.2;
const FLOOR_MAX = 0.06;             // anything lower than this is something she can stand on

export function buildNavGrid(world, outsideNames) {
  const outside = new Set(outsideNames);
  const solids = [];
  world.updateMatrixWorld(true);
  world.traverse((o) => {
    if (!o.isMesh) return;
    let top = o; while (top.parent && top.parent !== world) top = top.parent;
    if (outside.has(top.name)) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.some((m) => m.transparent && m.opacity < 0.5)) return;   // glass, mist
    solids.push(o);
  });

  const box = new THREE.Box3();
  const floor = world.getObjectByName('Floor');
  box.setFromObject(floor);
  const x0 = box.min.x, z0 = box.min.z;
  const nx = Math.round((box.max.x - box.min.x) / CELL), nz = Math.round((box.max.z - box.min.z) / CELL);

  const height = new Float32Array(nx * nz);
  const raw = new Uint8Array(nx * nz);
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const from = new THREE.Vector3();
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    from.set(x0 + (i + 0.5) * CELL, 2.4, z0 + (j + 0.5) * CELL);
    ray.set(from, down);
    const hit = ray.intersectObjects(solids, false)[0];
    const k = j * nx + i;
    if (hit && hit.point.y <= FLOOR_MAX) { raw[k] = 1; height[k] = Math.max(0, hit.point.y); }
  }

  // keep a margin around furniture and walls
  const r = Math.ceil(CLEARANCE / CELL);
  const walk = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    let ok = raw[j * nx + i] === 1;
    for (let dj = -r; ok && dj <= r; dj++) for (let di = -r; ok && di <= r; di++) {
      if (di * di + dj * dj > r * r) continue;
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= nx || jj >= nz || !raw[jj * nx + ii]) ok = false;
    }
    walk[j * nx + i] = ok ? 1 : 0;
  }

  const cellOf = (x, z) => [Math.floor((x - x0) / CELL), Math.floor((z - z0) / CELL)];
  const centre = (i, j) => [x0 + (i + 0.5) * CELL, z0 + (j + 0.5) * CELL];
  const free = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && walk[j * nx + i] === 1;

  /** Nearest walkable cell centre to (x, z). */
  function snap(x, z) {
    const [ci, cj] = cellOf(x, z);
    if (free(ci, cj)) return centre(ci, cj);
    for (let rad = 1; rad < Math.max(nx, nz); rad++) {
      let best = null, bestD = Infinity;
      for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== rad || !free(ci + di, cj + dj)) continue;
        const d = di * di + dj * dj;
        if (d < bestD) { bestD = d; best = centre(ci + di, cj + dj); }
      }
      if (best) return best;
    }
    return null;
  }

  function lineFree(ax, az, bx, bz) {
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL * 0.5));
    for (let s = 0; s <= steps; s++) {
      const [i, j] = cellOf(ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps);
      if (!free(i, j)) return false;
    }
    return true;
  }

  /** A* from (ax, az) to (bx, bz); returns [[x, z], ...] without the start, or null. */
  function findPath(ax, az, bx, bz) {
    const s = cellOf(...snap(ax, az)), g = cellOf(bx, bz);
    if (!free(...g)) return null;
    const N = nx * nz, start = s[1] * nx + s[0], goal = g[1] * nx + g[0];
    const gs = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
    const open = [start];
    gs[start] = 0;
    const h = (k) => Math.hypot((k % nx) - g[0], Math.floor(k / nx) - g[1]);
    const f = new Float32Array(N).fill(Infinity);
    f[start] = h(start);
    while (open.length) {
      let bi = 0;
      for (let q = 1; q < open.length; q++) if (f[open[q]] < f[open[bi]]) bi = q;
      const cur = open.splice(bi, 1)[0];
      if (cur === goal) break;
      closed[cur] = 1;
      const ci = cur % nx, cj = Math.floor(cur / nx);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = ci + di, nj = cj + dj;
        if (!free(ni, nj) || (di && dj && (!free(ci + di, cj) || !free(ci, cj + dj)))) continue;
        const nk = nj * nx + ni;
        if (closed[nk]) continue;
        const ng = gs[cur] + (di && dj ? Math.SQRT2 : 1);
        if (ng < gs[nk]) {
          gs[nk] = ng; came[nk] = cur; f[nk] = ng + h(nk);
          if (!open.includes(nk)) open.push(nk);
        }
      }
    }
    if (start !== goal && came[goal] < 0) return null;
    const cells = [];
    for (let k = goal; k !== start && k >= 0; k = came[k]) cells.unshift(centre(k % nx, Math.floor(k / nx)));
    // string pulling: skip corners that can be seen past
    const out = [];
    let from = [ax, az];
    for (let q = 0; q < cells.length; q++) {
      const nextVisible = q + 1 < cells.length && lineFree(from[0], from[1], cells[q + 1][0], cells[q + 1][1]);
      if (!nextVisible) { out.push(cells[q]); from = cells[q]; }
    }
    return out.length ? out : [centre(...g)];
  }

  function floorAt(x, z) {
    const [i, j] = cellOf(x, z);
    if (i < 0 || j < 0 || i >= nx || j >= nz) return 0;
    return height[j * nx + i];
  }

  /** Something standing on the floor (her cat): no walking within `r` metres of (x, z). */
  function block(x, z, r) {
    const [ci, cj] = cellOf(x, z), n = Math.ceil(r / CELL);
    for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) {
      const [cx, cz] = centre(ci + di, cj + dj);
      if (Math.hypot(cx - x, cz - z) <= r && free(ci + di, cj + dj)) walk[(cj + dj) * nx + ci + di] = 0;
    }
  }

  /** ASCII map for debugging in the console: `#` blocked, `.` walkable. */
  function dump() {
    let s = '';
    for (let j = 0; j < nz; j++) { for (let i = 0; i < nx; i++) s += walk[j * nx + i] ? '.' : '#'; s += '\n'; }
    return s;
  }

  return { snap, findPath, floorAt, free: (x, z) => free(...cellOf(x, z)), block, solids, dump, size: [nx, nz] };
}
