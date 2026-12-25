// Lets hair, skirts, coat tails and ribbons swing. Any chain of bones that no part
// of the body uses becomes a strand that hangs in the shape the artist gave it and has
// weight. Forearms, hands and fingers push strands aside, the body is solid for them,
// what belongs to one piece of cloth holds together, and what hangs over it stays there.
import { Quaternion, Vector3 } from 'three';
import { boneName as nameOf } from './humanoid.js';
import { maskOf } from './body.js';
import { Strands } from './strands.js';

const LONGEST = 1 / 110; // seconds between two looks at what strands run into
const LOOSE = /hair|skirt|tail|ribbon|coat|cloth|cape|cloak|scarf|sleeve|tassel|strap|dress|bang|fringe|braid|pony|lace|belt|hood|髪|スカート|ネクタイ|マント|尻尾|しっぽ|リボン|袖|裾|ひも/i;
const DANGLES = /ear_?ring|(^|_)rings?(_|$)|pendant|tassel|charm|耳飾|イヤリング/i; // small things that hang on a single bone
const RIGID = /clavicle|twist|roll|捩|helper|weapon|prop|eye|brow|lid|lip|mouth|jaw|teeth|tongue|cheek|nose|face|finger|thumb|toe|breast|bust|chest|butt|glute|muscle|^ik|_ik|root$|end$|nub$/i;
const SOLID = maskOf('head', 'neck', 'trunk', 'upperArm', 'upperLeg', 'lowerLeg');
const NEAR = maskOf('head', 'neck', 'trunk', 'upperArm'); // all that short hair can reach
const TOUCHES = 0.006; // metres between the middle of a strand and what it lies on
const GIVES = 0.018; // seconds in which a strand gets out of what it is found in

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Where two straight pieces, a-b and c-d, come closest: `s` along the first and `t`
// along the second (0-1), and how far apart they are there. Fills `out`.
function closest(a, b, c, d, out) {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, vx = d.x - c.x, vy = d.y - c.y, vz = d.z - c.z;
  const wx = a.x - c.x, wy = a.y - c.y, wz = a.z - c.z;
  const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz;
  const uw = ux * wx + uy * wy + uz * wz, vw = vx * wx + vy * wy + vz * wz;
  let s = 0, t = 0;
  if (vv < 1e-12) s = clamp(-uw / Math.max(uu, 1e-12), 0, 1);
  else {
    const flat = uu * vv - uv * uv;
    if (flat > 1e-12) s = clamp((uv * vw - vv * uw) / flat, 0, 1);
    t = (uv * s + vw) / vv;
    if (t < 0 || t > 1) { t = clamp(t, 0, 1); s = clamp((uv * t - uw) / Math.max(uu, 1e-12), 0, 1); }
  }
  out.x = wx + s * ux - t * vx; out.y = wy + s * uy - t * vy; out.z = wz + s * uz - t * vz;
  out.s = s; out.t = t;
  return out.d = Math.sqrt(out.x * out.x + out.y * out.y + out.z * out.z);
}

const at = (b, out = new Vector3()) => b.getWorldPosition(out);
const turnOf = (b, out = new Quaternion()) => b.getWorldQuaternion(out);

export class Springs {
  // The character must stand in its rest pose.
  constructor(rig) {
    this.rig = rig;
    this.joints = []; // parents first
    this.hit = {};
    rig.root.updateMatrixWorld(true);
    this.#find();
    this.#build();
    this.#link();
    this.#cover();
    this.#arms();
  }

  get count() { return this.joints.length; }

  #find() {
    const { rig } = this;
    const body = new Set(rig.parts.map((p) => p.bone));
    const known = new Set(rig.bones);
    const next = (b) => b.children.filter((c) => known.has(c) && !body.has(c));
    const holder = new Map(rig.parts.map((p) => [p.bone, p.name]));
    const height = rig.size.height;
    // Longest way down a chain: how many bones, and how far.
    const reach = (b) => next(b).reduce((best, c) => {
      const r = reach(c), d = at(b).distanceTo(at(c));
      return r.length + d > best.length ? { bones: r.bones + 1, length: r.length + d } : best;
    }, { bones: 1, length: 0 });
    const push = (bone, owner, chain, depth, strand, tail) => this.joints.push({ bone, owner, chain, depth, strand, tail, axis: tail.clone().normalize(), rest: bone.quaternion.clone() });

