import * as THREE from 'three';
import { TOON } from '../config.js';
import { OUTDOOR_LIGHT_DISTANCE } from '../effects/toon.js';

/**
 * How the flat sprite takes part in the room's lighting.
 *
 * 1. Wrapped diffuse: a quad that faces the camera has its normal pointing at the camera, so lamps beside or behind
 *    her would give dot(N, L) ≈ 0 and not light her at all. Wrapped lighting (N·L × 0.5 + 0.5) lets light from the
 *    side reach her fully and light from behind still about half: she reads as a small round figure, not a card.
 * 2. Real shadows: she is drawn into the shadow maps of the room's own shadow-casting lights, so her shadow has the
 *    same darkness, softness and colour as the window bars' or the chair's, and only exists where that light reaches.
 *    For each light the quad is turned to face the light while its shadow is drawn (a quad facing the camera would be
 *    seen edge-on by a light from the side and cast a thin line), but only above the bottom of her picture, which is
 *    laid on the floor: what is drawn there lies on the floor, so its shadow joins it (castShadows).
 *    The room's shadow maps are static (renderer.shadowMap.autoUpdate = false). Whenever they are drawn (a lamp
 *    switched, the scene baked) they are drawn without her and a copy of each is kept: the room alone. When she moves
 *    or her frame changes (at most UPDATE_HZ times a second), the maps of the lights that reach her get that copy back
 *    and just her drawn into them: the room is not drawn again for her (it was every time, ~470k triangles a frame).
 */

export const WRAP = 0.5;          // light wrap (how much of a lamp beside or behind her still reaches her)
// With a normal map the normals don't decide WHETHER a lamp reaches her, only how its light spreads over her: each lamp
// gives her as much light as it gives the flat figure (wrapped, as above), and parts turned towards it get up to
// 1 + SHAPE x (how far they turn) times that, parts turned away less. Plain N·L would leave her unlit by any lamp behind
// her (her drawn normals nearly all face the camera): no sun through the window behind her, so no window shadows on her.
export const SHAPE = 2.5;
// Rim light, as the light itself makes it: along her outline a real figure's surface turns sideways, so a lamp beside
// or behind her lights a band there. The pixels near her outline (found from the picture's alpha, so every clip has
// it) are lit as a surface facing outwards, sideways (z = 0), by every lamp the ordinary way: the lamp's colour and
// brightness at her, its distance, its cast shadows. Two parts, as on a real surface:
//  - diffuse: her own colours lit by the lamp (dark hair stays darkish);
//  - the sheen of light grazing the surface: seen edge-on, any surface reflects (Fresnel), in the lamp's own colour.
//    It reaches the camera only from lamps beside and behind her (a rough reflection lobe around the half vector), so
//    a backlight draws a bright line in its colour and light from the front none.
// How far each pixel is from her outline comes with the normal map (its alpha: a distance field from her picture,
// scripts/fish_normals.py; clips without a normal map of their own get a flat one for this).
// Each lamp's band is as wide as its rim is bright against all the light on her: a lamp that dominates from behind a
// broad, even band, a fill light or a faint one a hairline, and in a dim room every band narrower
// (width = RIM.width x (1 - e^(-r / ref)), r = rim brightness / (light on her + floor)), its inner edge a little soft.
// sheen: x that reflection (1 = physical; a bit more, as her soft edge blends the brightest, outermost pixels into the room); width: the widest band, as a fraction of her standing height on screen (the
// same look near and far); ref: the r that gives ~2/3 of that; floor: light (three.js units) added to the sum, so a
// dim room gives narrower bands; sharp: exponent of the reflection lobe
// (higher = only lamps further behind her).
export const RIM = { sheen: 1.25, width: 0.03, ref: 0.15, floor: 0.5, sharp: 4 };
const SDF_MAX = 16;   // the normal map's alpha: distance inside her outline / this, in its pixels (fish_normals.py)
// her two-tone look in toon mode (clips with a normal map): lit where the normal leans towards the key light, measured
// against a flat sprite: (N - N_flat)·key > edge (soft: half the width of the transition). A flat part of her is right
// on the edge, parts turned towards the light are lit, parts turned away × `shadow` (a cool tone, as painted anime
// shadows are). Measured against the flat sprite because the normals of a drawn figure lean only a little from facing
// the camera: N·key alone would put nearly all of her on one side whenever the light isn't beside her.
// amount: 0 = off (the soft lighting of the normals, as in PBR mode, looked better), 1 = full two-tone
export const FISH_TOON = { amount: 0, edge: -0.05, soft: 0.015, shadow: [0.5, 0.45, 0.72] };
const UPDATE_HZ = 24;
const REACH = 0.03;            // lights giving her less than this (three.js units, ~ lux) are not worth a shadow redraw
const SELF_GAP = 0.06;         // in the shadow maps her quad stands this far behind her centre line (away from the light)
const SHADOW_TWIST = 0.3;      // in the shadow maps her quad turns from the camera to the light over this height (castShadows)

