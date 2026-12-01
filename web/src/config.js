import * as THREE from 'three';

/** Blender (x right, y back, z up) -> three.js / glTF (x right, y up, -z back). */
export const B = (x, y, z) => new THREE.Vector3(x, z, -y);

/** Room size in Blender units (metres). */
export const ROOM = { W: 5.2, D: 6.0, H: 2.7 };

/**
 * Camera presets. `hfov` is the horizontal field of view in degrees (kept constant across window sizes);
 * `look` / `lookV` are how far (degrees) the camera turns left-right / up-down when the mouse reaches the window edge;
 * `dof` is the fixed focus: sharp within `range` metres of `focus`, fully blurred `falloff` metres further.
 */
export const VIEWS = {
  // The view of the webcam standing on the desk. `pos` is replaced at load time by the lens of the "Webcam" object
  // (`lens` = point just in front of the lens in the webcam's local space). It looks toward the bed, tilted down
  // a little so that the things on the desk in front of it are in frame.
  webcam: { pos: B(2.80, 0.66, 1.24), lens: [0, 0.45, 0.06], target: B(1.34, 5.15, 0.05), hfov: 106, outside: true,
    look: 12, lookV: 6,
    dof: { on: 'Plant_Desk', focus: 3.25, range: 1.0, falloff: 5.0 } },   // locked: `focus` is measured to the `on` object at load
};

/** Everything beyond the window (hidden in the dollhouse view). */
export const OUTSIDE = ['Sky', 'Outside_Lake', 'Ridge_Far', 'Ridge_Near', 'Night_Conifers', 'Far_Lights', 'Moon', 'Sky_Whale', 'Fog_Cards', 'Rain'];

/**
 * Lights by Blender object name.
 *   watts    : power in Blender watts; three.js intensity = watts × WATT_TO_CD
 *              (Blender's point/spot radiant intensity is W / 4π², plus the +0.25 EV exposure used for the renders)
 *   group    : scenes (see SCENES) scale and tint lights per group
 *   shadow   : shadow map size (only the key lights cast shadows)
 *   flicker  : candle-like flicker amount
 * `Sun_Beam` is not in the glb: it is a parallel light made in the viewer (see setupSunBeam in main.js) for the low
 * sun that rakes through the window at dusk. `intensity` is its three.js strength, `az` / `el` its direction in
 * degrees (az: 0 = straight in through the window, negative = toward the front of the room; el: height above the horizon).
 */
export const WATT_TO_CD = 0.03;
export const LIGHTS = {
  Key_DeskLamp: { watts: 85, group: 'lamp', shadow: 1024 },
  Glow_DeskLamp: { watts: 12, group: 'lamp' },
  Key_FloorLamp: { watts: 460, group: 'lamp', shadow: 1024 },
  Glow_FloorLamp: { watts: 45, group: 'lamp' },
  Glow_Lantern: { watts: 30, group: 'lamp', flicker: 0.12 },
  Glow_Candle: { watts: 9, group: 'lamp', flicker: 0.25 },
  Glow_Globe: { watts: 9, group: 'lamp' },
  Glow_Nightstand: { watts: 45, group: 'lamp' },
  Glow_Aquarium: { watts: 55, group: 'screen' },
  Glow_Monitor: { watts: 8, group: 'screen' },
  Glow_PC: { watts: 5, group: 'screen' },
  Moon_Window: { watts: 1400, group: 'sun', shadow: 2048 },   // moonlight through the window; doubles as the sun
  Moon_Outside: { watts: 22000, group: 'sunOut' },            // lights the whale outside
  Fill_Room: { watts: 85, group: 'fillCool' },                // the baked environment adds the rest of the ambient
  Fill_Warm: { watts: 75, group: 'fillWarm' },
  Sun_Beam: { intensity: 12, group: 'beam', shadow: 2048, az: -8, el: 31, color: '#ffa25a' },
};

/** Lamps that can be switched by clicking them: object name prefix -> lights they drive. */
export const SWITCHES = {
  Desk_Lamp: ['Key_DeskLamp', 'Glow_DeskLamp'],
  Floor_Lamp: ['Key_FloorLamp', 'Glow_FloorLamp'],
  Nightstand_Lamp: ['Glow_Nightstand'],
  Lantern: ['Glow_Lantern'],
};

export const FOG_COLOR = 0x8f78d8;
export const FOG_DENSITY = 0.017;
export const BACKGROUND = 0x0b1030;

/** Seconds for a blend between two scenes. */
export const SCENE_DURATION = 3.0;

/** Materials whose glow follows a scene's `glow` value (bulbs, shades, candle, far lights). */
export const GLOW_MATERIALS = ['Lamp_Glow', 'Lamp_Inner', 'Candle_Wax', 'Lantern_Glow', 'Lamp_Shade_Glass', 'Far_Light'];

