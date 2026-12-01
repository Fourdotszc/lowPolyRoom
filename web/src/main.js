import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { B, ROOM, VIEWS, OUTSIDE, LIGHTS, WATT_TO_CD, SWITCHES, FOG_COLOR, FOG_DENSITY, BACKGROUND, DOF, BLOOM, DAY } from './config.js';
import { createRain } from './effects/rain.js';
import { animateWhale } from './effects/whale.js';
import { animateFish } from './effects/fish.js';
import { createMotes } from './effects/motes.js';
import { createAmbient, indexMaterials } from './effects/ambient.js';
import { createDayNight } from './effects/daynight.js';
import { DofPass } from './effects/dof.js';

// ------------------------------------------------------------------------------------------
// renderer, scene, camera
// ------------------------------------------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;          // same look as Blender's "Khronos PBR Neutral"
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;                    // the room is static: shadows are rendered on demand
renderer.info.autoReset = false;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(BACKGROUND);
const fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.05, 220);
// The camera stays at the preset viewpoint; it only turns slowly (left / right, and a little up / down), following the mouse.
const rig = { pos: new THREE.Vector3(), target: new THREE.Vector3(), yaw: 0, wantYaw: 0, maxYaw: 0, pitch: 0, wantPitch: 0, maxPitch: 0 };
const UP = new THREE.Vector3(0, 1, 0);
const lookDir = new THREE.Vector3();
const lookRight = new THREE.Vector3();
function aimCamera() {
  camera.position.copy(rig.pos);
  lookDir.subVectors(rig.target, rig.pos).applyAxisAngle(UP, rig.yaw);
  lookRight.crossVectors(lookDir, UP).normalize();
  lookDir.applyAxisAngle(lookRight, rig.pitch);
  camera.lookAt(lookDir.add(rig.pos));
}
window.addEventListener('pointermove', (e) => {
  const x = (e.clientX / window.innerWidth) * 2 - 1;            // -1 at the left edge ... +1 at the right edge
  const y = (e.clientY / window.innerHeight) * 2 - 1;           // -1 at the top ... +1 at the bottom
  rig.wantYaw = -THREE.MathUtils.clamp(x, -1, 1) * rig.maxYaw;
  rig.wantPitch = -THREE.MathUtils.clamp(y, -1, 1) * rig.maxPitch;
});
document.addEventListener('pointerleave', () => { rig.wantYaw = 0; rig.wantPitch = 0; });

// post-processing: scene -> depth of field + vignette -> bloom -> tone mapping + sRGB
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 2 }));
composer.addPass(new RenderPass(scene, camera));
const dof = new DofPass(scene, camera, DOF);
composer.addPass(dof);
const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
composer.addPass(bloom);
composer.addPass(new OutputPass());
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(window.innerWidth, window.innerHeight);   // the target above starts at 1x1

const state = { view: 'webcam', rain: true, bloom: true, fog: true, dof: true, day: false, hfov: VIEWS.webcam.hfov, tween: null,
  focus: { ...VIEWS.webcam.dof } };
const shared = { glow: 1, day: 0 };              // 1 at night, small by day: scales bulbs and fairy lights
const updaters = [];
const lights = [];
const lamps = [];
let outside = [];
let walls = {};
let rain = null;
let motes = null;
let world = null;
let dayNight = null;

// ------------------------------------------------------------------------------------------
// camera helpers
// ------------------------------------------------------------------------------------------
function applyFov() {
  const aspect = window.innerWidth / window.innerHeight;
  const v = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(state.hfov) / 2) / aspect);
  camera.fov = Math.min(THREE.MathUtils.radToDeg(v), 112);
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

