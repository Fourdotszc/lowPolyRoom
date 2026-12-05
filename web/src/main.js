import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

import { B, ROOM, VIEWS, OUTSIDE, LIGHTS, WATT_TO_CD, SWITCHES, FOG_COLOR, FOG_DENSITY, BACKGROUND, DOF, AO, BLOOM, SCENES, TOON } from './config.js';
import { createRain } from './effects/rain.js';
import { animateWhale } from './effects/whale.js';
import { animateFish } from './effects/fish.js';
import { createMotes } from './effects/motes.js';
import { createAmbient, indexMaterials } from './effects/ambient.js';
import { createAtmosphere } from './effects/atmosphere.js';
import { DofPass } from './effects/dof.js';
import { createToon, OUTDOOR_LIGHT_DISTANCE } from './effects/toon.js';
import { GradePass, GRADE_DEFAULT, cubeFile } from './effects/grade.js';
import { createGradePanel } from './ui/gradePanel.js';
import { CrtPass, lens } from './effects/crt.js';
import { createFish } from './fish/fish.js';
import { mergeStatic } from './effects/merge.js';

// ------------------------------------------------------------------------------------------
// renderer, scene, camera
// ------------------------------------------------------------------------------------------
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NoToneMapping;               // the tone curve is part of the colour grade (effects/grade.js)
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

// post-processing: scene -> depth of field + toon outline + vignette -> bloom -> colour grade (flat log picture -> LUT)
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 2 }));
composer.addPass(new RenderPass(scene, camera));
const dof = new DofPass(scene, camera, DOF, TOON, AO);
composer.addPass(dof);
const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
composer.addPass(bloom);
const gradePass = new GradePass(() => dof.source);        // exposure -> flat log picture -> the scene's grade as a 3D LUT -> screen
composer.addPass(gradePass);
const crt = new CrtPass();                                 // the security-camera screen: OSD, focus blur, curvature, colour fringes, vignette, noise
composer.addPass(crt);
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(window.innerWidth, window.innerHeight);   // the target above starts at 1x1

const state = { view: 'webcam', scene: 'night', rain: true, bloom: true, fog: true, dof: true, ao: AO.on, toon: TOON.on, cctv: true, flat: false, hfov: VIEWS.webcam.hfov, tween: null,
  focus: { ...VIEWS.webcam.dof } };
// values the current scene (night / dusk / day / fog) hands to the other effects
const shared = { glow: 1, motes: 0.55, rainOpacity: 0.32, bloom: { strength: BLOOM.strength, threshold: BLOOM.threshold },
  grade: GRADE_DEFAULT, fishGrade: GRADE_DEFAULT,
  outdoorIndoors: { value: 1 },                   // how much of the outdoor light reaches the room (a shader uniform)
  sunEdge: { value: new THREE.Color(1, 1, 1) }, sunEdgeAmount: { value: 0 } };   // colour fringe where sunlight meets shadow (shader uniforms)
const updaters = [];
const lights = [];
const lamps = [];
let outside = [];
let walls = {};
let rain = null;
let motes = null;
let world = null;
let atmosphere = null;
let toon = null;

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

/**
 * Zoom: the mouse wheel crops into the camera's own frame (1x ... ZOOM_MAX x), eased. The crop sits where the mouse
 * is: the mouse at an edge of the screen shows that edge of the full frame, so zoomed in, the mouse moves the view
 * anywhere within what the camera sees at 1x, and the spot under the mouse stays put while zooming.
 *
 * Focus, the way a varifocal security camera behaves:
 *   zooming        the lens loses focus while it moves; once it stops, the autofocus hunts: sharp, a touch soft, sharp
 *   panning        (zoomed in) the picture smears along the movement (motion blur, a slow shutter), and it drifts out of
 *                  focus as far as what is in the middle of the view is nearer / farther than where the focus was set
 *   stopping       if the middle of the view is now at a different distance, the autofocus hunts again; if about the
 *                  same, it just stays sharp
 */
