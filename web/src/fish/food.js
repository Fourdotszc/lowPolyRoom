import * as THREE from 'three';

/**
 * Rice balls that viewers throw into the room: they fly from the camera in an arc, bounce once and lie on the floor
 * until she picks one up. Each is the rice ball of her eat clip (scripts/fish_onigiri.py): an upright picture standing
 * on the floor, turned like her (`faceAt`) and lit like her (`ball.make`, see fish.js), so when she starts eating and
 * the one drawn at her feet takes its place, nothing changes.
 */
const FLIGHT = 0.9;          // seconds in the air
const MAX_ON_FLOOR = 6;

/**
 * `ball`: { w, h: its size in metres, make(): { mesh, place(item) } }: a new picture of it, and a hook called every
 * frame with each rice ball (fish.js keeps its lighting in step). `faceAt(x, z)`: which way she faces there.
 * `mirrorFor(x, z)`: whether she will eat a rice ball landing there mirrored (she walks to it from the left): decided
 * when it is thrown, so it is mirrored the same way all along and matches the one drawn at her feet when she eats it.
 */
export function createFood({ scene, camera, nav, dof, ball, faceAt, mirrorFor = () => false }) {
  const items = [];
  const api = { onLanded: null };

  /**
   * Throw one at (x, z). `id`: the host's id for it (a live page: the host has already decided it lands, so no limit
   * here). `landed`: put it straight on the floor (a page joining while it lies there).
   */
  api.throwAt = (x, z, { id = null, landed = false } = {}) => {
    const to = nav.snap(x, z);
    if (!to) return false;
    if (id === null && items.filter((f) => f.state === 'floor').length >= MAX_ON_FLOOR) return false;
    const g = new THREE.Group();                 // at the middle of its bottom edge
    const pic = ball.make();
    pic.mesh.position.y = ball.h / 2;            // the picture spins about its middle while it flies
    g.add(pic.mesh);
    // start just below and in front of the camera, so it looks thrown from the viewer
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const from = camera.position.clone().addScaledVector(dir, 0.35).add(new THREE.Vector3(0, -0.15 - ball.h / 2, 0));
    g.position.copy(from);
    scene.add(g);
    dof.hidden.push(g);                          // not the plain quad in the focus depth ...
    if (pic.mesh.userData.depthMaterial) dof.cutouts.push(pic.mesh);   // ... its picture
    const mirror = mirrorFor(to[0], to[1]);
    pic.mesh.scale.x = mirror ? -1 : 1;
    const item = { id, group: g, pic, from, landing: to, mirror, t: 0, state: 'flying', spin: (Math.random() < 0.5 ? -1 : 1) * (8 + Math.random() * 6) };
    if (landed) { item.state = 'floor'; g.position.set(to[0], nav.floorAt(to[0], to[1]), to[1]); }
    items.push(item);
    return item;
  };

  api.update = (dt) => {
    for (const f of items) {
      const [x, z] = f.landing;
      if (f.state === 'flying') {
        f.t = Math.min(1, f.t + dt / FLIGHT);
        const y = nav.floorAt(x, z);
        const k = f.t;
        f.group.position.set(THREE.MathUtils.lerp(f.from.x, x, k), THREE.MathUtils.lerp(f.from.y, y, k) + Math.sin(Math.PI * k) * 0.9, THREE.MathUtils.lerp(f.from.z, z, k));
        f.pic.mesh.rotation.z += f.spin * dt;
        if (k >= 1) { f.state = 'bounce'; f.t = 0; f.tilt = f.pic.mesh.rotation.z; }
      } else if (f.state === 'bounce') {
        f.t = Math.min(1, f.t + dt / 0.35);
        f.group.position.y = nav.floorAt(x, z) + Math.sin(Math.PI * f.t) * 0.08;
        // settles upright: the nearest whole turn
        const upright = Math.round(f.tilt / (2 * Math.PI)) * 2 * Math.PI;
        f.pic.mesh.rotation.z = THREE.MathUtils.lerp(f.tilt, upright, f.t * f.t * (3 - 2 * f.t));
        if (f.t >= 1) { f.state = 'floor'; f.pic.mesh.rotation.z = 0; api.onLanded?.(f); }
      }
      f.group.rotation.y = faceAt(f.group.position.x, f.group.position.z);
      f.pic.place(f);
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

  api.has = (f) => items.includes(f);
  api.byId = (id) => items.find((f) => f.id === id) || null;
  /** All gone (a live page taking the host's list instead). */
  api.clear = () => { for (const f of [...items]) api.take(f); };
  api.items = items;

  /** She picks it up: remove it. False if somebody else's rice ball is gone already. */
  api.take = (f) => {
    const i = items.indexOf(f);
    if (i < 0) return false;
    items.splice(i, 1);
    scene.remove(f.group);
    f.pic.mesh.material.dispose();
    const h = dof.hidden.indexOf(f.group);
    if (h >= 0) dof.hidden.splice(h, 1);
    const c = dof.cutouts.indexOf(f.pic.mesh);
    if (c >= 0) dof.cutouts.splice(c, 1);
    f.pic.mesh.userData.depthMaterial?.dispose();
    return true;
  };

  return api;
}
