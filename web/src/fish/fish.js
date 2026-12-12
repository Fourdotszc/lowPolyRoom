import * as THREE from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { buildNavGrid } from './nav.js';
import { createFood } from './food.js';
import { createCat } from './cat.js';
import { wrapLighting, castShadows, keyLight } from './lighting.js';
import { createMachine, POSES, airFrames } from './machine.js';
import { SPOTS, SEAT_SPOTS, CAT, LINES } from './shared.js';
import { relayUrl, connectLive } from './live.js';
import { createSound } from './sound.js';
import { CONTACT } from '../effects/toon.js';
import { lens } from '../effects/crt.js';

/**
 * 大肥鱼: a 2D sprite character standing in the 3D room (HD-2D style).
 *
 * - The sprite is a camera-facing quad (turns around Y only) that plays frame atlases made by scripts/build_sprites.py.
 * - She walks on a navigation grid that is measured from the room itself (rays cast down onto the floor).
 * - Click her: she reacts. Click the floor: she walks there. Click the bed, sofa or chair: she jumps up and sits on it. "丢饭团" mode: the click throws a rice ball instead,
 *   she walks over and eats it. Click her cat (cat.js): she goes and pets it. When nothing happens she wanders
 *   between a few named spots (and now and then pets the cat).
 * - `window.__fish` exposes the same actions (goTo / play / say / throwFood) for the agent that will drive her later.
 */

const SCALE = 1.2;                // her size: 1 = 0.8 m tall. Walking speed and the shadow scale with it
const CHAR_HEIGHT = 0.8 * SCALE;  // metres from feet to the top of the head
const SPEED = { walk_side: 0.95 * SCALE, walk_front: 0.7 * SCALE };
const WANDER = [7, 16];           // seconds of idling before she wanders off on her own
// her walk clips play this much faster than sprites.json says, and she covers that much more ground, so her soles
// stay put on the floor. 1 = as built (new_walk 45 fps, walk_back 36, walk_back_diag 43). The walks away from the
// camera (walk_back, walk_back_diag) are sped up by backRate on top of that. Live: __fish.walkRate(k, back)
let walkRate = 1.2;
let backRate = 1.25;
const isWalk = (id) => /^(new_)?walk/.test(id);
const rateOf = (id) => (isWalk(id) ? walkRate * (/walk_back/.test(id) ? backRate : 1) : 1);

// Default (?fish=new or nothing): the NewSetting.png character with her full set (stand / sit / lie / sleep / phone /
// furniture...), driven by the animation state machine in machine.js (see docs/fish_state_machine.md).
// ?fish=old: the earlier maid character (idle, walks and two click reactions).
// ?fish=h3: preview her own varsity-jacket animations (MiniMax H3, scripts/fish_h3.py). Only idle and the click
// reactions exist in that outfit so far, so she doesn't wander off on her own there (walking is still the maid set).
const MODES = {
  old: { alias: {}, click: ['happy', 'shy'], wander: true },
  h3: { alias: { idle: 'idle_h3' }, click: ['jump_h3', 'jump_heart_h3'], wander: false },
  // the NewSetting character: every animation comes from her own set (new_*), driven by the state machine in
  // machine.js. speed: her pitter-patter steps are short, she covers little ground per second.
  new: { alias: {}, click: [], wander: true, speed: 0.4 * SCALE, machine: true, only: (id) => id.startsWith('new_') },
};
const MODE = MODES[new URLSearchParams(location.search).get('fish')] || MODES.new;
MODE.only ||= (id) => !id.startsWith('new_');     // only load the atlases this mode plays
const IDLE = MODE.machine ? POSES.stand.idle : (MODE.alias.idle || 'idle');

// where she can jump up and sit (three.js x, z of the seat; `approach`: where she stands facing it, back to the
// camera). The seat height is measured at load with a ray straight down. `parts`: the room objects that count as
// that seat when clicked (?fish=new: click one and she goes and sits on it). `cushion`: the meshes she sits ON, which
// she is drawn in front of; everything else of the seat (armrests, frame, a throw over the arm) keeps its real depth
// and covers her where it is nearer the camera, as it would a real person sitting in it. `arms`: armrests (objects of
// their own in room.glb) of which the one on the camera's side is drawn wholly in front of her while she sits there.
const SEATS = {
  bed: { ...SEAT_SPOTS.bed, parts: /^(Bed_|Knit_Throw|Whale_Plush)/, cushion: /^(Bed_|Knit_Throw)/ },
  sofa: { ...SEAT_SPOTS.sofa, parts: /^Armchair/, cushion: /^Armchair_(2|Book)/ },
  chair: { ...SEAT_SPOTS.chair, parts: /^Desk_Chair/, cushion: /^Desk_Chair_Cushions/, arms: /^Desk_Chair_Arm_/ },
};
// standing / walking, she is drawn as if this much nearer the camera (depth only, lighting.js uFishNear): her flat quad
// is as wide as her hair, so beside a desk or a shelf it reaches into it and their corners would cut into her
const NEAR_PULL = 0.4;
const BALL_NEAR = 1.5, BALL_AHEAD = 0.5;   // a thrown rice ball within BALL_NEAR m of her is drawn this much in front of her
const SEAT_FRONT = 0.18;
// how she faces the camera: 0 = parallel to the view, 1 = turned towards the camera's position (see update)
const FACING = 0.5;          // up on a seat: how far in front of the seat point her bottom edge goes (see update)
const NORMAL_STRENGTH = 1.5;       // how much the normal maps (scripts/fish_normals.py) bend her lighting; __fish.normals(k)
const FLAT_NORMAL = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);   // for clips without one
FLAT_NORMAL.needsUpdate = true;
// her cat (cat.js; the new character only): sits at shared.js CAT. She goes and pets it now and then (machine.js).
// PET_HAND: where her hand rests in the crouched frames of new_pet_cat (canvas px from her feet, y down), and the
// frames she is crouched over it in: she stands so that this point lands on the top of its head on screen (petSpot).
const PET_HAND = { at: [-12, -4], frames: [6, 58] };
const ALIAS = MODE.alias;
const CLICK_REACTIONS = MODE.click;