const ZOOM_MAX = 4;
const SHUTTER = 1 / 40;                            // seconds: how long the picture slides during one frame's exposure
const MOTION_MAX = 0.05;                           // the longest smear (uv)
const PAN_MOVING = 0.08;                           // screens / second: slower than this the view counts as still
const HUNT_FROM = 0.12;                            // out of focus by more than this after stopping: hunt; less: just sharpen
const zoom = { cur: 1, want: 1, mx: 0.5, my: 0.5, cx: 0.5, cy: 0.5, cropped: false,
  ox: 0, oy: 0, vx: 0, vy: 0, motion: new THREE.Vector2(),
  blur: 0, zooming: false, settled: 0, hunt: -1, peak: 0, still: 1, focusDist: null, defocus: 0, measureIn: 0 };
const aimNdc = new THREE.Vector2();
function zoomAim(e) {                              // where the mouse points in the render (0..1, y down), through the curved screen
  lens.toScene(aimNdc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1));
  zoom.mx = THREE.MathUtils.clamp(aimNdc.x * 0.5 + 0.5, 0, 1);
  zoom.my = THREE.MathUtils.clamp(0.5 - aimNdc.y * 0.5, 0, 1);
}
window.addEventListener('pointermove', zoomAim);
renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  zoomAim(e);
  if (zoom.cur < 1.001) { zoom.cx = zoom.mx; zoom.cy = zoom.my; }   // from 1x: start right at the mouse
  const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;          // lines -> pixels
  const want = THREE.MathUtils.clamp(zoom.want * Math.exp(-step * 0.0025), 1, ZOOM_MAX);
  if (want === zoom.want) return;
  zoom.want = want;
  zoom.zooming = true;
  zoom.settled = 0;
  zoom.hunt = -1;
}, { passive: false });

/** Distance to what is in the middle of the view (the room only; see-through things skipped), or null. */
const focusRay = new THREE.Raycaster();
const viewCentre = new THREE.Vector2();
const isShown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
function centreDistance() {
  if (!world) return null;
  focusRay.setFromCamera(viewCentre, camera);
  const hit = focusRay.intersectObject(world, true).find((h) => h.object.isMesh && isShown(h.object) && !dof.hidden.includes(h.object));
  return hit ? hit.distance : null;
}
/** How far out of focus (0..1) something at distance d is, with the focus set at zoom.focusDist (shallower zoomed in). */
function defocusAt(d) {
  if (d == null || zoom.focusDist == null) return 0;
  return Math.min(1, Math.abs(1 / d - 1 / zoom.focusDist) * 0.5 * zoom.cur);
}
const fadeBlur = (dt) => { zoom.blur *= Math.exp(-dt * 8); if (zoom.blur < 1e-3) zoom.blur = 0; };

