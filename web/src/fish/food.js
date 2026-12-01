import * as THREE from 'three';

/**
 * Rice balls that viewers throw into the room: they fly from the camera in an arc, bounce once and lie on the floor
 * until she picks one up.
 */
const FLIGHT = 0.9;          // seconds in the air
const MAX_ON_FLOOR = 6;

export function createFood({ scene, camera, nav, dof }) {
  const geo = riceBallGeometry();
  const rice = new THREE.MeshStandardMaterial({ color: 0xf7f3ea, roughness: 0.85 });
  const nori = new THREE.MeshStandardMaterial({ color: 0x1d2a24, roughness: 0.6 });
  const noriGeo = new THREE.BoxGeometry(0.064, 0.05, 0.072);
  noriGeo.translate(0, 0.022, 0);
  const items = [];
  const api = { onLanded: null };

  api.throwAt = (x, z) => {
    const to = nav.snap(x, z);
    if (!to) return false;
    if (items.filter((f) => f.state === 'floor').length >= MAX_ON_FLOOR) return false;
    const g = new THREE.Group();
    const body = new THREE.Mesh(geo, rice);
    const wrap = new THREE.Mesh(noriGeo, nori);
    body.castShadow = wrap.castShadow = false;
    g.add(body, wrap);
    // start just below and in front of the camera, so it looks thrown from the viewer
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const from = camera.position.clone().addScaledVector(dir, 0.35).add(new THREE.Vector3(0, -0.15, 0));
    g.position.copy(from);
    scene.add(g);
    dof.hidden.push(g);
    const item = { group: g, from, landing: to, t: 0, state: 'flying', spin: new THREE.Vector3(Math.random() * 8, 6 + Math.random() * 6, Math.random() * 4) };
    items.push(item);
    return true;
  };

  api.update = (dt) => {
    for (const f of items) {
      if (f.state === 'flying') {
        f.t = Math.min(1, f.t + dt / FLIGHT);
        const [x, z] = f.landing;
        const y = nav.floorAt(x, z);
        const k = f.t;
        f.group.position.set(THREE.MathUtils.lerp(f.from.x, x, k), THREE.MathUtils.lerp(f.from.y, y, k) + Math.sin(Math.PI * k) * 0.9, THREE.MathUtils.lerp(f.from.z, z, k));
        f.group.rotation.x += f.spin.x * dt; f.group.rotation.y += f.spin.y * dt; f.group.rotation.z += f.spin.z * dt;
        if (k >= 1) { f.state = 'bounce'; f.t = 0; }
      } else if (f.state === 'bounce') {
        f.t = Math.min(1, f.t + dt / 0.35);
        const [x, z] = f.landing;
        f.group.position.y = nav.floorAt(x, z) + Math.sin(Math.PI * f.t) * 0.08;
        f.group.rotation.set(0, f.group.rotation.y + dt * 2, 0);   // settles upright
        if (f.t >= 1) { f.state = 'floor'; api.onLanded?.(f); }
      }
    }
  };

  api.nearest = (x, z) => {
    let best = null, bestD = Infinity;
    for (const f of items) {
      if (f.state !== 'floor') continue;
      const d = Math.hypot(f.landing[0] - x, f.landing[1] - z);
      if (d < bestD) { bestD = d; best = f; }
    }
    return best;
  };

  /** She picks it up: remove it. False if somebody else's rice ball is gone already. */
  api.take = (f) => {
    const i = items.indexOf(f);
    if (i < 0) return false;
    items.splice(i, 1);
    scene.remove(f.group);
    const h = dof.hidden.indexOf(f.group);
    if (h >= 0) dof.hidden.splice(h, 1);
    return true;
  };

  return api;
}

/** A rounded triangle, extruded with a bevel: the classic onigiri shape, about 9 cm tall. */
function riceBallGeometry() {
  const s = new THREE.Shape();
  const R = 0.045, r = 0.016;
  const pts = [0, 1, 2].map((i) => {
    const a = Math.PI / 2 + (i * 2 * Math.PI) / 3;
    return new THREE.Vector2(Math.cos(a) * R, Math.sin(a) * R);
  });
  for (let i = 0; i < 3; i++) {
    const p = pts[i], prev = pts[(i + 2) % 3], next = pts[(i + 1) % 3];
    const a = p.clone().lerp(prev, r / p.distanceTo(prev)), b = p.clone().lerp(next, r / p.distanceTo(next));
    if (i === 0) s.moveTo(a.x, a.y); else s.lineTo(a.x, a.y);
    s.quadraticCurveTo(p.x, p.y, b.x, b.y);
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 4, curveSegments: 6 });
  g.translate(0, R * 0.5 + 0.012, -0.015);
  return g;
}