    const start = (root, owner) => {
      const { bones, length } = reach(root);
      const name = nameOf(root);
      if (DANGLES.test(name) && !/hand|foot|index|middle|ring|little|thumb/.test(owner)) { this.#dangle(root, owner, next, push); return; }
      const named = LOOSE.test(name);
      if (RIGID.test(name) && (!named || /clavicle/i.test(name))) return;
      // A second bone in the same joint only helps the skin along.
      if (!named && at(root).distanceTo(at(root.parent)) < height * 0.004) return;
      if (!named) {
        if (/hand|foot|index|middle|ring|little|thumb|eye|jaw/.test(owner)) return;
        const enough = owner === 'head' ? bones >= 3 && length > height * 0.05 : bones >= 2 && length > height * 0.06;
        if (!enough) return;
      } else if (bones < 2) return;
      const walk = (b, depth, chain) => {
        const kids = next(b);
        // A bone that several strands hang from is their anchor, not a strand.
        if (!depth && kids.length > 2) { kids.forEach((c) => next(c).length && walk(c, 0, c)); return; }
        const tail = kids.length ? kids.map((c) => c.position.clone()).reduce((a, c) => a.add(c), new Vector3()).divideScalar(kids.length) : null;
        const local = tail && tail.lengthSq() > 1e-12 ? tail : this.#guessTail(b);
        if (local) push(b, owner, chain, depth, length, local);
        kids.forEach((c) => walk(c, depth + 1, kids.length > 1 ? c : chain));
      };
      walk(root, 0, root);
    };
    for (const { bone, name } of rig.parts) {
      const search = (b) => {
        for (const c of next(b)) {
          const before = this.joints.length;
          start(c, holder.get(bone) ?? name);
          // A holder bone such as "HairRoot" may carry the loose chains.
          if (this.joints.length === before) search(c);
        }
      };
      search(bone);
    }
  }

