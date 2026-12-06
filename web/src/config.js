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
 *   shadow   : shadow map size (only the key lights cast shadows); `softness` widens the shadow's edge (x the usual blur)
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
  Moon_Outside: { watts: 22000, group: 'sunOut', outdoor: true },   // lights the whale and the lake; `outdoor`: scenes decide how much of it reaches the room (sunOut.indoors)
  Fill_Room: { watts: 85, group: 'fillCool' },                // the baked environment adds the rest of the ambient
  Fill_Warm: { watts: 75, group: 'fillWarm' },
  Sun_Beam: { intensity: 12, group: 'beam', shadow: 2048, softness: 2, az: -8, el: 31, color: '#ffa25a' },
};

/** Lamps that can be switched by clicking them: object name prefix -> lights they drive. */
export const SWITCHES = {
  Desk_Lamp: ['Key_DeskLamp', 'Glow_DeskLamp'],
  Floor_Lamp: ['Key_FloorLamp', 'Glow_FloorLamp'],
  Nightstand_Lamp: ['Glow_Nightstand'],
  Lantern: ['Glow_Lantern'],
};

/**
 * A live stream on her monitor, seen by every visitor (effects/screenFeed.js): `url` is the relay's play address
 * (screen-relay/, e.g. https://whale-room-screen.<you>.workers.dev/play/desk), a WHEP endpoint or an HLS playlist (.m3u8);
 * empty = her wallpaper. ?screen=<url> overrides it, ?screen=test shows a test card, ?screen=off turns it off.
 * Streamed only while the monitor is in the picture. `retry`: seconds between tries while nobody is broadcasting.
 */
export const SCREEN_FEED = { url: 'https://whale-room-screen.whale-room-relay.workers.dev/play/desk', retry: 20 };

export const FOG_COLOR = 0x8f78d8;
export const FOG_DENSITY = 0.017;
export const BACKGROUND = 0x0b1030;

/** Seconds for a blend between two scenes. */
export const SCENE_DURATION = 3.0;

/** Materials whose glow follows a scene's `glow` value (bulbs, shades, candle, far lights). */
export const GLOW_MATERIALS = ['Lamp_Glow', 'Lamp_Inner', 'Candle_Wax', 'Lantern_Glow', 'Lamp_Shade_Glass', 'Far_Light'];

/**
 * Time-of-day / weather scenes. Each one lists only what differs from the look that ships in the glb
 * (see `base` in effects/atmosphere.js for every value that can be overridden):
 *   sky        weights of the three sky panoramas + brightness
 *   lights     per light group: `mul` (× the intensity in LIGHTS) and `color`; `beam` is the sunlight through the window (off at night),
 *              with `edge` / `edgeAmount`: colour and strength of the fringe where sun meets shadow (0 = none);
 *              `sunOut.indoors` = how much of the outdoor light also reaches the room (it has no shadows, so it would pass
 *              through the wall and glare on the floor; 1 = all of it, 0 = none)
 *   grade      the colour grade that turns the flat picture into the final one: exposure, colour balance, contrast,
 *              saturation, and lift / gamma / gain wheels for shadows, midtones and highlights. Every value and its
 *              neutral setting is listed in effects/grade.js; the "调色" button opens a desk to set them by eye and
 *              gives the line to paste here.
 *   fishGrade  the same for the character alone (optional: without it she is graded like the room)
 *   hemi       soft sky / ground light,   fog, background, exposure, env (reflection strength)
 *   glow       how much bulbs and fairy lights glow,   whaleGlow,   bloom,   motes (dust in the air)
 *   materials  material properties by material name (colours as hex strings)
 *   rain       whether it rains by default in this scene (the rain button still overrides); `rainOpacity` = how visible the streaks are
 */
