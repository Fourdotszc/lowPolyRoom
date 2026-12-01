/** Cheap smooth pseudo-noise in [-1, 1]. */
const wobble = (t, seed) => Math.sin(t * 7.3 + seed) * 0.5 + Math.sin(t * 13.7 + seed * 2.1) * 0.3 + Math.sin(t * 23.1 + seed * 3.7) * 0.2;

/**
 * Small "alive" touches driven by material / light names from the Blender scene:
 * RGB fans cycle through hues, fairy lights twinkle, candle and lantern flicker.
 * `shared.glow` (1 at night, small by day) scales the fairy lights.
 */
export function createAmbient({ materials, lights, shared }) {
  const fan = materials.get('Fan_Glow');
  const fairy = materials.get('Fairy_Light');
  const fairyBase = fairy ? fairy.emissiveIntensity : 1;
  const hsl = { h: 0, s: 0, l: 0 };
  if (fan) fan.emissive.getHSL(hsl);
  const flickers = lights.filter((l) => l.userData.flicker);

  return (t) => {
    if (fan) fan.emissive.setHSL((hsl.h + t * 0.03) % 1, 0.9, 0.62);
    if (fairy) fairy.emissiveIntensity = fairyBase * shared.glow * (0.82 + 0.18 * Math.sin(t * 1.7));
    for (const l of flickers) {
      if (!l.userData.on) continue;
      l.intensity = l.userData.base * (1 + l.userData.flicker * wobble(t, l.id));
    }
  };
}

/** Collect glTF materials by name (first occurrence wins). */
export function indexMaterials(root) {
  const map = new Map();
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m && !map.has(m.name)) map.set(m.name, m);
  });
  return map;
}