  // The last bone of a chain has no child to aim at: it goes on like the one before.
  #guessTail(b) {
    return b.position.lengthSq() > 1e-12 ? b.position.clone().applyQuaternion(b.quaternion.clone().invert()).multiplyScalar(0.8) : null;
  }

  // An earring or a tassel: a bone or two, and the skin tells which way they hang.
  #dangle(root, owner, next, push) {
    const chain = [];
    for (let b = root; b; b = next(b)[0]) chain.push(b);
    const last = chain.at(-1), head = at(last), middle = new Vector3(), p = new Vector3();
    let sum = 0, far = 0;
    const spots = [];
    for (const mesh of this.rig.meshes) {
      const slot = mesh.skeleton.bones.indexOf(last);
      if (slot < 0) continue;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      for (let i = 0; i < position.count; i++) for (let k = 0; k < 4; k++) {
        const w = skinIndex.getComponent(i, k) === slot ? skinWeight.getComponent(i, k) : 0;
        if (w < 0.3) continue;
        const spot = mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld).sub(head).clone();
        spots.push(spot); middle.addScaledVector(spot, w); sum += w;
      }
    }
    if (!sum || middle.length() < 1e-5 * sum) return;
    middle.normalize();
    if (middle.y > -0.4) return; // it does not hang
    for (const s of spots) far = Math.max(far, s.dot(middle));
    const { height } = this.rig.size;
    if (far < height * 0.006) return;
    const strand = at(root).distanceTo(head) + far;
    chain.forEach((b, i) => push(b, owner, root, i, strand, i < chain.length - 1 ? chain[i + 1].position.clone() : b.worldToLocal(middle.multiplyScalar(far).add(head))));
    this.joints.slice(-chain.length).forEach((j) => { j.dangles = true; });
  }

  // Works out what hangs where, how heavy it is and how stiff.
  #build() {
    const { root, size } = this.rig;
    const scale = root.scale.x, tall = this.tall = size.height / 1.7;
    for (const j of this.joints) {
      j.head = at(j.bone); j.end = j.bone.localToWorld(j.tail.clone());
      j.length = j.end.distanceTo(j.head) / scale;
      j.way = j.end.clone().sub(j.head).normalize();
    }
    // Where a bone is mirrored its turns would come out the wrong way round.
    this.joints = this.joints.filter((j) => j.length > 1e-4 && j.axis.clone().applyQuaternion(turnOf(j.bone)).dot(j.way) > 0.999);
    const index = new Map(this.joints.map((j, i) => [j.bone, i]));
    this.holds = [];
    const holdFor = (bone) => { let k = this.holds.findIndex((h) => h.bone === bone); if (k < 0) k = this.holds.push({ bone, rest: turnOf(bone).invert() }) - 1; return k; };
    const { map } = this.rig;
    this.trunk = holdFor(map.spine.at(-1) ?? map.hips);
    this.skull = holdFor(map.head);
    for (const j of this.joints) {
      let above = j.bone.parent;
      while (above && !index.has(above) && above !== root && !this.rig.parts.some((p) => p.bone === above)) above = above.parent;
      j.up = index.get(above) ?? -1;
      j.hold = j.up < 0 ? holdFor(above) : this.joints[j.up].hold;
      j.under = 0; // how much hangs on it, itself included
    }
    for (const j of [...this.joints].reverse()) { j.weight = j.length; j.under += j.weight; if (j.up >= 0) this.joints[j.up].under += j.under; }
    const list = this.joints.map((j) => {
      const up = this.joints[j.up], held = this.holds[j.hold].bone, turn = turnOf(up ? up.bone : held).invert(), own = turnOf(j.bone);
      // What holds the artist's shape up against its own weight.
      const support = j.way.clone().multiplyScalar(j.under);
      for (const c of this.joints) if (c.up >= 0 && this.joints[c.up] === j) support.addScaledVector(c.way, -c.under);
      const between = j.bone.parent === (up ? up.bone : held) ? new Quaternion() : turn.clone().multiply(turnOf(j.bone.parent));
      Object.assign(j, this.#character(j, tall));
      j.between = between;
      return {
        up: j.up, hold: j.hold, length: j.length, weight: j.weight, support: support.divideScalar(j.weight),
        off: j.head.clone().sub(up ? up.end : at(held)).divideScalar(scale).applyQuaternion(turn).toArray(),
        turn: turn.clone().multiply(own).toArray(), axis: j.axis.toArray(),
        home: j.end.clone().sub(at(held)).divideScalar(scale).applyQuaternion(turnOf(held).invert()).toArray(),
        shape: j.shape, bend: j.bend, damp: j.damp, drag: j.drag, carry: j.carry, limit: j.limit, phase: 0.6 * j.depth + 7 * (j.head.x + j.head.z),
      };
    }).map((s) => ({ ...s, support: s.support.toArray() }));
    this.strands = new Strands(list, this.holds.length);
  }

  // How a strand swings. A strand of the length L that just hangs swings with about
  // 1.2 √(g / L); stiffness comes on top of that. All rates are for a height of 1.7 m.
  #character(j, tall) {
    const long = Math.max((j.strand * 1.15 + 0.01 * tall) / tall, 0.03), weight = 9.8 / long;
    const head = /^head|^neck/.test(j.owner), limp = clamp((long - 0.08) / 0.6, 0, 1);
    if (j.dangles) return { shape: 0.1 * weight, bend: 0.25 * weight, damp: 1.6, drag: 0.3, carry: 0.1, limit: 0.8 };
    // Hair lies on the head by its roots; ribbons only hang there; cloth is stiffer.
    const shape = weight * (head ? 2.2 * (1 - limp) ** 3 + 0.12 : 0.55), bend = weight * (head ? 2 - 1.3 * limp : 2.2);
    const swing = Math.sqrt(1.44 * weight + shape + 0.3 * bend);
    return {
      shape: shape / (1 + 0.5 * j.depth), bend,
      damp: 2 * (head ? 0.2 : 0.24) * swing, drag: head ? 0.5 + 0.5 * limp : 1,
      carry: head ? 0.25 - 0.1 * limp : 0.2, limit: head ? 0.25 + 0.55 * limp : 0.65,
    };
  }

  // Strands that hang next to each other are one piece of cloth: they neither drift
  // apart nor change places.
  #link() {
    const { height } = this.rig.size;
    const scale = this.rig.root.scale.x;
    const cloth = this.joints.filter((j) => !/^head|^neck/.test(j.owner) && !j.dangles);
    const above = (a, b) => { for (let o = b.bone.parent; o; o = o.parent) if (o === a.bone) return true; return false; };
    const pairs = new Map();
    for (const j of cloth) {
      const near = cloth.filter((o) => o.chain !== j.chain && Math.abs(o.end.y - j.end.y) < height * 0.05 && !above(o, j) && !above(j, o))
        .map((o) => ({ o, way: o.end.clone().sub(j.end), d: o.end.distanceTo(j.end) }))
        .filter(({ d }) => d > 1e-4 && d < height * 0.13).sort((a, b) => a.d - b.d);
      const taken = [];
      for (const { o, way, d } of near) {
        // One neighbour to each side.
        if (taken.length > 1 || taken.some((l) => l.way.dot(way) > 0.3 * l.d * d || l.o.chain === o.chain)) continue;
        taken.push({ o, way, d });
        const a = this.joints.indexOf(j), b = this.joints.indexOf(o);
        pairs.set(Math.min(a, b) * 4096 + Math.max(a, b), [Math.min(a, b), Math.max(a, b), 0.75 * d / scale, 1.12 * d / scale]);
      }
    }
    this.strands.links = [...pairs.values()];
  }

  // Ribbons and long hair hang over a coat, not under it.
  #cover() {
    const { height } = this.rig.size, spine = at(this.holds[this.trunk].bone);
    const cloth = this.joints.filter((j) => !/^head|^neck/.test(j.owner) && !j.dangles);
    const outward = (p) => new Vector3(p.x - spine.x, 0, p.z - spine.z).normalize();
    this.joints.forEach((j, i) => {
      if (!/^head|^neck/.test(j.owner) || j.strand < 0.15 * height) return;
      const near = cloth.filter((c) => j.end.distanceTo(c.end) < 0.12 * height);
      if (near.some((c) => j.end.clone().sub(c.end).dot(outward(c.end)) > 0)) j.over = true;
    });
    this.cloth = this.joints.some((j) => j.over) ? cloth.map((c) => this.joints.indexOf(c)) : [];
  }

  // What pushes strands aside: forearms, hands and fingers.
  #arms() {
    const { map, rest, size, root } = this.rig;
    const k = size.height / 1.7;
    this.limbs = [];
    if (!this.joints.length) return;
    // From bone `a` to bone `b`, or to a place that moves along with it; thickness at both ends.
    const add = (a, b, thick, thin, end = null) => this.limbs.push({ a, b, end: end && b.worldToLocal(end), thick: thick * k, thin: thin * k, from: new Vector3(), to: new Vector3(), from0: new Vector3(), to0: new Vector3(), from1: new Vector3(), to1: new Vector3() });
    for (const side of ['left', 'right']) {
      const { lowerArm, hand, fingers } = map[side];
      add(lowerArm, hand, 0.036, 0.022);
      if (!fingers.middle) add(hand, hand, 0.022, 0.012, at(hand).addScaledVector(rest[side].forward, 0.15 * k));
      for (const [finger, chain] of Object.entries(fingers)) {
        const last = chain.at(-1);
        // A palm is flat: one thin piece for every finger.
        add(hand, chain[0], 0.016, 0.012);
        add(chain[0], last, 0.01, 0.007, at(last).addScaledVector(rest[side].fingers[finger].directions.at(-1), 0.02 * k));
      }
    }
    // A coat may touch the arm that hangs beside it: it is not pushed any further.
    // The same goes for the body.
    for (const j of this.joints) { j.least = this.limbs.map(() => Infinity); j.room = TOUCHES * k; j.mask = /^head/.test(j.owner) && j.strand < 0.2 * size.height ? NEAR : SOLID; }
    this.touch = { x: 0, y: 0, z: 0, s: 0, t: 0, d: 0 };
    root.updateMatrixWorld(true);
  }

  // To be called with the arms hanging down and the strands in their rest shape.
  // `body`: what is solid.
  allow(body = null) {
    if (!this.joints.length) return;
    this.body = body;
    const { root } = this.rig, scale = root.scale.x;
    const head = new Vector3(), tail = new Vector3();
    for (const c of this.limbs) this.#placeLimb(c);
    for (const j of this.joints) {
      at(j.bone, head); j.bone.localToWorld(tail.copy(j.tail));
      this.limbs.forEach((c, n) => { j.least[n] = closest(head, tail, c.from1, c.to1, this.touch) / scale; });
      if (!body) continue;
      root.worldToLocal(tail);
      if (body.distance(tail.x, tail.y, tail.z, j.mask, 0.06, this.hit)) j.room = Math.min(j.room, this.hit.d - 0.002);
    }
  }

  #placeLimb(c) {
    c.a.getWorldPosition(c.from1);
    if (c.end) c.b.localToWorld(c.to1.copy(c.end)); else c.b.getWorldPosition(c.to1);
  }

  // Where the body is now.
  #hang() {
    const { strands } = this, { root } = this.rig;
    const p = new Vector3(), q = new Quaternion(), turned = new Quaternion(), lie = new Quaternion(), upright = root.quaternion.clone().invert();
    this.holds.forEach(({ bone, rest }, k) => {
      at(bone, p); turnOf(bone, q);
      // The ground stays level when the head nods, but turns round with it.
      turned.copy(upright).multiply(q).multiply(rest);
      const long = Math.hypot(turned.y, turned.w);
      if (long < 1e-3) lie.identity(); else lie.set(0, turned.y / long, 0, turned.w / long);
      lie.premultiply(root.quaternion);
      strands.place(k, p.x, p.y, p.z, q.x, q.y, q.z, q.w, [lie.x, lie.y, lie.z, lie.w]);
    });
  }

  // Puts everything back into its place, for example after a jump cut.
  reset() {
    if (!this.joints.length) return;
    for (const j of this.joints) j.bone.quaternion.copy(j.rest);
    this.rig.root.updateMatrixWorld(true);
    this.#hang();
    this.strands.rest(this.rig.root.scale.x);
    for (const c of this.limbs) { this.#placeLimb(c); c.from0.copy(c.from1); c.to0.copy(c.to1); }
    this.ready = true;
  }

  // Call after the body has taken its pose. `floor`: how high the floor is.
  update(dt, floor = -Infinity) {
    if (!this.joints.length) return;
    const { root, size } = this.rig;
    root.updateMatrixWorld(true);
    const here = at(root);
    if (!this.ready || dt > 0.4 || (this.place && here.distanceTo(this.place) > 0.6)) this.reset();
    this.place = here;
    if (!(dt > 1e-4)) return;
    this.#hang();
    for (const c of this.limbs) { c.from0.copy(c.from1); c.to0.copy(c.to1); this.#placeLimb(c); }
    const scale = root.scale.x;
    this.strands.run(dt, LONGEST, scale, 9.8 * scale * size.height / 1.7, 0.35 * scale * size.height / 1.7, (share, step) => this.#meet(share, step, dt, scale, floor));
    this.strands.settle();
    this.#turn();
  }

  // Keeps strands out of hands, arms and body, and the ribbons over the coat.
  #meet(share, step, dt, scale, floor) {
    const { joints, limbs, strands, touch, body, hit } = this;
    const { x, v, head, up, length, way, last } = strands;
    const shift = this.shift ??= new Float64Array(joints.length * 3);
    shift.fill(0);
    for (const c of limbs) { c.from.lerpVectors(c.from0, c.from1, share); c.to.lerpVectors(c.to0, c.to1, share); }
    const { root } = this.rig, inverse = root.matrixWorld.clone().invert();
    const start = new Vector3(), end = new Vector3(), before = new Vector3(), out = new Vector3(), drift = new Vector3(), spot = new Vector3(), speed = new Vector3();
    // Its end may only go round the start of a stick.
    const hold = (i, long) => {
      const k = i * 3;
      end.sub(start).normalize();
      const along = end.x * way[k] + end.y * way[k + 1] + end.z * way[k + 2];
      if (along < last[i]) {
        spot.set(way[k], way[k + 1], way[k + 2]);
        end.addScaledVector(spot, -along).normalize().multiplyScalar(Math.sqrt(1 - last[i] ** 2)).addScaledVector(spot, last[i]);
      }
      end.multiplyScalar(long).add(start);
    };
    // It gives way by a part of `deep`, takes on the speed of what it runs into and slides
    // along it. All of this sets in softly. `rough`: 1/s.
    const part = 1 - Math.exp(-step / GIVES), quick = 1 - Math.exp(-step / 0.006);
    const meet = (deep, soft, rough, firm) => {
      end.addScaledVector(out, deep * part * firm);
      firm *= smoothstep(0, soft, deep);
      const into = (speed.x - drift.x) * out.x + (speed.y - drift.y) * out.y + (speed.z - drift.z) * out.z;
      if (into < 0) speed.addScaledVector(out, -into * firm * quick);
      speed.lerp(drift, 1 - Math.exp(-rough * firm * step));
    };
    // Where the body is during this step, compared with where it will be after the last.
    const late = 1 - share;
    for (let i = 0; i < joints.length; i++) {
      const j = joints[i], k = i * 3, u = up[i] * 3, long = length[i] * scale;
      if (u >= 0) for (let r = 0; r < 3; r++) { x[k + r] += shift[u + r]; head[k + r] += shift[u + r]; }
      start.set(head[k], head[k + 1], head[k + 2]); end.set(x[k], x[k + 1], x[k + 2]); speed.set(v[k], v[k + 1], v[k + 2]);
      before.copy(end);
      let known = 0; // whether it has been looked at how far the body is: 1 it is near, 2 it is not
      const look = () => {
        spot.copy(end);
        if (late > 1e-6) spot.addScaledVector(strands.along(j.hold, i, drift), late * dt);
        spot.applyMatrix4(inverse);
        known = body?.distance(spot.x, spot.y, spot.z, j.mask, 0.05, hit) ? 1 : 2;
      };
      for (let n = 0; n < limbs.length; n++) {
        const c = limbs[n], { from, to } = c;
        // Too far away to matter?
        const half = Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y), Math.abs(from.z - to.z)) + long + Math.min(c.thick, j.least[n]) * scale;
        if (Math.abs(from.x - start.x) > half || Math.abs(from.y - start.y) > half || Math.abs(from.z - start.z) > half) continue;
        const d = closest(start, end, from, to, touch);
        const room = Math.min(c.thick + (c.thin - c.thick) * touch.t + 0.003, j.least[n]) * scale;
        if (d >= room || d < 1e-6) continue;
        out.set(touch.x / d, touch.y / d, touch.z / d);
        // What is found in the middle of a finger may slip out on either side.
        let firm = smoothstep(0.1, 0.6, d / room);
        // Hair between a hand and the head is pressed down, not pushed out.
        if (!known) look();
        if (known === 1) firm *= Math.max(smoothstep(-0.6, 0.1, spot.set(hit.x, hit.y, hit.z).applyQuaternion(root.quaternion).dot(out)), smoothstep(0.01, 0.035, hit.d - j.room));
        if (firm < 0.01) continue;
        const { t } = touch;
        drift.lerpVectors(c.from1, c.to1, t).sub(spot.lerpVectors(c.from0, c.to0, t)).divideScalar(dt);
        // The end of the bone has further to go than the place that is hit.
        meet((room - d) / Math.max(touch.s, 0.4), 0.3 * room, 9, firm); // what touches it takes it along
        hold(i, long);
        known = 0;
      }
      const low = j.over ? this.#above(end, scale, out) : 0;
      if (low > 0) { strands.along(this.trunk, i, drift); meet(low, 0.006 * scale, 4, 1); hold(i, long); }
      if (body) {
        look();
        if (known === 1 && hit.d < j.room) {
          out.set(hit.x, hit.y, hit.z).applyQuaternion(root.quaternion);
          strands.along(hit.part === 0 ? this.skull : this.trunk, i, drift);
          meet((j.room - hit.d) * scale, 0.004 * scale, 6, 1);
          hold(i, long);
        }
      }
      const sunk = floor + 0.012 * scale - end.y;
      if (sunk > 0) { out.set(0, 1, 0); drift.set(0, 0, 0); meet(sunk, 0.004 * scale, 12, 1); hold(i, long); }
      if (end.distanceToSquared(before) > 0) for (let r = 0; r < 3; r++) shift[k + r] = end.getComponent(r) - before.getComponent(r) + (u >= 0 ? shift[u + r] : 0);
      else if (u >= 0) for (let r = 0; r < 3; r++) shift[k + r] = shift[u + r];
      x[k] = end.x; x[k + 1] = end.y; x[k + 2] = end.z;
      v[k] = speed.x; v[k + 1] = speed.y; v[k + 2] = speed.z;
    }
  }

  // How far the end of a stick lies in or under the cloth it hangs over. `out`: gets the
  // way out.
  #above(end, scale, out) {
    const { strands, trunk } = this, { x, head, p, lie } = strands;
    const wide = 0.14 * this.tall * scale, gap = 0.012 * this.tall * scale;
    const t = trunk * 3, q = trunk * 4;
    // Upright, where the character is.
    const ux = 2 * (lie[q] * lie[q + 1] - lie[q + 2] * lie[q + 3]), uy = 1 - 2 * (lie[q] ** 2 + lie[q + 2] ** 2), uz = 2 * (lie[q + 1] * lie[q + 2] + lie[q] * lie[q + 3]);
    let sum = 0, high = 0, nx = 0, ny = 0, nz = 0;
    for (const c of this.cloth) {
      const k = c * 3, ax = head[k], ay = head[k + 1], az = head[k + 2], dx = x[k] - ax, dy = x[k + 1] - ay, dz = x[k + 2] - az;
      const s = clamp(((end.x - ax) * dx + (end.y - ay) * dy + (end.z - az) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
      const px = ax + dx * s, py = ay + dy * s, pz = az + dz * s, rx = end.x - px, ry = end.y - py, rz = end.z - pz;
      const far = rx * rx + ry * ry + rz * rz;
      if (far > wide * wide) continue;
      // Out of the cloth is away from the middle of the body.
      let ox = px - p[t], oy = py - p[t + 1], oz = pz - p[t + 2];
      const up = ox * ux + oy * uy + oz * uz;
      ox -= up * ux; oy -= up * uy; oz -= up * uz;
      const w = (1 - far / wide / wide) ** 2 / (far + 0.0004 * scale * scale), o = w / Math.max(Math.hypot(ox, oy, oz), 1e-6);
      sum += w; high += o * (rx * ox + ry * oy + rz * oz);
      nx += o * ox; ny += o * oy; nz += o * oz;
    }
    // Far inside it has come round some other way.
    if (!sum || high / sum > gap || high / sum < -5 * gap) return 0;
    out.set(nx, ny, nz).normalize();
    return gap - high / sum;
  }

  // Hands the turns on to the bones.
  #turn() {
    const { q } = this.strands, up = new Quaternion(), own = new Quaternion();
    this.joints.forEach((j, i) => {
      const { bone } = j;
      if (j.up < 0) turnOf(bone.parent, up); else up.fromArray(q, j.up * 4).multiply(j.between);
      bone.quaternion.copy(up.invert()).multiply(own.fromArray(q, i * 4)).normalize();
      bone.updateMatrix();
      bone.matrixWorld.multiplyMatrices(bone.parent.matrixWorld, bone.matrix);
    });
  }
}