export const SCENES = {
  // a rainy night: deep blue outside, a dim room, and warm pools of light around the lamps
  night: {
    label: '夜晚', rain: true, rainOpacity: 0.5,
    sky: { intensity: 0.75 },
    lights: {
      lamp: { mul: 0.85 },                                                       // soft pools of light, not hot spots
      sun: { mul: 0.45, color: '#7fa8ff' }, sunOut: { mul: 0.6, color: '#94b0ff' },
      fillCool: { mul: 0.4, color: '#4f6fd0' }, fillWarm: { mul: 0.35 },
    },
    // set by eye at the grading desk (2026-12-02), like the grades of the other scenes
    grade: { exposure: -0.03, temperature: 1, contrast: 0.761, offset: { x: -0.098, y: -0.107 }, lift: { x: -0.131, y: -0.023, m: -0.015 },
      gamma: { m: -0.04 }, gain: { m: 0.24 }, shadowSat: 0.7, highlightSat: 0.94 },
    fishGrade: { exposure: 0.76, temperature: -0.56, contrast: 0.813, saturation: 1.07, offset: { x: -0.003, y: -0.053 }, lift: { x: -0.131, y: -0.023, m: -0.015 },
      gamma: { x: -0.039, y: -0.065, m: -0.04 }, gain: { m: 0.125 }, shadowSat: 0.67, highlightSat: 1.09 },
    fog: { color: '#2c4080', density: 0.026 },
    background: '#060a1a',
    glow: 0.6,                                                                 // bulbs and shades glow less, so they keep their colour
    bloom: { strength: 0.16, threshold: 1.4 },
    materials: {
      Sky_Night: { emissive: '#4270e6' },                                      // pulls the pink panorama toward blue
      Moon: { emissive: '#8fb0ff', emissiveIntensity: 0.8 },
      Ridge_Far: { emissive: '#22327a' },
      Fog_Card: { emissive: '#5f7fd0', emissiveIntensity: 0.5 },
    },
  },

  dusk: {
    label: '黄昏', rain: false,
    sky: { night: 0, day: 0, dusk: 1, intensity: 1.7 },                          // the window is the brightest thing in the room
    lights: {
      lamp: { mul: 0.45 },
      beam: { mul: 0.55 },                                                       // the sun itself: long shadows across the floor
      sun: { mul: 0.3, color: '#ff9a5c' }, sunOut: { mul: 2.6, color: '#ffb080', indoors: 0.15 },   // just a soft glow around the window
      fillCool: { mul: 0.8, color: '#a48fd6' }, fillWarm: { mul: 1.0, color: '#ffab80' },
    },
    hemi: { intensity: 0.28, sky: '#ffb99a', ground: '#7a5c94' },
    grade: { exposure: 0.42, temperature: -0.735, tint: -0.3, contrast: 0.89, saturation: 1.025, offset: { x: 0.067, y: 0.084 }, lift: { m: 0.125 },
      gamma: { x: 0.107, y: 0.16, m: 0.35 }, gain: { x: 0.001, y: -0.007, m: 0.125 }, shadowSat: 0.615, highlightSat: 0.08 },
    fishGrade: { temperature: 0.495, tint: -0.3, contrast: 0.869, gamma: { x: -0.039, y: -0.037, m: 0.27 }, shadowSat: 1.07, highlightSat: 1.08 },
    fog: { color: '#f2ab9d', density: 0.021 },                                 // a glowing haze over the lake and the far ridge
    background: '#6a3f70',
    exposure: 0.97,
    glow: 0.6, whaleGlow: 0.6,
    bloom: { strength: 0.14, threshold: 1.6 },
    materials: {
      Ridge_Near: { emissive: '#5a3560', emissiveIntensity: 0.6 },
      Ridge_Far: { emissive: '#d98a9f', emissiveIntensity: 1.1 },
      Lake: { color: '#d07a8c' },
      Moon: { emissive: '#ffb878', emissiveIntensity: 3.4, opacity: 1.0 },     // the disc becomes the setting sun
      Fog_Card: { emissive: '#ffae90', emissiveIntensity: 1.2, opacity: 0.85 },
    },
  },

  // a clear day: the room rests in soft, greyish sky light (low contrast, muted colours, shadows a little cool),
  // and one warm patch of sun through the window draws the eye
  day: {
    label: '白天', rain: false,
    sky: { night: 0, day: 1, dusk: 0, intensity: 1.45 },                          // daylight outside is brighter than the room
    lights: {
      lamp: { mul: 0.1 },
      // the sun: a pale warm light, with an orange-red fringe where it turns into shadow
      beam: { mul: 2.4, color: '#ffd9a8', edge: '#ff6a30', edgeAmount: 0.9 },
      sun: { mul: 0.35, color: '#e2e9f8' },                                      // sky light from the window: weak, a little cool
      sunOut: { mul: 3.6, color: '#fff6e6', indoors: 0 },
      fillCool: { mul: 3.4, color: '#e0e6f5' }, fillWarm: { mul: 1.2, color: '#e0e6f5' },
    },
    hemi: { intensity: 1.7, sky: '#e2e6f0', ground: '#cfd0d8' },               // plenty of near-neutral ambient light: the shadows stay light
    grade: { exposure: -0.82, temperature: 0.33, tint: 0.19, contrast: 0.694, pivot: 0.277, saturation: 1.025, offset: { x: -0.483, y: -0.063 },
      lift: { x: -0.022, y: -0.01, m: 0.185 }, gamma: { x: -0.072, y: -0.066, m: -0.21 }, gain: { x: 0.054, y: 0.089, m: 0.07 },
      shadowSat: 0.67, highlightSat: 0.765 },
    fishGrade: { exposure: -0.82, temperature: 0.33, tint: 0.19, contrast: 0.845, pivot: 0.277, saturation: 1.025, offset: { x: -0.483, y: -0.063 },
      lift: { x: -0.022, y: -0.01, m: -0.1 }, gamma: { x: -0.072, y: -0.066, m: -0.35 }, gain: { x: 0.054, y: 0.089, m: 0.07 },
      shadowSat: 0.67, highlightSat: 0.765 },
    fog: { color: '#e4edff', density: 0.018 },
    background: '#c9d8f4',
    exposure: 1.42,
    env: 0.55,                                                                  // less of the red wood bouncing into the shadows
    glow: 0.1, whaleGlow: 0.35,
    bloom: { strength: 0.03, threshold: 2.0 },
    materials: {
      Ridge_Near: { emissive: '#5fa7a6', emissiveIntensity: 0.8 },
      Ridge_Far: { emissive: '#b4d2f0', emissiveIntensity: 1.1 },
      Lake: { color: '#78b0e4' },
      Moon: { opacity: 0.0 },
      Fog_Card: { emissive: '#d9f0ff', emissiveIntensity: 1.2, opacity: 0.75 },
    },
  },

  fog: {
    label: '雾天', rain: false,
    // a blue-green haze, as if the room stood under water: the window is the light, the room a cool silhouette
    sky: { night: 0, day: 1, dusk: 0, intensity: 0.9 },                       // hidden behind the fog anyway
    lights: {
      lamp: { mul: 0.3 },
      sun: { mul: 2.0, color: '#9fe6ff' }, sunOut: { mul: 0.8, color: '#bfeaf5' },
      fillCool: { mul: 2.4, color: '#8fd6e8' }, fillWarm: { mul: 1.0, color: '#8fcbd6' },
    },
    hemi: { intensity: 0.95, sky: '#b0ecf5', ground: '#5f9aa8' },
    grade: { exposure: -0.406, temperature: -0.525, tint: -0.42, contrast: 0.838, pivot: 0.338, saturation: 0.7, offset: { x: -0.386, y: 0.016 },
      lift: { x: 0.008, y: -0.002 }, gamma: { x: -0.012, y: -0.032, m: 0.015 }, highlightSat: 1.005 },
    fishGrade: { exposure: -0.31, temperature: -0.525, tint: 0.615, contrast: 1.072, pivot: 0.338, saturation: 0.7, offset: { x: -0.386, y: 0.016 },
      lift: { x: 0.008, y: -0.002 }, gamma: { x: -0.012, y: -0.032, m: -0.125 }, shadowSat: 1.3, highlightSat: 1.005 },
    fog: { color: '#7fd6fa', density: 0.08 },                                  // only things outside are fogged
    background: '#7fd6fa',
    exposure: 1.0,
    glow: 0.4, whaleGlow: 0.3,
    bloom: { strength: 0.12, threshold: 1.7 },
    motes: 0.4,
    materials: {
      Ridge_Near: { emissive: '#4f9ab8', emissiveIntensity: 0.5 },
      Ridge_Far: { emissive: '#7cc4dc', emissiveIntensity: 0.8 },
      Lake: { color: '#5fa9c6' },
      Moon: { opacity: 0.0 },
      Fog_Card: { emissive: '#b4ecff', emissiveIntensity: 1.15, opacity: 1.0 },
    },
  },
};

