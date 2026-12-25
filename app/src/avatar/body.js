// The outside of a character as something that can be touched: points spread over
// its skin and clothes, which move along with the bones. Hair and cloth that
// swing are left out, and so is whatever lies hidden under something else.
//
// All positions are in the character's own space, in which it is 1.7 m tall.
import { Matrix4, Vector3 } from 'three';

// Parts of the body and how close together their points are, in metres.
const SPACING = { head: 0.017, neck: 0.02, trunk: 0.028, upperArm: 0.022, lowerArm: 0.02, hand: 0.012, upperLeg: 0.036, lowerLeg: 0.05, foot: 0.05 };
export const PARTS = ['head', 'neck', 'trunk'];
for (const side of ['left', 'right']) for (const p of ['upperArm', 'lowerArm', 'hand', 'upperLeg', 'lowerLeg', 'foot']) PARTS.push(`${side}.${p}`);
// Sets of parts are given as bits.
export const maskOf = (...names) => names.reduce((m, n) => m | PARTS.reduce((s, p, i) => (p === n || p.endsWith(`.${n}`) ? s | 1 << i : s), 0), 0);

// Whatever is further than this from the nearest point is no longer in front of the surface.
const WIDE = PARTS.map((p) => Math.max(SPACING[p.split('.').pop()], 0.024));

const DENSE = 6500; // points per square metre before thinning out
const CELL = 0.03;
const FEW = 20; // how many neighbouring points are looked at together

