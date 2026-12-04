import * as THREE from 'three';

/**
 * Her cat: a little pixel-art cat sitting on the floor (scripts/fish_cat.py makes public/fish/cat.png + cat.json from
 * the GIF). Like her and the rice balls it is an upright picture turned like her (`faceAt`) and lit like her
 * (`light(material)`, fish.js), but drawn with nearest filtering so its pixels stay crisp. It blinks and waves its tail
 * (the GIF's own frames); while she pets it, it keeps its eyes shut.
 *
 * Depth: she is drawn nearer than she is (fish.js NEAR_PULL). When the cat is in front of her it is pulled nearer
 * still (AHEAD), so she never covers it; while she pets it fish.js pulls HER in front instead, so her hand lies on
 * its head.
 */
const PX = 0.006;            // metres per art pixel: the cat is 40 px (0.24 m) tall
const NEAR = 1.5;            // within this many metres of her it may be pulled in front of her
const AHEAD = 0.1;           // metres in front of her (on top of how much nearer she is drawn)

export async function createCat({ scene, camera, dof, base, x, z, y = 0, faceAt, light, pulledDepth }) {
  const meta = await fetch(`${base}fish/cat.json`).then((r) => r.json()).catch(() => null);
  const map = meta && (await new THREE.TextureLoader().loadAsync(`${base}fish/${meta.file}`).catch(() => null));
  if (!map) return null;
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.NearestFilter;
  map.minFilter = THREE.NearestFilter;
  map.generateMipmaps = false;
  map.repeat.set(1 / meta.frames, 1);

  const w = meta.w * PX, h = meta.h * PX;
  const m = new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.05,
    alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1, metalness: 0 });
  const u = light(m);
  // the picture's foot point (the middle of its body on the floor) at the group's origin
  const geo = new THREE.PlaneGeometry(w, h);
  geo.translate(w / 2 - meta.foot[0] * PX, meta.foot[1] * PX - h / 2, 0);
  const mesh = new THREE.Mesh(geo, m);
  mesh.name = 'Cat';
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  // shadows: the picture's own outline, not the quad (point lights use the distance material)
  mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: 0.5, side: THREE.DoubleSide });
  mesh.customDistanceMaterial = new THREE.MeshDistanceMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide });
  mesh.userData.depthMaterial = pulledDepth(map, u.uFishNear);
  const group = new THREE.Group();
  group.name = 'Cat_Root';
  group.position.set(x, y, z);
  group.add(mesh);
  // a soft dark patch on the floor under it (the lamps' shadow of so small a thing is hardly there), wide across the
  // screen like the cat; not in the focus depth (dof.hidden) so it draws no outline
  const blobTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(0,0,0,1)'); r.addColorStop(0.55, 'rgba(0,0,0,0.6)'); r.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.95, w * 0.4),
    new THREE.MeshBasicMaterial({ map: blobTex, color: 0x000000, transparent: true, opacity: 0.6, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.004;
  blob.renderOrder = -1;
  blob.name = 'Cat_Shadow';
  group.add(blob);
  scene.add(group);
  dof.hidden.push(blob);
  dof.hidden.push(mesh);                 // not its quad in the focus depth ...
  dof.cutouts.push(mesh);                // ... its picture

  let frame = 0, clock = 0, shut = 0;
  const P = new THREE.Vector3();
  const cat = {
    mesh,
    pos: [x, z],
    /** metres above the floor where a hand petting it lands (the top of its head), and its height */
    headH: (meta.foot[1] - meta.head[1]) * PX,
    height: h,
    /**
     * Every frame. `petting`: she is stroking it now. `her`: { x, z, dist (to the camera), drawn (how much nearer
     * she is drawn, metres) } or null when she is far / up on a seat.
     */
    update(dt, petting, her) {
      clock += dt * 1000;
      const list = petting ? meta.petting : null;
      const dur = meta.durations[frame] || 120;
      if (clock >= (petting ? dur * 2 : dur)) {
        clock = 0;
        if (list) frame = list[(shut = (shut + 1) % list.length)];
        else frame = (frame + 1) % meta.frames;
      } else if (list && !list.includes(frame)) frame = list[0];
      map.offset.set(frame / meta.frames, 0);
      group.rotation.y = faceAt(x, z);
      u.uFishPivot.value.set(x, z);
      // in front of her (nearer the camera) and close: pulled in front of how near she is drawn
      P.set(x, y + h * 0.5, z);
      const d = P.distanceTo(camera.position) || 1;
      let k = 1;
      if (her && !petting && Math.hypot(her.x - x, her.z - z) < NEAR && d < her.dist) {
        k = Math.max(0.2, Math.min(1, (her.dist - her.drawn - AHEAD) / d));
      }
      u.uFishNear.value = k;
    },
    /** its distance from the camera, at `up` metres above the floor (default: the middle of the picture) */
    distance(up = h * 0.5) { return P.set(x, y + up, z).distanceTo(camera.position); },
  };
  return cat;
}
