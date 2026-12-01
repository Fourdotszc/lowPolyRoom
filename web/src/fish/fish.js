import * as THREE from 'three';
import { buildNavGrid } from './nav.js';
import { createFood } from './food.js';
import { wrapLighting, castShadows } from './lighting.js';

/**
 * 大肥鱼: a 2D sprite character standing in the 3D room (HD-2D style).
 *
 * - The sprite is a camera-facing quad (turns around Y only) that plays frame atlases made by scripts/build_sprites.py.
 * - She walks on a navigation grid that is measured from the room itself (rays cast down onto the floor).
 * - Click her: she reacts. Click the floor: she walks there. "丢饭团" mode: the click throws a rice ball instead,
 *   she walks over and eats it. When nothing happens she wanders between a few named spots.
 * - `window.__fish` exposes the same actions (goTo / play / say / throwFood) for the agent that will drive her later.
 */

const CHAR_HEIGHT = 0.8;          // metres from feet to the top of the head
const SPEED = { walk_side: 0.95, walk_front: 0.7 };
const WANDER = [7, 16];           // seconds of idling before she wanders off on her own

// Named places in the room (three.js x, z). They are snapped to the nearest walkable cell at load.
const SPOTS = {
  房间中间: [3.2, -2.4],
  椅子旁: [2.45, -2.15],
  床边: [1.35, -3.95],
  鱼缸前: [3.1, -5.05],
  扶手椅旁: [3.25, -3.6],
  书架前: [4.45, -2.9],
};