const smoothstep = (a, b, v) => { const t = Math.min(Math.max((v - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

function partOf(name) {
  if (/^head|^jaw|eye$/.test(name)) return 'head';
  if (/^neck/.test(name)) return 'neck';
  if (/^(hips|base|spine)|clavicle$/.test(name)) return 'trunk';
  const [side, role] = name.split('.');
  if (/^twist/.test(role)) return `${side}.lowerArm`;
  return /^(upperArm|lowerArm|upperLeg|lowerLeg|foot)$/.test(role) ? name : `${side}.hand`;
}

// The same points every time.
function dice(seed) {
  return () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

class Grid {
  constructor(size) { this.size = size; this.cells = new Map(); }
  #key(x, y, z) { return (x + 512) * 1048576 + (y + 512) * 1024 + z + 512; }
  add(x, y, z, i) {
    const s = this.size, k = this.#key(Math.floor(x / s), Math.floor(y / s), Math.floor(z / s));
    const cell = this.cells.get(k);
    if (cell) cell.push(i); else this.cells.set(k, [i]);
  }
  // Stops and returns true as soon as `test` does.
  some(x, y, z, r, test) {
    const s = this.size, lo = (v) => Math.floor((v - r) / s), hi = (v) => Math.floor((v + r) / s);
    for (let a = lo(x); a <= hi(x); a++) for (let b = lo(y); b <= hi(y); b++) for (let c = lo(z); c <= hi(z); c++) {
      const cell = this.cells.get(this.#key(a, b, c));
      if (cell) for (const i of cell) if (test(i)) return true;
    }
    return false;
  }
}

export class Body {
  // `loose`: bones that swing. The character must stand in its rest pose.
  constructor(rig, loose = new Set()) {
    this.rig = rig;
    this.nodes = []; // bones, and meshes that hang on a bone as they are
    rig.root.updateMatrixWorld(true);
    this.#bake(this.#sample(loose));
    this.spot = new Float32Array(this.count * 3); // where each point is now
    this.out = new Float32Array(this.count * 3); // which way is out of the body there
    this.near = new Float32Array(this.count);
    this.floor = -Infinity; // how high the floor is that hands must not go through
    this.matrices = new Float32Array(this.nodes.length * 12);
    this.update();
  }

  // Points all over the visible surface, in the rest pose.
  #sample(loose) {
    const { rig } = this;
    const { root } = rig;
    const toRoot = root.matrixWorld.clone().invert();
    const holder = new Map(rig.parts.map((p) => [p.bone, PARTS.indexOf(partOf(p.name))]));
    const partFor = (node) => {
      for (let b = node; b && b !== root; b = b.parent) {
        if (loose.has(b)) return -1;
        if (holder.has(b)) return holder.get(b);
      }
      return -1;
    };
    const slot = new Map();
    const nodeOf = (o) => { if (!slot.has(o)) { slot.set(o, this.nodes.length); this.nodes.push(o); } return slot.get(o); };
    const random = dice(7);
    const p = [], n = [], part = [], from = []; // of the points: place, normal, part, [mesh, corners, shares]
    const m = new Matrix4();
    rig.model.traverse((mesh) => {
      if (!mesh.isMesh || !mesh.visible || rig.aside.includes(mesh)) return;
      if ([mesh.material].flat().every((x) => x.visible === false || x.opacity === 0)) return;
      const { position, normal, skinIndex, skinWeight } = mesh.geometry.attributes;
      const skinned = mesh.isSkinnedMesh && skinIndex;
      if (!normal) return;
      const list = skinned ? mesh.skeleton.bones : [mesh];
      const parts = list.map((b) => (b ? partFor(b) : -1));
      if (parts.every((x) => x < 0)) return;
      const matrices = list.map((b, i) => (b ? m.copy(toRoot).multiply(b.matrixWorld).clone().multiply(skinned ? m.copy(mesh.skeleton.boneInverses[i]).multiply(mesh.bindMatrix) : m.identity()) : new Matrix4()).elements);
      const count = position.count;
      const place = new Float32Array(count * 3), facing = new Float32Array(count * 3), owner = new Int8Array(count);
      for (let i = 0; i < count; i++) {
        const x = position.getX(i), y = position.getY(i), z = position.getZ(i), a = normal.getX(i), b = normal.getY(i), c = normal.getZ(i);
        const share = new Float32Array(PARTS.length);
        let gone = 0, sum = 0;
        for (let k = 0; k < (skinned ? 4 : 1); k++) {
          const w = skinned ? skinWeight.getComponent(i, k) : 1;
          if (!w) continue;
          const j = skinned ? skinIndex.getComponent(i, k) : 0;
          const e = matrices[j];
          for (let r = 0; r < 3; r++) {
            place[i * 3 + r] += w * (e[r] * x + e[4 + r] * y + e[8 + r] * z + e[12 + r]);
            facing[i * 3 + r] += w * (e[r] * a + e[4 + r] * b + e[8 + r] * c);
          }
          sum += w;
          if (parts[j] < 0) gone += w; else share[parts[j]] += w;
        }
        for (let r = 0; r < 3; r++) place[i * 3 + r] /= sum || 1;
        owner[i] = gone > 0.25 * sum ? -1 : share.indexOf(Math.max(...share));
      }
      const { index } = mesh.geometry;
      const corners = index ? index.count : count;
      for (let t = 0; t + 2 < corners; t += 3) {
        const v = [0, 1, 2].map((k) => (index ? index.getX(t + k) : t + k));
        if (v.some((i) => owner[i] < 0)) continue;
        const [i, j, k] = v.map((q) => q * 3);
        const ax = place[j] - place[i], ay = place[j + 1] - place[i + 1], az = place[j + 2] - place[i + 2];
        const bx = place[k] - place[i], by = place[k + 1] - place[i + 1], bz = place[k + 2] - place[i + 2];
        const area = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2;
        for (let number = Math.floor(area * DENSE + random()); number > 0; number--) {
          let s = random(), u = random();
          if (s + u > 1) { s = 1 - s; u = 1 - u; }
          const w = [1 - s - u, s, u];
          const at = [0, 1, 2].map((r) => place[i + r] * w[0] + place[j + r] * w[1] + place[k + r] * w[2]);
          const way = [0, 1, 2].map((r) => facing[i + r] * w[0] + facing[j + r] * w[1] + facing[k + r] * w[2]);
          const long = Math.hypot(...way);
          if (long < 1e-6) continue;
          p.push(...at); n.push(...way.map((x) => x / long));
          part.push(owner[v[w.indexOf(Math.max(...w))]]);
          from.push([mesh, v, w]);
        }
      }
    });
    return { p, n, part, from, nodeOf };
  }

  // Keeps the outermost layer, thinned out evenly, and ties it to the bones.
  #bake({ p, n, part, from, nodeOf }) {
    const all = part.length;
    const grid = new Grid(CELL);
    for (let i = 0; i < all; i++) grid.add(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], i);
    const axes = this.#axes();
    const hidden = (i) => {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2], a = n[i * 3], b = n[i * 3 + 1], c = n[i * 3 + 2];
      // The inside of a coat faces the body.
      const axis = axes[part[i]];
      if (axis) {
        const t = Math.min(Math.max(((x - axis.x) * axis.dx + (y - axis.y) * axis.dy + (z - axis.z) * axis.dz) / axis.long, 0), 1);
        const u = x - axis.x - axis.dx * t, v = y - axis.y - axis.dy * t, w = z - axis.z - axis.dz * t;
        if ((u * a + v * b + w * c) / (Math.hypot(u, v, w) + 1e-6) < -0.3) return true;
      }
      return grid.some(x + a * 0.03, y + b * 0.03, z + c * 0.03, 0.03, (j) => {
        const u = p[j * 3] - x, v = p[j * 3 + 1] - y, w = p[j * 3 + 2] - z;
        const ahead = u * a + v * b + w * c;
        if (ahead < 0.004 || ahead > 0.06 || u * u + v * v + w * w - ahead * ahead > 0.0002) return false;
        const same = a * n[j * 3] + b * n[j * 3 + 1] + c * n[j * 3 + 2];
        return same > 0.3 || (same < -0.5 && ahead < 0.04 && part[i] === part[j]);
      });
    };
    const kept = [], taken = new Grid(CELL);
    const random = dice(3), order = Array.from({ length: all }, (_, i) => i);
    for (let i = all - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (const i of order) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      const gap = SPACING[PARTS[part[i]].split('.').pop()];
      if (taken.some(x, y, z, gap, (j) => part[j] === part[i] && (p[j * 3] - x) ** 2 + (p[j * 3 + 1] - y) ** 2 + (p[j * 3 + 2] - z) ** 2 < gap * gap) || hidden(i)) continue;
      taken.add(x, y, z, i);
      kept.push(i);
    }
    // Neighbours next to each other: whole groups can be left out when they are far away.
    this.groups = []; // { part, from, to, and where it is: x, y, z, r }
    const sorted = [];
    const split = (list, k) => {
      if (list.length <= FEW) { if (list.length) this.groups.push({ part: k, from: sorted.length, to: sorted.push(...list), x: 0, y: 0, z: 0, r: 0, off: true }); return; }
      const size = [0, 1, 2].map((r) => { const v = list.map((i) => p[i * 3 + r]); return Math.max(...v) - Math.min(...v); });
      const axis = size.indexOf(Math.max(...size));
      list.sort((a, b) => p[a * 3 + axis] - p[b * 3 + axis]);
      split(list.slice(0, list.length >> 1), k); split(list.slice(list.length >> 1), k);
    };
    PARTS.forEach((_, k) => split(kept.filter((i) => part[i] === k), k));
    kept.splice(0, kept.length, ...sorted);
    this.count = kept.length;
    this.part = Uint8Array.from(kept, (i) => part[i]);
    // Up to three bones carry a point: node, share, place and normal seen from it.
    const ties = [], first = new Uint32Array(this.count + 1);
    const m = new Matrix4(), v = new Vector3(), w = new Vector3();
    kept.forEach((i, row) => {
      const [mesh, corners, shares] = from[i];
      const { skinIndex, skinWeight, position, normal } = mesh.geometry.attributes;
      const skinned = mesh.isSkinnedMesh && skinIndex;
      const weights = new Map();
      corners.forEach((c, k) => {
        if (!skinned) weights.set(0, 1);
        else for (let q = 0; q < 4; q++) { const j = skinIndex.getComponent(c, q); weights.set(j, (weights.get(j) ?? 0) + skinWeight.getComponent(c, q) * shares[k]); }
      });
      const best = [...weights].filter(([, s]) => s > 0.02).sort((a, b) => b[1] - a[1]).slice(0, 3);
      const sum = best.reduce((s, [, x]) => s + x, 0);
      v.set(0, 0, 0); w.set(0, 0, 0);
      const c = new Vector3();
      corners.forEach((q, k) => { v.addScaledVector(c.fromBufferAttribute(position, q), shares[k]); w.addScaledVector(c.fromBufferAttribute(normal, q), shares[k]); });
      for (const [j, share] of best) {
        const node = skinned ? mesh.skeleton.bones[j] : mesh;
        if (skinned) m.multiplyMatrices(mesh.skeleton.boneInverses[j], mesh.bindMatrix); else m.identity();
        const at = v.clone().applyMatrix4(m), way = w.clone().transformDirection(m);
        ties.push(nodeOf(node), share / sum, at.x, at.y, at.z, way.x, way.y, way.z);
      }
      first[row + 1] = ties.length / 8;
    });
    this.ties = Float32Array.from(ties);
    this.first = first;
  }

  // The line through the middle of each part.
  #axes() {
    const { map } = this.rig;
    const at = (b) => this.rig.root.worldToLocal(b.getWorldPosition(new Vector3()));
    const line = (a, b) => { if (!a || !b) return null; const p = at(a), d = at(b).sub(p); return { x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z, long: Math.max(d.lengthSq(), 1e-8) }; };
    const out = { trunk: line(map.hips ?? map.spine[0], map.neck[0] ?? map.head), neck: line(map.neck[0], map.head) };
    for (const side of ['left', 'right']) {
      const l = map[side];
      out[`${side}.upperArm`] = line(l.upperArm, l.lowerArm);
      out[`${side}.lowerArm`] = line(l.lowerArm, l.hand);
      out[`${side}.upperLeg`] = line(l.upperLeg, l.lowerLeg);
      out[`${side}.lowerLeg`] = line(l.lowerLeg, l.foot);
    }
    return PARTS.map((name) => out[name] ?? null);
  }

  // Takes the points along with the bones. Give parts to renew only those.
  update(mask = ~0) {
    const { nodes, matrices, ties, first, spot, out, rig } = this;
    const m = new Matrix4(), inverse = rig.root.matrixWorld.clone().invert();
    nodes.forEach((node, i) => {
      const e = m.multiplyMatrices(inverse, node.matrixWorld).elements;
      for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) matrices[i * 12 + c * 3 + r] = e[c * 4 + r];
    });
    for (const group of this.groups) {
      if (!(mask >> group.part & 1)) continue;
      const { from, to } = group;
      let cx = 0, cy = 0, cz = 0;
      for (let i = from; i < to; i++) {
        let x = 0, y = 0, z = 0, a = 0, b = 0, c = 0;
        for (let t = first[i] * 8; t < first[i + 1] * 8; t += 8) {
          const q = ties[t] * 12, w = ties[t + 1], u = ties[t + 2], v = ties[t + 3], s = ties[t + 4], d = ties[t + 5], e = ties[t + 6], f = ties[t + 7];
          x += w * (matrices[q] * u + matrices[q + 3] * v + matrices[q + 6] * s + matrices[q + 9]);
          y += w * (matrices[q + 1] * u + matrices[q + 4] * v + matrices[q + 7] * s + matrices[q + 10]);
          z += w * (matrices[q + 2] * u + matrices[q + 5] * v + matrices[q + 8] * s + matrices[q + 11]);
          a += w * (matrices[q] * d + matrices[q + 3] * e + matrices[q + 6] * f);
          b += w * (matrices[q + 1] * d + matrices[q + 4] * e + matrices[q + 7] * f);
          c += w * (matrices[q + 2] * d + matrices[q + 5] * e + matrices[q + 8] * f);
        }
        const long = Math.sqrt(a * a + b * b + c * c) || 1;
        spot[i * 3] = x; spot[i * 3 + 1] = y; spot[i * 3 + 2] = z;
        out[i * 3] = a / long; out[i * 3 + 1] = b / long; out[i * 3 + 2] = c / long;
        cx += x; cy += y; cz += z;
      }
      const n = to - from;
      cx /= n; cy /= n; cz /= n;
      let far = 0;
      for (let i = from; i < to; i++) far = Math.max(far, (spot[i * 3] - cx) ** 2 + (spot[i * 3 + 1] - cy) ** 2 + (spot[i * 3 + 2] - cz) ** 2);
      group.x = cx; group.y = cy; group.z = cz; group.r = Math.sqrt(far);
    }
  }

  // How far down the given parts reach right now.
  lowest(mask) {
    this.update(mask);
    let low = Infinity;
    for (const { part, from, to } of this.groups) if (mask >> part & 1) for (let i = from; i < to; i++) low = Math.min(low, this.spot[i * 3 + 1]);
    return low;
  }

  // How far (x, y, z) is from the surface of the given parts, negative inside.
  // Fills `hit`: { d, x, y, z: the way out, gap: distance of the nearest point,
  // i: which point that is }. Returns false when nothing is within `reach`.
  distance(x, y, z, mask, reach, hit) {
    const found = this.#skin(x, y, z, mask, reach, hit), up = y - this.floor;
    if (up > reach || (found && hit.d < up)) return found;
    hit.d = up; hit.x = hit.z = 0; hit.y = 1; hit.gap = Math.abs(up); hit.i = hit.part = -1;
    return true;
  }

  #skin(x, y, z, mask, reach, hit) {
    const { spot, out, near, groups } = this;
    let least = reach * reach, index = -1, close = reach;
    // All that votes below lies within this distance of the nearest point.
    const more = 0.04;
    for (let k = 0; k < groups.length; k++) {
      const g = groups[k];
      g.off = true;
      if (!(mask >> g.part & 1)) continue;
      const a = g.x - x, b = g.y - y, c = g.z - z, room = g.r + close + more;
      if (a * a + b * b + c * c > room * room) continue;
      g.off = false;
      for (let i = g.from, j = i * 3; i < g.to; i++, j += 3) {
        const u = x - spot[j], v = y - spot[j + 1], w = z - spot[j + 2];
        const r = near[i] = u * u + v * v + w * w;
        if (r < least) { least = r; index = i; close = Math.sqrt(r); }
      }
    }
    if (index < 0) return false;
    // The surface between the points: every point near by votes with the plane it
    // lies in, the nearest ones count for the most.
    const h = 0.02 ** 2, far = least + 4 * h;
    let sum = 0, d = 0, a = 0, b = 0, c = 0;
    for (let k = 0; k < groups.length; k++) {
      if (groups[k].off) continue;
      for (let i = groups[k].from, j = i * 3; i < groups[k].to; i++, j += 3) {
        if (near[i] > far) continue;
        const w = Math.exp((least - near[i]) / h);
        d += w * ((x - spot[j]) * out[j] + (y - spot[j + 1]) * out[j + 1] + (z - spot[j + 2]) * out[j + 2]);
        a += w * out[j]; b += w * out[j + 1]; c += w * out[j + 2];
        sum += w;
      }
    }
    const long = Math.sqrt(a * a + b * b + c * c) || 1;
    hit.d = d / sum; hit.x = a / long; hit.y = b / long; hit.z = c / long;
    hit.gap = Math.sqrt(least); hit.i = index; hit.part = this.part[index];
    const wide = WIDE[this.part[index]];
    if (hit.gap > wide && Math.abs(hit.d) < 0.6 * hit.gap) {
      // Beside the edge of a piece of cloth, not in front of it or behind it. There must
      // be no leap between the two, or a hand near by would tremble.
      const k = smoothstep(wide, 1.5 * wide, hit.gap) * smoothstep(0.6, 0.4, Math.abs(hit.d) / hit.gap), j = index * 3;
      hit.d += (hit.gap - hit.d) * k;
      for (const [axis, way] of [['x', x - spot[j]], ['y', y - spot[j + 1]], ['z', z - spot[j + 2]]]) hit[axis] += (way / hit.gap - hit[axis]) * k;
      const size = Math.hypot(hit.x, hit.y, hit.z) || 1;
      hit.x /= size; hit.y /= size; hit.z /= size;
    }
    return true;
  }

  // How far ahead of a place, along a unit vector, the surface of the given parts lies
  // that is seen from there; -Infinity when nothing of them is on that line.
  front(x, y, z, dx, dy, dz, mask, wide = 0.024) {
    const { spot, groups } = this;
    let most = -Infinity;
    for (let k = 0; k < groups.length; k++) {
      const g = groups[k];
      if (!(mask >> g.part & 1)) continue;
      const a = g.x - x, b = g.y - y, c = g.z - z, along = a * dx + b * dy + c * dz, room = g.r + wide;
      if (along + g.r < most || a * a + b * b + c * c - along * along > room * room) continue;
      for (let j = g.from * 3; j < g.to * 3; j += 3) {
        const u = spot[j] - x, v = spot[j + 1] - y, w = spot[j + 2] - z, t = u * dx + v * dy + w * dz;
        if (t > most && u * u + v * v + w * w - t * t < wide * wide) most = t;
      }
    }
    return most;
  }

  // How far a ball can go from a place, along a unit vector, until it meets one of
  // the given parts; Infinity when it gets as far as `far`.
  travel(x, y, z, dx, dy, dz, r, mask, far, hit) {
    let t = 0;
    for (let i = 0; i < 30 && t < far; i++) {
      const near = this.distance(x + dx * t, y + dy * t, z + dz * t, mask, 0.12, hit);
      const room = near ? hit.d - r : 0.1 - r;
      if (near && room < 0.0008) return t;
      // The surface is only known at some points: go up to it carefully.
      t += near ? Math.max(room * 0.85, 0.0008) : room;
    }
    return Infinity;
  }
}