function setView(name, instant = false) {
  const view = VIEWS[name];
  state.view = name;
  state.focus = { ...view.dof };
  document.querySelectorAll('#ui [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === name));
  rig.maxYaw = THREE.MathUtils.degToRad(view.look);
  rig.maxPitch = THREE.MathUtils.degToRad(view.lookV ?? 0);
  rig.wantYaw = THREE.MathUtils.clamp(rig.wantYaw, -rig.maxYaw, rig.maxYaw);
  if (instant) {
    state.tween = null;
    rig.pos.copy(view.pos);
    rig.target.copy(view.target);
    state.hfov = view.hfov;
    applyFov();
    aimCamera();
    applyOutside();
    Object.assign(dof.focus, view.dof);
    return;
  }
  state.tween = { t: 0, dur: 1.4, p0: rig.pos.clone(), q0: rig.target.clone(), f0: state.hfov, view };
  if (view.outside) applyOutside();              // show the outside before flying in, hide it after flying out
}

function applyOutside() {
  const show = VIEWS[state.view].outside;
  for (const o of outside) o.visible = show;
  if (rain) rain.visible = show && state.rain;
  scene.fog = show && state.fog ? fog : null;
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// ------------------------------------------------------------------------------------------
// scene setup after loading
// ------------------------------------------------------------------------------------------
const topOf = (o, root) => { let t = o; while (t.parent && t.parent !== root) t = t.parent; return t; };

function setupLights(root) {
  root.traverse((o) => {
    if (!o.isLight) return;
    const key = [o.name, o.parent?.name].map((n) => (n || '').replace(/_Orientation$/, '')).find((n) => LIGHTS[n]);
    if (!key) { o.intensity = 0; return; }
    const cfg = LIGHTS[key];
    o.intensity = cfg.watts * WATT_TO_CD;
    o.decay = 2;
    o.distance = 0;
    o.userData = { key, base: o.intensity, on: true, flicker: cfg.flicker || 0 };
    if (cfg.shadow) {
      o.castShadow = true;
      o.shadow.mapSize.set(cfg.shadow, cfg.shadow);
      o.shadow.bias = -0.0006;
      o.shadow.normalBias = 0.02;
      o.shadow.camera.near = 0.08;
      o.shadow.camera.far = 14;
    }
    lights.push(o);
  });
}

function setupMeshes(root) {
  const outsideSet = new Set(OUTSIDE);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const top = topOf(o, root);
    const isOutside = outsideSet.has(top.name);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const solid = mats.every((m) => !m.transparent);
    o.castShadow = !isOutside && solid;
    o.receiveShadow = !isOutside && solid;
    if (!solid) dof.hidden.push(o);                 // see-through things do not write depth for the focus blur
    if (top.name === 'Sky' || top.name === 'Moon') for (const m of mats) m.fog = top.name === 'Sky';
  });
}

/** Web-only material tweaks: three.js has no per-light specular control, so calm the lacquer highlights. */
function tuneMaterials(materials) {
  for (const name of ['Desk_Wood', 'Floor_Wood']) {
    const m = materials.get(name);
    if (!m) continue;
    m.clearcoat *= name === 'Desk_Wood' ? 0.0 : 0.35;
    m.clearcoatRoughness = 0.4;
    if (name === 'Desk_Wood') m.specularIntensity = 0.35;   // the lamp sits right above it: avoid a blown-out glint
  }
  // the point light inside the tank would otherwise leave a pin-sharp glint that the bokeh turns into a star
  for (const [name, rough] of [['Aquarium_Glass', 0.4], ['Aquarium_Backdrop', 1.0]]) {
    const m = materials.get(name);
    if (m) { m.roughness = rough; m.specularIntensity = 0.2; }
  }
}

/** Capture the lit room and return it as a reflection / ambient environment (like a reflection probe). */
function bakeEnvironment() {
  const rt = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
  const cube = new THREE.CubeCamera(0.1, 120, rt);
  cube.position.copy(B(2.6, 3.0, 1.4));
  scene.add(cube);
  const prev = { fog: scene.fog, env: scene.environment, rain: rain?.visible, motes: motes?.visible };
  scene.fog = null;
  scene.environment = null;
  if (rain) rain.visible = false;
  if (motes) motes.visible = false;
  cube.update(renderer, scene);
  scene.fog = prev.fog;
  scene.environment = prev.env;
  if (rain) rain.visible = prev.rain;
  if (motes) motes.visible = prev.motes;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromCubemap(rt.texture).texture;
  scene.remove(cube);
  rt.dispose();
  pmrem.dispose();
  return tex;
}

/** Lamps that can be clicked: collect their meshes and give them their own copies of the glowing materials. */
function setupSwitches(root) {
  for (const [prefix, keys] of Object.entries(SWITCHES)) {
    const parts = [];
    root.traverse((o) => {
      if (!o.isMesh || !topOf(o, root).name.startsWith(prefix)) return;
      const own = (m) => {
        if (!(m.emissiveIntensity > 0 && m.emissive && m.emissive.getHex() !== 0)) return m;
        const c = m.clone();
        c.userData.glow = m.emissiveIntensity;
        return c;
      };
      o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material);
      o.userData.lamp = prefix;
      parts.push(o);
    });
    lamps.push({ prefix, keys, parts, on: true });
  }
}