function updateZoom(dt) {
  const gap = Math.log(zoom.want / zoom.cur);
  if (Math.abs(gap) > 1e-4) zoom.cur *= Math.exp(gap * (1 - Math.exp(-dt * 14)));
  else zoom.cur = zoom.want;
  const k = 1 - Math.exp(-dt * 10);               // the crop follows the mouse quickly but not rigidly
  zoom.cx += (zoom.mx - zoom.cx) * k;
  zoom.cy += (zoom.my - zoom.cy) * k;
  const W = window.innerWidth, H = window.innerHeight;
  let ox = 0, oy = 0, w = W, h = H;
  if (zoom.cur > 1.0005) {
    w = W / zoom.cur; h = H / zoom.cur;
    ox = (W - w) * zoom.cx; oy = (H - h) * zoom.cy;
    camera.setViewOffset(W, H, ox, oy, w, h);
    zoom.cropped = true;
  } else if (zoom.cropped) {
    camera.clearViewOffset();
    zoom.cropped = false;
  }

  // how fast the picture slides (screens / second); while zooming the crop moves too, but that is not a pan
  const pan = zoom.cropped && !zoom.zooming && dt > 0;
  const sx = pan ? (ox - zoom.ox) / w / dt : 0, sy = pan ? (oy - zoom.oy) / h / dt : 0;
  zoom.ox = ox; zoom.oy = oy;
  const ks = 1 - Math.exp(-dt * 20);
  zoom.vx += (sx - zoom.vx) * ks;
  zoom.vy += (sy - zoom.vy) * ks;
  zoom.motion.set(zoom.vx * SHUTTER, -zoom.vy * SHUTTER);          // uv, y up
  if (zoom.motion.length() > MOTION_MAX) zoom.motion.setLength(MOTION_MAX);
  const panning = Math.hypot(zoom.vx, zoom.vy) > PAN_MOVING;

  // ---- focus ----
  if (zoom.hunt >= 0) {                            // autofocus hunting: a quick damped bounce down to sharp
    zoom.hunt += dt;
    const t = zoom.hunt, END = Math.PI * 3 / 16;  // ~0.6 s
    zoom.blur = t >= END ? 0 : zoom.peak * Math.exp(-6 * t) * (0.5 + 0.5 * Math.cos(t * 16));
    if (t >= END) zoom.hunt = -1;
    if (!panning) return;
    zoom.hunt = -1;                                // panning again before it found focus: back to drifting
  }
  if (zoom.zooming) {                              // the lens moves: losing focus
    zoom.blur = Math.min(1, zoom.blur + dt * 9);
    zoom.settled = Math.abs(gap) < 0.03 ? zoom.settled + dt : 0;
    if (zoom.settled > 0.05) {
      zoom.zooming = false;
      zoom.hunt = 0; zoom.peak = zoom.blur;
      zoom.focusDist = zoom.cropped ? centreDistance() : null;
      zoom.still = 1; zoom.defocus = 0;
    }
    return;
  }
  if (!zoom.cropped) { fadeBlur(dt); return; }
  if (panning) {                                   // drifting out of focus as the distance in the middle changes
    zoom.still = 0;
    zoom.measureIn -= dt;
    if (zoom.measureIn <= 0) { zoom.measureIn = 0.1; zoom.defocus = defocusAt(centreDistance()); }
    zoom.blur += (zoom.defocus - zoom.blur) * (1 - Math.exp(-dt * 6));
    return;
  }
  const wasStill = zoom.still;
  zoom.still += dt;
  if (wasStill < 0.12 && zoom.still >= 0.12) {     // just came to rest: refocus on what is in the middle now
    // (decided on where it stopped, not on what it passed: crossing something nearer on the way only blurs in passing)
    const d = centreDistance();
    const off = defocusAt(d);
    if (d != null) zoom.focusDist = d;
    zoom.defocus = 0;
    if (off > HUNT_FROM) { zoom.hunt = 0; zoom.peak = Math.max(off, zoom.blur); return; }
  }
  if (zoom.still >= 0.12) fadeBlur(dt);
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
    o.distance = cfg.outdoor ? OUTDOOR_LIGHT_DISTANCE : 0;      // the tag that keeps this light out of the room, see effects/toon.js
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

/**
 * The low sun at dusk: a parallel light through the window, so that the window bars, the chair and the things on
 * the sill throw long, crisp shadows across the floor. It is always in the scene (strength 0 outside of dusk):
 * adding / removing a light would recompile every material.
 */
function setupSunBeam() {
  const cfg = LIGHTS.Sun_Beam;
  const az = THREE.MathUtils.degToRad(cfg.az), el = THREE.MathUtils.degToRad(cfg.el);
  const dir = B(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), -Math.sin(el));   // the way the light travels
  const sun = new THREE.DirectionalLight(cfg.color, 0);
  sun.name = 'Sun_Beam';
  sun.target.position.copy(B(1.6, 2.6, 0.9));
  sun.position.copy(sun.target.position).addScaledVector(dir, -12);
  sun.userData = { key: 'Sun_Beam', base: cfg.intensity, on: true, flicker: 0 };
  sun.castShadow = true;
  sun.shadow.mapSize.set(cfg.shadow, cfg.shadow);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.015;
  Object.assign(sun.shadow.camera, { left: -4.2, right: 4.2, top: 3.4, bottom: -3.4, near: 2, far: 22 });
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun, sun.target);
  lights.push(sun);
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
  });
}

