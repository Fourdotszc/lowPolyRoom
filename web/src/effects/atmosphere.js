import * as THREE from 'three';
import { LIGHTS, SCENES, SCENE_DURATION, GLOW_MATERIALS, BLOOM, FOG_COLOR, FOG_DENSITY, BACKGROUND } from '../config.js';
import { GRADE_DEFAULT } from './grade.js';

const C = (v) => new THREE.Color(v);

/** Blend two value trees (leaves are numbers or THREE.Color) into `out`. */
function mix(a, b, k, out = {}) {
  for (const key of Object.keys(a)) {
    const x = a[key];
    if (x && x.isColor) out[key] = (out[key] || new THREE.Color()).lerpColors(x, b[key], k);
    else if (typeof x === 'number') out[key] = x + (b[key] - x) * k;
    else out[key] = mix(x, b[key], k, out[key] || {});
  }
  return out;
}

/** Copy of `base` with the overrides of a scene preset applied (colours given as hex strings). */
function resolve(base, over) {
  const out = {};
  for (const key of Object.keys(base)) {
    const x = base[key];
    const o = over ? over[key] : undefined;
    if (x && x.isColor) out[key] = o !== undefined ? C(o) : x.clone();
    else if (typeof x === 'number') out[key] = o !== undefined ? o : x;
    else out[key] = resolve(x, o);
  }
  return out;
}

/**
 * Time-of-day / weather scenes (night, dusk, day, fog ... see SCENES in config.js).
 * Every scene is a set of overrides on top of the look that comes with the glb; switching scenes blends
 * all values over SCENE_DURATION seconds:
 *  - the sky panorama cross-fades between the night, day and dusk textures in its shader
 *  - light groups change strength and colour (the "moon through the window" spot doubles as the sun), a hemisphere light joins in
 *  - fog, ridges, lake, moon / sun disc, glowing bulbs, bloom, exposure and the page background follow
 *  - the reflection environment (baked once per scene) swaps half-way through
 */
