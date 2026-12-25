// Opens the character a person brings along: .glb, .gltf, .vrm or .fbx, loose
// files, a folder, or a .zip as it comes from Sketchfab. Nothing is uploaded.
import { DoubleSide, LoadingManager, SRGBColorSpace, TextureLoader } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { VRMLoaderPlugin, VRMUtils } from 'three-vrm';

const MODELS = ['vrm', 'glb', 'gltf', 'fbx'];
const ARCHIVES = ['rar', '7z', 'tar', 'gz'];
const OTHER_MODELS = ['blend', 'obj', 'max', 'ma', 'mb', 'pmx', 'pmd', 'dae', 'usdz', 'usdc', 'usd', 'stl', 'ply', 'c4d', 'uasset', 'unitypackage'];
const PICTURES = ['png', 'jpg', 'jpeg', 'webp', 'tga', 'bmp', 'avif'];
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
const LARGEST = 1.5e9;

const extension = (path) => (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? '').toLowerCase();
const baseName = (path) => decodeSafely(path).split(/[\\/]/).pop().toLowerCase();
const plainName = (path) => path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');

function decodeSafely(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

// `code` tells the interface which explanation to show.
export class LoadError extends Error {
  constructor(code, detail = '') { super(`${code} ${detail}`); this.code = code; this.detail = detail; }
}

// Files dropped on the window, folders included: { files, name }, where the name
// is that of a folder dropped on its own. Files from a folder know their `path` in it.
export async function droppedFiles(transfer) {
  const roots = [...transfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!roots.some((e) => e.isDirectory)) return { files: [...transfer.files] };
  const out = [];
  const walk = async (entry) => {
    if (entry.isFile) {
      const file = await new Promise((ok, no) => entry.file(ok, no));
      out.push(Object.assign(file, { path: entry.fullPath.split('/').slice(2).join('/') || file.name }));
      return;
    }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!batch.length) break;
      for (const e of batch) await walk(e);
    }
  };
  for (const e of roots) await walk(e);
  return { files: out, name: roots.length === 1 ? roots[0].name : undefined };
}

// -> [{ path, bytes }] with every archive unpacked
async function unpack(files) {
  const out = [];
  let total = 0;
  const open = (path, bytes, depth) => {
    if (extension(path) !== 'zip' || depth > 2) { out.push({ path, bytes }); return; }
    let inside;
    try {
      inside = unzipSync(bytes, {
        filter: (f) => {
          if (f.name.endsWith('/') || f.name.startsWith('__MACOSX')) return false;
          total += f.originalSize;
          if (total > LARGEST) throw new LoadError('too-big');
          return true;
        },
      });
    } catch (e) {
      if (e instanceof LoadError) throw e;
      throw new LoadError('broken-zip', e.message);
    }
    for (const [name, data] of Object.entries(inside)) open(depth ? `${path}/${name}` : name, data, depth + 1);
  };
  for (const file of files) {
    if (file.size > LARGEST) throw new LoadError('too-big');
    open(file.path ?? file.name, new Uint8Array(await file.arrayBuffer()), 0);
  }
  return out;
}

function pickModel(entries) {
  for (const type of MODELS) {
    const found = entries.filter((e) => extension(e.path) === type).sort((a, b) => b.bytes.length - a.bytes.length);
    if (found.length) return { entry: found[0], type };
  }
  const kinds = entries.map((e) => extension(e.path));
  const archive = kinds.find((k) => ARCHIVES.includes(k));
  if (archive) throw new LoadError('archive', archive);
  const other = kinds.find((k) => OTHER_MODELS.includes(k));
  if (other) throw new LoadError('format', other);
  throw new LoadError('no-model', kinds.length === 1 ? kinds[0] : '');
}

// Loads a character. Returns { model, name, credit, type, vrm, missing, dispose }.
export async function loadCharacter(files, folder) {
  const entries = await unpack(files);
  const { entry, type } = pickModel(entries);
  const byName = new Map(entries.map((e) => [baseName(e.path), e]));
  const urls = new Map();
  const missing = new Set();
  const urlOf = (e) => {
    if (!urls.has(e)) urls.set(e, URL.createObjectURL(new Blob([e.bytes])));
    return urls.get(e);
  };
  const manager = new LoadingManager();
  // Whatever path a model asks for, only the files that came with it are used.
  manager.setURLModifier((url) => {
    if (/^(blob|data):/.test(url)) return url;
    const found = byName.get(baseName(url));
    if (found) return urlOf(found);
    missing.add(decodeSafely(url).split(/[\\/]/).pop());
    return BLANK;
  });
  manager.addHandler(/\.tga$/i, new TGALoader(manager));
  let started = 0, ended = 0;
  const settled = new Promise((resolve) => {
    const { itemStart, itemEnd } = manager;
    manager.itemStart = (u) => { started++; itemStart(u); };
    manager.itemEnd = (u) => { ended++; itemEnd(u); if (ended >= started) resolve(); };
  });

  let name = characterName(entry.path, folder ?? files[0].name);
  let credit = '';
  let model, vrm = null, lost = null;
  try {
    if (type === 'fbx') {
      model = new FBXLoader(manager).parse(entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength), '');
      if (started > ended) await Promise.race([settled, new Promise((r) => { setTimeout(r, 15000); })]);
      lost = await dressFbx(model, entries, manager);
    } else {
      const loader = new GLTFLoader(manager);
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: false }));
      const data = type === 'gltf' ? new TextDecoder().decode(entry.bytes)
        : entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength);
      const gltf = await loader.parseAsync(data, '');
      vrm = gltf.userData.vrm ?? null;
      model = vrm ? vrm.scene : gltf.scene;
      const said = signature(gltf, vrm);
      name = said.title || name;
      credit = said.credit;
    }
  } catch (e) {
    console.warn('could not open the model', e);
    const needed = [...missing].filter((n) => !PICTURES.includes(extension(n)));
    if (needed.length) throw new LoadError('incomplete', needed[0]);
    throw new LoadError(/draco/i.test(e.message) ? 'draco' : 'broken', e.message);
  } finally {
    setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 20000);
  }
  return { model, name, credit, type: vrm ? 'vrm' : type, vrm, missing: lost ?? [...missing], dispose: () => vrm && VRMUtils.deepDispose(vrm.scene) };
}