/**
 * Returns her lighting knobs (uniforms, set every frame by fish.js and keyLight below):
 *   uFishWrap     how far the light wraps around her (0 = plain N·L ... 0.5 = light from behind still half)
 *   uFishShape    how strongly a normal map shades her (SHAPE)
 *   uFishRim      rim light: (sheen, width in screen pixels, lobe exponent) (RIM)
 *   uFishRimWidth the widest rim as a fraction of her height on screen (fish.js turns it into uFishRim.y)
 *   uFishRimRef   rim brightness that gives ~2/3 of the widest band
 *   uFishToon     the room's toon amount (0 = PBR ... 1 = toon, effects/toon.js); her ambient is lifted like the room's.
 *   uFishCel      0 = off (default, FISH_TOON.amount) ... 1: two-tone in toon mode, for clips with a normal map
 *   uFishStep     1 = the clip has a normal map: with uFishCel, in toon mode she is then drawn in two tones (as anime cel shading,
 *                 or the "binarise the N·L" step of a compositing workflow): her brightness and colour come from the
 *                 room's lights on a flat figure, so she matches the room, and her normals only decide which pixels
 *                 are on the lit side of the key light and which are in shadow (x uFishShadow).
 *   uFishKey      the key light: the lights that reach her, merged into one direction (view space, see keyLight) ...
 *   uFishKeyAmount ... and how one-sided that light is (0 = from all around alike: no shadow side ... 1 = one lamp)
 */
