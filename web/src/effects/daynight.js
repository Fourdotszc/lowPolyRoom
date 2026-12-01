import * as THREE from 'three';
import { LIGHTS, DAY } from '../config.js';

const lerp = THREE.MathUtils.lerp;

/**
 * Day / night blend, driven by one value k (0 = night, 1 = day):
 *  - the sky panorama cross-fades between two textures in its shader
 *  - the "moon through the window" spot becomes the sun; lamps dim, fills brighten, a hemisphere light joins in
 *  - fog, ridges, lake, moon, glowing bulbs and the page background follow
 *  - the reflection environment swaps half-way through
 */
export function createDayNight({ scene, renderer, world, lights, materials, fog, shared, whaleMaterials = [], dayMap, onGlowChange }) {
  const state = { k: 0, target: 0, envIsDay: false };
  const env = { night: null, day: null };

  // ---- sky: blend night and day panoramas ----
  const uDay = { value: 0 };
  const sky = materials.get('Sky_Night');
  if (sky) {
    sky.color.setScalar(0);                              // emissive only
    sky.onBeforeCompile = (shader) => {
      shader.uniforms.uDay = uDay;
      shader.uniforms.uDayMap = { value: dayMap };
      shader.fragmentShader = 'uniform float uDay;\nuniform sampler2D uDayMap;\n' + shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#ifdef USE_EMISSIVEMAP
          vec3 skyNight = texture2D( emissiveMap, vEmissiveMapUv ).rgb;
          vec3 skyDay = texture2D( uDayMap, vEmissiveMapUv ).rgb;
          totalEmissiveRadiance *= mix( skyNight, skyDay, uDay );
        #endif`,
      );
    };
    sky.customProgramCacheKey = () => 'sky-day-night';
    sky.needsUpdate = true;
  }

  // ---- lights ----
  const hemi = new THREE.HemisphereLight(DAY.hemiSky, DAY.hemiGround, 0);
  scene.add(hemi);
  const lit = lights.map((l) => {
    const cfg = LIGHTS[l.userData.key];
    return { l, night: l.userData.base, nightColor: l.color.clone(), mul: cfg.day ?? 1, dayColor: cfg.dayColor ? new THREE.Color(cfg.dayColor) : null };
  });

  // ---- materials that change with the time of day ----
  const blends = [];
  const blend = (name, props) => {
    const m = materials.get(name);
    if (!m) return;
    const b = { m };
    if (props.emissive) b.emissive = [m.emissive.clone(), new THREE.Color(props.emissive)];
    if (props.color) b.color = [m.color.clone(), new THREE.Color(props.color)];
    if (props.emissiveIntensity !== undefined) b.ei = [m.emissiveIntensity, props.emissiveIntensity];
    if (props.opacity !== undefined) { b.opacity = [m.opacity, props.opacity]; m.transparent = true; }
    blends.push(b);
  };
  for (const [name, props] of Object.entries(DAY.materials)) blend(name, props);
  const whale = whaleMaterials.map((m) => ({ m, ei: m.emissiveIntensity }));
  const glowing = DAY.glowMaterials.map((n) => materials.get(n)).filter(Boolean).map((m) => ({ m, ei: m.emissiveIntensity }));

  const fogNight = fog.color.clone();
  const fogDay = new THREE.Color(DAY.fogColor);
  const fogDensity = fog.density;
  const bgNight = scene.background.clone();
  const bgDay = new THREE.Color(DAY.background);
  const envBase = () => DAY.envIntensity;

  function apply(k) {
    uDay.value = k;
    shared.day = k;
    if (sky) sky.emissiveIntensity = lerp(DAY.skyNight, DAY.skyDay, k);
    for (const e of lit) {
      e.l.userData.base = e.night * lerp(1, e.mul, k);
      if (e.dayColor) e.l.color.lerpColors(e.nightColor, e.dayColor, k);
      e.l.intensity = e.l.userData.on ? e.l.userData.base : 0;
    }
    hemi.intensity = DAY.hemiIntensity * k;
    for (const b of blends) {
      if (b.emissive) b.m.emissive.lerpColors(b.emissive[0], b.emissive[1], k);
      if (b.color) b.m.color.lerpColors(b.color[0], b.color[1], k);
      if (b.ei) b.m.emissiveIntensity = lerp(b.ei[0], b.ei[1], k);
      if (b.opacity) b.m.opacity = lerp(b.opacity[0], b.opacity[1], k);
    }
    for (const w of whale) w.m.emissiveIntensity = w.ei * lerp(1, DAY.whaleGlow, k);
    shared.glow = lerp(1, DAY.lampGlow, k);                 // read by the lamp switches and the fairy lights
    for (const g of glowing) g.m.emissiveIntensity = g.ei * shared.glow;
    onGlowChange?.();
    fog.color.lerpColors(fogNight, fogDay, k);
    fog.density = lerp(fogDensity, DAY.fogDensity, k);
    scene.background.lerpColors(bgNight, bgDay, k);
    renderer.toneMappingExposure = lerp(1.0, DAY.exposure, k);
    // swap the reflection environment in the middle of the transition, dipping its strength to hide the cut
    const wantDay = k > 0.5;
    if (env.day && wantDay !== state.envIsDay) {
      scene.environment = wantDay ? env.day : env.night;
      state.envIsDay = wantDay;
    }
    scene.environmentIntensity = (wantDay ? envBase() * DAY.envDayBoost : envBase()) * (0.35 + 0.65 * Math.abs(2 * k - 1));
  }

  return {
    state,
    /** Bake the reflection environments for both ends of the blend. `bake()` must return a PMREM texture. */
    bakeEnvironments(bake) {
      apply(0);
      env.night = bake();
      apply(1);
      env.day = bake();
      state.envIsDay = false;
      scene.environment = env.night;
      apply(0);
    },
    set(day) { state.target = day ? 1 : 0; },
    get isDay() { return state.target === 1; },
    update(dt) {
      if (state.k === state.target) return false;
      const step = dt / DAY.duration;
      state.k = state.target > state.k ? Math.min(state.target, state.k + step) : Math.max(state.target, state.k - step);
      const k = state.k;
      apply(k * k * (3 - 2 * k));
      return true;
    },
  };
}