export async function createFish({ scene, camera, renderer, world, dof, lights, outsideNames, base }) {
  const meta = await (await fetch(`${base}fish/sprites.json`)).json();
  const loader = new THREE.TextureLoader();
  const anims = {};
  await Promise.all(Object.entries(meta.anims).map(async ([id, a]) => {
    const tex = await loader.loadAsync(`${base}fish/${a.file}`);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;                  // mipmaps would bleed neighbouring frames into each other
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.repeat.set(1 / meta.cols, 1 / a.rows);
    anims[id] = { ...a, tex };
  }));

  const nav = buildNavGrid(world, outsideNames);

  // --- the sprite --------------------------------------------------------------------------------------------
  const frameAspect = meta.frameW / meta.frameH;
  const charFrac = 0.86;                         // the character fills about this much of the frame height
  const H = CHAR_HEIGHT / charFrac, W = H * frameAspect;
  const geo = new THREE.PlaneGeometry(W, H);
  geo.translate(0, meta.feet * H - H / 2, 0);    // origin = feet
  const mat = new THREE.MeshStandardMaterial({
    // a faint glow of her own only keeps her from going pitch black: the lamps do the rest
    map: anims.idle.tex, emissiveMap: anims.idle.tex, emissive: 0xffffff, emissiveIntensity: 0.05,
    alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1, metalness: 0,
  });
  wrapLighting(mat);
  const sprite = new THREE.Mesh(geo, mat);
  sprite.name = 'Fish_Sprite';
  sprite.receiveShadow = true;                    // she walks into the shadows the room already casts (chair, window bars)
  sprite.userData.depthMaterial = new THREE.MeshBasicMaterial({ map: anims.idle.tex, alphaTest: 0.5, side: THREE.DoubleSide, colorWrite: false });
  dof.hidden.push(sprite);                        // the quad would write a rectangle into the focus depth ...
  dof.cutouts.push(sprite);                       // ... so it is drawn there with its alpha cut out instead

  const root = new THREE.Group();
  root.name = 'Fish';
  root.add(sprite);

  // soft round shadow under her feet
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.26, 32), new THREE.MeshBasicMaterial({
    map: blobTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
  }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(1, 0.55, 1);
  shadow.position.y = 0.004;
  root.add(shadow);
  dof.hidden.push(shadow);
  scene.add(root);

  // she casts real shadows from the room's shadow-casting lights (the lamps, the moon / sun through the window)
  const shadows = castShadows({ renderer, sprite, lights, charHeight: CHAR_HEIGHT });

  // speech bubble (HTML overlay)
  const bubble = document.createElement('div');
  bubble.id = 'fish-bubble';
  document.body.appendChild(bubble);

  const food = createFood({ scene, camera, nav, dof });

  // --- state -------------------------------------------------------------------------------------------------
  const spots = {};
  for (const [name, [x, z]] of Object.entries(SPOTS)) spots[name] = nav.snap(x, z);
  const st = {
    pos: new THREE.Vector2(...spots.房间中间), anim: 'idle', frame: 0, clock: 0, mirror: false,
    path: [], onArrive: null, once: null, idleFor: 0, wanderAfter: rand(...WANDER), bubbleUntil: 0, last: 0,
  };

  function setAnim(id) {
    if (st.anim === id) return;
    st.anim = id; st.frame = 0; st.clock = 0;
    mat.map = mat.emissiveMap = sprite.userData.depthMaterial.map = anims[id].tex;
  }

  function play(id, then) {
    if (!anims[id]) return false;
    st.path = []; st.onArrive = null; st.goingForFood = false;
    setAnim(id);
    st.once = anims[id].loop ? null : { then };
    st.idleFor = 0;
    return true;
  }

  function goTo(target, onArrive, forFood = false) {
    const to = typeof target === 'string' ? spots[target] : nav.snap(target[0], target[1]);
    if (!to) return false;
    const path = nav.findPath(st.pos.x, st.pos.y, to[0], to[1]);
    if (!path) return false;
    st.once = null;
    st.path = path.map(([x, z]) => new THREE.Vector2(x, z));
    st.onArrive = onArrive || null;
    st.goingForFood = forFood;
    st.idleFor = 0;
    return true;
  }

  function say(text, seconds = 3.5) {
    bubble.textContent = text;
    bubble.classList.add('on');
    st.bubbleUntil = st.last + seconds;
  }

  // she goes for the nearest rice ball on the floor
  function seekFood() {
    if (st.anim === 'eat' || st.goingForFood) return;
    const f = food.nearest(st.pos.x, st.pos.y);
    if (!f) return;
    const [x, z] = f.landing;
    goTo([x + 0.28, z + 0.05], () => {
      st.goingForFood = false;
      if (!food.take(f)) return seekFood();
      play('eat', () => { say(pick(['好吃！', '饭团！', '嗯嗯…还有吗'])); seekFood(); });
    }, true);
  }
  food.onLanded = () => { if (!st.once) { say(pick(['咦？', '吃的！', '是给我的吗'])); seekFood(); } };

  // --- input -------------------------------------------------------------------------------------------------
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  let throwMode = false;
  const throwBtn = document.querySelector('#ui [data-fish="throw"]');
  throwBtn?.addEventListener('click', () => { throwMode = !throwMode; throwBtn.classList.toggle('on', throwMode); document.body.classList.toggle('throwing', throwMode); });
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    // her: only the middle of the quad counts, so clicks next to her fall through to the floor
    const hitMe = ray.intersectObject(sprite)[0];
    if (hitMe && Math.abs(hitMe.uv.x - 0.5) < 0.24 && hitMe.uv.y > 0.06 && hitMe.uv.y < 0.92 && !throwMode) {
      if (st.anim !== 'eat') {
        play(pick(['happy', 'shy']));
        say(pick(['嘿嘿', '干嘛戳我～', '呀！', '在呢在呢']));
      }
      return;
    }
    const hit = ray.intersectObjects(nav.solids, false)[0];
    if (!hit || hit.point.y > 0.06 || hit.object.userData.lamp) return;   // not the floor (lamps toggle in main.js)
    if (throwMode) food.throwAt(hit.point.x, hit.point.z);
    else if (st.anim !== 'eat') goTo([hit.point.x, hit.point.z]);
  });

  // --- per frame ---------------------------------------------------------------------------------------------
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), head = new THREE.Vector3();
  function update(t) {
    const dt = Math.min(t - st.last, 0.1);
    st.last = t;
    food.update(dt);

    // walking
    if (st.path.length) {
      const next = st.path[0];
      const d = next.clone().sub(st.pos);
      const len = d.length();
      // choose side / front walk from where the step goes on screen
      tmpA.set(st.pos.x, 0, st.pos.y).project(camera);
      tmpB.set(next.x, 0, next.y).project(camera);
      const sx = tmpB.x - tmpA.x, sy = tmpB.y - tmpA.y;
      const id = -sy > Math.abs(sx) * 1.3 ? 'walk_front' : 'walk_side';
      setAnim(id);
      if (id === 'walk_side' && Math.abs(sx) > 1e-4) st.mirror = sx > 0;   // the atlas faces left
      if (id === 'walk_front') st.mirror = false;
      const step = SPEED[id] * dt;
      if (len <= step) {
        st.pos.copy(next);
        st.path.shift();
        if (!st.path.length) {
          setAnim('idle');
          const cb = st.onArrive; st.onArrive = null;
          cb?.();
        }
      } else st.pos.addScaledVector(d, step / len);
    } else if (!st.once) {
      setAnim('idle');
      st.mirror = false;
      st.idleFor += dt;
      if (food.nearest(st.pos.x, st.pos.y)) seekFood();
      else if (st.idleFor > st.wanderAfter) {
        st.wanderAfter = rand(...WANDER);
        const names = Object.keys(spots).filter((n) => Math.hypot(spots[n][0] - st.pos.x, spots[n][1] - st.pos.y) > 0.5);
        goTo(pick(names));
      }
    }

    // frames
    const a = anims[st.anim];
    st.clock += dt;
    const fpsDt = 1 / meta.fps;
    while (st.clock >= fpsDt) {
      st.clock -= fpsDt;
      st.frame++;
      if (st.frame >= a.frames) {
        if (a.loop) st.frame = 0;
        else {
          st.frame = a.frames - 1;
          const done = st.once; st.once = null;
          setAnim('idle');
          if (done?.then) done.then(); else seekFood();
          break;
        }
      }
    }
    const cur = anims[st.anim];
    const col = st.frame % meta.cols, row = Math.floor(st.frame / meta.cols);
    cur.tex.offset.set(col / meta.cols, 1 - (row + 1) / cur.rows);

    // place, face the camera (around Y only), mirror for walking right
    const y = nav.floorAt(st.pos.x, st.pos.y);
    root.position.set(st.pos.x, y, st.pos.y);
    sprite.rotation.y = Math.atan2(camera.position.x - st.pos.x, camera.position.z - st.pos.y);
    sprite.scale.x = st.mirror ? -1 : 1;
    shadows.update(dt, root.position, `${st.anim}:${st.frame}:${st.mirror}`);

    // bubble above her head
    if (st.bubbleUntil > t) {
      head.set(st.pos.x, y + CHAR_HEIGHT + 0.08, st.pos.y).project(camera);
      bubble.style.left = `${(head.x * 0.5 + 0.5) * window.innerWidth}px`;
      bubble.style.top = `${(-head.y * 0.5 + 0.5) * window.innerHeight}px`;
    } else bubble.classList.remove('on');
  }

  const api = {
    spots: Object.keys(spots),
    goTo: (where) => goTo(where),
    /** Put her somewhere at once (no walking), e.g. when she "comes home". */
    place: (where) => {
      const to = typeof where === 'string' ? spots[where] : nav.snap(where[0], where[1]);
      if (!to) return false;
      st.path = []; st.onArrive = null; st.pos.set(to[0], to[1]); st.idleFor = 0;
      return true;
    },
    play: (id) => play(id),
    say,
    throwFood: (x, z) => food.throwAt(x, z),
    get state() { return { x: +st.pos.x.toFixed(2), z: +st.pos.y.toFixed(2), anim: st.anim, walking: st.path.length > 0 }; },
    nav,
    lighting: () => shadows.debug(),
  };
  window.__fish = api;
  return { update, api };
}

function blobTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(10,6,30,0.32)');
  grad.addColorStop(0.6, 'rgba(10,6,30,0.12)');
  grad.addColorStop(1, 'rgba(10,6,30,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