export function createAtmosphere({ scene, renderer, lights, materials, fog, shared, whaleMaterials = [], maps, onGlowChange }) {
  // ---- sky: weighted mix of three panoramas ----
  const uSkyW = { value: new THREE.Vector3(1, 0, 0) };
  const sky = materials.get('Sky_Night');
  if (sky) {
    sky.color.setScalar(0);                              // emissive only
    sky.onBeforeCompile = (shader) => {
      shader.uniforms.uSkyW = uSkyW;
      shader.uniforms.uDayMap = { value: maps.day };
      shader.uniforms.uDuskMap = { value: maps.dusk || maps.day };
      shader.fragmentShader = 'uniform vec3 uSkyW;\nuniform sampler2D uDayMap;\nuniform sampler2D uDuskMap;\n' + shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#ifdef USE_EMISSIVEMAP
          totalEmissiveRadiance *= texture2D( emissiveMap, vEmissiveMapUv ).rgb * uSkyW.x
            + texture2D( uDayMap, vEmissiveMapUv ).rgb * uSkyW.y
            + texture2D( uDuskMap, vEmissiveMapUv ).rgb * uSkyW.z;
        #endif`,
      );
    };
    sky.customProgramCacheKey = () => 'sky-scenes';
    sky.needsUpdate = true;
  }

  // ---- lights ----
  const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 0);
  scene.add(hemi);
  const lit = lights.map((l) => ({ l, night: l.userData.base, group: LIGHTS[l.userData.key].group }));
  const groupColor = (g) => (lit.find((e) => e.group === g)?.l.color.clone() ?? C(0xffffff));

  // ---- materials: every property that any scene overrides is captured from the glb as its base value ----
  const matBase = {};
  const mats = {};
  for (const preset of Object.values(SCENES)) {
    for (const [name, props] of Object.entries(preset.materials || {})) {
      const m = materials.get(name);
      if (!m) continue;
      mats[name] = m;
      matBase[name] ??= {};
      for (const prop of Object.keys(props)) {
        if (prop in matBase[name]) continue;
        matBase[name][prop] = m[prop] && m[prop].isColor ? m[prop].clone() : m[prop];
        if (prop === 'opacity') m.transparent = true;
      }
    }
  }
  const whale = whaleMaterials.map((m) => ({ m, ei: m.emissiveIntensity }));
  const glowing = GLOW_MATERIALS.map((n) => materials.get(n)).filter(Boolean).map((m) => ({ m, ei: m.emissiveIntensity }));

  // ---- base values = the look that ships in the glb; every scene (night included) overrides some of them ----
  const base = {
    sky: { night: 1, day: 0, dusk: 0, intensity: 1.5 },
    lights: {
      lamp: { mul: 1 }, screen: { mul: 1 },
      sun: { mul: 1, color: groupColor('sun') },
      sunOut: { mul: 1, color: groupColor('sunOut'), indoors: 1 },   // indoors: how much of it leaks through the wall into the room
      fillCool: { mul: 1, color: groupColor('fillCool') }, fillWarm: { mul: 1, color: groupColor('fillWarm') },
      // sunlight through the window: only some scenes turn it on. `edge` / `edgeAmount`: the colour fringe where it meets shadow
      beam: { mul: 0, color: groupColor('beam'), edge: C('#ff5a2a'), edgeAmount: 0 },
    },
    hemi: { intensity: 0, sky: C('#cfe2ff'), ground: C('#d8b99a') },
    fog: { color: C(FOG_COLOR), density: FOG_DENSITY },
    background: C(BACKGROUND),
    exposure: 1.0,
    env: 0.9,
    glow: 1.0,                       // bulbs, lamp shades, fairy lights
    whaleGlow: 1.0,
    motes: 0.55,
    rainOpacity: 0.32,
    bloom: { strength: BLOOM.strength, threshold: BLOOM.threshold },
    grade: GRADE_DEFAULT,            // colour grade, see effects/grade.js
    fishGrade: GRADE_DEFAULT,        // the character's own grade; a scene without one uses its `grade` for her too
    materials: matBase,
  };
  const presets = Object.fromEntries(Object.entries(SCENES).map(([name, over]) => [name, resolve(base, over)]));
  for (const [name, over] of Object.entries(SCENES)) if (!over.fishGrade) presets[name].fishGrade = resolve(presets[name].grade);
  const env = {};
  const state = { name: Object.keys(SCENES)[0], from: null, t: 1 };
  const current = resolve(presets[state.name]);

  function apply(v) {
    uSkyW.value.set(v.sky.night, v.sky.day, v.sky.dusk);
    if (sky) sky.emissiveIntensity = v.sky.intensity;
    for (const e of lit) {
      const g = v.lights[e.group];
      e.l.userData.base = e.night * g.mul;
      if (g.color) e.l.color.copy(g.color);
      e.l.intensity = e.l.userData.on ? e.l.userData.base : 0;
    }
    hemi.intensity = v.hemi.intensity;
    hemi.color.copy(v.hemi.sky);
    hemi.groundColor.copy(v.hemi.ground);
    for (const [name, props] of Object.entries(v.materials)) {
      for (const [prop, val] of Object.entries(props)) {
        if (val && val.isColor) mats[name][prop].copy(val); else mats[name][prop] = val;
      }
    }
    for (const w of whale) w.m.emissiveIntensity = w.ei * v.whaleGlow;
    shared.glow = v.glow;
    shared.motes = v.motes;
    shared.rainOpacity = v.rainOpacity;
    shared.bloom = v.bloom;
    shared.grade = v.grade;
    shared.fishGrade = v.fishGrade;
    shared.outdoorIndoors.value = v.lights.sunOut.indoors;
    shared.sunEdge.value.copy(v.lights.beam.edge);
    shared.sunEdgeAmount.value = v.lights.beam.edgeAmount;
    for (const g of glowing) g.m.emissiveIntensity = g.ei * v.glow;
    onGlowChange?.();
    fog.color.copy(v.fog.color);
    fog.density = v.fog.density;
    scene.background.copy(v.background);
    renderer.toneMappingExposure = v.exposure;
    scene.environmentIntensity = v.env;
  }

  return {
    state,
    names: Object.keys(SCENES),
    /** Bake one reflection environment per scene. `bake()` must return a PMREM texture of the scene as it is lit now. */
    bakeEnvironments(bake) {
      for (const name of Object.keys(presets)) {
        apply(presets[name]);
        env[name] = bake();
      }
      // from here on only `current` is shown (never a preset itself): later changes to a preset reach the picture through it
      mix(presets[state.name], presets[state.name], 1, current);
      apply(current);
      scene.environment = env[state.name];
    },
    /**
     * A colour grade of a scene as plain values. `key`: 'grade' (the room) or 'fishGrade' (the character);
     * `original` = the one from config.js, whatever was set since.
     */
    grade(name, original = false, key = 'grade') {
      return resolve(original ? resolve(base.grade, SCENES[name][key] ?? SCENES[name].grade) : presets[name][key]);
    },
    /** Replace a colour grade of a scene (the grading desk does this while you drag). */
    setGrade(name, grade, key = 'grade') {
      if (!presets[name]) return;
      presets[name][key] = resolve(base.grade, grade);
      if (name !== state.name || state.t < 1) return;          // another scene, or mid-blend: the blend picks it up
      mix(presets[name][key], presets[name][key], 1, current[key]);
      shared[key] = current[key];
    },
    /** Switch to another scene (blended), or jump there with `instant`. */
    set(name, instant = false) {
      if (!presets[name]) return;
      state.name = name;
      if (instant) {
        state.t = 1;
        mix(presets[name], presets[name], 1, current);
        apply(current);
        scene.environment = env[name] || scene.environment;
        return;
      }
      state.from = resolve(current);
      state.t = 0;
    },
    update(dt) {
      if (state.t >= 1) return false;
      state.t = Math.min(1, state.t + dt / SCENE_DURATION);
      const k = state.t * state.t * (3 - 2 * state.t);
      mix(state.from, presets[state.name], k, current);
      apply(current);
      // swap the reflection environment in the middle of the blend, dipping its strength to hide the cut
      if (k > 0.5 && env[state.name] && scene.environment !== env[state.name]) scene.environment = env[state.name];
      scene.environmentIntensity = current.env * (0.35 + 0.65 * Math.abs(2 * k - 1));
      return true;
    },
  };
}