export function wrapLighting(material, { outdoor = { value: 0 } } = {}) {
  const uniforms = {
    uFishOutdoor: outdoor,      // how much of the outdoor light reaches the room (the scene's, shared with effects/toon.js)
    uFishLightSum: { value: 1 },   // all the light on her (keyLight)
    uFishWrap: { value: WRAP },
    uFishShape: { value: SHAPE },
    uFishRim: { value: new THREE.Vector3(RIM.sheen, 3, RIM.sharp) },   // y: width in screen pixels, set by fish.js
    uFishRimWidth: { value: RIM.width },                                  // ... from this (not a shader uniform)
    uFishRimRef: { value: RIM.ref },
    uFishRimFloor: { value: RIM.floor },
    uFishToon: { value: 0 },
    uFishStep: { value: 0 },
    uFishCel: { value: FISH_TOON.amount },
    uFishToonAmbient: { value: TOON.ambient },
    uFishKey: { value: new THREE.Vector3(0, 0, 1) },
    uFishKeyAmount: { value: 0 },
    uFishEdge: { value: new THREE.Vector2(FISH_TOON.edge, FISH_TOON.soft) },
    uFishShadow: { value: new THREE.Color(...FISH_TOON.shadow) },
    uFishNear: { value: 1 },    // < 1: she is drawn nearer the camera in depth only (fish.js NEAR_PULL)
    // her shadow (castShadows), set by fish.js every frame: the floor-level point her upright part stands on in the
    // shadow maps (x, z), and how much of the bottom of her picture lies on the floor there (metres)
    uFishPivot: { value: new THREE.Vector2() },
    uFishGround: { value: 0.04 },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const chunk = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
      'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
      `float fishFlatNL = dot( fishFlat, directLight.direction );
	float dotNL = saturate( ( fishFlatNL + uFishWrap ) / ( 1.0 + uFishWrap ) )
		* clamp( 1.0 + uFishShape * ( dot( geometryNormal, directLight.direction ) - fishFlatNL ), 0.0, 2.0 );
	// rim (RIM): near her outline she is a surface facing outwards, sideways. Its sheen from this lamp (Fresnel = 1
	// seen edge-on; normalised Blinn-Phong lobe), which also sets how wide this lamp's band is ...
	vec3 fishEdgeN = vec3( fishEdgeDir, 0.0 );
	float fishEdgeNL = saturate( dot( fishEdgeN, directLight.direction ) );
	float fishNH = saturate( dot( fishEdgeN, normalize( directLight.direction + geometryViewDir ) ) );
	vec3 fishSheen = directLight.color * fishEdgeNL * uFishRim.x * ( uFishRim.z + 2.0 ) / ( 2.0 * PI ) * pow( fishNH, uFishRim.z );
	float fishR = dot( fishSheen, vec3( 0.2126, 0.7152, 0.0722 ) ) / ( uFishLightSum + uFishRimFloor );
	float fishW = uFishRim.y * ( 1.0 - exp( - fishR / uFishRimRef ) );
	// the band's inner edge: a little soft (15% of its width, at least half a pixel), mostly beyond fishW, so the band
	// is as wide and bright as with a crisp edge (a softer one looked smudged and dimmer)
	float fishSoft = max( 0.5, 0.15 * fishW );
	float fishIn = 1.0 - smoothstep( fishW - 0.5 * fishSoft, fishW + 1.5 * fishSoft, fishEdgeDist );
	// ... and inside the band: at least the sideways surface's diffuse light, plus the sheen
	dotNL = max( dotNL, fishIn * fishEdgeNL );
	reflectedLight.directSpecular += fishSheen * fishIn;`,
    ).replace(
      // No direct highlights: she is a painted figure. With a normal map (fish.js) her edges face away from the camera
      // and the light; there the GGX visibility term divides by ~0, which the wrapped (still > 0) light would turn
      // into huge values, blown up by the bloom into a white glare over the whole picture.
      'reflectedLight.directSpecular += irradiance * specularBRDF * material.multiScatteringCompensation;',
      '',
    );
    const swaps = [
      // the outdoor light (whale and lake, no shadows: it would shine through the wall) reaches her only as much as it
      // reaches the room, the same tag and amount as effects/toon.js gives every other material
      ['#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
        'getSpotLightInfo( spotLight, geometryPosition, directLight );',
        `getSpotLightInfo( spotLight, geometryPosition, directLight );
		if ( spotLight.distance > ${(OUTDOOR_LIGHT_DISTANCE * 0.9).toFixed(1)} ) directLight.color *= uFishOutdoor;`)],
      ['#include <lights_physical_pars_fragment>', `uniform float uFishWrap, uFishShape, uFishToon, uFishStep, uFishCel, uFishToonAmbient, uFishKeyAmount;
uniform vec3 uFishRim;
uniform float uFishRimRef, uFishRimFloor, uFishLightSum, uFishOutdoor;
vec3 fishFlat;        // the quad's own normal (set in main, read by the light functions)
float fishEdgeDist;   // screen pixels from here to her outline (large: further than the widest rim) ...
vec2 fishEdgeDir;     // ... and the way out of her there (view space x / y)
uniform vec3 uFishKey, uFishShadow;
uniform vec2 uFishEdge;
${chunk}`],
      // two-tone: keep the shape normal for the key light, light her as a flat figure
      ['#include <normal_fragment_maps>', `#include <normal_fragment_maps>
	vec3 fishShape = normal;
	fishFlat = nonPerturbedNormal;
	{
		// how far her outline is, from the normal map's alpha (scripts/fish_normals.py: regular-atlas pixels / SDF_MAX),
		// turned into screen pixels by the map's own texels per screen pixel; the way out is down its slope (2 screen
		// pixels each side). Screen-space steps, so this holds for the sharp frames and when she is mirrored. Clips
		// without a map have the flat 1 x 1 one: alpha 1 at a texel the size of the screen, so no rim.
		vec2 ddx = dFdx( vNormalMapUv ), ddy = dFdy( vNormalMapUv );
		vec2 texels = vec2( textureSize( normalMap, 0 ) );
		float perPx = 0.5 * ( length( ddx * texels ) + length( ddy * texels ) );
		// The map is the regular atlas's size, also under a sharp frame: magnified, one of its texels covers several
		// screen pixels, and the distance field (made from her pixel outline) carries that outline's stairs into the
		// rim. So the slope is taken across at least 1.5 texels (not just 2 screen pixels: inside one texel it only
		// follows the bilinear facets, and the rim's brightness, from the way out, flickers along it), and the
		// distance is the average of the five taps, which irons the stairs out of the band's inner edge.
		vec2 sx = ddx * max( 2.0, 1.5 / max( perPx, 1e-6 ) ), sy = ddy * max( 2.0, 1.5 / max( perPx, 1e-6 ) );
		float a0 = texture2D( normalMap, vNormalMapUv ).a;
		float ax1 = texture2D( normalMap, vNormalMapUv + sx ).a, ax0 = texture2D( normalMap, vNormalMapUv - sx ).a;
		float ay1 = texture2D( normalMap, vNormalMapUv + sy ).a, ay0 = texture2D( normalMap, vNormalMapUv - sy ).a;
		fishEdgeDist = ( 2.0 * a0 + ax1 + ax0 + ay1 + ay0 ) / 6.0 * ${SDF_MAX.toFixed(1)} / max( perPx, 1e-6 );
		vec2 g = vec2( ax1 - ax0, ay1 - ay0 );
		fishEdgeDir = length( g ) > 1e-5 ? - normalize( g ) : vec2( 0.0 );
	}
	float fishCel = uFishToon * uFishStep * uFishCel;
	normal = normalize( mix( normal, nonPerturbedNormal, fishCel ) );`],
      ['vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;', `float fishLit = smoothstep( uFishEdge.x - uFishEdge.y, uFishEdge.x + uFishEdge.y, dot( fishShape - nonPerturbedNormal, uFishKey ) );
	vec3 fishTone = mix( vec3( 1.0 ), mix( uFishShadow, vec3( 1.0 ), fishLit ), fishCel * uFishKeyAmount );
	vec3 totalDiffuse = ( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse * mix( 1.0, uFishToonAmbient, uFishToon ) ) * fishTone;`],
    ];
    for (const [from, to] of swaps) {
      if (!shader.fragmentShader.includes(from)) console.warn('fish lighting: shader chunk changed:', from);
      shader.fragmentShader = shader.fragmentShader.replace(from, to);
    }
    if (chunk.includes('directSpecular += irradiance * specularBRDF') || !chunk.includes('fishFlatNL')) console.warn('fish lighting: light chunk changed');
    // Look up the room's shadows on her centre line (her feet's x / z, this vertex's height), not on the quad itself:
    // in the shadow maps she stands turned toward each light, so the camera-facing quad would partly lie behind her own
    // shadow-casting quad and shade itself. The centre line is just in front of that quad (see SELF_GAP).
    shader.vertexShader = shader.vertexShader.replace('#include <shadowmap_vertex>', `
      vec4 fishWorldPos = worldPosition;
      worldPosition = vec4( uFishPivot.x, worldPosition.y, uFishPivot.y, 1.0 );
      #include <shadowmap_vertex>
      worldPosition = fishWorldPos;`);
    // Nearer in depth only: the view-space position times uFishNear projects to the same pixel, just nearer, so furniture
    // right beside her (a desk corner her flat quad reaches into) no longer cuts into her. One factor for the whole quad,
    // so her texture is still interpolated as before.
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\n\tgl_Position = projectionMatrix * vec4( mvPosition.xyz * uFishNear, 1.0 );')
      .replace('void main() {', 'uniform float uFishNear;\nuniform vec2 uFishPivot;\nvoid main() {');
    // Her pixels get alpha 0 (everything else in the room is drawn with alpha 1): the colour grade reads that as the
    // mask for her own grade (effects/grade.js). Things in front of her overwrite it, so the mask is cut correctly.
    shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n\tgl_FragColor.a = 0.0;');
  };
  material.customProgramCacheKey = () => 'fish-wrap';
  return uniforms;
}