/** Scene fog only affects what is outside the window, so that a foggy day does not fill the room with haze. */
function setupFogFlags(root) {
  const outsideSet = new Set(OUTSIDE);
  for (const wantOutside of [false, true]) {          // outside last: it wins for materials shared with the room
    root.traverse((o) => {
      if (!o.isMesh) return;
      const top = topOf(o, root);
      if (outsideSet.has(top.name) !== wantOutside) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.fog = wantOutside && top.name !== 'Moon';
    });
  }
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

/** Bulb brightness = its own glow × switched on/off × the scene's glow. */
function refreshLampGlow() {
  for (const lamp of lamps) for (const p of lamp.parts) for (const m of Array.isArray(p.material) ? p.material : [p.material]) {
    if (m.userData.glow) m.emissiveIntensity = m.userData.glow * (lamp.on ? 1 : 0.03) * shared.glow;
  }
}

/**
 * Static meshes sharing a material become one (effects/merge.js): about half the draw calls. Kept as they are: what
 * is shown / hidden as a whole (outside, the walls the camera looks through), the lamps (own materials, clicked),
 * the swimming fish, see-through things, and what she sits on or is drawn against one by one (fish.js SEATS).
 */
const KEEP_OWN = /^(Wall_Front_Upper|Wall_Right_Upper|Ceiling|Ceiling_Cornice|Fish_\d+|Bed_|Knit_Throw|Whale_Plush|Armchair|Desk_Chair)/;
function mergeRoom() {
  const outsideSet = new Set(OUTSIDE);
  const made = mergeStatic(world, (o) => {
    const top = topOf(o, world).name;
    return outsideSet.has(top) || KEEP_OWN.test(top) || o.userData.lamp || dof.hidden.includes(o);
  });
  renderer.shadowMap.needsUpdate = true;          // the maps were drawn with the originals
  console.info(`[merge] ${made.reduce((n, m) => n + m.userData.merged.length, 0)} meshes into ${made.length}`);
}

/** Click: a lamp toggles its light. (The focus of the depth of field is fixed, see VIEWS.webcam.dof.) */
function setupClicks() {
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;   // it was a drag
    lens.toScene(ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1));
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
// room.glb's geometry is Draco-compressed (scripts/build_room.py): the decoder lives in public/draco
const draco = new DRACOLoader().setDecoderPath(`${base}draco/`);
const gltfPromise = new Promise((resolve, reject) => new GLTFLoader().setDRACOLoader(draco).load(`${base}room.glb`, resolve,
  (e) => { if (e.total) bar.style.width = `${Math.round((e.loaded / e.total) * 100)}%`; }, reject));

Promise.all([gltfPromise, loadTexture(`${base}sky_day.jpg`), loadTexture(`${base}sky_dusk.jpg`)]).then(([gltf, dayMap, duskMap]) => {
  world = gltf.scene;
  scene.add(world);
  world.updateMatrixWorld(true);

  setupLights(world);
  setupSunBeam();
  setupMeshes(world);
  const materials = indexMaterials(world);
  tuneMaterials(materials);

  const byName = (n) => world.getObjectByName(n);
  outside = OUTSIDE.map(byName).filter(Boolean);
  walls = { front: byName('Wall_Front_Upper'), right: byName('Wall_Right_Upper'), ceiling: byName('Ceiling'), cornice: byName('Ceiling_Cornice') };

  // the moon / sun disc glows or is faded out entirely: it gets no depth, so no ink outline (a ring in the sky by day)
  const moon = byName('Moon');
  if (moon) dof.hidden.push(moon);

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
  setupFogFlags(world);           // after the whale / lamps got their own material copies
  const outsideMaterials = new Set();
  for (const o of outside) o.traverse((m) => { if (m.isMesh) for (const mat of [].concat(m.material)) outsideMaterials.add(mat); });
  toon = createToon(world, { outsideMaterials, indoors: shared.outdoorIndoors, sunEdge: shared.sunEdge, sunEdgeAmount: shared.sunEdgeAmount });   // ... and after everything else that changes shaders
  setupClicks();
  createFish({ scene, camera, renderer, world, dof, lights, outsideNames: OUTSIDE, base, outdoorIndoors: shared.outdoorIndoors, rig })
    .then((fish) => updaters.push(fish.update))
    .catch((err) => console.error('fish:', err))
    .finally(mergeRoom);            // after she has measured the room by its own meshes (floor, seats, armrests)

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

  atmosphere = createAtmosphere({ scene, renderer, lights, materials, fog, shared, maps: { day: dayMap, dusk: duskMap },
    whaleMaterials: whaleAnim ? whaleAnim.materials : [], onGlowChange: refreshLampGlow });
  for (const [key, grade] of Object.entries(gradeEdits)) if (!key.includes('/')) applyGrade(key, 'room', grade);   // grades edited at the desk earlier
  for (const [key, grade] of Object.entries(gradeEdits)) if (key.endsWith('/fish')) applyGrade(key.slice(0, -5), 'fish', grade);
  renderer.shadowMap.needsUpdate = true;          // the baked reflections need the shadows too
  atmosphere.bakeEnvironments(bakeEnvironment);

  renderer.shadowMap.needsUpdate = true;
  document.getElementById('loading').classList.add('hidden');
  window.__room = { scene, camera, rig, renderer, composer, dof, crt, zoom, lights, state, setView, setScene, atmosphere, toon, gradePass, gradePanel, setPixelRatio };   // handy in the dev console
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
  if (zoom.want === 1 && !zoom.cropped) {         // zoomed in, the camera holds still: the zoom's crop follows the mouse instead
    const follow = 1 - Math.exp(-dt * 1.6);                            // slow, eased turn toward the mouse
    rig.yaw += (rig.wantYaw - rig.yaw) * follow;
    rig.pitch += (rig.wantPitch - rig.pitch) * follow;
  }
  aimCamera();
  updateZoom(dt);
  for (const u of updaters) u(t);
  if (atmosphere) atmosphere.update(dt);
  if (motes) motes.material.uniforms.uStrength.value = shared.motes;
  if (rain) rain.material.uniforms.uOpacity.value = shared.rainOpacity;
  if (world) updateWalls();
  if (toon) {
    dof.toon = toon.update(dt, state.toon);
    const radius = THREE.MathUtils.lerp(1, TOON.shadowRadius, dof.toon);
    for (const l of lights) if (l.castShadow) l.shadow.radius = radius * (LIGHTS[l.userData.key].softness ?? 1);
  }
  dof.update(dt, state.focus);
  dof.blurEnabled = state.dof;
  dof.aoEnabled = state.ao;
  bloom.enabled = state.bloom;
  bloom.strength = shared.bloom.strength;
  bloom.threshold = shared.bloom.threshold;
  gradePass.setGrade(shared.grade, shared.fishGrade);
  gradePass.flat = state.flat;
  if (crt.enabled !== state.cctv) crt.enabled = lens.on = state.cctv;
  crt.blur = zoom.blur;
  crt.motion.copy(zoom.motion);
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
 * Adaptive resolution: if the GPU cannot hold ~40 fps, render at a lower pixel ratio; once it runs fast again for a
 * while (GOOD_WINDOWS windows of 90 frames above ~50 fps), back up a step, up to the pixel ratio it started with.
 * Without the way back, one slow spell (the window in the background, the browser holding it to 30 fps) left it
 * blurry and jagged for good. The step that was too slow is not tried again for RETRY_MS, twice as long after each
 * time it proves too slow again, so a GPU just short of it doesn't seesaw.
 * Frames longer than 100 ms, and any while the page is hidden, are ignored: that is the browser throttling it, not
 * a slow GPU.
 */
const GOOD_WINDOWS = 4, RETRY_MS = 60000;
const quality = { sum: 0, n: 0, min: 1.0, max: renderer.getPixelRatio(), cooldown: 0, good: 0, failedPr: Infinity, failedAt: 0, retry: RETRY_MS };
function adaptResolution(raw) {
  if (!world || raw > 0.1 || document.visibilityState !== 'visible') return;
  if (quality.cooldown > 0) { quality.cooldown--; return; }
  quality.sum += raw; quality.n++;
  if (quality.n < 90) return;
  const avg = quality.sum / quality.n;
  quality.sum = 0; quality.n = 0;
  const pr = renderer.getPixelRatio(), now = performance.now();
  if (avg > 1 / 40 && pr > quality.min) {
    setPixelRatio(Math.max(quality.min, pr - 0.25));
    quality.retry = pr === quality.failedPr ? quality.retry * 2 : RETRY_MS;
    Object.assign(quality, { good: 0, failedPr: pr, failedAt: now });
    return;
  }
  quality.good = avg < 1 / 50 ? quality.good + 1 : 0;
  if (quality.good < GOOD_WINDOWS || pr >= quality.max) return;
  const next = Math.min(quality.max, pr + 0.25);
  if (next < quality.failedPr || now - quality.failedAt > quality.retry) { setPixelRatio(next); quality.good = 0; }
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
toggleButton('toon')?.classList.toggle('on', state.toon);
toggleButton('ao')?.classList.toggle('on', state.ao);
document.querySelectorAll('#ui [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
document.querySelectorAll('#ui [data-toggle]').forEach((b) => b.addEventListener('click', () => {
  const key = b.dataset.toggle;
  state[key] = !state[key];
  b.classList.toggle('on', state[key]);
  applyOutside();
}));

// ---- the grading desk (ui/gradePanel.js): edits are kept in the browser until they are copied into config.js ----
const GRADE_KEY = 'whale-room-grades';
let gradeEdits = {};
try { gradeEdits = JSON.parse(localStorage.getItem(GRADE_KEY)) || {}; } catch { gradeEdits = {}; }
const keepGradeEdits = () => { try { localStorage.setItem(GRADE_KEY, JSON.stringify(gradeEdits)); } catch { /* private mode */ } };
const download = (blob, name) => {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
// Two grades per scene: the room's (`grade`) and the character's (`fishGrade`). Until she gets one of her own
// (in config.js or at the desk), she follows the room's.
const gradeProp = (target) => (target === 'fish' ? 'fishGrade' : 'grade');
const editKey = (name, target) => (target === 'fish' ? `${name}/fish` : name);
const fishFollows = (name) => !SCENES[name].fishGrade && !(`${name}/fish` in gradeEdits);
function applyGrade(name, target, grade) {
  atmosphere?.setGrade(name, grade, gradeProp(target));
  if (target === 'room' && fishFollows(name)) atmosphere?.setGrade(name, grade, 'fishGrade');
}
const originalGrade = (name, target) => (target === 'fish' && !SCENES[name].fishGrade
  ? atmosphere.grade(name)                         // she has no grade in config.js: her "original" is the room's current one
  : atmosphere.grade(name, true, gradeProp(target)));
const gradePanel = createGradePanel({
  scene: () => state.scene,
  label: (name) => SCENES[name].label,
  get: (name, target) => atmosphere?.grade(name, false, gradeProp(target)) ?? GRADE_DEFAULT,
  original: (name, target) => (atmosphere ? originalGrade(name, target) : GRADE_DEFAULT),
  edited: (name, target) => editKey(name, target) in gradeEdits,
  follows: (name) => fishFollows(name),
  apply(name, target, grade, keep) {
    if (keep) { gradeEdits[editKey(name, target)] = JSON.parse(JSON.stringify(grade)); keepGradeEdits(); }
    applyGrade(name, target, grade);
  },
  reset(name, target) {
    delete gradeEdits[editKey(name, target)];
    keepGradeEdits();
    if (atmosphere) applyGrade(name, target, originalGrade(name, target));
  },
  setFlat(on) { state.flat = on; },
  saveCube: (name, target) => download(new Blob([cubeFile(atmosphere.grade(name, false, gradeProp(target)), `whale room ${name} ${target}`)], { type: 'text/plain' }),
    `whale-room-${name}${target === 'fish' ? '-fish' : ''}.cube`),
  saveFlat(name) {                                 // render one flat frame and save it before the browser clears the canvas
    gradePass.flat = true;
    crt.enabled = false;                           // the bare flat picture, without the camera screen
    composer.render();
    renderer.domElement.toBlob((blob) => download(blob, `whale-room-${name}-flat.png`), 'image/png');
    gradePass.flat = state.flat;
    crt.enabled = state.cctv;
  },
});
// The desk is a tool for setting the grades, not part of the room: the published build leaves its button out
// (add ?desk to the address to get it there anyway).
const gradeButton = document.querySelector('#ui [data-panel="grade"]');
if (!import.meta.env.DEV && !new URLSearchParams(location.search).has('desk')) gradeButton?.remove();
else gradeButton?.addEventListener('click', () => gradeButton.classList.toggle('on', gradePanel.toggle()));

/** Switch the time of day / weather. */
function setScene(name, instant = false) {
  if (!SCENES[name]) return;
  state.scene = name;
  atmosphere?.set(name, instant);
  document.querySelectorAll('#ui [data-scene]').forEach((b) => b.classList.toggle('on', b.dataset.scene === name));
  state.rain = !!SCENES[name].rain;                // each scene has its default weather; the rain button still overrides
  toggleButton('rain')?.classList.toggle('on', state.rain);
  applyOutside();
  gradePanel.refresh();
}
document.querySelectorAll('#ui [data-scene]').forEach((b) => b.addEventListener('click', () => setScene(b.dataset.scene)));

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  motes?.userData.resize(window.innerHeight * renderer.getPixelRatio());
  applyFov();
});
