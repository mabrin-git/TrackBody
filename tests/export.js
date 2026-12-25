// Writes a synthetic skeleton out the way Sketchfab packs its downloads:
// scene.gltf, scene.bin and a picture in textures/.
import { Matrix4 } from 'three';
import { build } from './skeletons.js';

export async function sketchfabFolder(scheme = 'biped', options = { suffix: true }) {
  const { model, bones, mesh } = build(scheme, options);
  const parts = [], bufferViews = [], accessors = [];
  let length = 0;
  const add = (array, type, componentType, count, extra = {}) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    accessors.push({ bufferView: bufferViews.length - 1, componentType, count, type, ...extra });
    parts.push(bytes, new Uint8Array((4 - bytes.length % 4) % 4));
    length += bytes.length + (4 - bytes.length % 4) % 4;
    return accessors.length - 1;
  };
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  mesh.geometry.computeBoundingBox();
  const { min, max } = mesh.geometry.boundingBox;
  const uv = new Float32Array(position.count * 2).map((_, i) => (i * 0.37) % 1);
  const attributes = {
    POSITION: add(position.array, 'VEC3', 5126, position.count, { min: min.toArray(), max: max.toArray() }),
    TEXCOORD_0: add(uv, 'VEC2', 5126, position.count),
    JOINTS_0: add(skinIndex.array, 'VEC4', 5123, position.count),
    WEIGHTS_0: add(skinWeight.array, 'VEC4', 5126, position.count),
  };
  const indices = add(new Uint16Array(mesh.geometry.index.array), 'SCALAR', 5123, mesh.geometry.index.count);
  const inverses = add(new Float32Array(mesh.skeleton.boneInverses.flatMap((m) => m.elements)), 'MAT4', 5126, bones.length);

  const list = [];
  model.traverse((o) => list.push(o));
  model.updateMatrixWorld(true);
  const nodes = list.map((o) => ({
    name: o.isBone ? o.name : o === mesh ? 'Object_7' : o === model ? 'Sketchfab_model' : 'RootNode',
    ...(o.matrix.equals(new Matrix4()) ? {} : { matrix: o.matrix.toArray() }),
    ...(o.children.length ? { children: o.children.map((c) => list.indexOf(c)) } : {}),
    ...(o === mesh ? { mesh: 0, skin: 0 } : {}),
  }));
  const gltf = {
    asset: { version: '2.0', generator: 'Sketchfab-12.66.0', extras: { title: 'Dark Coat Girl', author: 'Test Author (https://example.com/a)', license: 'CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)' } },
    scene: 0, scenes: [{ nodes: [list.indexOf(model)] }], nodes,
    meshes: [{ primitives: [{ attributes, indices, material: 0 }] }],
    skins: [{ joints: bones.map((b) => list.indexOf(b)), inverseBindMatrices: inverses }],
    materials: [{ name: 'Body', doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.6 } }],
    textures: [{ source: 0 }], images: [{ uri: 'textures/Body_baseColor.png' }],
    accessors, bufferViews, buffers: [{ uri: 'scene.bin', byteLength: length }],
  };
  const bin = new Uint8Array(length);
  let at = 0;
  for (const p of parts) { bin.set(p, at); at += p.length; }
  const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
  const g = c.getContext('2d');
  for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#c33' : '#fa3'; g.fillRect(i * 8, 0, 8, 64); }
  const png = new Uint8Array(await (await new Promise((r) => { c.toBlob(r); })).arrayBuffer());
  return { 'scene.gltf': new TextEncoder().encode(JSON.stringify(gltf)), 'scene.bin': bin, 'textures/Body_baseColor.png': png };
}
