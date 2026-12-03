import * as THREE from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { buildNavGrid } from './nav.js';
import { createFood } from './food.js';
import { wrapLighting, castShadows, keyLight } from './lighting.js';
import { createMachine, POSES } from './machine.js';

/**
 * 大肥鱼: a 2D sprite character standing in the 3D room (HD-2D style).
 *
 * - The sprite is a camera-facing quad (turns around Y only) that plays frame atlases made by scripts/build_sprites.py.
 * - She walks on a navigation grid that is measured from the room itself (rays cast down onto the floor).
 * - Click her: she reacts. Click the floor: she walks there. ?fish=new: click the bed, sofa or chair: she jumps up and sits on it. "丢饭团" mode: the click throws a rice ball instead,
 *   she walks over and eats it. When nothing happens she wanders between a few named spots.
 * - `window.__fish` exposes the same actions (goTo / play / say / throwFood) for the agent that will drive her later.
 */

const SCALE = 1.2;                // her size: 1 = 0.8 m tall. Walking speed and the shadow scale with it
const CHAR_HEIGHT = 0.8 * SCALE;  // metres from feet to the top of the head
const SPEED = { walk_side: 0.95 * SCALE, walk_front: 0.7 * SCALE };
const WANDER = [7, 16];           // seconds of idling before she wanders off on her own

// ?fish=h3: preview her own varsity-jacket animations (MiniMax H3, scripts/fish_h3.py). Only idle and the click
// reactions exist in that outfit so far, so she doesn't wander off on her own there (walking is still the maid set).
// ?fish=new: the NewSetting.png character with her full set (stand / sit / lie / sleep / phone / furniture...),
// driven by the animation state machine in machine.js (see docs/fish_state_machine.md).
const MODES = {
  h3: { alias: { idle: 'idle_h3' }, click: ['jump_h3', 'jump_heart_h3'], wander: false },
  // the NewSetting character: every animation comes from her own set (new_*), driven by the state machine in
  // machine.js. speed: her pitter-patter steps are short, she covers little ground per second.
  new: { alias: {}, click: [], wander: true, speed: 0.4 * SCALE, machine: true, only: (id) => id.startsWith('new_') },
};
const MODE = MODES[new URLSearchParams(location.search).get('fish')] || { alias: {}, click: ['happy', 'shy'], wander: true };
MODE.only ||= (id) => !id.startsWith('new_');     // only load the atlases this mode plays
const IDLE = MODE.machine ? POSES.stand.idle : (MODE.alias.idle || 'idle');

// where she can jump up and sit (three.js x, z of the seat; `approach`: where she stands facing it, back to the
// camera). The seat height is measured at load with a ray straight down. `parts`: the room objects that count as
// that seat when clicked (?fish=new: click one and she goes and sits on it). `cushion`: the meshes she sits ON, which
// she is drawn in front of; everything else of the seat (armrests, frame, a throw over the arm) keeps its real depth
// and covers her where it is nearer the camera, as it would a real person sitting in it. `arms`: armrests (objects of
// their own in room.glb) of which the one on the camera's side is drawn wholly in front of her while she sits there.
const SEATS = {
  bed: { seat: [1.75, -4.75], approach: [1.6, -3.95], parts: /^(Bed_|Knit_Throw|Whale_Plush)/, cushion: /^(Bed_|Knit_Throw)/ },
  sofa: { seat: [4.12, -4.40], approach: [3.75, -3.85], parts: /^Armchair/, cushion: /^Armchair_(2|Book)/ },
  chair: { seat: [1.64, -2.12], approach: [1.27, -1.75], parts: /^Desk_Chair/, cushion: /^Desk_Chair_Cushions/,
    arms: /^Desk_Chair_Arm_/ },
};
const SEAT_FRONT = 0.18;          // up on a seat: how far in front of the seat point her bottom edge goes (see update)
const NORMAL_STRENGTH = 1.5;       // how much the normal maps (scripts/fish_normals.py) bend her lighting; __fish.normals(k)
const FLAT_NORMAL = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);   // for clips without one
FLAT_NORMAL.needsUpdate = true;
const CAT = null;                // [x, z] of the cat once there is one: then she goes and pets it now and then
const ALIAS = MODE.alias;
const CLICK_REACTIONS = MODE.click;