/** Bloom at night: strength, radius, threshold. */
export const BLOOM = { strength: 0.18, radius: 0.45, threshold: 1.5 };

/**
 * Toon look (the "卡通" button): two-tone lighting mixed into the PBR materials, see effects/toon.js.
 *   on           start in toon mode
 *   amount       how far the button goes: 0 = PBR, 1 = full toon, in between = a mix of both
 *   fade         seconds for the switch
 *   edge / soft  where the lit side ends (N·L of the light) and how soft that edge is (0.01 = hard cel edge):
 *                the light fades in from N·L = edge - soft to edge + soft
 *   level        brightness of the lit side (a stepped light has no cosine falloff, so < 1 keeps the exposure)
 *   ambient      × ambient light: lifts the shadow side into a flat coloured tone
 *   flatten      how much of the normal maps is removed,   textureBlur: mip levels the colour textures are blurred by
 *   specular     × highlights (glass and metal keep theirs)
 *   shadowRadius softness of cast shadows in shadow-map texels (PBR uses 1)
 *   saturation   × the scene's saturation,   shadowTint / shadowLift: colour and amount mixed into dark areas
 *   outline      strength of the ink line (0 = none), outlineWidth in pixels at 900 px screen height, outlineColor = what the line multiplies the image by
 *   outlineNear  the line has its full width up to this distance (metres) and gets thinner in proportion beyond it,
 *                but never thinner than outlineMin × the width (1 = same width everywhere)
 *   cloth        cloth, cushions, plush, rugs (materials whose name starts with one of `materials`) get their own values:
 *                a wide, gentle falloff instead of a crisp edge, and more of their weave (normal map) left in
 */