// Sketchfab archives hold "scene.gltf", "model.glb" or, in "source", what the
// author once uploaded; the archive's own name says more.
function characterName(path, outer) {
  const own = plainName(path);
  const name = /^(scene|model|source|untitled|export)$/i.test(own) || /^source[\\/]/i.test(path) ? outer.replace(/\.(zip|glb|gltf|vrm|fbx)$/i, '') : own;
  const capital = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  // "evelyn-chevalier-zzz" is how their site writes "Evelyn Chevalier ZZZ".
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(name)) return short(name.split('-').map((w) => (/^[bcdfghjklmnpqrstvwxz]{3,4}$/.test(w) ? w.toUpperCase() : capital(w))).join(' '));
  return capital(short(name.replace(/[_\s]+/g, ' ').replace(/-+/g, ' ')));
}

const short = (text) => { const t = text.trim(); return t.length > 42 ? `${t.slice(0, 40).trim()}…` : t; };

// Files from Sketchfab and VRM files say what they are called and who made them.
function signature({ asset }, vrm) {
  const text = (v) => (typeof v === 'string' ? short(v.replace(/\s*\(https?:[^)]*\)/g, '')) : '');
  const said = asset?.extras ?? {};
  const meta = vrm?.meta ?? {};
  const author = text(said.author) || text(meta.authors?.[0]) || text(meta.author);
  const title = text(said.title) || text(meta.name) || text(meta.title);
  return { title: title.replace(/_+/g, ' '), credit: [author, author && text(said.license)].filter(Boolean).join(', ') };
}

// FBX files often lose track of their pictures. A picture called after the
// material is almost certainly its colour. Returns the names of the colour
// pictures that are nowhere to be found; what else a game engine wants is no loss.
async function dressFbx(model, entries, manager) {
  const letters = (s) => s.toLowerCase().replace(/[^a-z0-9\u0080-\uffff]/g, '');
  const pictures = entries.filter((e) => PICTURES.includes(extension(e.path)));
  const notColour = /(normal|nrm|rough|metal|spec|gloss|mask|light|shadow|ramp|occlusion|emis|height|bump|opacity|_n|_m|_l|_s|_r|_ao|_e)\d*$/i;
  const loader = new TextureLoader(manager);
  const jobs = [];
  const done = new Set();
  const lost = new Set();
  const empty = (t) => !(t.image?.width > 1);
  model.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [o.material].flat()) {
      if (done.has(m)) continue;
      done.add(m);
      m.side = DoubleSide;
      for (const slot of ['normalMap', 'bumpMap', 'specularMap', 'emissiveMap', 'alphaMap', 'aoMap', 'displacementMap', 'envMap']) if (m[slot] && empty(m[slot])) m[slot] = null;
      // Without a picture of what glows it is a setting for a game engine, and
      // here it would only wash the colours out.
      if (!m.emissiveMap) m.emissive?.set(0);
      if (m.map && !empty(m.map)) continue;
      const asked = m.map?.name.split(/[\\/]/).pop();
      const key = letters(m.name).replace(/^mat(erial)?/, '');
      if (key.length < 3) continue;
      const fits = pictures.filter((e) => {
        const p = plainName(e.path);
        return !notColour.test(p) && (letters(p).includes(key) || (letters(p).length > 3 && key.includes(letters(p).replace(/(diffuse|basecolor|albedo|color|d)$/, ''))));
      }).sort((a, b) => Number(/diffuse|basecolor|albedo|color|_d$/i.test(plainName(b.path))) - Number(/diffuse|basecolor|albedo|color|_d$/i.test(plainName(a.path))) || a.path.length - b.path.length);
      if (!fits.length) {
        if (m.map) { lost.add(PICTURES.includes(extension(asked)) ? asked : m.name); m.map = null; m.needsUpdate = true; }
        continue;
      }
      const file = fits[0].path.split(/[\\/]/).pop();
      const from = extension(file) === 'tga' ? manager.getHandler('.tga') : loader;
      jobs.push(from.loadAsync(file).then((t) => { t.colorSpace = SRGBColorSpace; m.map = t; m.needsUpdate = true; }, () => {}));
    }
  });
  await Promise.all(jobs);
  return [...lost];
}