// Named places in the room (three.js x, z). They are snapped to the nearest walkable cell at load.
const SPOTS = {
  房间中间: [3.2, -2.4],
  椅子旁: [2.45, -2.15],
  床边: [1.35, -3.95],
  鱼缸前: [3.1, -5.05],
  扶手椅旁: [3.25, -3.6],
  书架前: [4.45, -2.9],
};

export async function createFish({ scene, camera, renderer, world, dof, lights, outsideNames, base, outdoorIndoors }) {
  const meta = await (await fetch(`${base}fish/sprites.json`)).json();
  // ImageBitmaps, decoded once off the main thread: an <img> texture is decoded again on the main thread every time
  // it is uploaded (~60 ms per atlas: a stall each time she starts a clip whose atlas was freed, see evict)
  const loader = new THREE.ImageBitmapLoader().setOptions({ imageOrientation: 'flipY', premultiplyAlpha: 'none' });
  // the new character's atlases as KTX2 (Basis ETC1S, scripts/fish_ktx2.py): kept compressed on the GPU (BC7 on
  // desktop), ~4x less video memory than decoded images, transcoded in workers (public/basis: three's transcoder)
  const ktx2 = MODE.machine ? new KTX2Loader().setTranscoderPath(`${base}basis/`).detectSupport(renderer) : null;
  const anims = {};
  // Where a frame of an atlas is: every atlas texture knows its cell size as a fraction of the texture (u, v), its
  // columns, and which way its rows run. ImageBitmaps are flipped when decoded (rows bottom-up, as three.js expects);
  // KTX2 textures can't be flipped on upload, so their rows run top-down and the texture coordinates are turned over.
  function layout(tex, u, v, cols, down) {
    tex.userData.cell = { u, v, cols, down };
    tex.repeat.set(u, down ? -v : v);
    tex.generateMipmaps = false;                  // mipmaps would bleed neighbouring frames into each other
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    return tex;
  }
  function showFrame(tex, f) {
    const { u, v, cols, down } = tex.userData.cell, col = f % cols, row = Math.floor(f / cols);
    tex.offset.set(col * u, down ? (row + 1) * v : 1 - (row + 1) * v);
  }
  async function loadKtx2(file, w, h, cols) {
    const tex = await ktx2.loadAsync(`${base}fish/${file}`);
    return layout(tex, w / tex.image.width, h / tex.image.height, cols, true);   // padded to 4 px: sizes from the file
  }
  async function loadNormals(a) {
    const ntex = new THREE.Texture(await loader.loadAsync(`${base}fish/${a.normal}`));
    ntex.flipY = false; ntex.needsUpdate = true;
    return layout(ntex, 1 / (a.cols || meta.cols), 1 / a.rows, a.cols || meta.cols, false);
  }
  await Promise.all(Object.entries(meta.anims).filter(([id]) => MODE.only(id)).map(async ([id, a]) => {
    const cols = a.cols || meta.cols;
    let tex;
    if (a.ktx2 && ktx2) tex = await loadKtx2(a.ktx2, a.w, a.h, cols);
    else {
      tex = new THREE.Texture(await loader.loadAsync(`${base}fish/${a.file}`));
      tex.flipY = false;                          // flipped when decoded (imageOrientation): rows as with an <img>
      tex.needsUpdate = true;
      tex.colorSpace = THREE.SRGBColorSpace;
      layout(tex, 1 / cols, 1 / a.rows, cols, false);
    }
    anims[id] = { ...a, tex, ntex: null };
  }));
  // a.normal: a normal map in the same layout (scripts/fish_normals.py), so she is lit as a round figure and gets her
  // rim light. ~85 MB for all clips, so she doesn't wait for them: they come in afterwards, a few at a time, and until
  // a clip's map is there it is lit flat (the flat 1 x 1 map, see update)
  (async () => {
    const todo = Object.values(anims).filter((a) => a.normal);
    const next = async () => { for (let a; (a = todo.shift());) a.ntex = await loadNormals(a).catch(() => null); };
    await Promise.all([next(), next(), next()]);
  })();
  // metres per canvas pixel: the standing height on the keyed canvas is CHAR_HEIGHT
  const MPC = CHAR_HEIGHT / (meta.standPx || 266.67);

  const nav = buildNavGrid(world, outsideNames);

  // --- the sprite --------------------------------------------------------------------------------------------
  const frameAspect = meta.frameW / meta.frameH;
  const charFrac = meta.charFrac || 0.86;        // the character fills about this much of the frame height
  const H = CHAR_HEIGHT / charFrac, W = H * frameAspect;
  const geo = new THREE.PlaneGeometry(W, H);
  geo.translate(0, meta.feet * H - H / 2, 0);    // origin = feet
  // animations with a box of their own (the new character's): a quad of that size, placed around the same origin
  for (const a of Object.values(anims)) {
    if (!a.box) continue;
    const [l, t, r, b] = a.box;                   // canvas px around the feet (x right, y down)
    a.geo = new THREE.PlaneGeometry((r - l) * MPC, (b - t) * MPC);
    a.geo.translate(((l + r) / 2) * MPC, (-(t + b) / 2) * MPC, 0);
  }
  const mat = new THREE.MeshStandardMaterial({
    // a faint glow of her own only keeps her from going pitch black: the lamps do the rest
    map: anims[IDLE].tex, emissiveMap: anims[IDLE].tex, emissive: 0xffffff, emissiveIntensity: 0.05,
    alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1, metalness: 0,
    // always a normal map (a flat one for clips without their own): switching clips never recompiles the shader.
    // The quad has no tangents, so three.js derives them from the screen: mirrored, the map's left/right flips with her.
    normalMap: FLAT_NORMAL, normalScale: new THREE.Vector2(NORMAL_STRENGTH, NORMAL_STRENGTH),
  });
  const light = wrapLighting(mat, { outdoor: outdoorIndoors });
  const updateKey = keyLight({ lights, camera, uniforms: light });
  const sprite = new THREE.Mesh(geo, mat);
  sprite.name = 'Fish_Sprite';
  sprite.receiveShadow = true;                    // she walks into the shadows the room already casts (chair, window bars)
  sprite.userData.depthMaterial = new THREE.MeshBasicMaterial({ map: anims[IDLE].tex, alphaTest: 0.5, side: THREE.DoubleSide, colorWrite: false });
  dof.hidden.push(sprite);                        // the quad would write a rectangle into the focus depth ...
  dof.cutouts.push(sprite);                       // ... so it is drawn there with its alpha cut out instead

  const root = new THREE.Group();
  root.name = 'Fish';
  root.add(sprite);

  // soft round shadow under her feet
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.26 * SCALE, 32), new THREE.MeshBasicMaterial({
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
    pos: new THREE.Vector2(...spots.房间中间), anim: IDLE, frame: 0, clock: 0, mirror: false, y: null,
    path: [], onArrive: null, once: null, idleFor: 0, wanderAfter: rand(...WANDER), bubbleUntil: 0, last: 0,
  };

  function setAnim(id) {
    id = ALIAS[id] || id;
    if (st.anim === id) return;
    st.anim = id; st.frame = 0; st.clock = 0;
    mat.map = mat.emissiveMap = sprite.userData.depthMaterial.map = anims[id].tex;
    sprite.geometry = anims[id].geo || geo;
    anims[id].resident = true;
  }

  // GPU memory: the new character has ~400 MB of atlases, but only a few clips around her current pose are in use.
  // An atlas is uploaded the first time it is drawn; one that hasn't been played for EVICT_AFTER seconds is freed
  // (three.js uploads it again from the decoded image if she comes back to it).
  const EVICT_AFTER = 20;
  let evictCheck = 0;
  function evict(t) {
    if ((evictCheck -= 1) > 0) return;
    evictCheck = 120;
    anims[st.anim].used = t;
    for (const [id, a] of Object.entries(anims)) {
      if (id === st.anim) continue;
      // KTX2 atlases stay (compressed they are small, and re-uploading them needs their data kept): only the others
      if (a.resident && t - (a.used || 0) > EVICT_AFTER) { if (!a.tex.isCompressedTexture) a.tex.dispose(); a.ntex?.dispose(); a.resident = false; }
    }
  }

  // --- sharp atlases ------------------------------------------------------------------------------------------
  // Every new_* clip also comes as an AI-upscaled atlas (<id>_hi.ktx2, ~720 px tall standing against ~213 in the
  // regular one), drawn when she is big on screen (HI_ON / HI_OFF: device px of her standing height; smaller, the
  // regular atlas, which doesn't shimmer). Compressed on the GPU all 36 are ~1 GB, so they are all loaded, in the
  // background once she is there (the clip she plays first), and stay: no clip ever waits for its sharp atlas after
  // that. Each goes up to the GPU in a frame of its own (compressed data needs no decoding: one quick call), and its
  // copy in memory is dropped then. Until a clip's atlas is up its regular one plays.
  const HI_ON = 300, HI_OFF = 260;
  let sharp = false;
  const hiUp = [];                                // loaded, each waiting for a frame to go to the GPU
  if (ktx2) (async () => {
    const todo = Object.values(anims).filter((a) => a.hi?.ktx2);
    const next = async () => {
      while (todo.length) {
        const i = Math.max(0, todo.indexOf(anims[st.anim]));      // what she plays now first
        const a = todo.splice(i, 1)[0];
        try { hiUp.push([a, await loadKtx2(a.hi.ktx2, a.hi.w, a.hi.h, a.hi.cols)]); } catch (e) { console.warn('fish: sharp atlas', a.hi.ktx2, e); }
      }
    };
    await Promise.all([next(), next()]);
  })();
  function uploadHi() {
    const q = hiUp.shift();
    if (!q) return;
    const [a, tex] = q;
    renderer.initTexture(tex);                    // now, not in the middle of the frame that first shows it
    if (tex.isCompressedTexture) tex.mipmaps = [];   // the GPU has it (never uploaded again): drop the copy in memory
    a.hiTex = tex;
  }
  function measure() {
    // her standing height on screen, in device pixels: the sharp atlases above HI_ON, the rim's width from it
    tmpA.set(st.pos.x, root.position.y, st.pos.y).project(camera);
    tmpB.set(st.pos.x, root.position.y + CHAR_HEIGHT, st.pos.y).project(camera);
    const px = Math.abs(tmpB.y - tmpA.y) / 2 * renderer.domElement.height;
    light.uFishRim.value.y = Math.max(1.5, light.uFishRimWidth.value * px);   // rim width (lighting.js RIM)
    sharp = sharp ? px > HI_OFF : px > HI_ON;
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
  food.onLanded = () => {
    if (machine) { if (!machine.busy) { say(pick(['咦？', '吃的！', '是给我的吗'])); machine.seekFood(); } return; }
    if (!st.once) { say(pick(['咦？', '吃的！', '是给我的吗'])); seekFood(); }
  };

  // the room's top-level object a mesh belongs to (the whole bed, sofa, chair)
  function topOf(o) { while (o.parent && o.parent !== world) o = o.parent; return o; }
  // Armrests drawn in front of her: each gets its own copy of its material whose vertex shader can move it towards
  // the camera in depth only (view-space position times k < 1: the same pixels on screen, nearer in the depth
  // buffer). The room's own shader changes (toon) run first, as on the shared material.
  function armrests(re) {
    const out = [], v = new THREE.Vector3();
    world.traverse((o) => {
      if (!o.isMesh || !re.test(topOf(o).name)) return;
      const k = { value: 1 };
      const wrap = (m) => {
        const c = m.clone(), own = Object.hasOwn(m, 'onBeforeCompile') ? m.onBeforeCompile : null;
        const key = own ? m.customProgramCacheKey() : '';
        c.onBeforeCompile = (shader, r) => {
          own?.(shader, r);
          shader.uniforms.uArmK = k;
          shader.vertexShader = shader.vertexShader
            .replace('void main() {', 'uniform float uArmK;\nvoid main() {')
            .replace('#include <project_vertex>', '#include <project_vertex>\ngl_Position = projectionMatrix * vec4(mvPosition.xyz * uArmK, 1.0);');
        };
        c.customProgramCacheKey = () => `${key}|arm-front`;
        return c;
      };
      o.material = Array.isArray(o.material) ? o.material.map(wrap) : wrap(o.material);
      const pts = [], pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); pts.push(v.x, v.z); }
      const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
      out.push({ k, pts, x: c.x, z: c.z });
    });
    return out;
  }

  // the seat she is on or jumping onto / off (within a metre)
  function nearestSeat(x, z) {
    let best = null, bd = 1;
    for (const s of Object.values(machine?.seats || {})) { const d = Math.hypot(s.x - x, s.z - z); if (d < bd) { bd = d; best = s; } }
    return best;
  }

  // --- the state machine (?fish=new) ------------------------------------------------------------------------------
  let machine = null;
  if (MODE.machine) {
    const seats = {};
    const down = new THREE.Raycaster();
    for (const [name, { seat: [x, z], approach, parts, cushion, arms }] of Object.entries(SEATS)) {
      down.set(new THREE.Vector3(x, 2.4, z), new THREE.Vector3(0, -1, 0));
      const hit = down.intersectObjects(nav.solids, false).find((h) => h.point.y < 1.0);
      const ap = nav.snap(...approach);
      if (!hit || !ap) continue;
      // the cushion's points (x, z) around the seat's height: how far towards the camera she has to be drawn to be
      // in front of what she sits on (see update). Lower points can't cover her: the camera looks down on them.
      const points = [], v = new THREE.Vector3(), y = hit.point.y;
      for (const o of nav.solids) {
        if (!cushion.test(topOf(o).name)) continue;
        const pos = o.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          if (v.y > y - 0.1 && v.y < y + 0.1) points.push(v.x, v.z);
        }
      }
      seats[name] = { x, z, y, approach: ap, parts, points, arms: arms ? armrests(arms) : [] };
    }
    machine = createMachine({
      st, anims, camera, nav, food, say, spots, seats, speed: MODE.speed, cat: CAT && nav.snap(...CAT),
      setAnim: (id) => setAnim(id),
    });
  }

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
      if (machine) {
        // where on her: the top of the head gets a pat, the face a cheek pinch, the rest a poke
        const box = anims[st.anim].box;
        const h = box ? -(box[1] + (1 - hitMe.uv.y) * (box[3] - box[1])) / (meta.standPx || 266.67)
          : (hitMe.uv.y - (1 - meta.feet)) / charFrac;
        machine.clicked(h > 0.78 ? 'head' : h > 0.5 ? 'face' : 'body');
        return;
      }
      if (st.anim !== 'eat') {
        play(pick(CLICK_REACTIONS));
        say(pick(['嘿嘿', '干嘛戳我～', '呀！', '在呢在呢']));
      }
      return;
    }
    const hit = ray.intersectObjects(nav.solids, false)[0];
    if (!hit || hit.object.userData.lamp) return;                        // lamps toggle in main.js
    if (hit.point.y > 0.06) {                                            // not the floor: a seat she can jump onto?
      const name = topOf(hit.object).name;
      const seat = machine && !throwMode && Object.entries(machine.seats).find(([, s]) => s.parts.test(name));
      if (seat) machine.sitOn(seat[0]);
      return;
    }
    if (throwMode) food.throwAt(hit.point.x, hit.point.z);
    else if (machine) machine.goTo(hit.point.x, hit.point.z);
    else if (st.anim !== 'eat') goTo([hit.point.x, hit.point.z]);
  });

  // --- per frame ---------------------------------------------------------------------------------------------
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), head = new THREE.Vector3();
  function update(t) {
    const dt = st.frozen ? 0 : Math.min(t - st.last, 0.1);     // frozen (__fish.freeze): same frame, no plans
    st.last = t;
    food.update(dt);

    // walking
    if (machine) machine.update(dt);
    else if (st.path.length) {
      const next = st.path[0];
      const d = next.clone().sub(st.pos);
      const len = d.length();
      // choose side / front walk from where the step goes on screen
      tmpA.set(st.pos.x, 0, st.pos.y).project(camera);
      tmpB.set(next.x, 0, next.y).project(camera);
      const sx = tmpB.x - tmpA.x, sy = tmpB.y - tmpA.y;
      const id = -sy > Math.abs(sx) * 1.3 ? 'walk_front' : 'walk_side';
      setAnim(id);
      const facesLeft = anims[ALIAS[id] || id].faces === 'left';
      if (facesLeft && Math.abs(sx) > 1e-4) st.mirror = sx > 0;             // atlases marked faces: left
      if (!facesLeft) st.mirror = false;
      const step = (MODE.speed || SPEED[id]) * dt;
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
      else if (MODE.wander && st.idleFor > st.wanderAfter) {
        st.wanderAfter = rand(...WANDER);
        const names = Object.keys(spots).filter((n) => Math.hypot(spots[n][0] - st.pos.x, spots[n][1] - st.pos.y) > 0.5);
        goTo(pick(names));
      }
    }

    // frames
    const a = anims[st.anim];
    st.clock += dt;
    const fpsDt = 1 / (a.fps || meta.fps);          // quick steps (her pitter-patter walk) play at 24
    while (st.clock >= fpsDt) {
      st.clock -= fpsDt;
      st.frame++;
      if (st.frame >= a.frames) {
        if (a.loop) st.frame = 0;
        else if (machine) { st.frame = a.frames - 1; machine.clipEnded(); break; }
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
    cur.used = t;
    evict(t);
    measure();
    uploadHi();
    // the sharp atlas when she is big on screen and it is in, else the regular one (same frames, same layout)
    const tex = sharp && cur.hiTex ? cur.hiTex : cur.tex;
    if (mat.map !== tex) mat.map = mat.emissiveMap = sprite.userData.depthMaterial.map = tex;
    showFrame(tex, st.frame);
    const ntex = cur.ntex || FLAT_NORMAL;           // in the regular atlas's layout, also under a sharp frame
    if (mat.normalMap !== ntex) mat.normalMap = ntex;
    if (cur.ntex) showFrame(ntex, st.frame);
    // lighting (lighting.js): the two-tone look (if on, uFishCel) only for clips with a normal map
    const shaped = !!cur.ntex && !cur.flatNormals && mat.normalScale.x > 0;   // flatNormals: a map only for the rim
    light.uFishStep.value = shaped ? 1 : 0;
    light.uFishToon.value = dof.toon;
    // lying / sitting poses reach below the standing foot line: lift her so her lowest point rests on the floor
    // (from the clip's start value to its end value as it plays)
    if (cur.ground) {
      const k = cur.loop || cur.frames < 2 ? 0 : st.frame / (cur.frames - 1);
      sprite.position.y = (cur.ground[0] + (cur.ground[1] - cur.ground[0]) * k * k * (3 - 2 * k)) * MPC;
    } else sprite.position.y = 0;

    // place, face the camera (around Y only), mirror for walking right
    const y = st.y ?? nav.floorAt(st.pos.x, st.pos.y);      // st.y: on a seat, or in the air on the way there
    root.position.set(st.pos.x, y, st.pos.y);
    sprite.rotation.y = Math.atan2(camera.position.x - st.pos.x, camera.position.z - st.pos.y);
    // Up on a seat, the flat sprite stands in the middle of the cushion, so the cushion's front and the armrests cut
    // through her. Two corrections, eased in with the height she has jumped up:
    // - the bottom of a drawn sitting figure is her legs, in front of where she sits: that edge goes SEAT_FRONT
    //   towards the camera from the seat point, so on screen she sits on the middle of the cushion, not its back;
    // - then the whole sprite slides towards the camera along the line of sight until it is just in front of the
    //   cushion, and shrinks by as much: the same picture on screen, the cushion no longer cuts into her, and the
    //   armrests nearer the camera still cover her.
    const up = Math.min(Math.max((y - nav.floorAt(st.pos.x, st.pos.y)) / 0.25, 0), 1);
    let s = 1;
    sprite.position.x = sprite.position.z = 0;
    const seat = up > 0 && nearestSeat(st.pos.x, st.pos.y);
    if (seat) {
      const hx = camera.position.x - st.pos.x, hz = camera.position.z - st.pos.y, hl = Math.hypot(hx, hz);
      const dx = hx / hl, dz = hz / hl;                                   // towards the camera, on the floor plane
      sprite.position.x = dx * SEAT_FRONT * up;
      sprite.position.z = dz * SEAT_FRONT * up;
      tmpA.set(st.pos.x, y, st.pos.y).add(sprite.position);             // her feet, the quad's origin
      let need = 0;                                                       // nearest the cushion reaches to the camera
      const p = seat.points;
      for (let i = 0; i < p.length; i += 2) need = Math.max(need, (p[i] - tmpA.x) * dx + (p[i + 1] - tmpA.z) * dz);
      tmpB.copy(camera.position).sub(tmpA);
      const dist = tmpB.length(), flat = Math.hypot(tmpB.x, tmpB.z) / dist;
      const pull = Math.min(((need + 0.04) / flat) * up, dist * 0.6);
      tmpB.multiplyScalar(pull / dist);
      sprite.position.add(tmpB);
      s = (dist - pull) / dist;
    }
    // the armrest on the camera's side, wholly in front of her: for each of its points, the line of sight from the
    // camera through it meets her plane at a fraction f of the way to the point (f > 1: she is behind it there);
    // k just under the smallest f brings all of it in front of her
    for (const sk of Object.values(machine?.seats || {})) {
      if (!sk.arms.length) continue;
      const cx = camera.position.x, cz = camera.position.z;
      const near = sk === seat ? sk.arms.reduce((a, b) => (Math.hypot(a.x - cx, a.z - cz) < Math.hypot(b.x - cx, b.z - cz) ? a : b)) : null;
      for (const arm of sk.arms) {
        let k = 1;
        if (arm === near) {
          const ox = st.pos.x + sprite.position.x, oz = st.pos.y + sprite.position.z;   // her plane: through here,
          const nx = cx - st.pos.x, nz = cz - st.pos.y;                                   // facing the camera
          const her = (ox - cx) * nx + (oz - cz) * nz;
          let f = Infinity;
          for (let i = 0; i < arm.pts.length; i += 2) {
            const d = (arm.pts[i] - cx) * nx + (arm.pts[i + 1] - cz) * nz;
            if (d < 0) f = Math.min(f, her / d);
          }
          k = 1 - (1 - Math.min(1, f * 0.97)) * up;
        }
        arm.k.value = k;
      }
    }
    sprite.scale.set(st.mirror ? -s : s, s, s);
    shadows.update(dt, root.position, `${st.anim}:${st.frame}:${st.mirror}`);
    updateKey(root.position.x, root.position.y + CHAR_HEIGHT * 0.6, root.position.z);   // the rim's light sum (+ two-tone key)

    // bubble above her head
    if (st.bubbleUntil > t) {
      head.set(st.pos.x, y + CHAR_HEIGHT + 0.08, st.pos.y).project(camera);
      bubble.style.left = `${(head.x * 0.5 + 0.5) * window.innerWidth}px`;
      bubble.style.top = `${(-head.y * 0.5 + 0.5) * window.innerHeight}px`;
    } else bubble.classList.remove('on');
  }

  const api = {
    spots: Object.keys(spots),
    goTo: (where) => {
      if (!machine) return goTo(where);
      const to = typeof where === 'string' ? spots[where] : where;
      return !!to && machine.goTo(to[0], to[1]);
    },
    /** Put her somewhere at once (no walking), e.g. when she "comes home". */
    place: (where) => {
      const to = typeof where === 'string' ? spots[where] : nav.snap(where[0], where[1]);
      if (!to) return false;
      st.path = []; st.onArrive = null; st.pos.set(to[0], to[1]); st.idleFor = 0;
      return true;
    },
    play: (id) => (machine ? machine.oneShot(id) : play(id)),
    /** ?fish=new: go into a pose ('sit', 'lie', 'sleep', 'hold_stand'...) or sit on a seat ('bed', 'sofa', 'chair'). */
    do: (what) => machine && (machine.sitOn(what) || machine.doPose(what) || machine.oneShot(what)),
    say,
    throwFood: (x, z) => food.throwAt(x, z),
    get state() {
      return { x: +st.pos.x.toFixed(2), z: +st.pos.y.toFixed(2), anim: st.anim, walking: st.path.length > 0, ...(machine ? machine.state : {}) };
    },
    nav,
    lighting: () => shadows.debug(),
    /** the sharp atlases: whether she is big enough on screen for them, and which are loading / loaded */
    /** normal-map strength: 0 = flat as before, 1 = as generated (try 0.5 ... 2) */
    /** her lighting uniforms (lighting.js), to try values live: __fish.light.uFishCel.value = 1 (two-tone on) */
    light,
    /** debug: give the clip she plays now another normal map from public/fish (e.g. to compare new_idle_n.webp) */
    normalFile: async (file) => { const a = anims[st.anim]; a.ntex?.dispose(); a.ntex = await loadNormals(file, a.tex); return file; },
    /** debug: run her update once now (with the page's loop paused, e.g. in a background tab) */
    tick: () => update(st.last),
    /** debug: hold her on her current frame (or on `frame`) and stop her from doing anything (for comparing looks) */
    freeze: (on = true, frame) => { st.frozen = on; if (frame != null) { st.frame = frame; st.clock = 0; } return on; },
    normals: (k = NORMAL_STRENGTH) => { mat.normalScale.set(k, k); return k; },
    hi: () => ({ sharp, atlases: Object.fromEntries(Object.entries(anims).filter(([, x]) => x.hi).map(([id, x]) => [id, x.hiTex ? 'ready' : 'waiting'])) }),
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
