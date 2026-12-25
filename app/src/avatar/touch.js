// Makes the body of a character solid for its own arms, and lets its hands touch
// what the person touches with theirs.
//
// A character has other proportions than the person: copied joint by joint, a
// finger on the lips ends up on the nose, and a hand on the chest inside it. So
// after the bones have taken up the pose, each hand is moved: to the same place of
// the character's own face, trunk or other arm, as far as its surface lets it.
//
// All positions are in the character's own space, in which it is 1.7 m tall.
import { Matrix4, Quaternion, Vector3 } from 'three';
import { maskOf } from './body.js';
import { Follower } from './motion.js';

const ELBOW = 0.03; // how thick an elbow is
const LEG = 0.09; // how far from the middle of a thigh a hand is that rests on it
const TIPS = ['thumb', 'index', 'middle', 'ring', 'little'];
const FACE = { chin: -0.119, top: 0.125, half: 0.064 }; // an average face, metres from between the eyes
const ALL = ~maskOf('foot');
const HIDING = maskOf('head', 'neck', 'trunk'); // what a hand can be behind
const STEP = 0.04, REACH = 7; // how a hand is tried out nearer and further away: metres, number of steps
const SIDEWAYS = 0.016, DEPTH = 0.08, TILT = 0.14; // how far a hand may stray from the copied pose: metres, metres, radians
const CALM = 0.075, QUICK = 0.03; // how a hand that lies still and one that moves reach out for something, seconds
const SOFT = 0.016; // seconds in which arms and fingers give way
const EASY = 0.07; // the same while nobody is copied, when there is nothing to keep up with
const ROUND = 2.2; // metres a second at which a hand goes round the body to its other side, plus what it is moving anyway

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const turned = (w) => { const a = w.length(); return a < 1e-7 ? new Quaternion() : new Quaternion().setFromAxisAngle(w.clone().divideScalar(a), a); };

// From a line between two places to a point; `deep`: how much counts what lies along `sight`.
function aside(p, a, b, sight, deep) {
  const line = b.clone().sub(a), off = p.clone().sub(a);
  const flat = line.clone().addScaledVector(sight, (deep - 1) * line.dot(sight)), way = off.clone().addScaledVector(sight, (deep - 1) * off.dot(sight));
  const t = clamp(way.dot(flat) / Math.max(flat.lengthSq(), 1e-6), 0, 1);
  return { t, off: way.addScaledVector(flat, -t) };
}

export class Touch {
  // The character has to stand in its rest pose.
  constructor(rig, body) {
    this.rig = rig;
    this.body = body;
    this.hit = {};
    this.inverse = new Matrix4();
    rig.root.updateMatrixWorld(true);
    this.inverse.copy(rig.root.matrixWorld).invert();
    this.#measureHead();
    const ends = this.#fingerEnds();
    this.arms = ['left', 'right'].map((side) => this.#arm(side, ends));
  }

  #at(bone, out = new Vector3()) { return out.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(this.inverse); }

  // Where chin, crown and cheeks are, seen from between the eyes.
  #measureHead() {
    const { rig, body, hit } = this;
    const { map } = rig;
    const eyes = map.left.eye && map.right.eye ? this.#at(map.left.eye).add(this.#at(map.right.eye)).multiplyScalar(0.5)
      : this.#at(map.head).add(new Vector3(0, 0.08, 0.02));
    const head = maskOf('head');
    const front = (y) => { const t = body.travel(eyes.x, y, eyes.z + 0.25, 0, 0, -1, 0, head, 0.4, hit); return t < 0.4 ? eyes.z + 0.25 - t : -Infinity; };
    const face = front(eyes.y);
    // Down the front to where it falls back under the chin.
    let chin = -0.06, most = face;
    for (let h = -0.03; h > -0.18; h -= 0.004) {
      const z = front(eyes.y + h);
      if (z < most - 0.03) break;
      if (h > -0.09) most = Math.max(Math.min(z, face + 0.01), most);
      chin = h;
    }
    const down = body.travel(eyes.x, eyes.y + 0.4, eyes.z - 0.02, 0, -1, 0, 0, head, 0.4, hit);
    const wide = [0.35, 0.45, 0.55].map((k) => 0.3 - body.travel(eyes.x + 0.3, eyes.y + chin * k, eyes.z + 0.015, -1, 0, 0, 0, head, 0.3, hit)).sort((a, b) => a - b)[1];
    if (Number.isFinite(face)) eyes.z = face - 0.02;
    this.head = { chin, top: down < 0.4 ? 0.4 - down : 0.14, half: wide > 0.03 ? wide : 0.065, eyes: map.head.worldToLocal(rig.root.localToWorld(eyes.clone())), rest: this.#rotation(map.head).invert() };
  }

  #rotation(bone, out = new Quaternion()) {
    new Matrix4().multiplyMatrices(this.inverse, bone.matrixWorld).decompose(new Vector3(), out, new Vector3());
    return out;
  }