/**
 * The key light for her two-tone look, and the sum of all the light on her for the rim's width: every light that reaches her chest, weighted by how much light it gives there
 * (intensity, colour, distance, spot cone), merged into one direction. Its length against the total says how one-sided
 * the light is. Cast shadows (walls, furniture) are not looked at: a lamp behind a wall still counts.
 */
export function keyLight({ lights, camera, uniforms }) {
  // distance > 900: the outdoor light, kept out of the room (effects/toon.js)
  const used = lights.filter((l) => (l.isPointLight || l.isSpotLight || l.isDirectionalLight) && !(l.distance > OUTDOOR_LIGHT_DISTANCE * 0.9));
  const P = new THREE.Vector3(), T = new THREE.Vector3(), d = new THREE.Vector3(), sum = new THREE.Vector3();
  return function update(x, y, z) {
    sum.set(0, 0, 0);
    let total = 0;
    for (const l of used) {
      if (!(l.intensity > 0)) continue;
      l.getWorldPosition(P);
      let w = l.intensity * (0.2126 * l.color.r + 0.7152 * l.color.g + 0.0722 * l.color.b);
      if (l.isDirectionalLight) {
        l.target.getWorldPosition(T);
        d.subVectors(P, T).normalize();
      } else {
        d.set(P.x - x, P.y - y, P.z - z);
        const dist = d.length();
        d.divideScalar(dist);
        w /= Math.max(dist * dist, 0.25);
        if (l.distance > 0) w *= Math.max(0, 1 - (dist / l.distance) ** 4) ** 2;
        if (l.isSpotLight) {
          l.target.getWorldPosition(T);
          const cosA = -d.dot(T.sub(P).normalize());
          w *= THREE.MathUtils.smoothstep(cosA, Math.cos(l.angle), Math.cos(l.angle * (1 - l.penumbra)));
        }
      }
      sum.addScaledVector(d, w);
      total += w;
    }
    const len = sum.length();
    uniforms.uFishKeyAmount.value = total > 0 ? len / total : 0;
    uniforms.uFishLightSum.value = total;
    if (len > 0) uniforms.uFishKey.value.copy(sum).divideScalar(len).transformDirection(camera.matrixWorldInverse);
  };
}

