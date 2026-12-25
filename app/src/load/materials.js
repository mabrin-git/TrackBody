// Makes the materials of unknown files behave, and offers a second look for
// characters painted by hand: flat, cartoon-like shading.
import { DataTexture, LinearFilter, MeshToonMaterial, RedFormat, Color } from 'three';

const ramps = {};
// Two tones with a soft edge between light and shade. A face gets only one:
// drawn faces are meant to be seen flat, shading them brings out every nostril.
function tones(face) {
  const key = face ? 'face' : 'body';
  if (ramps[key]) return ramps[key];
  const n = 64;
  const data = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = Math.min(Math.max((i / (n - 1) - 0.42) / 0.16, 0), 1);
    data[i] = Math.round(255 * (face ? 0.94 : 0.52 + 0.48 * t * t * (3 - 2 * t)));
  }
  const ramp = ramps[key] = new DataTexture(data, n, 1, RedFormat);
  ramp.minFilter = ramp.magFilter = LinearFilter;
  ramp.needsUpdate = true;
  return ramp;
}
const FACE = /(^|[^a-z])(face|facial|eyes?|eye_?brows?|brows?|eye_?lash(es)?|lash(es)?|mouth|teeth|tongue)([^a-z]|$)|顔|目|眉|口|歯|舌/i;

function mend(m) {
  // Game models keep technical data in the vertex colours; with a colour
  // texture present, tinting by them only spoils it.
  if (m.map && m.vertexColors) m.vertexColors = false;
  // Old-style highlights turn cloth and hair into wet plastic.
  if (m.isMeshPhongMaterial) { m.specular.multiplyScalar(0.12); m.shininess = Math.min(m.shininess, 12); }
  if ('metalness' in m && m.metalness > 0.9 && !m.metalnessMap) { m.metalness = 0; m.roughness = Math.max(m.roughness, 0.6); }
  if (m.map) m.map.anisotropy = 8;
  if (m.transparent && !m.userData.keep) {
    // Layered hair and lashes: without depth they show through one another.
    m.depthWrite = true;
    m.alphaTest = Math.max(m.alphaTest, 0.08);
    m.forceSinglePass = true;
  }
  m.needsUpdate = true;
}

function toonOf(m) {
  const flat = m.isMeshBasicMaterial;
  const t = new MeshToonMaterial({
    name: m.name, color: m.color?.clone() ?? new Color('#fff'), map: m.map ?? null, gradientMap: tones(FACE.test(m.name)),
    alphaMap: m.alphaMap ?? null, alphaTest: m.alphaTest, transparent: m.transparent, opacity: m.opacity,
    side: m.side, depthWrite: m.depthWrite, vertexColors: m.vertexColors,
    normalMap: flat ? null : m.normalMap ?? null, emissive: m.emissive?.clone() ?? new Color('#000'), emissiveMap: m.emissiveMap ?? null,
    emissiveIntensity: m.emissiveIntensity ?? 1,
  });
  if (m.normalScale && t.normalMap) t.normalScale.copy(m.normalScale);
  t.forceSinglePass = m.forceSinglePass;
  return t;
}

// -> { look, set(look), dispose() }; `null` for VRM, which has its own shading.
export function prepareMaterials(model, type) {
  const meshes = [];
  const all = new Set();
  model.traverse((o) => {
    if (!o.isMesh) return;
    meshes.push(o);
    [o.material].flat().forEach((m) => all.add(m));
  });
  if (type === 'vrm') return null;
  all.forEach(mend);
  const painted = ![...all].some((m) => m.roughnessMap || m.metalnessMap);
  const original = new Map(meshes.map((o) => [o, o.material]));
  const toon = new Map();
  const as = (m) => { if (!toon.has(m)) toon.set(m, toonOf(m)); return toon.get(m); };
  const looks = {
    look: null,
    set(look) {
      looks.look = look;
      for (const [mesh, material] of original) {
        mesh.material = look === 'toon' ? (Array.isArray(material) ? material.map(as) : as(material)) : material;
      }
    },
    dispose() { toon.forEach((m) => m.dispose()); all.forEach((m) => m.dispose()); },
  };
  looks.set(painted ? 'toon' : 'real');
  return looks;
}