/** Bulb brightness = its own glow × switched on/off × time of day. */
function refreshLampGlow() {
  for (const lamp of lamps) for (const p of lamp.parts) for (const m of Array.isArray(p.material) ? p.material : [p.material]) {
    if (m.userData.glow) m.emissiveIntensity = m.userData.glow * (lamp.on ? 1 : 0.03) * shared.glow;
  }
}

/** Click: a lamp toggles its light. (The focus of the depth of field is fixed, see VIEWS.webcam.dof.) */
function setupClicks() {
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;   // it was a drag
    ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const shown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
    const hit = ray.intersectObject(world, true).find((h) => h.object.isMesh && shown(h.object) && !dof.hidden.includes(h.object));
    if (!hit) return;
    const lamp = lamps.find((l) => l.prefix === hit.object.userData.lamp);
    if (lamp) {
      lamp.on = !lamp.on;
      for (const l of lights) if (lamp.keys.includes(l.userData.key)) { l.userData.on = lamp.on; l.intensity = lamp.on ? l.userData.base : 0; }
      refreshLampGlow();
      renderer.shadowMap.needsUpdate = true;
      return;
    }
  });
}

const loadTexture = (url) => new Promise((resolve) => {
  new THREE.TextureLoader().load(url, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;                               // same UV convention as the glTF textures
    resolve(t);
  }, undefined, () => resolve(null));
});

// ------------------------------------------------------------------------------------------
// load
// ------------------------------------------------------------------------------------------
const bar = document.querySelector('#bar > div');
const base = import.meta.env.BASE_URL;
const gltfPromise = new Promise((resolve, reject) => new GLTFLoader().load(`${base}room.glb`, resolve,
  (e) => { if (e.total) bar.style.width = `${Math.round((e.loaded / e.total) * 100)}%`; }, reject));

Promise.all([gltfPromise, loadTexture(`${base}sky_day.jpg`)]).then(([gltf, dayMap]) => {
  world = gltf.scene;
  scene.add(world);
  world.updateMatrixWorld(true);

  setupLights(world);
  setupMeshes(world);
  const materials = indexMaterials(world);
  tuneMaterials(materials);

  const byName = (n) => world.getObjectByName(n);
  outside = OUTSIDE.map(byName).filter(Boolean);
  walls = { front: byName('Wall_Front_Upper'), right: byName('Wall_Right_Upper'), ceiling: byName('Ceiling'), cornice: byName('Ceiling_Cornice') };

  // replace the static rain streaks with animated ones
  const staticRain = byName('Rain');
  if (staticRain) { staticRain.visible = false; outside = outside.filter((o) => o !== staticRain); }
  rain = createRain();
  scene.add(rain);
  updaters.push(rain.userData.update);
  dof.hidden.push(rain);

  motes = createMotes();
  scene.add(motes);
  updaters.push(motes.userData.update);
  motes.userData.resize(window.innerHeight * renderer.getPixelRatio());
  dof.hidden.push(motes);

  const whale = byName('Sky_Whale');
  const whaleAnim = whale ? animateWhale(whale) : null;
  if (whaleAnim) updaters.push(whaleAnim.update);
  updaters.push(animateFish(world));
  updaters.push(createAmbient({ materials, lights, shared }));
  setupSwitches(world);
  setupClicks();

  // the only viewpoint is the physical webcam on the desk: sit just in front of its lens and look at the chair
  const webcam = byName('Webcam');
  if (webcam) VIEWS.webcam.pos = webcam.localToWorld(new THREE.Vector3(...VIEWS.webcam.lens));
  // the focus is locked on the potted plant by the window: its distance along the (neutral) view direction
  const focusOn = byName(VIEWS.webcam.dof.on);
  if (focusOn) {
    const centre = new THREE.Box3().setFromObject(focusOn).getCenter(new THREE.Vector3());
    const dir = new THREE.Vector3().subVectors(VIEWS.webcam.target, VIEWS.webcam.pos).normalize();
    VIEWS.webcam.dof.focus = centre.sub(VIEWS.webcam.pos).dot(dir);
  }
  setView('webcam', true);
  updateWalls();

  dayNight = createDayNight({ scene, renderer, world, lights, materials, fog, shared, dayMap,
    whaleMaterials: whaleAnim ? whaleAnim.materials : [], onGlowChange: refreshLampGlow });
  dayNight.bakeEnvironments(bakeEnvironment);

  renderer.shadowMap.needsUpdate = true;
  document.getElementById('loading').classList.add('hidden');
  window.__room = { scene, camera, rig, renderer, composer, dof, lights, state, setView, dayNight, setPixelRatio };   // handy in the dev console
}).catch((err) => {
  document.querySelector('#loading > div').textContent = '加载失败：' + (err.message || err);
  console.error(err);
});

