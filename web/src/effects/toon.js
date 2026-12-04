import * as THREE from 'three';
import { TOON } from '../config.js';

/**
 * Toon ("two-tone") shading that can be blended with the PBR look. See TOON in config.js for the knobs.
 *
 * Every lit material of the room keeps its PBR shader and gets a few extra lines, all driven by one shared
 * `uToon` uniform (0 = untouched PBR, 1 = full toon), so switching costs no recompile and can be faded:
 *  - each light's N·L is replaced by a step: a surface is either on the lit or on the shadow side of a light,
 *    with a short soft edge in between. Distance falloff, light colours and cast shadows stay as they are.
 *  - the ambient (baked environment) light is raised, so the shadow side is a flat, coloured tone instead of black
 *  - normal maps are flattened and textures read from a blurrier mip level: surfaces look painted, not photographed
 *  - highlights are toned down (not on glass and metal, which live from their reflections)
 * Soft materials (TOON.cloth: cloth, cushions, plush) share the same shader but get their own edge values: a wide
 * falloff that starts at the terminator, so a cushion still looks round and soft instead of cut in two.
 * The outline and the colour grade of the toon look are part of the composite pass in dof.js.
 *
 * The same patch also keeps the outdoor light outdoors (in PBR mode too). The light that shines on the whale and the
 * lake casts no shadows, so it would pass through the wall and leave a glare on the floor. three.js cannot assign
 * lights to objects, so that light is tagged with a huge `distance` (OUTDOOR_LIGHT_DISTANCE, far beyond anything it
 * lights, so its falloff does not change) and every material of the room scales it by `indoors` (0 = not at all).
 *
 * And it colours the edge of the sunlight (the parallel light, PBR mode too): where sun turns into shadow, at the
 * rim of a cast shadow and on the terminator of a round thing, the light passes through a saturated band of
 * `sunEdge` colour, the orange-red fringe that painted sunlight has. A scene sets the colour and the amount.
 */
export const OUTDOOR_LIGHT_DISTANCE = 1000;

/**
 * The character's contact shadow, part of the room's own lighting (set every frame by fish/fish.js): a soft ellipse
 * on whatever she stands, sits or lies on (surfaces facing up, at that height). It never adds to a cast shadow (hers or
 * the room's): each point first measures what part of the lamps' light reaching it the cast shadows already take away
 * (all lamps together), and the contact shadow only darkens it further down to 1 - strength, if it isn't that dark
 * already. So inside her real shadow it does nothing, and the two never add up into a double-dark patch.
 * uContact: x, z of the centre, y the height of the surface, w the strength (0 = off);
 * uContactAxes: the ellipse's two horizontal axes (x, z), each divided by its radius.
 */
export const CONTACT = { uContact: { value: new THREE.Vector4(0, 0, 0, 0) }, uContactAxes: { value: new THREE.Vector4(1, 0, 0, 1) } };

const PARS = /* glsl */ `
  uniform float uToon, uToonLevel, uToonAmbient, uToonFlatten, uToonSpecular, uToonLod, uOutdoorLight, uSunEdgeAmount;
  uniform vec2 uToonEdge;
  uniform vec3 uSunEdge;
  uniform vec4 uContact, uContactAxes;
  // s: 0 = in shadow ... 1 = in the sun. In between the light is tinted (and a little stronger, so the band reads as colour, not as grey).
  vec3 sunEdgeTint( float s ) {
    float band = min( 4.0 * s * ( 1.0 - s ) * uSunEdgeAmount, 1.0 );
    return mix( vec3( 1.0 ), uSunEdge, band ) * ( 1.0 + 0.15 * band );
  }
`;

const STEP = /* glsl */ `float dotNL = saturate( dot( geometryNormal, directLight.direction ) );
	dotNL = mix( dotNL, uToonLevel * smoothstep( uToonEdge.x - uToonEdge.y, uToonEdge.x + uToonEdge.y, dot( geometryNormal, directLight.direction ) ), uToon );`;

function swap(source, from, to, what) {
  if (!source.includes(from)) console.warn(`toon: shader chunk changed, "${what}" not patched`);
  return source.replace(from, to);
}

/**
 * `outsideMaterials`: materials of the things beyond the window (they get the outdoor light in full);
 * `indoors`: { value } = how much of the outdoor light reaches everything else (set by the scene).
 */