export function castShadows({ renderer, sprite, lights, charHeight, uniforms }) {
  const casters = lights.filter((l) => l.castShadow && (l.isSpotLight || l.isDirectionalLight));
  sprite.castShadow = true;

  // Her shadow caster is her picture, but not standing flat where she is drawn. Two things are changed in each light's
  // shadow map, in the vertex shader of her shadow material (world space; there cameraPosition is the light's shadow
  // camera: spot, the lamp; directional, a point up the sun's ray):
  // 1. The bottom uFishGround metres of the picture lie on the floor. The picture is drawn as seen from the camera,
  //    looking down: what is drawn just above the bottom edge is mostly what lies on the floor behind it (her seat and
  //    tail when she sits, her whole body lying down), not something standing in the air. So that strip is laid flat,
  //    from where she touches the floor back to uFishPivot (as far back as the camera's downward angle makes that
  //    strip), and those parts' shadows join them where they are drawn. fish.js sets how thick the strip is from her
  //    height in the frame: thin standing (her feet), thicker sitting, thickest lying.
  // 2. Above the strip the picture stands up at uFishPivot and turns from facing the camera to facing the light over
  //    SHADOW_TWIST (around Y only): a light from the side still gets a whole figure, not the thin line a
  //    camera-facing quad would cast. It also stands SELF_GAP behind that point, away from the light: she looks up the
  //    room's shadows on the upright line through uFishPivot (see wrapLighting) and must not find her own there.
  const floor = { value: 0 };                      // the height of what she stands / sits / lies on
  const depth = new THREE.MeshDepthMaterial();     // three.js gives it her map, alpha test and side every time
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uFishFloor: floor, uFishPivot: uniforms.uFishPivot, uFishGround: uniforms.uFishGround });
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform float uFishFloor, uFishGround;\nuniform vec2 uFishPivot;\nvoid main() {')
      .replace('#include <project_vertex>', `
        vec4 fishW = modelMatrix * vec4( transformed, 1.0 );
        vec2 fishFeet = modelMatrix[ 3 ].xz;
        float fishH = fishW.y - uFishFloor;
        // 1. the bottom strip onto the floor, back to the pivot; everything above moves down and back with it
        float fishLow = clamp( fishH, 0.0, uFishGround );
        fishW.y -= fishLow;
        fishW.xz += ( uFishPivot - fishFeet ) * ( fishLow / max( uFishGround, 1e-4 ) );
        // 2. above it: turn towards the light around the pivot, and stand back from it
        vec2 fishToLight = normalize( cameraPosition.xz - uFishPivot + vec2( 1e-5, 0.0 ) );
        vec2 fishN = normalize( modelMatrix[ 2 ].xz );                 // the picture's normal: towards the camera
        vec2 fishFace = dot( fishToLight, fishN ) < 0.0 ? -fishToLight : fishToLight;   // the turn of less than 90 degrees
        float fishR = smoothstep( 0.0, ${SHADOW_TWIST.toFixed(3)}, fishH - uFishGround );
        float fishA = atan( fishN.x * fishFace.y - fishN.y * fishFace.x, dot( fishN, fishFace ) ) * fishR;
        vec2 fishO = fishW.xz - uFishPivot;
        fishO = vec2( cos( fishA ) * fishO.x - sin( fishA ) * fishO.y, sin( fishA ) * fishO.x + cos( fishA ) * fishO.y );
        fishW.xz = uFishPivot + fishO - fishToLight * ${SELF_GAP.toFixed(3)} * fishR;
        vec4 mvPosition = viewMatrix * fishW;
        gl_Position = projectionMatrix * mvPosition;`);
  };
  depth.customProgramCacheKey = () => 'fish-shadow-ground';
  sprite.customDepthMaterial = depth;

  const P = new THREE.Vector3(), T = new THREE.Vector3(), feet = new THREE.Vector3();   // scratch (reaches)

  function reaches(l, at) {
    if (!(l.intensity > 0)) return false;
    if (l.isDirectionalLight) return true;
    l.getWorldPosition(P);
    const chest = feet.set(at.x, at.y + charHeight * 0.5, at.z);
    const to = chest.sub(P);
    const d2 = to.lengthSq();
    l.target.getWorldPosition(T);
    const cosA = to.normalize().dot(T.sub(P).normalize());
    // a bit wider than the cone: her head can be in the light while her chest is not
    const k = THREE.MathUtils.smoothstep(cosA, Math.cos(Math.min(l.angle * 1.15, Math.PI / 2)), Math.cos(l.angle * (1 - l.penumbra)));
    return (l.intensity * k) / Math.max(d2, 0.25) > REACH;
  }

  const inMap = new Set();             // lights whose shadow map currently has her drawn into it
  let wait = 0;
  let lastKey = '';
  const here = new THREE.Vector3();    // where she is (update), for the redraws inside the renderer's shadow pass

  // A depth copy (blitFramebuffer). It leaves the draw framebuffer unbound behind three.js's back, which still thinks
  // its own target is bound and would skip binding it again: whatever is drawn next would go to the screen. So the
  // binding is dropped from its cache and the current target bound again.
  const gl = renderer.getContext();
  function copyDepth(from, to) {
    const target = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    renderer.copyTextureToTexture(from, to);
    renderer.state.bindFramebuffer(gl.FRAMEBUFFER, null);
    renderer.setRenderTarget(target, face, level);
  }

  // the room alone, per light: a depth target like its shadow map, filled with a copy of it
  const rooms = new Map();
  function keepRoom(l) {
    const map = l.shadow.map;
    if (!map?.depthTexture) return;
    let room = rooms.get(l);
    if (!room || room.width !== map.width || room.height !== map.height) {
      room?.dispose();
      const dt = new THREE.DepthTexture(map.width, map.height, map.depthTexture.type);
      dt.format = map.depthTexture.format;
      room = new THREE.WebGLRenderTarget(map.width, map.height, { depthTexture: dt });
      renderer.initRenderTarget(room);
      rooms.set(l, room);
    }
    copyDepth(map.depthTexture, room.depthTexture);
  }
  // l's map: the room again, and her drawn into it (her shadow material, see above, with her current picture)
  function drawHer(l, withHer) {
    const room = rooms.get(l);
    if (!room) return false;
    copyDepth(room.depthTexture, l.shadow.map.depthTexture);
    if (!withHer) return true;
    const target = renderer.getRenderTarget(), autoClear = renderer.autoClear, mat = sprite.material;
    depth.map = mat.map;
    depth.alphaTest = 0.5;                            // her outline, not the soft edge of her picture (fish.js)
    depth.side = mat.side;
    sprite.updateWorldMatrix(true, false);            // her group was moved this frame: its world matrix is not yet
    sprite.material = depth;
    renderer.autoClear = false;
    renderer.setRenderTarget(l.shadow.map);
    busy = true;
    renderer.render(sprite, l.shadow.camera);
    busy = false;
    renderer.setRenderTarget(target);
    renderer.autoClear = autoClear;
    sprite.material = mat;
    return true;
  }

  // The renderer's shadow pass: when it redraws the room's maps (somebody set shadowMap.needsUpdate), it draws them
  // without her, keeps those as the room's, then she goes into the ones that reach her.
  let busy = false;
  const shadowMap = renderer.shadowMap, base = shadowMap.render;
  shadowMap.render = function (shadowLights, scene, camera) {
    if (busy || !(shadowMap.needsUpdate || shadowMap.autoUpdate)) return base.call(this, shadowLights, scene, camera);
    const cast = sprite.castShadow;
    sprite.castShadow = false;
    base.call(this, shadowLights, scene, camera);
    sprite.castShadow = cast;
    inMap.clear();
    for (const l of casters) {
      keepRoom(l);
      if (cast && reaches(l, here) && drawHer(l, true)) inMap.add(l);
    }
    lastKey = '';
  };

  function update(dt, pos, frameKey) {
    floor.value = pos.y;
    here.copy(pos);
    wait -= dt;
    if (renderer.shadowMap.needsUpdate || wait > 0) return;   // a full redraw this frame puts her in anyway
    const key = `${pos.x.toFixed(3)},${pos.z.toFixed(3)},${frameKey}`;
    const want = casters.filter((l) => rooms.has(l) && reaches(l, pos));
    // lights she is in (if she changed), and lights she just left (to erase her)
    const redraw = casters.filter((l) => (want.includes(l) && (key !== lastKey || !inMap.has(l))) || (!want.includes(l) && inMap.has(l)));
    if (!redraw.length) return;
    wait = 1 / UPDATE_HZ;
    lastKey = key;
    for (const l of redraw) {
      const w = want.includes(l);
      if (drawHer(l, w) && w) inMap.add(l); else inMap.delete(l);
    }
  }

  return { update, debug: () => ({ casters: casters.map((l) => l.userData.key), inMap: [...inMap].map((l) => l.userData.key), rooms: rooms.size }) };
}
