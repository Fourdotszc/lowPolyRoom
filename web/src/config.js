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
 *   shadow   : shadow map size (only the key lights cast shadows)
 *   flicker  : candle-like flicker amount
 *   day      : intensity multiplier in daylight;  dayColor: colour in daylight
 */
export const WATT_TO_CD = 0.03;
export const LIGHTS = {
  Key_DeskLamp: { watts: 85, shadow: 1024, day: 0.15 },
  Glow_DeskLamp: { watts: 12, day: 0.15 },
  Key_FloorLamp: { watts: 460, shadow: 1024, day: 0.12 },
  Glow_FloorLamp: { watts: 45, day: 0.12 },
  Glow_Lantern: { watts: 30, flicker: 0.12, day: 0.2 },
  Glow_Candle: { watts: 9, flicker: 0.25, day: 0.4 },
  Glow_Globe: { watts: 9, day: 0.5 },
  Glow_Aquarium: { watts: 55 },
  Glow_Monitor: { watts: 8 },
  Glow_PC: { watts: 5 },
  Glow_Nightstand: { watts: 45, day: 0.15 },
  Moon_Window: { watts: 1400, shadow: 2048, day: 1.3, dayColor: '#fff0d6' },   // becomes the sun by day
  Moon_Outside: { watts: 22000, day: 2.2, dayColor: '#fff6e6' },
  Fill_Room: { watts: 85, day: 3.0, dayColor: '#dfe9ff' },     // the baked environment adds the rest of the ambient
  Fill_Warm: { watts: 75, day: 2.5, dayColor: '#fff3e2' },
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

/** Daytime look (the night values come from the glb itself). */
export const DAY = {
  duration: 3.0,                       // seconds for a full day <-> night blend
  skyNight: 1.5, skyDay: 0.8,          // emissive strength of the sky panorama
  fogColor: 0xcfe0ff, fogDensity: 0.011,
  background: 0x9db7e8,
  exposure: 0.92,
  hemiSky: 0xcfe2ff, hemiGround: 0xd8b99a, hemiIntensity: 1.1,
  envIntensity: 0.9, envDayBoost: 1.0,
  lampGlow: 0.12,                      // how much bulbs / fairy lights still glow by day
  bloomStrength: 0.04, bloomThreshold: 2.4,   // much less bloom in daylight (night: see BLOOM)
  whaleGlow: 0.35,
  glowMaterials: ['Lamp_Glow', 'Lamp_Inner', 'Candle_Wax', 'Lantern_Glow', 'Lamp_Shade_Glass', 'Far_Light'],
  materials: {
    Ridge_Near: { emissive: '#3f7f86', emissiveIntensity: 0.55 },
    Ridge_Far: { emissive: '#a9c8ea', emissiveIntensity: 0.85 },
    Lake: { color: '#4f86c0' },
    Moon: { opacity: 0.0 },
    Fog_Card: { emissive: '#d9f0ff', emissiveIntensity: 0.9, opacity: 0.75 },
    Rain: { opacity: 0.12 },
  },
};

/** Bloom at night: strength, radius, threshold. */
export const BLOOM = { strength: 0.18, radius: 0.45, threshold: 1.5 };

/** Depth of field: blur radius as a fraction of the screen height, and vignette strength. */
export const DOF = { maxBlur: 0.016, vignette: 0.55 };