// ------------------------------------------------------------------------------------------
// per-frame
// ------------------------------------------------------------------------------------------
/** Hide the walls / ceiling that stand between the camera and the room. */
function updateWalls() {
  const p = camera.position;                      // Blender coords: x = p.x, y = -p.z, z = p.y
  if (walls.front) walls.front.visible = -p.z > 0.02;
  if (walls.right) walls.right.visible = p.x < ROOM.W - 0.02;
  const below = p.y < ROOM.H - 0.02;
  if (walls.ceiling) walls.ceiling.visible = below;
  if (walls.cornice) walls.cornice.visible = below;
}

let last = performance.now();
let elapsed = 0;
const statsEl = document.getElementById('stats');
let frames = 0, acc = 0;
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const raw = (now - last) / 1000;
  last = now;
  const dt = Math.min(raw, 0.1);
  elapsed += dt;
  const t = elapsed;
  if (state.tween) {
    const tw = state.tween;
    tw.t = Math.min(1, tw.t + dt / tw.dur);
    const k = ease(tw.t);
    rig.pos.lerpVectors(tw.p0, tw.view.pos, k);
    rig.target.lerpVectors(tw.q0, tw.view.target, k);
    state.hfov = THREE.MathUtils.lerp(tw.f0, tw.view.hfov, k);
    applyFov();
    if (tw.t >= 1) { state.tween = null; applyOutside(); }
  }
  const follow = 1 - Math.exp(-dt * 1.6);                              // slow, eased turn toward the mouse
  rig.yaw += (rig.wantYaw - rig.yaw) * follow;
  rig.pitch += (rig.wantPitch - rig.pitch) * follow;
  aimCamera();
  for (const u of updaters) u(t);
  if (dayNight) dayNight.update(dt);
  if (world) updateWalls();
  dof.update(dt, state.focus);
  dof.blurEnabled = state.dof;
  bloom.enabled = state.bloom;
  bloom.strength = THREE.MathUtils.lerp(BLOOM.strength, DAY.bloomStrength, shared.day);
  bloom.threshold = THREE.MathUtils.lerp(BLOOM.threshold, DAY.bloomThreshold, shared.day);
  renderer.info.reset();
  composer.render();

  frames++; acc += raw;
  if (acc >= 0.5) {
    const info = renderer.info.render;
    statsEl.textContent = `${Math.round(frames / acc)} fps\n${(info.triangles / 1000).toFixed(0)}k tris · ${info.calls} calls`;
    statsEl.textContent += ` · ${renderer.getPixelRatio().toFixed(2)}x`;
    frames = 0; acc = 0;
  }
  adaptResolution(raw);
});

/**
 * Adaptive resolution: if the GPU cannot hold ~45 fps, render at a lower pixel ratio.
 * Frames longer than 100 ms are ignored: that is the browser throttling a hidden tab, not a slow GPU.
 */
const quality = { sum: 0, n: 0, min: 1.0, cooldown: 0 };
function adaptResolution(raw) {
  if (!world || raw > 0.1) return;
  if (quality.cooldown > 0) { quality.cooldown--; return; }
  quality.sum += raw; quality.n++;
  if (quality.n < 90) return;
  const avg = quality.sum / quality.n;
  quality.sum = 0; quality.n = 0;
  const pr = renderer.getPixelRatio();
  if (avg > 1 / 45 && pr > quality.min) setPixelRatio(Math.max(quality.min, pr - 0.25));
}

function setPixelRatio(pr) {
  renderer.setPixelRatio(pr);
  composer.setPixelRatio(pr);
  motes?.userData.resize(window.innerHeight * pr);
  quality.cooldown = 30;
}

// ------------------------------------------------------------------------------------------
// UI
// ------------------------------------------------------------------------------------------
const toggleButton = (key) => document.querySelector(`#ui [data-toggle="${key}"]`);
document.querySelectorAll('#ui [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
document.querySelectorAll('#ui [data-toggle]').forEach((b) => b.addEventListener('click', () => {
  const key = b.dataset.toggle;
  state[key] = !state[key];
  b.classList.toggle('on', state[key]);
  if (key === 'day') {
    dayNight?.set(state.day);
    b.textContent = state.day ? '白天' : '夜晚';
    state.rain = !state.day;                       // clear skies by day; the rain button still overrides
    toggleButton('rain')?.classList.toggle('on', state.rain);
  }
  applyOutside();
}));

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  motes?.userData.resize(window.innerHeight * renderer.getPixelRatio());
  applyFov();
});