/**
 * Time-of-day / weather scenes. Each one lists only what differs from the night look that ships in the glb
 * (see `base` in effects/atmosphere.js for every value that can be overridden):
 *   sky        weights of the three sky panoramas + brightness
 *   lights     per light group: `mul` (× night intensity) and `color`; `beam` is the low sun through the window (off at night)
 *   grade      final colour grade: `saturation` (1 = unchanged) and `tint`
 *   hemi       soft sky / ground light,   fog, background, exposure, env (reflection strength)
 *   glow       how much bulbs and fairy lights glow,   whaleGlow,   bloom,   motes (dust in the air)
 *   materials  material properties by material name (colours as hex strings)
 *   rain       whether it rains by default in this scene (the rain button still overrides)
 */
export const SCENES = {
  night: { label: '夜晚', rain: true },

  dusk: {
    label: '黄昏', rain: false,
    sky: { night: 0, day: 0, dusk: 1, intensity: 1.1 },
    lights: {
      lamp: { mul: 0.45 },
      beam: { mul: 1.0 },                                                        // the sun itself: long shadows across the floor
      sun: { mul: 0.3, color: '#ff9a5c' }, sunOut: { mul: 1.6, color: '#ffb080' },   // just a soft glow around the window
      fillCool: { mul: 0.8, color: '#a48fd6' }, fillWarm: { mul: 1.0, color: '#ffab80' },
    },
    hemi: { intensity: 0.28, sky: '#ffb99a', ground: '#7a5c94' },
    fog: { color: '#e9a39c', density: 0.015 },
    background: '#4a2f63',
    exposure: 0.97,
    glow: 0.6, whaleGlow: 0.6,
    bloom: { strength: 0.14, threshold: 1.6 },
    materials: {
      Ridge_Near: { emissive: '#33234f', emissiveIntensity: 0.35 },
      Ridge_Far: { emissive: '#c7799a', emissiveIntensity: 0.75 },
      Lake: { color: '#a65a78' },
      Moon: { emissive: '#ffb878', emissiveIntensity: 2.6, opacity: 1.0 },     // the disc becomes the setting sun
      Fog_Card: { emissive: '#ffae90', emissiveIntensity: 0.9, opacity: 0.85 },
      Rain: { opacity: 0.1 },
    },
  },

  day: {
    label: '白天', rain: false,
    sky: { night: 0, day: 1, dusk: 0, intensity: 0.8 },
    lights: {
      lamp: { mul: 0.15 },
      sun: { mul: 1.3, color: '#fff0d6' }, sunOut: { mul: 2.2, color: '#fff6e6' },
      fillCool: { mul: 3.0, color: '#dfe9ff' }, fillWarm: { mul: 2.5, color: '#fff3e2' },
    },
    hemi: { intensity: 1.1, sky: '#cfe2ff', ground: '#d8b99a' },
    fog: { color: '#cfe0ff', density: 0.011 },
    background: '#9db7e8',
    exposure: 0.92,
    glow: 0.12, whaleGlow: 0.35,
    bloom: { strength: 0.04, threshold: 2.4 },
    materials: {
      Ridge_Near: { emissive: '#3f7f86', emissiveIntensity: 0.55 },
      Ridge_Far: { emissive: '#a9c8ea', emissiveIntensity: 0.85 },
      Lake: { color: '#4f86c0' },
      Moon: { opacity: 0.0 },
      Fog_Card: { emissive: '#d9f0ff', emissiveIntensity: 0.9, opacity: 0.75 },
      Rain: { opacity: 0.12 },
    },
  },

  fog: {
    label: '雾天', rain: false,
    sky: { night: 0, day: 1, dusk: 0, intensity: 0.9 },                       // hidden behind the fog anyway
    lights: {
      lamp: { mul: 0.3 },
      sun: { mul: 0.9, color: '#e3ecff' }, sunOut: { mul: 0.8, color: '#e9eef8' },
      fillCool: { mul: 3.4, color: '#dde8ff' }, fillWarm: { mul: 1.8, color: '#e2e9f5' },
    },
    hemi: { intensity: 1.35, sky: '#e6eeff', ground: '#c3c9d6' },
    grade: { saturation: 0.52, tint: '#eaf1ff' },                             // cold, washed-out light indoors too
    fog: { color: '#c9cfe0', density: 0.08 },                                  // only things outside are fogged
    background: '#c9cfe0',
    exposure: 0.95,
    glow: 0.4, whaleGlow: 0.3,
    bloom: { strength: 0.08, threshold: 1.9 },
    motes: 0.3,
    materials: {
      Ridge_Near: { emissive: '#8f98ae', emissiveIntensity: 0.5 },
      Ridge_Far: { emissive: '#c5cbda', emissiveIntensity: 0.8 },
      Lake: { color: '#aab2c4' },
      Moon: { opacity: 0.0 },
      Fog_Card: { emissive: '#e3e8f2', emissiveIntensity: 0.85, opacity: 1.0 },
      Rain: { opacity: 0.2 },
    },
  },
};

/** Bloom at night: strength, radius, threshold. */
export const BLOOM = { strength: 0.18, radius: 0.45, threshold: 1.5 };

/** Depth of field: blur radius as a fraction of the screen height, and vignette strength. */
export const DOF = { maxBlur: 0.016, vignette: 0.55 };