  // How far the skin reaches beyond the last joint of every finger, and how thick it is.
  #fingerEnds() {
    const { rig } = this;
    const { map } = rig;
    const ends = new Map();
    for (const side of ['left', 'right']) for (const finger of TIPS) {
      const chain = map[side].fingers[finger];
      if (chain) ends.set(chain.at(-1), { from: this.#at(chain.at(-1)), way: rig.rest[side].fingers[finger].directions.at(-1), far: 0, wide: [] });
    }
    const p = new Vector3();
    const moved = new Set(rig.parts.map((part) => part.bone));
    // The last joint of a finger that a bone moves along with, if it does with any.
    const endOf = (bone) => { let b = bone; while (b && !ends.has(b) && !moved.has(b)) b = b.parent; return ends.get(b); };
    for (const mesh of rig.meshes) {
      const mine = mesh.skeleton.bones.map(endOf);
      if (mine.every((e) => !e)) continue;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      for (let i = 0; i < position.count; i++) {
        let main = 0;
        for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, main)) main = k;
        const end = mine[skinIndex.getComponent(i, main)];
        if (!end) continue;
        mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld).applyMatrix4(this.inverse).sub(end.from);
        const along = p.dot(end.way);
        end.far = Math.max(end.far, along);
        if (along > 0) end.wide.push(Math.sqrt(Math.max(p.lengthSq() - along * along, 0)));
      }
    }
    for (const end of ends.values()) {
      end.wide.sort((a, b) => a - b);
      end.r = clamp(end.wide[Math.floor(end.wide.length * 0.6)] ?? 0.007, 0.004, 0.011);
      end.far = clamp(end.far || 0.022, end.r, 0.05);
    }
    return ends;
  }

  // The places of an arm that must stay outside of everything else.
  #arm(side, ends) {
    const { rig, body, hit } = this;
    const part = rig.map[side], rest = rig.rest[side];
    const { upperArm: upper, lowerArm: lower, hand } = part;
    const from = this.#at(lower), wrist = this.#at(hand);
    const own = maskOf(`${side}.lowerArm`, `${side}.hand`);
    const probe = (bone, p, extra) => {
      const r = extra.r ?? (body.distance(p.x, p.y, p.z, own, 0.1, hit) && hit.d < 0 ? clamp(-hit.d, 0.004, extra.most) : extra.most / 2);
      return { bone, local: bone.worldToLocal(rig.root.localToWorld(p.clone())), at: new Vector3(), rel: new Vector3(), ...extra, r, ease: 0, room: r };
    };
    const probes = [];
    const fingers = {};
    TIPS.forEach((finger, k) => {
      const chain = part.fingers[finger];
      if (!chain) return;
      const end = ends.get(chain.at(-1));
      const tip = probe(chain.at(-1), end.from.clone().addScaledVector(end.way, end.far - end.r), { r: end.r, kind: 'finger', spot: k });
      const joints = chain.slice(1).map((b) => probe(b, this.#at(b), { r: end.r * 1.1, kind: 'finger' }));
      probes.push(tip, ...joints);
      fingers[finger] = { chain, tip, joints, gives: new Follower(2) };
    });
    const knuckle = part.fingers.middle ? this.#at(part.fingers.middle[0]) : wrist.clone().addScaledVector(rest.forward, 0.08);
    const palm = knuckle.clone().sub(wrist);
    probes.push(probe(hand, wrist.clone().addScaledVector(palm, 0.72), { most: 0.02, kind: 'palm', spot: 5 }));
    for (const f of ['index', 'little']) if (part.fingers[f]) probes.push(probe(hand, this.#at(part.fingers[f][0]).lerp(wrist, 0.08), { most: 0.016, kind: 'palm' }));
    probes.push(probe(hand, wrist.clone().addScaledVector(palm, 0.2), { most: 0.022, kind: 'palm' }));
    for (const t of [0.35, 0.72]) probes.push(probe(lower, from.clone().lerp(wrist, t), { most: 0.045, kind: 'forearm', t }));
    return {
      side, upper, lower, hand, probes, fingers,
      curl: rest.curl.clone(), normal: rest.normal.clone(), restHand: this.#rotation(hand).invert(),
      mask: maskOf(`${side}.upperArm`, `${side}.lowerArm`, `${side}.hand`),
      shift: new Vector3(), tilt: new Vector3(), wanted: new Follower(6), given: new Follower(6), aside: new Follower(1), last: null, was: null, speed: 0, S: new Vector3(), E: new Vector3(), W: new Vector3(), q: new Quaternion(),
      home: null, ease: 0, hangs: 0,
    };
  }

  // To be called with the arms hanging down, for every way they do: a hand may well rest
  // in the folds of a coat or a skirt then, and is left there.
  allow() {
    const { rig, body, hit } = this;
    rig.root.updateMatrixWorld(true);
    this.inverse.copy(rig.root.matrixWorld).invert();
    body.update(ALL);
    const least = (p, r, mask) => (body.distance(p.x, p.y, p.z, mask, 0.06, hit) ? clamp(r - hit.d + 0.004, 0, 0.035) : 0);
    for (const arm of this.arms) {
      this.#readArm(arm);
      arm.home ??= arm.W.clone().sub(arm.S);
      const mask = ALL & ~arm.mask;
      for (const p of arm.probes) p.ease = Math.max(p.ease, least(p.at, p.r, mask));
      arm.ease = Math.max(arm.ease, least(arm.E, ELBOW, mask));
    }
  }

  reset() {
    for (const arm of this.arms) {
      arm.shift.set(0, 0, 0); arm.tilt.set(0, 0, 0); arm.last = arm.was = null;
      for (const f of [arm.wanted, arm.given, arm.aside, ...Object.values(arm.fingers).map((g) => g.gives)]) f.reset();
    }
    this.behind = null;
  }

  // Call when the bones have taken up `pose` and the character stands in its place.
  // `floor`: how high in the world the floor is, if there is one.
  update(pose, dt = 1 / 30, floor = -Infinity) {
    const { rig, body, arms } = this;
    rig.root.updateMatrixWorld(true);
    this.inverse.copy(rig.root.matrixWorld).invert();
    body.update(ALL);
    body.floor = (floor - rig.root.position.y) / rig.root.scale.y;
    this.#frames(pose);
    for (const arm of arms) { this.#readArm(arm); this.#pinch(arm, pose[arm.side]); }
    // The hand further back finds its place first, the other one may lie on it.
    const depth = (arm) => (pose[arm.side].reach?.z ?? 0) - (this.behind === arm ? 0.03 : 0);
    const order = depth(arms[0]) <= depth(arms[1]) ? arms : [arms[1], arms[0]];
    this.behind = order[0];
    const beside = this.beside = this.#beside(pose);
    this.#place(order[0], null, beside, pose, ALL & ~order[0].mask & ~order[1].mask, dt);
    this.#place(order[1], order[0], beside, pose, ALL & ~order[1].mask, dt);
    body.floor = -Infinity;
  }

  // What leads from the person to the same place of the character.
  #frames(pose) {
    const { rig, head } = this;
    const scale = rig.scaleFor(pose.sizes);
    const { size } = rig;
    const f = this.frame = { scale, middle: rig.shoulders().applyMatrix4(this.inverse), chest: pose.chest, unchest: pose.chest.clone().invert(), sizes: pose.sizes };
    // Towards the camera: the pose is upright, the camera may be tilted.
    f.ahead = new Vector3(0, 0, 1).applyQuaternion((pose.level ?? new Quaternion()).clone().invert());
    if (pose.sizes) f.trunk = { x: size.shoulders / Math.max(pose.sizes.shoulders, 0.1), up: 1 / scale, down: 1 / scale + (size.torso / Math.max(pose.sizes.torso, 0.1) - 1 / scale) * (pose.sizes.torsoWeight ?? 0) };
    // The legs of the person and those of the character, from hip to knee and from there to the ankle.
    f.legs = ['left', 'right'].flatMap((side) => {
      const { hip, knee, stretch } = pose[side], sure = (pose[side].legSeen ?? 0) * (pose.hipsSeen ?? 0), { upperLeg, lowerLeg, foot } = rig.map[side];
      if (sure < 0.05 || !hip || !foot) return [];
      const [H, K, A] = [upperLeg, lowerLeg, foot].map((bone) => this.#at(bone));
      return [[sure, hip, knee, H, K], [sure, knee, hip.clone().add(stretch), K, A]];
    });
    if (pose.eyes) {
      const turn = this.#rotation(rig.map.head).multiply(head.rest);
      f.face = { from: pose.eyes.spot, unit: pose.eyes.size, unturn: pose.head.clone().invert(), to: rig.map.head.localToWorld(head.eyes.clone()).applyMatrix4(this.inverse), turn };
    }
  }

  // The place of the character that corresponds to one of the person, which is given
  // in metres from the middle of the shoulders, and how close to the body it is (0-1).
  #same(p, other, limb) {
    const { frame, head } = this;
    const { scale, middle, trunk, face, sizes } = frame;
    const out = p.clone().divideScalar(scale).add(middle);
    let near = 0;
    if (trunk) {
      const q = p.clone().applyQuaternion(frame.unchest);
      const share = smoothstep(0.34, 0.22, q.z) * smoothstep(-0.12, 0, q.z) * smoothstep(0.32, 0.22, Math.abs(q.x)) * smoothstep(0.16, 0.06, q.y);
      if (share > 0) {
        q.set(q.x * trunk.x, q.y * (q.y > 0 ? trunk.up : trunk.down), q.z / scale).applyQuaternion(frame.chest).add(middle);
        out.lerp(q, share);
        near = share * 0.6;
      }
    }
    if (face) {
      const q = p.clone().sub(face.from).applyQuaternion(face.unturn).divideScalar(face.unit);
      const share = smoothstep(0.24, 0.15, Math.hypot(q.x, q.y + 0.01, q.z + 0.07));
      if (share > 0) {
        const { chin, top, half } = head;
        const y = q.y > 0 ? q.y * top / FACE.top : q.y > FACE.chin ? q.y * chin / FACE.chin : chin + (q.y - FACE.chin) / scale;
        q.set(q.x * half / FACE.half, y, q.z / scale).applyQuaternion(face.turn).add(face.to);
        out.lerp(q, share);
        near = Math.max(near, share);
      }
    }
    // On a thigh or a knee what counts is where on that leg.
    if (frame.lap > 0.02) {
      let least = Infinity, best = null, much = 0;
      for (const [sure, a, b, A, B] of frame.legs) {
        const { t, off } = aside(p, a, b, frame.sight, 0.4), d = off.length();
        if (d >= least) continue;
        least = d; much = sure;
        best = p.clone().sub(a.clone().lerp(b, t)).divideScalar(scale);
        // It rests there, though it may look as if it were a little above.
        best.multiplyScalar(1 + (Math.min(LEG / best.length(), 1) - 1) * frame.lap).add(A.clone().lerp(B, t));
      }
      const share = best ? smoothstep(0.32, 0.22, least) * much * frame.lap : 0;
      if (share > 0) { out.lerp(best, share); near = Math.max(near, share); }
    }
    // Near the other arm what counts is where on that arm.
    if (other && limb?.spots && sizes) {
      const wrist = limb.reach, palm = wrist.clone().add(limb.spots[5]), elbow = wrist.clone().addScaledVector(limb.lowerArm, -sizes.lowerArm);
      const c = other;
      const own = [[elbow, wrist, c.E, c.W], [wrist, palm, c.W, c.at]];
      let least = Infinity, best = null;
      for (const [a, b, A, B] of own) {
        const { t, off } = aside(p, a, b, frame.sight, 0.4), d = off.length();
        if (d < least) { least = d; best = p.clone().sub(a.clone().lerp(b, t)).divideScalar(scale).add(A.clone().lerp(B, t)); }
      }
      const share = smoothstep(0.11, 0.05, least) * Math.min(limb.armSeen ?? 0, 1);
      if (share > 0) { out.lerp(best, share); near = Math.max(near, share); }
    }
    return { out, share: near };
  }

  #readArm(arm) {
    this.#at(arm.upper, arm.S); this.#at(arm.lower, arm.E); this.#at(arm.hand, arm.W);
    this.#rotation(arm.hand, arm.q);
    arm.hangs = 0;
    if (arm.home) {
      const off = arm.W.clone().sub(arm.S);
      if (this.frame) off.applyQuaternion(this.frame.unchest);
      arm.hangs = smoothstep(0.24, 0.1, off.distanceTo(arm.home));
    }
    for (const p of arm.probes) {
      p.at.copy(p.local).applyMatrix4(p.bone.matrixWorld).applyMatrix4(this.inverse);
      p.rel.subVectors(p.at, arm.W);
      p.room = p.r - p.ease * arm.hangs;
    }
    arm.at = arm.probes.find((p) => p.spot === 5).at;
  }

  // Lets the thumb meet the fingertips that it meets on the person's hand. With every
  // joint only a little off, and a hand of other proportions, they would pass by.
  #pinch(arm, { fingers, handSure = 0 }) {
    const { thumb } = arm.fingers;
    if (!thumb || !fingers?.pinch) return;
    const others = TIPS.slice(1).flatMap((name, k) => (arm.fingers[name] && fingers.pinch[k] * handSure > 0.02
      ? [{ ...arm.fingers[name], k, share: fingers.pinch[k] * handSure, bends: fingers[name].bends, base: 0, rest: 0, first: null }] : []));
    if (!others.length) return;
    const hand = this.#rotation(arm.hand).multiply(arm.restHand);
    const curl = arm.curl.clone().applyQuaternion(hand).normalize(), normal = arm.normal.clone().applyQuaternion(hand).normalize();
    // Several of them lie next to each other on the thumb.
    const sum = others.reduce((s, o) => s + o.share, 0), middle = others.reduce((s, o) => s + o.k * o.share, 0) / sum;
    const across = this.#at(others[0].chain[0]).sub(this.#at((arm.fingers.little ?? thumb).chain[0])).normalize();
    const turned3 = new Vector3();
    for (let round = 0; round < 6; round++) {
      const end = this.#spot(thumb.tip), pull = new Vector3();
      for (const o of others) {
        const tip = this.#spot(o.tip), last = this.#at(o.chain.at(-1));
        const pad = curl.clone().cross(tip.clone().sub(last)).normalize(); // the way the inner side of the finger faces
        o.gap = tip.addScaledVector(pad, (o.tip.r + thumb.tip.r) * 0.95).addScaledVector(across, (o.k - middle) * 0.013).sub(end);
        o.first ??= o.gap.clone();
        o.gap.addScaledVector(o.first, o.share - 1);
        pull.addScaledVector(o.gap, o.share / sum);
      }
      if (round && others.every((o) => o.gap.length() < 5e-4)) break;
      // The thumb turns every way at its root, the others bend, and spread a little.
      const [x, y, z, bend] = this.#lead(thumb.chain, end, pull.multiplyScalar(0.6), [[X, [1]], [Y, [1]], [Z, [1]], [curl, [0, 1, 0.7]]], [2e-4, 2e-4, 2e-4, 1e-3]);
      turned3.add(new Vector3(x, y, z));
      if (turned3.length() < 1) this.#wind(thumb.chain, turned(new Vector3(x, y, z)), curl, clamp(bend, -0.2, 0.2));
      for (const o of others) {
        let [base, rest, aside] = this.#lead(o.chain, this.#spot(o.tip), o.gap.multiplyScalar(-0.4), [[curl, [1]], [curl, [0, 1, 0.7]], [normal, [1]]], [2e-4, 2e-4, 1e-3]);
        base = clamp(o.base + base, Math.max(-0.7, -0.4 - o.bends[0]), Math.min(0.8, 1.6 - o.bends[0])) - o.base;
        rest = clamp(o.rest + rest, Math.max(-0.7, -o.bends[1]), Math.min(0.8, 1.8 - o.bends[1])) - o.rest;
        o.base += base; o.rest += rest;
        this.#wind(o.chain, new Quaternion().setFromAxisAngle(normal, clamp(aside, -0.1, 0.1)).multiply(new Quaternion().setFromAxisAngle(curl, base)), curl, rest);
      }
    }
    this.#readArm(arm);
  }

  #spot(probe, out = new Vector3()) { return out.copy(probe.local).applyMatrix4(probe.bone.matrixWorld).applyMatrix4(this.inverse); }

  // By how much the joints of a finger have to turn to lead its tip `way`. `ways`: axes,
  // and how much each joint takes part. `stiff`: how reluctantly they do.
  #lead(chain, tip, way, ways, stiff) {
    const A = new Float64Array(36), b = new Float64Array(6);
    const roots = chain.map((bone) => this.#at(bone));
    const slopes = ways.map(([axis, shares]) => shares.reduce((s, share, j) => (share && roots[j] ? s.addScaledVector(axis.clone().cross(tip.clone().sub(roots[j])), share) : s), new Vector3()));
    for (let i = 0; i < 6; i++) {
      if (!slopes[i]) { A[i * 7] = 1; continue; }
      b[i] = slopes[i].dot(way);
      for (let j = 0; j < slopes.length; j++) A[i * 6 + j] = slopes[i].dot(slopes[j]) + (i === j ? stiff[i] : 0);
    }
    return solve(A, b);
  }

  #wind(chain, first, axis, bend) {
    chain.forEach((bone, j) => {
      this.rig.turn(bone, j ? new Quaternion().setFromAxisAngle(axis, bend * (j === 1 ? 1 : 0.7)) : first);
      bone.updateMatrixWorld(true);
    });
  }

  // `beside`: how much the two hands of the person look as if they touched each other.
  #place(arm, other, beside, pose, mask, dt) {
    const { body, hit, frame } = this;
    const limb = pose[arm.side];
    const sight = frame.sight = pose.viewer && limb.reach ? pose.viewer.clone().sub(limb.reach).normalize() : frame.ahead;
    // An arm that is still on its way to where the person has theirs touches nothing yet.
    const hidden = limb.hidden ?? 0;
    frame.lap = limb.lap ?? 0;
    frame.other = other; frame.beside = beside;
    const seen = limb.spots && pose.viewer && hidden < 0.5 ? (limb.armSeen ?? 0) * (limb.handSure ?? 0) * (1 - 2 * hidden) * smoothstep(0.5, 0.2, this.rig.late(arm.side)) : 0;
    const goals = [];
    let slide = 0, touch = 0, firm = 0;
    if (seen > 0.05) {
      touch = (limb.touch ?? 0) * seen;
      const spots = this.#spots(arm, limb, other, other && pose[other.side], pose.viewer, other ? mask & ~other.mask : mask);
      // Two hands that touch each other are about equally far away. The one that finds its
      // place first need not touch anything else.
      const level = other ? 0.8 * beside * clamp(other.at.clone().sub(spots.find((s) => s.p.spot === 5).at(0)).dot(sight), -0.2, 0.2) : 0;
      slide = this.#slide(arm, spots, touch * (other ? 1 : 1 - beside), mask, level);
      for (const s of spots) {
        const to = s.at(slide);
        let amount = 0;
        if (body.distance(to.x, to.y, to.z, mask, 0.05 + s.p.r, hit)) {
          const off = hit.d - s.p.r;
          if (off < 0.03) {
            amount = touch * s.share * Math.exp(-Math.max(off, 0) / 0.015);
            to.x -= hit.x * off * amount; to.y -= hit.y * off * amount; to.z -= hit.z * off * amount;
          }
        }
        firm = Math.max(firm, amount);
        goals.push({ p: s.p, to, firm: amount, amount: Math.max(amount, 0.35 * s.share * s.near * seen) });
      }
      touch = Math.min(touch, firm * 1.5);
    } else if (limb.lay > 0.02) {
      // Nobody is copied, and the hand is to rest on what it is next to.
      for (const p of arm.probes) {
        if (p.spot === undefined || !body.distance(p.at.x, p.at.y, p.at.z, mask, 0.05 + p.r, hit)) continue;
        const off = hit.d - p.r, amount = limb.lay * (p.spot === 5 ? 1 : p.spot ? 0.6 : 0.15) * Math.exp(-Math.max(off, 0) / 0.04);
        goals.push({ p, to: p.at.clone().sub(new Vector3(hit.x, hit.y, hit.z).multiplyScalar(off)), firm: amount, amount: amount * 0.6 });
      }
    }
    arm.goals = goals;
    // The best place for the hand, then slowly there, then out of everything at once.
    const usual = hidden > 0.02 ? this.#hidden(arm, limb, sight).multiplyScalar(hidden) : sight.clone().multiplyScalar(slide);
    // A hand that rests on the floor does so wherever the arm would have it.
    if (limb.prop > 0.02 && body.floor > -Infinity) usual.y += limb.prop * (body.floor + arm.probes.find((p) => p.spot === 5).r - arm.at.y);
    const shift = usual.clone(), tilt = arm.tilt.clone();
    const visible = limb.armSeen > 0.4 && !limb.own && hidden < 0.5;
    if (visible) this.#ahead(arm, shift, sight, mask);
    const loose = goals.reduce((m, g) => Math.max(m, g.amount), 0);
    this.#fit(arm, shift, tilt, goals, mask, usual, 4, SIDEWAYS + (0.06 - SIDEWAYS) * loose * (1 - 0.7 * beside));
    // Quickly when it moves anyway, slowly when it does not.
    const own = arm.was && dt > 0 ? arm.W.distanceTo(arm.was) / dt : 0;
    arm.speed += (own - arm.speed) * (1 - Math.exp(-dt / 0.05));
    arm.was = (arm.was ?? new Vector3()).copy(arm.W);
    const wanted = arm.wanted.follow([...shift.toArray(), ...tilt.toArray()], dt, CALM + (QUICK - CALM) * smoothstep(0.1, 1, arm.speed));
    shift.copy(arm.shift.fromArray(wanted)); tilt.copy(arm.tilt.fromArray(wanted, 3));
    if (visible) this.#ahead(arm, shift, sight, mask);
    this.#fit(arm, shift, tilt, null, mask, null, 3, visible);
    const soft = limb.own ? EASY : SOFT;
    const given = arm.given.follow([...shift.toArray(), ...tilt.toArray()], dt, soft, ROUND + 1.5 * arm.speed);
    this.#bend(arm, shift.fromArray(given), tilt.fromArray(given, 3), mask, dt, soft);
    this.#fingers(arm, mask, dt, soft);
    body.update(arm.mask);
  }

  // The fingertips and the palm of the person, carried over to the character, for the
  // distance at which the camera model believes the hand and for others: where a hand is
  // in the picture is certain, how far away it is little more than a guess.
  #spots(arm, limb, other, otherLimb, viewer, mask) {
    const { scale } = this.frame;
    const middle = limb.spots[5];
    const size = clamp(middle.length() / 0.055, 0.6, 1.5); // of the person's hand
    const spots = arm.probes.filter((p) => p.spot !== undefined).map((p) => {
      const from = limb.spots[p.spot].clone().add(limb.reach);
      const ray = viewer.clone().sub(from).normalize();
      const places = [];
      let near = 0;
      for (let j = -REACH; j <= REACH; j++) {
        const place = this.#same(from.clone().addScaledVector(ray, j * STEP * scale), other, otherLimb);
        if (!j) near = place.share;
        places.push(place.out);
      }
      // Someone who stretches out one finger touches with that one, not with the fist.
      const share = p.spot === 5 ? 0.55 : smoothstep(0.045, 0.085, limb.spots[p.spot].distanceTo(middle) / size);
      const at = (d) => {
        const x = clamp(d / STEP + REACH, 0, REACH * 2 - 1e-6), j = Math.floor(x);
        return places[j].clone().lerp(places[j + 1], x - j);
      };
      // What the camera sees is not behind the body.
      const usual = places[REACH], front = this.body.front(usual.x, usual.y, usual.z, ray.x, ray.y, ray.z, mask);
      const hidden = (to) => front + p.r - 0.012 - ((to.x - usual.x) * ray.x + (to.y - usual.y) * ray.y + (to.z - usual.z) * ray.z);
      return { p, share, near, at, hidden };
    });
    const most = Math.max(...spots.map((s) => s.share));
    for (const s of spots) s.share = Math.max(s.share / most, 0.04);
    return spots;
  }

  // How far to move a hand towards the camera (or away from it) so that it touches
  // what it seems to touch and is inside of nothing. `level`: what is most likely.
  #slide(arm, spots, touch, mask, level) {
    const { body, hit } = this;
    const { last } = arm;
    const worth = (d) => {
      let inside = 0, apart = 1, behind = 0;
      for (const s of spots) {
        const to = s.at(d);
        behind += clamp(s.hidden(to) / 0.03, 0, 4) ** 2 * (0.2 + 0.8 * s.share);
        if (!body.distance(to.x, to.y, to.z, mask, 0.03 + s.p.r, hit)) continue;
        const off = hit.d - s.p.r;
        inside += Math.max(0, -off - 0.004) ** 2 * (0.3 + 0.7 * s.share);
        apart *= 1 - 0.9 * s.share * Math.exp(-0.5 * (off / 0.009) ** 2);
      }
      // The forearm comes along and needs room as well, or it would push the hand aside.
      const goal = arm.W.clone().addScaledVector(this.frame.sight, d), elbow = this.#elbow(arm, goal);
      for (const p of arm.probes) {
        if (p.kind !== 'forearm') continue;
        const at = elbow.clone().lerp(goal, p.t);
        if (body.distance(at.x, at.y, at.z, mask, 0.05 + p.r, hit)) inside += Math.max(0, p.room - hit.d - 0.004) ** 2 * 0.5 * p.t;
      }
      const usual = (d - level) / 0.075, before = last === null ? 9 : (d - last) / 0.02;
      return 6.5 * touch * (1 - apart) - inside / (2 * 0.015 ** 2) - behind / 4 - usual * usual / 2 + 0.7 * Math.exp(-before * before / 2);
    };
    let best = level, most = worth(level);
    const look = (d) => { const w = worth(d); if (w > most) { most = w; best = d; } };
    const far = 0.075 * Math.sqrt(2 * 6.5 * touch) + 0.03; // further away nothing is worth it
    for (let d = 0.015; d < Math.min(Math.max(far, 0.12), REACH * STEP); d += 0.015) { look(level + d); if (d < far) look(level - d); }
    for (const step of [0.0075, 0.004, 0.002]) { const from = best; look(from + step); look(from - step); }
    arm.last = best;
    return best;
  }

  // A hand deep inside the body comes out at the front, where the camera sees it, and
  // not at the nearest place.
  #ahead(arm, shift, sight, mask) {
    const { body, hit } = this;
    const p = arm.at.clone().add(shift);
    if (!body.distance(p.x, p.y, p.z, mask, 0.12, hit) || hit.d > -0.02) return;
    const far = body.front(p.x, p.y, p.z, sight.x, sight.y, sight.z, mask);
    if (far > 0) shift.addScaledVector(sight, far + 0.01);
  }

  // How far it is to the same place behind the body, for a hand that the body hides.
  #hidden(arm, limb, sight) {
    const { body } = this;
    const { out } = this.#same(limb.reach);
    const palm = out.clone().add(arm.at).sub(arm.W);
    const far = body.front(palm.x, palm.y, palm.z, -sight.x, -sight.y, -sight.z, HIDING);
    if (far > -0.02) out.addScaledVector(sight, -(far + 0.02));
    return out.sub(arm.W);
  }

  // How much the person's hands look as if they touched each other.
  #beside(pose) {
    const { left, right, viewer } = pose;
    if (!left.spots || !right.spots || !viewer) return 0;
    const sight = viewer.clone().sub(left.reach).normalize();
    let least = Infinity;
    for (const [one, two] of [[left, right], [right, left]]) {
      const elbow = two.reach.clone().addScaledVector(two.lowerArm, -(pose.sizes?.lowerArm ?? 0.25));
      const palm = two.reach.clone().add(two.spots[5]);
      const lines = [[elbow, two.reach], [two.reach, palm], ...two.spots.slice(0, 5).map((s) => [palm, two.reach.clone().add(s)])];
      for (const s of one.spots) {
        const p = s.clone().add(one.reach);
        for (const [a, b] of lines) least = Math.min(least, aside(p, a, b, sight, 0.35).off.length());
      }
    }
    return smoothstep(0.075, 0.035, least);
  }

  // Finds by how much the wrist has to move and the hand to turn. `goals`: places for
  // points of the hand. Without them it stays near what is given and only leaves
  // whatever it is inside of.
  #fit(arm, shift, tilt, goals, mask, usual, rounds, sideways) {
    const { body, hit, frame } = this;
    const { sight } = frame;
    const A = new Float64Array(36), b = new Float64Array(6), row = new Float64Array(6);
    const start = shift.clone(), startTilt = tilt.clone();
    const add = (u, v, w, arm3, off, weight) => { // off: how far to go along the unit vector (u, v, w)
      row[0] = u; row[1] = v; row[2] = w;
      if (arm3) { row[3] = arm3.y * w - arm3.z * v; row[4] = arm3.z * u - arm3.x * w; row[5] = arm3.x * v - arm3.y * u; } else row[3] = row[4] = row[5] = 0;
      for (let i = 0; i < 6; i++) { b[i] += row[i] * off * weight; for (let j = 0; j < 6; j++) A[i * 6 + j] += row[i] * row[j] * weight; }
    };
    const rel = new Vector3(), at = new Vector3(), wrist = new Vector3(), away = new Vector3();
    let swing = 0;
    for (let round = 0; round < rounds; round++) {
      A.fill(0); b.fill(0);
      if (goals) {
        // The copied pose, which is surer sideways than towards the camera.
        away.copy(usual).sub(shift);
        const flat = 1 / sideways ** 2, deep = 1 / DEPTH ** 2, along = away.dot(sight);
        for (let i = 0; i < 3; i++) {
          const s = sight.getComponent(i);
          for (let j = 0; j < 3; j++) A[i * 6 + j] += (i === j ? flat : 0) + (deep - flat) * s * sight.getComponent(j);
          b[i] += flat * away.getComponent(i) + (deep - flat) * along * s;
          A[(i + 3) * 7] += 1 / TILT ** 2; b[i + 3] -= tilt.getComponent(i) / TILT ** 2;
        }
      } else {
        // A hand that is seen rather comes out towards the camera than goes aside.
        away.copy(start).sub(shift);
        const flat = 1e4, deep = sideways ? flat / 9 : flat, along = away.dot(sight);
        for (let i = 0; i < 3; i++) {
          const s = sight.getComponent(i);
          for (let j = 0; j < 3; j++) A[i * 6 + j] += (i === j ? flat : 0) + (deep - flat) * s * sight.getComponent(j);
          b[i] += flat * away.getComponent(i) + (deep - flat) * along * s;
          A[(i + 3) * 7] += 25; b[i + 3] += (startTilt.getComponent(i) - tilt.getComponent(i)) * 25;
        }
      }
      const q = turned(tilt);
      wrist.copy(arm.W).add(shift);
      if (goals) for (const { p, to, amount } of goals) {
        if (amount < 0.02) continue;
        rel.copy(p.rel).applyQuaternion(q); at.copy(wrist).add(rel);
        const weight = amount / 0.007 ** 2;
        add(1, 0, 0, rel, to.x - at.x, weight); add(0, 1, 0, rel, to.y - at.y, weight); add(0, 0, 1, rel, to.z - at.z, weight);
      }
      // Before the forearm holds a hand back, the elbow goes aside.
      swing = this.#swing(arm, wrist, mask, swing);
      const elbow = this.#elbow(arm, wrist, swing);
      for (const p of arm.probes) {
        const fore = p.kind === 'forearm';
        if (fore) at.copy(elbow).lerp(wrist, p.t); else { rel.copy(p.rel).applyQuaternion(q); at.copy(wrist).add(rel); }
        if (!body.distance(at.x, at.y, at.z, mask, 0.05 + p.r, hit) || hit.d > p.room) continue;
        // Fingers give way by themselves, see below, those of folded hands most of all.
        const folded = frame.other && hit.part >= 0 && frame.other.mask >> hit.part & 1 ? frame.beside : 0;
        const weight = 1 / (p.kind === 'finger' ? 0.004 + 0.006 * folded : 0.0015) ** 2;
        add(hit.x, hit.y, hit.z, fore ? null : rel, p.room - hit.d, fore ? weight * 0.3 * p.t : weight);
      }
      const step = solve(A, b);
      const long = Math.hypot(step[0], step[1], step[2]), less = long > 0.08 ? 0.08 / long : 1;
      shift.x += step[0] * less; shift.y += step[1] * less; shift.z += step[2] * less;
      tilt.x += step[3]; tilt.y += step[4]; tilt.z += step[5];
      if (tilt.length() > 0.7) tilt.setLength(0.7);
      if (long < 2e-4 && round) break;
    }
  }

  // Where the elbow goes when the wrist does: it stays on its side.
  #elbow(arm, wrist, swing = 0) {
    const { S, E, W } = arm;
    const a = S.distanceTo(E), b = E.distanceTo(W);
    const line = wrist.clone().sub(S), far = clamp(line.length(), Math.abs(a - b) + 0.03, (a + b) * 0.9995);
    line.normalize();
    const aside = E.clone().sub(S);
    // The plane of the arm turns with the line from shoulder to wrist.
    aside.applyQuaternion(new Quaternion().setFromUnitVectors(W.clone().sub(S).normalize(), line));
    aside.addScaledVector(line, -aside.dot(line));
    if (aside.lengthSq() < 1e-8) aside.set(0, -1, 0).addScaledVector(line, line.y);
    aside.normalize();
    if (swing) aside.applyAxisAngle(line, swing);
    const along = clamp((a * a + far * far - b * b) / (2 * a * far), -1, 1);
    return S.clone().addScaledVector(line, a * along).addScaledVector(aside, a * Math.sqrt(1 - along * along));
  }

  // How far the elbow swings aside, about the line from shoulder to wrist, when the
  // forearm is inside something.
  #swing(arm, goal, mask, swing = 0) {
    const { body, hit } = this;
    const { S } = arm;
    const axis = goal.clone().sub(S).normalize(), at = new Vector3(), way = new Vector3();
    for (let round = 0; round < 2; round++) {
      const elbow = this.#elbow(arm, goal, swing);
      let up = 0, down = 6; // least squares for one unknown
      const test = (p, r) => {
        if (!body.distance(p.x, p.y, p.z, mask, 0.06, hit) || hit.d > r) return;
        way.copy(p).sub(S).cross(axis).negate(); // how it moves per radian
        const k = way.x * hit.x + way.y * hit.y + way.z * hit.z;
        up += k * (r - hit.d) * 4e4; down += k * k * 4e4;
      };
      for (const p of arm.probes) if (p.kind === 'forearm') test(at.copy(elbow).lerp(goal, p.t), p.room);
      test(elbow, ELBOW - arm.ease * arm.hangs);
      swing = clamp(swing + (up - 6 * swing) / down, -0.9, 0.9);
      if (!up) break;
    }
    return swing;
  }

  // Moves the bones so that the wrist is where it should be.
  #bend(arm, shift, tilt, mask, dt, soft) {
    const { rig } = this;
    const { S, E, W } = arm;
    const goal = W.clone().add(shift);
    const [swing] = arm.aside.follow([this.#swing(arm, goal, mask)], dt, soft * 1.5);
    if (shift.lengthSq() < 1e-8 && tilt.lengthSq() < 1e-8 && Math.abs(swing) < 1e-4) return;
    const elbow = this.#elbow(arm, goal, swing);
    // An arm cannot reach further than it is long.
    const ahead = goal.clone().sub(elbow).setLength(E.distanceTo(W));
    const first = new Quaternion().setFromUnitVectors(E.clone().sub(S).normalize(), elbow.clone().sub(S).normalize());
    const second = new Quaternion().setFromUnitVectors(W.clone().sub(E).applyQuaternion(first).normalize(), ahead.normalize());
    rig.turn(arm.upper, first);
    arm.upper.updateMatrixWorld(true);
    rig.turn(arm.lower, second);
    arm.lower.updateMatrixWorld(true);
    // The hand itself keeps the way it is turned, apart from the tilt.
    rig.turn(arm.hand, turned(tilt).multiply(second.multiply(first).invert()));
    arm.hand.updateMatrixWorld(true);
    this.#readArm(arm);
  }

  // Lets every finger give way to what it meets, and lie down on what the hand touches.
  #fingers(arm, mask, dt, soft) {
    const { rig, body, hit } = this;
    const out = new Vector3(), axis = new Vector3(), lever = new Vector3();
    const hand = this.#rotation(arm.hand).multiply(arm.restHand);
    let moved = false;
    for (const [name, { chain, tip, joints, gives }] of Object.entries(arm.fingers)) {
      const roots = chain.map((b) => this.#at(b));
      // The axis a finger bends about; positive closes the hand.
      if (name === 'thumb') { axis.subVectors(tip.at, roots.at(-1)).cross(out.subVectors(roots.at(-1), roots.at(-2))).negate(); if (axis.lengthSq() < 1e-9) axis.copy(arm.curl).applyQuaternion(hand); axis.normalize(); } else axis.copy(arm.curl).applyQuaternion(hand).normalize();
      let base = 0, rest = 0;
      const place = (p, link) => { // where a point is after bending; link: how many joints lie before it
        out.copy(p);
        for (let j = Math.min(link, roots.length - 1); j >= 0; j--) {
          const angle = j === 0 ? base : rest * (j === 1 ? 1 : 0.7);
          if (angle) out.sub(roots[j]).applyAxisAngle(axis, angle).add(roots[j]);
        }
        return out;
      };
      const points = [[tip, chain.length - 1], ...joints.map((p, i) => [p, i])];
      const lying = smoothstep(0.1, 0.5, arm.goals.find((g) => g.p === tip)?.firm ?? 0);
      for (let round = 0; round < 3; round++) {
        let aa = 1 / 0.5 ** 2, bb = 1 / 0.7 ** 2, ab = 0, a = -base * aa, b = -rest * bb, any = false;
        for (const [p, link] of points) {
          const at = place(p.at, link);
          if (!body.distance(at.x, at.y, at.z, mask, 0.05, hit)) continue;
          let off = p.room - hit.d;
          const lies = p === tip && lying > 0 && off > -0.025;
          if (off <= 0 && !lies) continue;
          any = true;
          const n = lever.set(hit.x, hit.y, hit.z).clone();
          const weight = off > 0 ? 1 / 0.0012 ** 2 : lying / 0.006 ** 2;
          if (off < 0) off *= lying;
          const slope = (j) => lever.copy(at).sub(j ? roots[j] : roots[0]).cross(axis).negate().dot(n);
          const ja = slope(0), jb = link >= 1 ? slope(1) + (link >= 2 ? 0.7 * slope(2) : 0) : 0;
          aa += ja * ja * weight; bb += jb * jb * weight; ab += ja * jb * weight;
          a += ja * off * weight; b += jb * off * weight;
        }
        if (!any) break;
        const det = aa * bb - ab * ab;
        base = clamp(base + clamp((bb * a - ab * b) / det, -0.5, 0.5), -0.6, 0.7);
        rest = clamp(rest + clamp((aa * b - ab * a) / det, -0.5, 0.5), -0.25, 0.9);
      }
      [base, rest] = gives.follow([base, rest], dt, soft);
      if (Math.abs(base) + Math.abs(rest) < 1e-3) continue;
      moved = true;
      chain.forEach((bone, j) => {
        rig.turn(bone, new Quaternion().setFromAxisAngle(axis, j === 0 ? base : rest * (j === 1 ? 1 : 0.7)));
        bone.updateMatrixWorld(true);
      });
    }
    if (moved) this.#readArm(arm);
  }
}

// Solves six equations; the matrix is symmetric and positive.
function solve(A, b) {
  const L = new Float64Array(36), y = new Float64Array(6);
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * 6 + j];
      for (let k = 0; k < j; k++) s -= L[i * 6 + k] * L[j * 6 + k];
      L[i * 6 + j] = i === j ? Math.sqrt(Math.max(s, 1e-9)) : s / L[j * 7];
    }
  }
  for (let i = 0; i < 6; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * 6 + k] * y[k]; y[i] = s / L[i * 7]; }
  for (let i = 5; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < 6; k++) s -= L[k * 6 + i] * y[k]; y[i] = s / L[i * 7]; }
  return y;
}