export const TOON = {
  on: true,                 // the scene grades were set with the toon look on
  amount: 1.0,
  fade: 0.6,
  edge: 0.2, soft: 0.06,
  level: 0.7,
  ambient: 1.5,
  flatten: 0.8, textureBlur: 1.2,
  specular: 0.3,
  shadowRadius: 0.6,
  saturation: 1.12, shadowTint: '#6a4fd0', shadowLift: 0.03,
  outline: 0.7, outlineWidth: 2.0, outlineColor: '#3a2a5c',
  outlineNear: 1.6, outlineMin: 0.25,
  cloth: {
    materials: ['Plaid_', 'Knit_', 'Upholstery', 'Rug_', 'Plush_', 'Fringe_', 'Curtain_', 'Cream_Fabric'],
    edge: 0.38, soft: 0.38,
    flatten: 0.45,
  },
};

/** Depth of field: blur radius as a fraction of the screen height, and vignette strength. */
export const DOF = { maxBlur: 0.016, vignette: 0.55 };
// screen-space ambient occlusion (effects/dof.js step 4): `radius` in metres, `bias` keeps flat surfaces clear
export const AO = { on: true, radius: 0.5, intensity: 2.2, bias: 0.08, maxDist: 20 };

/**
 * The relay that makes the room live (relay/, a Cloudflare Worker): its address, e.g.
 * 'wss://whale-room-relay.<account>.workers.dev'. With a host online (host/room-host.mjs on the owner's computer)
 * everyone watching sees the same her, and their clicks go to the host. Empty: she lives on her own in each page.
 */
export const RELAY = 'wss://whale-room-relay.whale-room-relay.workers.dev';