export function createToon(root, { outsideMaterials = new Set(), indoors = { value: 1 }, sunEdge = { value: new THREE.Color(1, 1, 1) }, sunEdgeAmount = { value: 0 } } = {}) {
  const uniforms = {
    uToon: { value: 0 },
    uToonEdge: { value: new THREE.Vector2(TOON.edge, TOON.soft) },
    uToonLevel: { value: TOON.level },
    uToonAmbient: { value: TOON.ambient },
    uToonFlatten: { value: TOON.flatten },
    uToonSpecular: { value: TOON.specular },
    uToonLod: { value: TOON.textureBlur },
    uSunEdge: sunEdge,
    uSunEdgeAmount: sunEdgeAmount,
    ...CONTACT,
  };

  const lightsPars = swap(THREE.ShaderChunk.lights_physical_pars_fragment,
    'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );', STEP, 'N·L step');
  const mapFragment = swap(THREE.ShaderChunk.map_fragment,
    'texture2D( map, vMapUv )', 'texture2D( map, vMapUv, uToon * uToonLod )', 'texture blur');

  const softUniforms = {
    ...uniforms,
    uToonEdge: { value: new THREE.Vector2(TOON.cloth.edge, TOON.cloth.soft) },
    uToonFlatten: { value: TOON.cloth.flatten },
  };
  const isSoft = (m) => TOON.cloth.materials.some((prefix) => m.name.startsWith(prefix));

  let lightsBegin = swap(THREE.ShaderChunk.lights_fragment_begin,
    'getSpotLightInfo( spotLight, geometryPosition, directLight );',
    `getSpotLightInfo( spotLight, geometryPosition, directLight );
		if ( spotLight.distance > ${(OUTDOOR_LIGHT_DISTANCE * 0.9).toFixed(1)} ) directLight.color *= uOutdoorLight;`, 'outdoor light');
  // the sun: tint the terminator (same edge as the toon step, or the first part of the Lambert falloff) ...
  lightsBegin = swap(lightsBegin, 'getDirectionalLightInfo( directionalLight, directLight );',
    `getDirectionalLightInfo( directionalLight, directLight );
		{
			float sunNL = dot( geometryNormal, directLight.direction );
			directLight.color *= sunEdgeTint( mix( smoothstep( 0.0, 0.3, sunNL ), smoothstep( uToonEdge.x - uToonEdge.y, uToonEdge.x + uToonEdge.y, sunNL ), uToon ) );
		}`, 'sun terminator');
  // ... and the soft rim of its cast shadows
  lightsBegin = swap(lightsBegin,
    'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;',
    // four lookups around the point instead of one: the wide, soft edge of the sun's shadow would be grainy otherwise
    `float sunLit = 1.0;
		if ( directLight.visible && receiveShadow ) {
			vec4 sunCoord = vDirectionalShadowCoord[ i ];
			vec2 sunStep = 0.5 * directionalLightShadow.shadowRadius / directionalLightShadow.shadowMapSize * sunCoord.w;
			sunLit = 0.0;
			sunLit += getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, sunCoord + vec4( sunStep.x, sunStep.y, 0.0, 0.0 ) );
			sunLit += getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, sunCoord + vec4( - sunStep.y, sunStep.x, 0.0, 0.0 ) );
			sunLit += getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, sunCoord + vec4( - sunStep.x, - sunStep.y, 0.0, 0.0 ) );
			sunLit += getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, sunCoord + vec4( sunStep.y, - sunStep.x, 0.0, 0.0 ) );
			sunLit *= 0.25;
		}
		directLight.color *= sunLit * sunEdgeTint( sunLit );`, 'sun shadow edge');
  // the contact shadow (CONTACT): how dark it would make this point (roomContact: the part of the light left) ...
  lightsBegin = /* glsl */ `
    float roomContact = 1.0;
    float contactAll = 0.0, contactLit = 0.0;      // the lamps' light here without and with their cast shadows
    if ( uContact.w > 0.0 ) {
      mat3 contactRot = transpose( mat3( viewMatrix ) );                 // view space -> world (the camera's own, so
      vec3 contactPos = contactRot * ( - vViewPosition - viewMatrix[ 3 ].xyz );   // any camera, e.g. a reflection bake)
      vec2 contactD = contactPos.xz - uContact.xz;
      float contactR = length( vec2( dot( contactD, uContactAxes.xy ), dot( contactD, uContactAxes.zw ) ) );
      float contactOn = ( 1.0 - smoothstep( 0.03, 0.10, abs( contactPos.y - uContact.y ) ) )   // the surface she is on ...
        * smoothstep( 0.4, 0.8, ( contactRot * normal ).y );                                    // ... facing up
      roomContact = 1.0 - uContact.w * contactOn * exp( - 2.5 * contactR * contactR );
    }
  ` + lightsBegin;
  // ... measured per lamp: its light before its shadow (right after its own falloff) and as it is used
  const lum = 'dot( directLight.color, vec3( 0.2126, 0.7152, 0.0722 ) ) * saturate( dot( geometryNormal, directLight.direction ) )';
  lightsBegin = lightsBegin.replace(/(get(?:Point|Spot|Directional)LightInfo\( [^;]*\);)/g, `$1\n\t\tif ( roomContact < 1.0 ) contactAll += ${lum};`);
  const reDirect = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
  if (!lightsBegin.includes(reDirect)) console.warn('toon: contact shadow not patched (light loop changed)');
  lightsBegin = lightsBegin.split(reDirect).join(`if ( roomContact < 1.0 ) contactLit += ${lum};\n\t\t${reDirect}`);
  // all the light here is then scaled so that it is at most roomContact of what it would be without any cast shadow
  // (the ambient light counts as unshadowed): min( 1, roomContact / lit part ), never darker than the shadow already is
  const CONTACT_SCALE = /* glsl */ `( roomContact < 1.0 ? min( 1.0, roomContact / max( contactAll > 1e-5 ? contactLit / contactAll : 1.0, 1e-3 ) ) : 1.0 )`;
  const full = { value: 1 };

  function patch(shader, keepSpecular, soft, outside) {
    Object.assign(shader.uniforms, soft ? softUniforms : uniforms, { uOutdoorLight: outside ? full : indoors });
    let f = shader.fragmentShader;
    f = swap(f, '#include <lights_fragment_begin>', lightsBegin, 'light loop');
    f = swap(f, '#include <lights_physical_pars_fragment>', PARS + lightsPars, 'lights');
    f = swap(f, '#include <map_fragment>', mapFragment, 'map');
    f = swap(f, '#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
      normal = normalize( mix( normal, nonPerturbedNormal, uToon * uToonFlatten ) );`, 'normal');
    f = swap(f, 'vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;',
      `vec3 totalDiffuse = ( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse * mix( 1.0, uToonAmbient, uToon ) ) * ${CONTACT_SCALE};`, 'ambient');
    if (!keepSpecular) {
      f = swap(f, 'vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;',
        'vec3 totalSpecular = ( reflectedLight.directSpecular + reflectedLight.indirectSpecular ) * mix( 1.0, uToonSpecular, uToon * ( 1.0 - metalnessFactor ) );', 'specular');
    }
    shader.fragmentShader = f;
  }

  const done = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m || !m.isMeshStandardMaterial || done.has(m)) continue;
      done.add(m);
      // some materials already change their shader (swimming whale, wagging fish, sky): keep that, add the toon lines after it
      const own = Object.hasOwn(m, 'onBeforeCompile') ? m.onBeforeCompile : null;
      const ownKey = own ? m.customProgramCacheKey() : '';
      const keepSpecular = m.transparent || m.transmission > 0;
      const soft = isSoft(m);
      const outside = outsideMaterials.has(m);
      m.onBeforeCompile = (shader, renderer) => { own?.(shader, renderer); patch(shader, keepSpecular, soft, outside); };
      m.customProgramCacheKey = () => `${ownKey}|toon${keepSpecular ? '-glass' : ''}`;
      m.needsUpdate = true;
    }
  });

  return {
    uniforms,
    softUniforms,
    /** Fade toward toon (`on`) or back to PBR; returns the current amount (0 ... TOON.amount). */
    update(dt, on) {
      const want = on ? TOON.amount : 0;
      const step = dt / TOON.fade;
      const v = uniforms.uToon.value;
      uniforms.uToon.value = v + THREE.MathUtils.clamp(want - v, -step, step);
      return uniforms.uToon.value;
    },
  };
}