// Named places in the room: shared.js SPOTS (the host wanders her between the same ones). Snapped to the nearest
// walkable cell at load.

export async function createFish({ scene, camera, renderer, world, dof, lights, outsideNames, base, outdoorIndoors, rig }) {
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
  // Packed atlases (the new character's, scripts/fish_ktx2.py): every frame cut down to its own box, the boxes packed
  // tightly. rects[f] = [ax, ay, cx, cy, w, h]: the frame's box is at ax, ay in the atlas and at cx, cy in its cell
  // (cellW x cellH, that atlas's own pixels). The quad is then drawn over just that box (setQuad).
  function packed(tex, rects, cellW, cellH, down) {
    tex.userData.pack = { rects, cellW, cellH, down, tw: tex.image.width, th: tex.image.height };
    tex.generateMipmaps = false;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    return tex;
  }
  // box: a packed clip's frame box as fractions of its cell [x0, y0, x1, y1] (y down), the part the quad covers
  function showFrame(tex, f, box) {
    const p = tex.userData.pack;
    if (p) {
      const [ax, ay, cx, cy] = p.rects[f], [x0, y0, x1, y1] = box;
      const bottom = (ay - cy + y1 * p.cellH) / p.th, span = ((y1 - y0) * p.cellH) / p.th;   // rows from the top
      tex.repeat.set(((x1 - x0) * p.cellW) / p.tw, p.down ? -span : span);
      tex.offset.set((ax - cx + x0 * p.cellW) / p.tw, p.down ? bottom : 1 - bottom);
      return;
    }
    const { u, v, cols, down } = tex.userData.cell, col = f % cols, row = Math.floor(f / cols);
    tex.offset.set(col * u, down ? (row + 1) * v : 1 - (row + 1) * v);
  }
  async function loadKtx2(file, w, h, cols, rects) {
    const tex = await ktx2.loadAsync(`${base}fish/${file}`);
    if (rects) return packed(tex, rects, w, h, true);
    return layout(tex, w / tex.image.width, h / tex.image.height, cols, true);   // padded to 4 px: sizes from the file
  }
  async function loadNormals(a, file = a.pack ? a.pack.normal : a.normal) {
    const ntex = new THREE.Texture(await loader.loadAsync(`${base}fish/${file}`));
    ntex.flipY = false; ntex.needsUpdate = true;
    if (a.pack) return packed(ntex, a.pack.lo, a.w, a.h, false);
    return layout(ntex, 1 / (a.cols || meta.cols), 1 / a.rows, a.cols || meta.cols, false);
  }
  await Promise.all(Object.entries(meta.anims).filter(([id]) => MODE.only(id)).map(async ([id, a]) => {
    const cols = a.cols || meta.cols;
    if (!ktx2) delete a.pack;                     // the packed atlases are KTX2 only: the grid webp then
    let tex;
    if (a.ktx2 && ktx2) tex = await loadKtx2(a.ktx2, a.w, a.h, cols, a.pack?.lo);
    else {
      tex = new THREE.Texture(await loader.loadAsync(`${base}fish/${a.file}`));
      tex.flipY = false;                          // flipped when decoded (imageOrientation): rows as with an <img>
      tex.needsUpdate = true;
      tex.colorSpace = THREE.SRGBColorSpace;
      layout(tex, 1 / cols, 1 / a.rows, cols, false);
    }
    // packed: each frame's box as fractions of the cell (the quad and every atlas of the clip use it)
    const boxes = a.pack?.lo.map(([, , cx, cy, w, h]) => [cx / a.w, cy / a.h, (cx + w) / a.w, (cy + h) / a.h]);
    anims[id] = { ...a, tex, ntex: null, boxes };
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
  const ROWS = 12;                                 // rows of every quad: her shadow twists with height (lighting.js castShadows)
  const geo = new THREE.PlaneGeometry(W, H, 1, ROWS);
  geo.translate(0, meta.feet * H - H / 2, 0);    // origin = feet
  // animations with a box of their own (the new character's): a quad of that size, placed around the same origin
  for (const a of Object.values(anims)) {
    if (!a.box) continue;
    const [l, t, r, b] = a.box;                   // canvas px around the feet (x right, y down)
    a.geo = new THREE.PlaneGeometry((r - l) * MPC, (b - t) * MPC, 1, ROWS);
    a.geo.translate(((l + r) / 2) * MPC, (-(t + b) / 2) * MPC, 0);
  }
  // packed clips: one quad, reshaped every frame to that frame's box (a part of the clip's box above)
  const packGeo = new THREE.PlaneGeometry(1, 1, 1, ROWS);
  let quadOf = null;
  function setQuad(a, f) {
    if (quadOf === a.boxes[f]) return;
    quadOf = a.boxes[f];
    const [l, t, r, b] = a.box, [x0, y0, x1, y1] = quadOf, p = packGeo.attributes.position;
    const L = (l + x0 * (r - l)) * MPC, R = (l + x1 * (r - l)) * MPC;
    const T = -(t + y0 * (b - t)) * MPC, B = -(t + y1 * (b - t)) * MPC;
    for (let i = 0; i <= ROWS; i++) { const y = T + ((B - T) * i) / ROWS; p.setXY(i * 2, L, y); p.setXY(i * 2 + 1, R, y); }   // top row first
    p.needsUpdate = true;
    packGeo.computeBoundingSphere();               // for clicks on her and for culling
    packGeo.computeBoundingBox();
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
  // Petting her cat (cat.js), only her arm is drawn in front of it: the cat sits in front of her, so her hair spread on
  // the floor and her feet stay behind it. ARM.uArmPoly: a convex polygon around the arm in this frame (canvas px
  // around her feet, scripts/fish_arm.py). While uArmOn, she is drawn as near as the arm must be (uFishNear) and every
  // pixel outside the polygon is put back to uArmBack of its distance (gl_FragDepth): behind the cat.
  const ARM = {
    uArmOn: { value: 0 }, uArmBack: { value: 1 }, uArmN: { value: 0 }, uArmMpc: { value: MPC },
    uArmPoly: { value: Array.from({ length: 12 }, () => new THREE.Vector2()) }, uArmProj: { value: camera.projectionMatrix },
  };
  const ARM_VERT = 'uniform float uArmMpc;\nvarying vec2 vArmPx;\nvarying float vArmViewZ;\n';
  const ARM_VERT_MAIN = '\n\tvArmPx = vec2( transformed.x, - transformed.y ) / uArmMpc;\n\tvArmViewZ = mvPosition.z;';
  const ARM_FRAG = `uniform float uArmOn, uArmBack; uniform int uArmN; uniform vec2 uArmPoly[ 12 ]; uniform mat4 uArmProj;
varying vec2 vArmPx; varying float vArmViewZ;
bool fishArm() {                      // inside the convex polygon: every edge turns the same way to this point
  if ( uArmN < 3 ) return false;
  float s = 0.0;
  for ( int i = 0; i < 12; i ++ ) {
    if ( i >= uArmN ) break;
    vec2 a = uArmPoly[ i ], b = uArmPoly[ i + 1 < uArmN ? i + 1 : 0 ];
    float c = ( b.x - a.x ) * ( vArmPx.y - a.y ) - ( b.y - a.y ) * ( vArmPx.x - a.x );
    if ( s == 0.0 ) s = sign( c ); else if ( c * s < 0.0 ) return false;
  }
  return true;
}
float fishArmDepth( bool arm ) {      // the depth of this pixel: as drawn, or put back behind the cat
  if ( uArmOn < 0.5 || arm ) return gl_FragCoord.z;
  vec4 c = uArmProj * vec4( 0.0, 0.0, vArmViewZ * uArmBack, 1.0 );
  return 0.5 * c.z / c.w + 0.5;
}
`;
  function withArm(shader) {
    Object.assign(shader.uniforms, ARM);
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', `${ARM_VERT}void main() {`)
      .replace('#include <project_vertex>', `#include <project_vertex>${ARM_VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader.replace('void main() {', `${ARM_FRAG}void main() {`);
  }
  // A soft outline: an alpha test cuts her picture off hard at alpha 0.5, a stair of whole pixels the room's MSAA
  // doesn't smooth (and her rim light, lying right along it, makes it glare). So she is blended over the room instead:
  // across about one screen pixel around alpha 0.5 her coverage goes from 0 to 1. Her alpha is also the grade's mask
  // of her (lighting.js writes 0 over her: effects/grade.js), so the blend keeps that: colour by coverage, the
  // framebuffer's alpha times 1 - coverage (0 over her, in between along her edge).
  mat.transparent = true;
  mat.alphaTest = 0.01;
  Object.assign(mat, { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
  {
    const lit = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      lit(shader, renderer);
      withArm(shader);
      shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>',
        '#include <dithering_fragment>\n\tgl_FragDepth = fishArmDepth( fishArm() );')
        .replace('gl_FragColor.a = 0.0;', `float fishCov = clamp( ( diffuseColor.a - 0.5 ) / max( fwidth( diffuseColor.a ), 1e-3 ) + 0.5, 0.0, 1.0 );
	if ( fishCov <= 0.0 ) discard;
	gl_FragColor.a = fishCov;`);
    };
    mat.customProgramCacheKey = () => 'fish-wrap-arm-soft';
  }
  const updateKey = keyLight({ lights, camera, uniforms: light });
  const geoOf = (a) => (a.boxes ? packGeo : a.geo || geo);
  const sprite = new THREE.Mesh(geoOf(anims[IDLE]), mat);   // the clip she starts with (setAnim only runs on a change)
  sprite.name = 'Fish_Sprite';
  sprite.receiveShadow = true;                    // she walks into the shadows the room already casts (chair, window bars)
  // In the depth pre-pass (effects/dof.js) she is drawn as near as on screen (NEAR_PULL), else the furniture she is drawn
  // in front of would still be in front of her there: its ink outline would show through her face. The same for her
  // rice balls (pulled further still). Each writes its pull factor into that pass's alpha, so the blur and the outline
  // still use its real distance.
  function pulledDepth(map, near, arm = false) {
    const m = new THREE.MeshBasicMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide });
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uFishNear = near;
      if (arm) {                         // hers: outside the arm while petting, pushed back and by how much (see ARM)
        withArm(shader);
        shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>'
          + '\n\tbool arm = fishArm();\n\tgl_FragDepth = fishArmDepth( arm );\n\tif ( uArmOn > 0.5 && ! arm ) gl_FragColor.a = uArmBack;');
      }
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', 'uniform float uFishNear;\nvoid main() {')
        .replace('#include <project_vertex>', '#include <project_vertex>\n\tgl_Position = projectionMatrix * vec4( mvPosition.xyz * uFishNear, 1.0 );');
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform float uFishNear;\nvoid main() {')
        .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n\tgl_FragColor.a = uFishNear;');
    };
    m.customProgramCacheKey = () => (arm ? 'fish-depth-arm' : 'fish-depth-near');
    return m;
  }
  const depthMat = pulledDepth(anims[IDLE].tex, light.uFishNear, true);
  sprite.userData.depthMaterial = depthMat;
  dof.hidden.push(sprite);                        // the quad would write a rectangle into the focus depth ...
  dof.cutouts.push(sprite);                       // ... so it is drawn there with its alpha cut out instead

  const root = new THREE.Group();
  root.name = 'Fish';
  root.add(sprite);

  // a small soft round shadow always under her, besides the lamps' real ones: part of the room's lighting (toon.js
  // CONTACT), so where a real shadow of hers already falls it doesn't darken twice. An ellipse on what she is on,
  // wide across the screen, under the middle of her body and wider when she sits or lies (see groundShadow).
  // BLOB: radius in metres, depth / width, how much wider low down, metres towards the camera (else it would be all
  // behind her feet), how much of the light it takes away at its middle
  const BLOB = { radius: 0.2 * SCALE, depth: 0.5, wider: 0.9, front: 0.07, strength: 0.6 };
  scene.add(root);

  // she casts real shadows from the room's shadow-casting lights (the lamps, the moon / sun through the window)
  const shadows = castShadows({ renderer, sprite, lights, charHeight: CHAR_HEIGHT, uniforms: light });

  // speech bubble (HTML overlay)
  const bubble = document.createElement('div');
  bubble.id = 'fish-bubble';
  document.body.appendChild(bubble);

  // Which way she faces at (x, z), around Y only: halfway (FACING) between two ways
  // - turned towards the camera's position: the wide webcam lens (106 degrees) stretches her like everything else
  //   near the edges of the picture, so there she looks fat;
  // - parallel to the view (the view's own direction, not the mouse's panning, so she doesn't spin when it pans):
  //   not stretched, but next to the stretched room she looks thin and turned sideways near the edges.
  function faceAt(x, z) {
    const toCam = Math.atan2(camera.position.x - x, camera.position.z - z);
    if (!rig) return toCam;
    const view = Math.atan2(rig.pos.x - rig.target.x, rig.pos.z - rig.target.z);   // back along the view
    return view + FACING * Math.atan2(Math.sin(toCam - view), Math.cos(toCam - view));
  }

  // Thrown rice balls: the one her eat clip starts with (scripts/fish_onigiri.py), lit by the same lighting as she is
  // (a flat normal, so no rim), its room shadows looked up where it stands. Near her (BALL_NEAR) it is always drawn in
  // front of her: pulled towards the camera in depth only, BALL_AHEAD further than she is (NEAR_PULL). In the eat clip
  // the ball lies in front of her feet, and she stands right in its place: at the same depth her legs would cover the
  // thrown one until the clip starts and the drawn one pops in front.
  const oni = await fetch(`${base}fish/onigiri.json`).then((r) => r.json()).catch(() => null);
  const oniMap = oni && (await new THREE.TextureLoader().loadAsync(`${base}fish/onigiri.png`).catch(() => null));
  if (oniMap) oniMap.colorSpace = THREE.SRGBColorSpace;
  const ball = {
    w: (oni?.w ?? 42) * MPC, h: (oni?.h ?? 38) * MPC,
    make() {
      const m = new THREE.MeshStandardMaterial({ map: oniMap, emissiveMap: oniMap, emissive: 0xffffff, emissiveIntensity: 0.05,
        alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1, metalness: 0, normalMap: FLAT_NORMAL, color: oniMap ? 0xffffff : 0xf7f3ea });
      const u = wrapLighting(m, { outdoor: outdoorIndoors });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(ball.w, ball.h), m);
      mesh.receiveShadow = true;
      mesh.name = 'Rice_Ball';
      mesh.userData.depthMaterial = pulledDepth(oniMap, u.uFishNear);   // in the focus depth too (food.js adds it)
      return {
        mesh,
        place(f) {
          const p = f.group.position;
          u.uFishPivot.value.set(p.x, p.z);
          const d = p.distanceTo(camera.position) || 1;
          u.uFishNear.value = Math.hypot(p.x - st.pos.x, p.z - st.pos.y) < BALL_NEAR ? Math.max(0.1, (d - NEAR_PULL - BALL_AHEAD) / d) : 1;
        },
      };
    },
  };
  // Where she stands to eat the rice ball at (x, z): the ball of the eat clip's first frame (drawn at her feet, the way
  // `mirror` says) must cover it on screen. Its bottom middle in her picture, seen from the camera, has to meet the
  // floor where the thrown one stands; a few rounds of moving her by what is still off settle that.
  function eatSpot(x, z, mirror) {
    if (!oni || !anims[oni.clip]) return [x + 0.28, z + 0.05];
    const y0 = nav.floorAt(x, z);
    const side = oni.x * MPC * (mirror ? -1 : 1);
    const up = ((anims[oni.clip].ground?.[0] ?? 0) - oni.y) * MPC;      // the clip's first-frame lift, minus its depth
    let fx = x - side, fz = z;
    const c = camera.position;
    for (let i = 0; i < 6; i++) {
      const a = faceAt(fx, fz);
      const dx = fx + Math.cos(a) * side, dz = fz - Math.sin(a) * side, dy = y0 + up;   // the drawn ball's bottom middle
      const t = (c.y - y0) / Math.max(c.y - dy, 1e-3);                    // the camera's ray through it, down to the floor
      fx += x - (c.x + (dx - c.x) * t);
      fz += z - (c.z + (dz - c.z) * t);
    }
    return [fx, fz];
  }

  // a rice ball landing at (x, z): eaten mirrored if she walks to it rightwards on screen (the front walk is mirrored
  // then, and she keeps that when she stops)
  const pa = new THREE.Vector3(), pb = new THREE.Vector3();
  const mirrorFor = (x, z) => pa.set(x, 0, z).project(camera).x > pb.set(st.pos.x, 0, st.pos.y).project(camera).x;
  const food = createFood({ scene, camera, nav, dof, ball, faceAt, mirrorFor });

  // her cat, sitting on the floor; she keeps clear of it when she walks
  const catAt = MODE.machine && CAT && nav.snap(...CAT);
  const cat = catAt && (await createCat({ scene, camera, dof, base, x: catAt[0], z: catAt[1], y: nav.floorAt(...catAt),
    // her lighting reads a normal map (its alpha: how far her outline is): a flat one, so the cat gets no rim
    faceAt, light: (m) => { m.normalMap = FLAT_NORMAL; return wrapLighting(m, { outdoor: outdoorIndoors }); }, pulledDepth }));
  if (cat) {
    nav.block(...cat.pos, 0.18);
    renderer.shadowMap.needsUpdate = true;           // the room's shadow maps are drawn on demand: now with the cat
  }
  // Where she stands to pet the cat: like eatSpot, the hand of the crouched pet frames (PET_HAND, mirrored as she
  // will be) must rest on the top of its head on screen. The camera's ray through the top of its head, followed on
  // down to the height of her hand, gives where her hand is; her feet are that far to the side of it.
  function petSpot(mirror) {
    const [x, z] = cat.pos;
    const y0 = nav.floorAt(x, z), c = camera.position;
    const a = anims.new_pet_cat;
    const side = PET_HAND.at[0] * MPC * (mirror ? -1 : 1);
    const handY = y0 + ((a?.ground?.[0] ?? 0) - PET_HAND.at[1]) * MPC;
    const t = (c.y - handY) / Math.max(c.y - (y0 + cat.headH), 1e-3);
    const hx = c.x + (x - c.x) * t, hz = c.z + (z - c.z) * t;
    let fx = hx - side, fz = hz;
    for (let i = 0; i < 4; i++) {
      const r = faceAt(fx, fz);
      fx = hx - Math.cos(r) * side;
      fz = hz + Math.sin(r) * side;
    }
    return [fx, fz];
  }
  // playing the pet clip at the cat, and of that the frames she strokes it in (it keeps its eyes shut then)
  const atCat = () => cat && st.anim === 'new_pet_cat' && Math.hypot(st.pos.x - cat.pos[0], st.pos.y - cat.pos[1]) < 1.2;
  const petting = () => atCat() && st.frame >= PET_HAND.frames[0] && st.frame <= PET_HAND.frames[1];
  // her arm in each frame of the pet clip (scripts/fish_arm.py), for drawing just that in front of the cat
  const petArm = cat && (await fetch(`${base}fish/new_pet_cat_arm.json`).then((r) => r.json()).catch(() => null));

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
    sprite.geometry = geoOf(anims[id]);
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
        try { hiUp.push([a, await loadKtx2(a.hi.ktx2, a.hi.w, a.hi.h, a.hi.cols, a.pack?.hi)]); } catch (e) { console.warn('fish: sharp atlas', a.hi.ktx2, e); }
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
    if (live.on) return;                          // the host saw it thrown: it decides
    if (machine) { if (!machine.busy) { say(pick(LINES.food)); machine.seekFood(); } return; }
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

  // --- the state machine (the new character) ----------------------------------------------------------------------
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
      st, anims, camera, nav, food, spots, seats, get speed() { return MODE.speed * rateOf(st.anim); }, cat: cat?.pos,
      petSpot: cat && petSpot, eatSpot,
      // live, what she says comes from the host (the same words on every page), not from her clips' own lines
      say: (text) => { if (!live.on) say(text); },
      live: () => live.on,
      setAnim: (id) => setAnim(id),
    });
  }

  // --- live: the host decides what she does ----------------------------------------------------------------------
  // With a relay (live.js) and the host (host/room-host.mjs, on the owner's computer) online, the page is live:
  // everyone watching sees the same her. The host sends what she does (`cmd`: a shared.js action, a line to say, a
  // rice ball thrown or eaten) and, when a page joins, where she is (`snap`); this page plays that, and its clicks go
  // to the host instead of to her. No relay, or the host offline: she lives on her own in this page as before.
  // seq: the host numbers every change of hers (it only grows). A snap newer than the last change this page played
  // means it missed some (it joined in between): it takes the snap. -1: not in step yet, nothing is played.
  const live = { on: false, seq: -1, viewers: 0, last: null, send: () => false };
  // her voice (sound.js): a line of the host's can come with a score (`voice`), which every page sings the same.
  // Off until the viewer turns the sound on.
  const sound = createSound(document.querySelector('#ui [data-fish="sound"]'));
  const badge = document.getElementById('live');
  function showLive() {
    if (!badge) return;
    badge.hidden = false;
    badge.classList.toggle('on', live.on);
    badge.textContent = live.on ? `● 直播中 · ${live.viewers} 人在看` : '○ 她不在线 · 本地模式';
  }
  function goLive(on) {
    if (live.on === on) return;
    live.on = on;
    live.seq = -1;                    // live again: wait for where she is now (the host's snap)
    showLive();
  }
  function applySnap(s) {
    food.clear();
    for (const f of s.food || []) food.throwAt(f.x, f.z, { id: f.id, landed: true });
    machine.teleport(s);
    live.seq = s.seq ?? 0;
  }
  function run(c) {
    if (c.seq != null) live.seq = Math.max(live.seq, c.seq);
    // a rice ball the host sent her to eat is eaten as far as the host is concerned: if a page lagged behind (a tab
    // in the background) and she is told to do something else before she got there, it goes anyway
    if (c.do !== 'say' && c.do !== 'food') for (const f of [...food.items]) if (f.claimed) food.take(f);
    switch (c.do) {
      case 'say':
        say(String(c.text ?? '').slice(0, 80), Math.min(Math.max(+c.seconds || 3.5, 1), 10));
        if (c.voice) sound.play(c.voice);
        break;
      case 'food': food.throwAt(c.x, c.z, { id: c.id }); break;
      case 'eat': { const f = food.byId(c.id); if (f) { f.claimed = true; machine.seekFood(f); } break; }
      default: machine.act(c);
    }
  }
  const url = machine && relayUrl();
  if (url) {
    const link = connectLive(url, {
      onMessage(m) {
        if (m.snap) live.last = m.snap;
        if (m.t === 'hello') { live.viewers = m.viewers; goLive(!!m.host); if (m.host && m.snap) applySnap(m.snap); showLive(); }
        else if (m.t === 'host') goLive(!!m.online);
        else if (m.t === 'viewers') { live.viewers = m.n; showLive(); }
        else if (m.t === 'snap' && live.on && m.snap && (m.snap.seq ?? 0) > live.seq) applySnap(m.snap);
        else if (m.t === 'cmd' && live.on && live.seq >= 0 && m.cmd) run(m.cmd);
      },
      onDown: () => goLive(false),
    });
    live.send = (ev) => link.send(ev);
    showLive();
    // A page in a background tab hardly draws, so she falls behind there; coming back after a while she is put where
    // she is now (the host's latest snap: sent with every change while anybody watches).
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = performance.now(); return; }
      if (live.on && live.last && performance.now() - hiddenAt > 3000) applySnap(live.last);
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
    lens.toScene(ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1));
    ray.setFromCamera(ndc, camera);
    // her: only the middle of the quad counts, so clicks next to her fall through to the floor
    const hitMe = ray.intersectObject(sprite)[0];
    if (hitMe && Math.abs(hitMe.uv.x - 0.5) < 0.24 && hitMe.uv.y > 0.06 && hitMe.uv.y < 0.92 && !throwMode) {
      if (machine) {
        // where on her: the top of the head gets a pat, the face a cheek pinch, the rest a poke
        const box = anims[st.anim].box;
        const h = box ? -(box[1] + (1 - hitMe.uv.y) * (box[3] - box[1])) / (meta.standPx || 266.67)
          : (hitMe.uv.y - (1 - meta.feet)) / charFrac;
        // (in standing heights above her foot line; seated, her head is lower: forehead ~0.55, chin ~0.29)
        const [headH, faceH] = st.pose === 'sit' ? [0.55, 0.29] : [0.78, 0.5];
        const part = h > headH ? 'head' : h > faceH ? 'face' : 'body';
        if (live.on) live.send({ t: 'poke', part });
        else machine.clicked(part);
        return;
      }
      if (st.anim !== 'eat') {
        play(pick(CLICK_REACTIONS));
        say(pick(['嘿嘿', '干嘛戳我～', '呀！', '在呢在呢']));
      }
      return;
    }
    // her cat: she goes and pets it
    const hitCat = cat && machine && !throwMode && ray.intersectObject(cat.mesh)[0];
    if (hitCat) { if (live.on) live.send({ t: 'cat' }); else machine.petCat(); return; }
    const hit = ray.intersectObjects(nav.solids, false)[0];
    if (!hit || hit.object.userData.lamp) return;                        // lamps toggle in main.js
    if (hit.point.y > 0.06) {                                            // not the floor: a seat she can jump onto?
      const name = topOf(hit.object).name;
      const seat = machine && !throwMode && Object.entries(machine.seats).find(([, s]) => s.parts.test(name));
      if (seat) { if (live.on) live.send({ t: 'seat', seat: seat[0] }); else machine.sitOn(seat[0]); }
      return;
    }
    if (live.on) live.send({ t: throwMode ? 'food' : 'walk', x: hit.point.x, z: hit.point.z });
    else if (throwMode) food.throwAt(hit.point.x, hit.point.z);
    else if (machine) machine.goTo(hit.point.x, hit.point.z);
    else if (st.anim !== 'eat') goTo([hit.point.x, hit.point.z]);
  });

  // --- per frame ---------------------------------------------------------------------------------------------
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), head = new THREE.Vector3();
  // lying / sitting poses reach below the standing foot line: lift her so her lowest point rests on the floor
  // (from the clip's start value to its end value as it plays). Metres.
  function lowLift(a, frame) {
    if (!a.ground) return 0;
    const k = a.loop || a.frames < 2 ? 0 : frame / (a.frames - 1);
    return (a.ground[0] + (a.ground[1] - a.ground[0]) * k * k * (3 - 2 * k)) * MPC;
  }
  /** How far below the standing foot line her lowest point is in `frame` (canvas px; packed clips only). */
  const bottomOf = (a, frame) => a.box[1] + a.boxes[frame][3] * (a.box[3] - a.box[1]);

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
      const step = (MODE.speed || SPEED[id]) * walkRate * dt;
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
    const fpsDt = 1 / ((a.fps || meta.fps) * rateOf(st.anim));   // walks sped up (walkRate, backRate)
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
    const box = cur.boxes?.[st.frame];
    if (box) setQuad(cur, st.frame);
    showFrame(tex, st.frame, box);
    const ntex = cur.ntex || FLAT_NORMAL;           // in the regular atlas's layout, also under a sharp frame
    if (mat.normalMap !== ntex) mat.normalMap = ntex;
    if (cur.ntex) showFrame(ntex, st.frame, box);
    // lighting (lighting.js): the two-tone look (if on, uFishCel) only for clips with a normal map
    const shaped = !!cur.ntex && !cur.flatNormals && mat.normalScale.x > 0;   // flatNormals: a map only for the rim
    light.uFishStep.value = shaped ? 1 : 0;
    light.uFishToon.value = dof.toon;
    sprite.position.y = lowLift(cur, st.frame);
    // in the air on the way onto / off a seat: machine.js flies her lowest point on a jump arc, so the clip's own rise
    // (it jumps on the spot, slowly, and hangs at the top) comes out, eased from its takeoff to its landing frame
    if (st.lift && cur.boxes && cur.air) {
      const [f0, f1] = airFrames(cur);
      if (st.frame > f0 && st.frame < f1) {
        const u = (st.frame - f0) / (f1 - f0), low = (f) => lowLift(cur, f) - bottomOf(cur, f) * MPC;
        sprite.position.y -= low(st.frame) - (low(f0) + (low(f1) - low(f0)) * u);
      }
    }

    // place, face the camera (around Y only, see faceAt), mirror for walking right
    const y = st.y ?? nav.floorAt(st.pos.x, st.pos.y);      // st.y: on a seat, or in the air on the way there
    root.position.set(st.pos.x, y, st.pos.y);
    sprite.rotation.y = faceAt(st.pos.x, st.pos.y);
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
    // up on a seat the armrests must still cover her (above), so only on the floor
    tmpA.set(st.pos.x, y + CHAR_HEIGHT * 0.5, st.pos.y).add(sprite.position);
    const camDist = tmpA.distanceTo(camera.position);
    light.uFishNear.value = Math.max(0.2, (camDist - NEAR_PULL * (1 - up)) / camDist);
    ARM.uArmOn.value = 0;
    if (cat) {
      // Petting it, her arm is drawn in front of it, so her hand lies on its head, and the rest of her just behind it
      // (ARM); the cat itself at its own depth. Else the cat is in front of her when it is nearer (cat.js).
      // Her depth scales with one factor for the whole picture, and the camera looks down: her hand, at the bottom of
      // the picture, is further away than her middle. So both factors are worked out for her feet: the hand comes in
      // front of the top of the cat's head, the rest of her goes behind the cat's furthest point (its bottom).
      const at = atCat(), poly = at && petArm?.frames[st.frame];
      if (poly) {
        const feet = tmpB.set(st.pos.x, y, st.pos.y).distanceTo(camera.position), k = light.uFishNear.value;
        light.uFishNear.value = Math.min(k, Math.max(0.2, (cat.distance(cat.height) - 0.06) / feet));
        ARM.uArmBack.value = Math.min(1, Math.max(k, (cat.distance(0) + 0.05) / feet));
        ARM.uArmN.value = Math.min(poly.length, 12);
        for (let i = 0; i < ARM.uArmN.value; i++) ARM.uArmPoly.value[i].set(poly[i][0], poly[i][1]);
        ARM.uArmOn.value = 1;
      }
      cat.update(dt, petting(), up || at ? null : { x: st.pos.x, z: st.pos.y, dist: camDist, drawn: camDist * (1 - light.uFishNear.value) });
    }
    groundShadow(cur);
    shadows.update(dt, root.position, `${st.anim}:${st.frame}:${st.mirror}:${sprite.rotation.y.toFixed(2)}`);
    updateKey(root.position.x, root.position.y + CHAR_HEIGHT * 0.6, root.position.z);   // the rim's light sum (+ two-tone key)

    // bubble above her head
    if (st.bubbleUntil > t) {
      lens.toScreen(head.set(st.pos.x, y + CHAR_HEIGHT + 0.08, st.pos.y).project(camera));   // where the curved screen shows it
      bubble.style.left = `${(head.x * 0.5 + 0.5) * window.innerWidth}px`;
      bubble.style.top = `${(-head.y * 0.5 + 0.5) * window.innerHeight}px`;
    } else bubble.classList.remove('on');
  }

  // Her shadow (lighting.js castShadows): how much of the bottom of her picture lies on the floor, from how tall she
  // is in this frame (her feet standing, ~10 cm sitting, ~20 lying), and how far back that strip reaches: as far as
  // the camera's downward angle makes it on screen (at most GROUND_DEPTH times its height).
  const GROUND = [0.04, 0.25], GROUND_DEPTH = 2.5;
  function groundShadow(a) {
    const [, t, , b] = a.box || [0, -meta.frameH * charFrac, 0, 0];
    const y0 = a.boxes?.[st.frame]?.[1] ?? 0;
    const top = -(t + y0 * (b - t)) * MPC + sprite.position.y;      // the top of her picture above what she is on
    const low = 1 - Math.min(Math.max(top / CHAR_HEIGHT, 0), 1);   // 0 standing ... ~0.6 lying
    const g = GROUND[0] + GROUND[1] * low;
    sprite.getWorldPosition(tmpA);
    const d = Math.hypot(camera.position.x - tmpA.x, camera.position.z - tmpA.z) || 1;   // how far, for the downward angle
    const back = g * Math.min(d / Math.max(camera.position.y - root.position.y, 0.05), GROUND_DEPTH);
    const nx = Math.sin(sprite.rotation.y), nz = Math.cos(sprite.rotation.y);        // her picture's normal: to the screen
    light.uFishGround.value = g;
    light.uFishPivot.value.set(tmpA.x - nx * back, tmpA.z - nz * back);
    // the round shadow: facing the camera like her, under the middle of her frame when she is low (standing, under
    // her feet), and wider the lower she is
    const [l, , r] = a.box || [0, 0, 0, 0];
    const bx = a.boxes?.[st.frame];
    const mid = bx ? l + ((bx[0] + bx[2]) / 2) * (r - l) : (l + r) / 2;   // canvas px from her feet
    const cx = mid * MPC * Math.min(low * 2.5, 1) * (st.mirror ? -1 : 1);
    const ry = sprite.rotation.y, ax = Math.cos(ry), az = -Math.sin(ry);   // across the screen; towards the camera: (-az, ax)
    const ra = BLOB.radius * (1 + BLOB.wider * low * 1.6), rb = BLOB.radius * BLOB.depth * (1 + low);
    CONTACT.uContact.value.set(root.position.x + ax * cx - az * BLOB.front, root.position.y,
      root.position.z + az * cx + ax * BLOB.front, BLOB.strength);
    CONTACT.uContactAxes.value.set(ax / ra, az / ra, -az / rb, ax / rb);
  }

  // Where her face is, for the security camera's face detection (main.js): the middle of it in the world (into
  // `out`), and about how big it is (metres). From the picture she shows now: the top of it is the top of her head,
  // the face a little below (standing: forehead ~0.78, chin ~0.5 of her height; lower poses squeeze it in).
  const FACE_DROP = 0.36, FACE_SIZE = 0.3;           // standing heights: its middle below the top of her head; its size
  function faceOf(out) {
    const a = anims[st.anim];
    const [l, t, r, b] = a.box || [0, -meta.frameH * charFrac, 0, 0];
    const bx = a.boxes?.[st.frame] || [0, 0, 1, 1];
    const top = -(t + bx[1] * (b - t)) * MPC, bottom = -(t + bx[3] * (b - t)) * MPC;
    const tall = Math.max(top - bottom, 0.05);
    // lying / prone her head is at the left end of the picture (before mirroring): the lower, the further left
    const low = THREE.MathUtils.smoothstep(0.85 - tall / CHAR_HEIGHT, 0, 0.2);
    const across = 0.5 - 0.23 * low;
    out.set((l + (bx[0] + (bx[2] - bx[0]) * across) * (r - l)) * MPC, top - Math.min(FACE_DROP * CHAR_HEIGHT, tall * 0.4), 0);
    sprite.updateWorldMatrix(true, false);
    sprite.localToWorld(out);
    return Math.min(FACE_SIZE * CHAR_HEIGHT, tall * 0.7) * Math.abs(sprite.scale.y);
  }

  const api = {
    spots: Object.keys(spots),
    /** where her face is: its middle into `out` (world), returns its size (metres) */
    face: (out) => faceOf(out),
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
    /** the new character: go into a pose ('sit', 'lie', 'sleep', 'hold_stand'...) or sit on a seat ('bed', 'sofa', 'chair'). */
    do: (what) => machine && (machine.sitOn(what) || machine.doPose(what) || machine.oneShot(what)),
    say,
    throwFood: (x, z) => food.throwAt(x, z),
    /** debug: the thrown rice balls (food.js) */
    food,
    /** her cat (cat.js) and: go and pet it now */
    cat,
    petCat: () => machine?.petCat(),
    /** debug: the uniforms that draw only her arm in front of the cat while she pets it */
    arm: ARM,
    /** where she stands to pet it (mirrored or not), and whether she can stand there */
    petSpot: (mirror = false) => { if (!cat) return null; const p = petSpot(mirror); return { at: p, free: nav.free(...p) }; },
    /** her voice (sound.js): sound.on, sound.turnOn() (from a click), sound.play(score) */
    sound,
    /** live: whether the host decides for her (and how many are watching) */
    get live() { return { on: live.on, seq: live.seq, viewers: live.viewers, relay: url || null }; },
    get state() {
      return { x: +st.pos.x.toFixed(2), z: +st.pos.y.toFixed(2), anim: st.anim, walking: st.path.length > 0, ...(machine ? machine.state : {}) };
    },
    nav,
    lighting: () => shadows.debug(),
    /** the sharp atlases: whether she is big enough on screen for them, and which are loading / loaded */
    /** normal-map strength: 0 = flat as before, 1 = as generated (try 0.5 ... 2) */
    /** her lighting uniforms (lighting.js), to try values live: __fish.light.uFishCel.value = 1 (two-tone on) */
    light,
    /** her round contact shadow in the room's lighting (toon.js CONTACT): uContact.w is its strength */
    contact: CONTACT,
    /** debug: give the clip she plays now another normal map from public/fish (e.g. to compare new_idle_n.webp) */
    normalFile: async (file) => { const a = anims[st.anim]; a.ntex?.dispose(); a.ntex = await loadNormals(a, file); return file; },
    /** debug: run her update once now (with the page's loop paused, e.g. in a background tab), `dt` seconds on */
    tick: (dt = 0) => update(st.last + dt),
    /** debug: hold her on her current frame (or on `frame`) and stop her from doing anything (for comparing looks) */
    freeze: (on = true, frame) => { st.frozen = on; if (frame != null) { st.frame = Math.min(frame, anims[st.anim].frames - 1); st.clock = 0; } return on; },
    /** how much faster than built her walks play (and she moves): 1 = as built; `back`: extra for the walks away */
    walkRate: (k, back) => { if (k > 0) walkRate = k; if (back > 0) backRate = back; return { walkRate, backRate }; },
    normals: (k = NORMAL_STRENGTH) => { mat.normalScale.set(k, k); return k; },
    hi: () => ({ sharp, atlases: Object.fromEntries(Object.entries(anims).filter(([, x]) => x.hi).map(([id, x]) => [id, x.hiTex ? 'ready' : 'waiting'])) }),
  };
  window.__fish = api;
  return { update, api };
}


const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
