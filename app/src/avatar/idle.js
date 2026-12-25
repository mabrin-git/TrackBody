// What the character does while there is nobody to copy: it rests its weight now on one
// leg and now on the other, looks about, and every so often does something with its
// hands. Nothing of this is a recording. Below are the places a hand passes on its way,
// the rest of the body goes along with it.
//
// Places are written down for the left arm: outwards, up and ahead, in metres from the
// middle of the shoulders and in the axes of the chest, for a character 1.7 m tall with
// the build of the one that comes with the app. Others get them in their proportions.
import { Quaternion, Vector3 } from 'three';
import { Follower } from './motion.js';
import { handFrame } from './rig.js';
import { fromYawPitchRoll } from './solver.js';

const BUILD = { half: 0.1035, torso: 0.407, neck: 0.182 };
const NAMES = ['index', 'middle', 'ring', 'little'];

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/* Hands */

const same = (...bends) => NAMES.map((_, k) => bends.map((b) => b * (1 + 0.12 * k)));
const SHAPES = {
  ease: same(0.26, 0.38, 0.2), // hanging
  soft: same(0.16, 0.24, 0.12), // resting on something
  flat: same(0.06, 0.1, 0.05),
  hold: same(0.62, 0.72, 0.32), // with the tip of the thumb on that of the index finger
  fist: same(1.25, 1.35, 0.7).map((b) => b.map((v) => Math.min(v, 1.55))),
};

// `at`: the wrist; `elbow`: to which side it points; `forward`: where the fingers point;
// `index`: which way the index finger lies, seen from the little one. `on`: how far the
// arm has left hanging down; `lay`: how firmly the hand rests on what it is next to.
const hand = (at, elbow, forward, index, shape = 'soft', { lay = 0, pinch = 0, raised = 0, on = 1, spread = 0 } = {}) => ({ at, elbow, forward, index, shape, lay, pinch, raised, on, spread });
const HIP = hand([0.2, -0.315, 0.0], [1, 0.05, -0.55], [-0.42, -0.42, 0.8], [0.25, 0.85, 0.5], 'soft', { lay: 1 });
const HANG = 'hang';

/* What there is to do */

// `a`, `b`: what the one and the other hand do, as [time, place]; a place that is only
// passed has `true` after it. `body`: how the trunk and the head go along. `look`: at
// what, 'a' or 'b' being the hands, null whatever there is to see.
const THINGS = {
  hip: {
    a: [[0, HANG], [0.4, hand([0.27, -0.33, 0.1], [1, 0, -0.5], [-0.3, -0.7, 0.6], [0.3, 0.5, 0.8], 'ease', { on: 0.8 }), true], [0.95, HIP], [6.2, HIP], [7.2, HANG]],
    body: [[0, {}], [1.1, { chestTip: 0.045, headTilt: -0.05, side: 1 }], [6.2, { chestTip: 0.045, headTilt: -0.05, side: 1 }], [7.4, {}]],
  },
  hips: {
    a: [[0, HANG], [0.45, hand([0.27, -0.33, 0.1], [1, 0, -0.5], [-0.3, -0.7, 0.6], [0.3, 0.5, 0.8], 'ease', { on: 0.8 }), true], [1, HIP], [5, HIP], [6, HANG]],
    b: [[0.12, HANG], [0.6, hand([0.27, -0.33, 0.1], [1, 0, -0.5], [-0.3, -0.7, 0.6], [0.3, 0.5, 0.8], 'ease', { on: 0.8 }), true], [1.15, HIP], [5.1, HIP], [6.15, HANG]],
    body: [[0, {}], [1.2, { lean: -0.05, headTilt: 0.04 }], [2.6, { lean: -0.04, turn: 0.1, headTilt: 0.05 }], [5, { lean: -0.05, turn: 0.04 }], [6.4, {}]],
  },
  crossed: {
    a: [[0, HANG], [0.5, hand([0.16, -0.26, 0.26], [1, -0.5, -0.1], [-0.8, 0.1, 0.5], [0.2, 1, 0.1], 'ease', { on: 0.9 }), true], [1.2, hand([-0.085, -0.225, 0.17], [1, -0.7, 0.05], [-1, 0.12, -0.25], [0.1, 1, 0.1], 'soft', { lay: 1 })],
      [7, hand([-0.085, -0.225, 0.17], [1, -0.7, 0.05], [-1, 0.12, -0.25], [0.1, 1, 0.1], 'soft', { lay: 1 })], [7.5, hand([0.16, -0.28, 0.26], [1, -0.5, -0.1], [-0.7, -0.2, 0.6], [0.2, 0.8, 0.4], 'ease', { on: 0.8 }), true], [8.2, HANG]],
    b: [[0.15, HANG], [0.65, hand([0.14, -0.2, 0.31], [1, -0.5, -0.1], [-0.8, 0.2, 0.4], [0.2, 1, 0.1], 'ease', { on: 0.9 }), true], [1.4, hand([-0.095, -0.195, 0.225], [1, -0.7, 0.05], [-1, 0.2, -0.3], [0.2, 1, 0], 'soft', { lay: 1 })],
      [6.8, hand([-0.095, -0.195, 0.225], [1, -0.7, 0.05], [-1, 0.2, -0.3], [0.2, 1, 0], 'soft', { lay: 1 })], [7.35, hand([0.16, -0.22, 0.31], [1, -0.5, -0.1], [-0.7, -0.1, 0.6], [0.2, 0.8, 0.4], 'ease', { on: 0.8 }), true], [8.1, HANG]],
    body: [[0, {}], [1.4, { lean: -0.03, headTilt: 0.05 }], [4, { lean: -0.02, turn: -0.07, headTilt: 0.07 }], [6.8, { lean: -0.03, headTilt: 0.02 }], [8.2, {}]],
  },
  // Pulls the glove tight and tries whether it sits well.
  glove: {
    b: [[0, HANG], [0.95, hand([0.035, -0.225, 0.265], [1, -0.75, -0.2], [-0.86, 0.3, 0.4], [0.25, 0.75, 0.6], 'soft')], [2.45, hand([0.035, -0.225, 0.265], [1, -0.75, -0.2], [-0.86, 0.3, 0.4], [0.25, 0.75, 0.6], 'soft')],
      [2.95, hand([0.05, -0.185, 0.27], [1, -0.8, -0.2], [-0.6, 0.72, 0.35], [0.3, 0.5, 0.8], 'fist')], [3.3, hand([0.05, -0.18, 0.27], [1, -0.8, -0.2], [-0.6, 0.75, 0.3], [0.3, 0.5, 0.8], 'fist')],
      [3.75, hand([0.05, -0.18, 0.27], [1, -0.8, -0.2], [-0.6, 0.75, 0.3], [0.3, 0.5, 0.8], 'flat', { spread: 0.16 })], [4.3, hand([0.05, -0.18, 0.27], [1, -0.8, -0.2], [-0.6, 0.75, 0.3], [0.3, 0.5, 0.8], 'flat', { spread: 0.12 })], [5.4, HANG]],
    a: [[0.15, HANG], [0.6, hand([0.17, -0.27, 0.27], [1, -0.5, -0.2], [-0.8, 0.1, 0.5], [0.2, 0.8, 0.5], 'ease', { on: 0.9 }), true], [1.15, hand([0.045, -0.225, 0.315], [1, -0.6, -0.1], [-0.95, 0.0, -0.1], [0.05, 0.75, 0.65], 'hold', { pinch: 1 })],
      [1.5, hand([0.075, -0.235, 0.32], [1, -0.6, -0.1], [-0.95, 0.0, -0.1], [0.05, 0.75, 0.65], 'hold', { pinch: 1 })], [1.8, hand([0.05, -0.225, 0.315], [1, -0.6, -0.1], [-0.95, 0.0, -0.1], [0.05, 0.75, 0.65], 'hold', { pinch: 1 })],
      [2.15, hand([0.085, -0.235, 0.32], [1, -0.6, -0.1], [-0.95, 0.0, -0.1], [0.05, 0.75, 0.65], 'hold', { pinch: 1 })], [2.7, hand([0.16, -0.27, 0.27], [1, -0.5, -0.2], [-0.8, -0.2, 0.5], [0.2, 0.7, 0.6], 'ease', { on: 0.9 }), true], [3.6, HANG]],
    body: [[0, {}], [1, { lean: 0.05, headTilt: -0.07 }], [2.4, { lean: 0.05, headTilt: -0.05 }], [3.6, { lean: 0.02, headTilt: 0.05 }], [5, {}]],
    look: [[0.35, 'b'], [4.1, null]],
  },
  // Tucks the hair behind the ear.
  hair: {
    a: [[0, HANG], [0.45, hand([0.19, -0.2, 0.25], [0.8, -1, -0.1], [-0.3, 0.25, 1], [-0.4, 0.7, 0.4], 'ease', { on: 0.9 }), true], [1.0, hand([0.12, 0.075, 0.135], [0.75, -1, 0.05], [-0.4, 0.85, -0.35], [-0.75, -0.05, 0.6], 'soft', { raised: 0.01 })],
      [1.5, hand([0.12, 0.085, 0.065], [0.9, -0.9, 0.05], [-0.34, 0.7, -0.62], [-0.5, 0.3, 0.75], 'ease', { raised: 0.014 }), true], [1.95, hand([0.13, 0.045, 0.02], [1, -0.8, 0], [-0.36, 0.5, -0.78], [-0.35, 0.6, 0.6], 'ease', { raised: 0.012 })],
      [2.5, hand([0.18, -0.12, 0.14], [1, -0.9, 0], [-0.25, 0.2, 0.8], [-0.2, 0.7, 0.3], 'ease', { on: 0.9 }), true], [3.5, HANG]],
    body: [[0, {}], [1.0, { headTilt: 0.1, headTurn: -0.1, chestTip: -0.02 }], [2.0, { headTilt: 0.13, headTurn: -0.16, headNod: 0.05, chestTip: -0.02, smile: 0.5 }], [2.7, { headTilt: 0.03, headTurn: 0.02, smile: 0.7 }], [4.4, { smile: 0.2 }], [5, {}]],
  },
  // Holds up a hand and looks at it from both sides.
  nails: {
    a: [[0, HANG], [0.45, hand([0.15, -0.25, 0.25], [0.8, -1, -0.1], [-0.2, 0.5, 0.8], [0.2, 0.6, 0.6], 'ease', { on: 0.9 }), true], [1.1, hand([0.115, -0.065, 0.27], [0.7, -1, -0.1], [-0.22, 1, 0.05], [0.95, 0.2, -0.15], 'soft')], [2.4, hand([0.115, -0.06, 0.27], [0.7, -1, -0.1], [-0.25, 1, 0.08], [0.95, 0.2, -0.1], 'soft', { spread: 0.05 })],
      [3.1, hand([0.13, -0.065, 0.28], [0.7, -1, -0.1], [-0.15, 1, 0.25], [-0.9, -0.1, 0.35], 'flat', { spread: 0.12 })], [4.3, hand([0.13, -0.06, 0.28], [0.7, -1, -0.1], [-0.12, 1, 0.22], [-0.9, -0.1, 0.35], 'flat', { spread: 0.14 })], [4.9, hand([0.17, -0.26, 0.2], [0.8, -1, -0.1], [-0.1, 0.1, 0.9], [-0.1, 0.5, 0.8], 'ease', { on: 0.8 }), true], [5.6, HANG]],
    body: [[0, {}], [1.1, { headTilt: 0.06, lean: 0.01 }], [2.6, { headTilt: 0.02 }], [3.2, { headTilt: -0.07 }], [4.3, { headTilt: -0.05, smile: 0.4 }], [5.6, {}]],
    look: [[0.4, 'a'], [4.35, null]],
  },
  // Thinks something over, chin on the hand, the elbow on the other arm.
  chin: {
    b: [[0, HANG], [0.5, hand([0.17, -0.3, 0.25], [1, -0.5, -0.1], [-0.8, 0.05, 0.5], [0.1, 1, 0.1], 'ease', { on: 0.9 }), true], [1.1, hand([-0.045, -0.245, 0.195], [1, -0.5, 0.05], [-1, 0.05, 0.05], [0.05, 1, 0.15], 'soft', { lay: 0.6 })], [6.4, hand([-0.045, -0.245, 0.195], [1, -0.5, 0.05], [-1, 0.05, 0.05], [0.05, 1, 0.15], 'soft', { lay: 0.6 })], [7.5, HANG]],
    a: [[0.15, HANG], [0.65, hand([0.14, -0.22, 0.3], [0.6, -1, 0.05], [-0.2, 0.7, 0.6], [-0.4, 0.5, 0.6], 'ease', { on: 0.9 }), true], [1.4, hand([0.045, -0.01, 0.155], [0.45, -1, 0.15], [-0.3, 1, -0.2], [-0.95, -0.25, 0.1], 'hold', { lay: 0.4 })], [6.2, hand([0.045, -0.01, 0.155], [0.45, -1, 0.15], [-0.3, 1, -0.2], [-0.95, -0.25, 0.1], 'hold', { lay: 0.4 })], [6.7, hand([0.15, -0.22, 0.27], [0.7, -1, 0], [-0.1, 0.4, 0.8], [-0.1, 0.7, 0.6], 'ease', { on: 0.8 }), true], [7.4, HANG]],
    body: [[0, {}], [1.4, { headTilt: 0.07, headNod: 0.05, lean: 0.02 }], [3.4, { headTilt: 0.1, headNod: 0.01, headTurn: 0.08 }], [6.2, { headTilt: 0.05, headNod: 0.04 }], [7.4, {}]],
    look: [[1.6, [0.42, -0.16]], [3.6, [-0.3, 0.12]], [5.2, null]],
  },
  back: {
    a: [[0, HANG], [0.55, hand([0.25, -0.38, -0.05], [1, 0.2, -0.6], [-0.4, -0.8, -0.4], [-0.3, 0.5, -0.8], 'ease', { on: 0.8 }), true], [1.2, hand([0.035, -0.37, -0.16], [1, 0.1, -0.35], [-0.95, 0.05, 0.05], [0.05, 0.95, -0.1], 'soft', { lay: 0.5 })], [6, hand([0.035, -0.37, -0.16], [1, 0.1, -0.35], [-0.95, 0.05, 0.05], [0.05, 0.95, -0.1], 'soft', { lay: 0.5 })], [6.6, hand([0.26, -0.4, -0.05], [1, 0.2, -0.6], [-0.3, -0.9, -0.2], [-0.3, 0.3, -0.5], 'ease', { on: 0.7 }), true], [7.2, HANG]],
    b: [[0.1, HANG], [0.65, hand([0.25, -0.38, -0.05], [1, 0.2, -0.6], [-0.4, -0.8, -0.4], [-0.3, 0.5, -0.8], 'ease', { on: 0.8 }), true], [1.35, hand([0.03, -0.36, -0.185], [1, 0.1, -0.35], [-0.95, 0.05, 0.05], [0.05, 0.95, -0.1], 'soft', { lay: 0.5 })], [5.9, hand([0.03, -0.36, -0.185], [1, 0.1, -0.35], [-0.95, 0.05, 0.05], [0.05, 0.95, -0.1], 'soft', { lay: 0.5 })], [6.5, hand([0.26, -0.4, -0.05], [1, 0.2, -0.6], [-0.3, -0.9, -0.2], [-0.3, 0.3, -0.5], 'ease', { on: 0.7 }), true], [7.1, HANG]],
    body: [[0, {}], [1.3, { lean: -0.05 }], [3.6, { lean: -0.05, turn: 0.12 }], [5.9, { lean: -0.04 }], [7.2, {}]],
  },
  // Loosens neck and shoulders.
  neck: {
    body: [[0, {}], [0.8, { headTilt: 0.26, headNod: 0.06 }], [1.35, { headTilt: 0.24, headNod: 0.16 }], [2.1, { headNod: 0.26 }], [2.9, { headTilt: -0.24, headNod: 0.12 }], [3.4, { headTilt: -0.24, headNod: 0.04 }],
      [4.1, { raised: 0.03, lean: -0.02, headNod: -0.03 }], [4.5, { raised: 0.028, lean: -0.06, headNod: -0.05 }], [5.2, { raised: -0.008, lean: -0.01 }], [5.9, {}]],
    look: [[0.2, [0.05, 0.22]], [4, null]],
  },
  // Has heard something and turns round to it.
  turn: {
    body: [[0, {}], [0.45, { headTurn: 0.12 }], [1.1, { turn: 0.24, headTurn: 0.22, hips: 0.1 }], [3.2, { turn: 0.26, headTurn: 0.2, hips: 0.12 }], [4.4, {}]],
    look: [[0.05, [0.75, -0.03]], [3.1, null]],
  },
};

/* From notes to numbers */

const BODY = ['shift', 'side', 'lean', 'turn', 'chestTip', 'hips', 'headTurn', 'headNod', 'headTilt', 'raised', 'smile'];
const ARM = 32; // on, at 3, elbow 3, forward 3, index 3, bends 12, spread 4, pinch, lay, raised

const noteBody = (v) => Float64Array.from(BODY, (k) => v[k] ?? 0);

function noteHand(h) {
  const out = new Float64Array(ARM);
  out[0] = h.on;
  out.set(h.at, 1); out.set(h.elbow, 4); out.set(h.forward, 7); out.set(h.index, 10);
  SHAPES[h.shape].forEach((bends, k) => { out.set(bends, 13 + k * 3); out[25 + k] = h.spread * [1, 0.2, -0.6, -1.3][k]; });
  out[29] = h.pinch; out[30] = h.lay; out[31] = h.raised;
  return out;
}

// The value at the time `t` of something that comes to rest at every place but those that
// are only passed.
function along(keys, t, out) {
  let k = 0;
  while (k < keys.length - 2 && keys[k + 1].t <= t) k++;
  const a = keys[k], b = keys[k + 1];
  if (!b || t <= a.t) { out.set(a.v); return out; }
  if (t >= b.t) { out.set(b.v); return out; }
  const h = b.t - a.t, u = (t - a.t) / h;
  if (!a.pass && !b.pass) {
    const s = u * u * u * (u * (6 * u - 15) + 10);
    for (let i = 0; i < out.length; i++) out[i] = a.v[i] + (b.v[i] - a.v[i]) * s;
    return out;
  }
  const slope = (n, i) => (keys[n].pass ? (keys[n + 1].v[i] - keys[n - 1].v[i]) / (keys[n + 1].t - keys[n - 1].t) : 0);
  const u2 = u * u, u3 = u2 * u, p1 = 3 * u2 - 2 * u3, m0 = (u3 - 2 * u2 + u) * h, m1 = (u3 - u2) * h;
  for (let i = 0; i < out.length; i++) out[i] = a.v[i] * (1 - p1) + b.v[i] * p1 + slope(k, i) * m0 + slope(k + 1, i) * m1;
  return out;
}

/* Standing */

// Where the feet are and how they are turned, and how far the weight is on one of them.
const STANCES = [
  { left: [0.095, 0, 0.02], right: [-0.095, 0, 0.02], shift: 0, hips: 0 },
  { left: [0.085, -0.01, 0.05], right: [-0.135, 0.075, 0.28], shift: 0.062, hips: -0.09 },
  { left: [0.135, 0.075, 0.28], right: [-0.085, -0.01, 0.05], shift: -0.062, hips: 0.09 },
  { left: [0.095, 0.02, 0.1], right: [-0.115, -0.03, 0.2], shift: 0.04, hips: 0.05 },
  { left: [0.115, -0.03, 0.2], right: [-0.095, 0.02, 0.1], shift: -0.04, hips: -0.05 },
];

export class Idle {
  // The character has to stand in its rest pose. `random`: numbers from 0 to 1.
  constructor(rig, random = Math.random) {
    this.random = random;
    const { size, rest } = rig;
    this.wide = clamp(size.shoulders / 2 / BUILD.half, 0.6, 1.6);
    this.deep = clamp((size.torso || BUILD.torso) / BUILD.torso, 0.6, 1.5);
    this.high = clamp((size.neck || BUILD.neck) / BUILD.neck, 0.6, 1.5);
    this.arms = Object.fromEntries(['left', 'right'].map((side) => {
      const own = rest[side], other = rest[side === 'left' ? 'right' : 'left'], m = side === 'left' ? 1 : -1;
      // The shoulder from the middle between both.
      const from = own.collar.clone().add(own.shoulder).sub(other.collar).sub(other.shoulder).multiplyScalar(0.5);
      from.x *= m;
      const { upperLength: a, lowerLength: b } = own;
      const upper = new Vector3(0.17, -1, 0.02).normalize(), lower = new Vector3(0.07, -1, 0.2).normalize();
      const at = from.clone().addScaledVector(upper, a).addScaledVector(lower, b);
      const hang = noteHand({ ...hand([0, 0, 0], [0.35, 0, -1], lower.toArray(), [0, 0.15, 1], 'ease', { on: 0 }) });
      at.toArray(hang, 1);
      return [side, { m, from, a, b, upper, lower, hang, goal: hang.slice(), late: hang.slice(), follow: new Follower(ARM) }];
    }));
    this.body = { goal: new Float64Array(BODY.length), follow: new Follower(BODY.length) };
    this.steps = new Follower(2);
    this.head = new Follower(3);
    this.trunk = new Follower(1);
    this.reset();
  }

  // Begins anew, standing at ease.
  reset() {
    this.time = 0;
    this.thing = null; // what the hands are doing
    this.rest = 2.5 + 2.5 * this.random(); // seconds until they do something
    this.left = []; // what has not been done of late
    this.stance = STANCES[0];
    this.standFor = 3 + 4 * this.random();
    this.eyes = { yaw: 0, pitch: 0, until: 1.5 };
    this.wander = this.random() * 100;
    for (const f of [this.body.follow, this.steps, this.head, this.trunk, ...Object.values(this.arms).map((a) => a.follow)]) f.reset();
  }

  // All the ways it stands with its arms hanging down.
  * stances() {
    for (const stance of STANCES) {
      this.reset();
      this.stance = stance;
      this.rest = this.standFor = Infinity;
      for (let i = 0; i < 4; i++) yield this.next(i ? 1.7 : 4);
    }
    this.reset();
  }

  // Does one of the THINGS now. `side`: which arm is the one called `a`.
  play(name, side = this.random() < 0.5 ? 'left' : 'right') {
    const thing = THINGS[name], other = side === 'left' ? 'right' : 'left';
    const notes = (list, hang) => list?.map(([t, h, pass = false]) => ({ t, pass, v: h === HANG ? hang : this.#fit(noteHand(h)) }));
    const tracks = { [side]: notes(thing.a, this.arms[side].hang), [other]: notes(thing.b, this.arms[other].hang) };
    const body = thing.body.map(([t, v]) => ({ t, pass: false, v: noteBody(v) }));
    const ends = [...Object.values(tracks).filter(Boolean), body].map((keys) => keys.at(-1).t);
    this.thing = { name, side, m: side === 'left' ? 1 : -1, tracks, body, look: thing.look ?? [], from: this.time, long: Math.max(...ends) + 0.3 };
  }

  static get things() { return Object.keys(THINGS); }

  // In the proportions of this character.
  #fit(note) {
    note[1] *= this.wide;
    note[2] *= note[2] > -0.05 ? this.high : this.deep;
    return note;
  }

  // The pose a moment later.
  next(dt) {
    this.time += dt;
    const { time } = this;
    if (this.thing && time - this.thing.from > this.thing.long) { this.thing = null; this.rest = 3 + 5 * this.random(); }
    if (!this.thing && (this.rest -= dt) < 0) this.play(this.#choose());
    const { thing } = this, since = thing ? time - thing.from : 0;

    const { goal, follow } = this.body;
    if (thing) along(thing.body, since, goal); else goal.fill(0);
    const now = Object.fromEntries(BODY.map((k, i) => [k, follow.follow(goal, dt, 0.09)[i]]));
    const m = thing?.m ?? this.last ?? 1;
    this.last = m;
    this.#stand(dt, now.side > 0.5 ? m : 0);

    // Nobody stands quite still.
    const w = this.wander + time, drift = (a, b, c) => (Math.sin(w * a) + Math.sin(w * b + 1.3) + 0.6 * Math.sin(w * c + 4.1)) / 2.6;
    const [shift, twist] = this.steps.follow([this.stance.shift, this.stance.hips], dt, 0.24);
    const hips = fromYawPitchRoll(twist + now.hips * m + 0.012 * drift(0.31, 0.53, 0.91), 0, 0);
    const [turned] = this.trunk.follow([0.22 * this.eyes.yaw], dt, 0.34);
    const chest = fromYawPitchRoll(turned - 0.35 * twist + now.turn * m + 0.014 * drift(0.43, 0.71, 1.13), now.lean - 0.02 + 0.008 * drift(0.37, 0.83, 1.31), now.chestTip * m + 0.007 * drift(0.29, 0.61, 1.07));

    const seen = this.#look(dt, thing, since, chest);
    // The head goes part of the way after the eyes, and a little later.
    const share = smoothstep(0.03, 0.3, Math.hypot(seen.yaw, seen.pitch)) * 0.72;
    const [yaw, pitch, tilt] = this.head.follow([seen.yaw * share, Math.min(seen.pitch * share * 0.9, 0.26), -0.1 * seen.yaw], dt, 0.13);
    const turn = [yaw + now.headTurn * m + 0.018 * drift(0.47, 0.79, 1.71), pitch + now.headNod + 0.02 + 0.012 * drift(0.57, 0.97, 1.49), tilt + now.headTilt * m + 0.012 * drift(0.33, 0.67, 1.19)];
    const pose = {
      hips, chest, head: fromYawPitchRoll(...turn), level: new Quaternion(), shift, time, alone: true,
      jaw: 0, gaze: { yaw: clamp(seen.yaw - turn[0], -0.42, 0.42), pitch: clamp(seen.pitch - turn[1], -0.3, 0.3) },
      shapes: { mouthSmileLeft: 0.32 * now.smile + 0.03, mouthSmileRight: 0.3 * now.smile + 0.03, browInnerUp: clamp(-seen.pitch * 1.2, 0, 0.35), eyeSquintLeft: 0.12 * now.smile, eyeSquintRight: 0.12 * now.smile },
    };
    for (const side of ['left', 'right']) pose[side] = { ...this.#arm(side, thing?.tracks[side], since, dt, chest, now.raised), ...this.#leg(side) };
    return pose;
  }

  // Something that was not done for a while.
  #choose() {
    if (!this.left.length) {
      this.left = Object.keys(THINGS);
      for (let i = this.left.length - 1; i > 0; i--) { const j = Math.floor(this.random() * (i + 1)); [this.left[i], this.left[j]] = [this.left[j], this.left[i]]; }
      if (this.left.at(-1) === this.done) this.left.unshift(this.left.pop());
    }
    return (this.done = this.left.pop());
  }

  // Every few seconds the weight goes over to the other leg. `side`: 1 when the left one
  // has to carry it, -1 when the right one has to.
  #stand(dt, side) {
    const wrong = side && Math.sign(this.stance.shift) !== side;
    if ((this.standFor -= dt) > 0 && !wrong) return;
    const others = STANCES.filter((s) => s !== this.stance && (!side || Math.sign(s.shift) === side) && (side || !this.stance.shift || Math.sign(s.shift) !== Math.sign(this.stance.shift)));
    this.stance = others[Math.floor(this.random() * others.length)] ?? STANCES[0];
    this.standFor = 6 + 8 * this.random();
  }

  #leg(side) {
    const m = side === 'left' ? 1 : -1, [x, z, turn] = this.stance[side];
    const v = (a, b, c) => new Vector3(a * m, b, c).normalize();
    return { upperLeg: v(0.05, -1, 0.03), lowerLeg: v(0.02, -1, -0.05), foot: v(Math.sin(turn + 0.12), -Math.tan(0.61), Math.cos(turn + 0.12)), stand: { x, z }, legSeen: 0 };
  }

  // What the eyes rest on, as directions seen from the head when it looks straight ahead.
  #look(dt, thing, since, chest) {
    const { eyes } = this;
    const told = thing?.look.findLast(([t]) => t <= since)?.[1];
    if (told) {
      if (Array.isArray(told)) { this.#leap(told[0] * thing.m, told[1]); eyes.until = this.time + 0.6; return eyes; }
      // One of the hands: they stay on it while it moves.
      const arm = this.arms[(told === 'a') === (thing.side === 'left') ? 'left' : 'right'];
      const p = new Vector3(arm.goal[1] * arm.m, arm.goal[2] + 0.09, arm.goal[3]).addScaledVector(new Vector3(arm.goal[7] * arm.m, arm.goal[8], arm.goal[9]).normalize(), 0.08).applyQuaternion(chest);
      p.y -= 0.24 * this.high; p.z -= 0.09;
      this.#leap(Math.atan2(p.x, p.z), clamp(-Math.atan2(p.y, Math.hypot(p.x, p.z)), -0.3, 0.75));
      eyes.until = this.time + 0.4;
      return eyes;
    }
    if (this.time < eyes.until) return eyes;
    // Mostly at whoever is watching, and between that somewhere else.
    const { random } = this;
    if (Math.hypot(eyes.yaw, eyes.pitch) > 0.12 && random() < 0.72) { this.#leap(0, 0); eyes.until = this.time + 2.2 + 3.6 * random(); } else if (random() < 0.45) {
      this.#leap(eyes.yaw + (random() - 0.5) * 0.12, eyes.pitch + (random() - 0.5) * 0.07); // a small leap
      eyes.until = this.time + 0.5 + 1.4 * random();
    } else { this.#leap((random() < 0.5 ? -1 : 1) * (0.2 + 0.5 * random()), -0.12 + 0.3 * random()); eyes.until = this.time + 0.9 + 2 * random(); }
    return eyes;
  }

  #leap(yaw, pitch) {
    const { eyes } = this;
    if (Math.hypot(yaw - eyes.yaw, pitch - eyes.pitch) > 0.24) this.blink = true;
    eyes.yaw = yaw; eyes.pitch = pitch;
  }

  // Whether the eyes have just gone somewhere else, which makes people blink.
  blinks() { const { blink } = this; this.blink = false; return blink; }

  #arm(side, track, since, dt, chest, raised) {
    const arm = this.arms[side], { m, from, a, b, goal, late, follow } = arm;
    if (track) {
      along(track, since, goal);
      // The hand turns a little after the arm has begun to move, the fingers come last.
      along(track, since - 0.06, late); goal.set(late.subarray(7, 13), 7);
      along(track, since - 0.11, late); goal.set(late.subarray(13, 29), 13);
    } else goal.set(arm.hang);
    const s = follow.follow(goal, dt, 0.055), on = clamp(s[0], 0, 1);
    const v = (i) => new Vector3(s[i] * m, s[i + 1], s[i + 2]);
    // Two bones between the shoulder and the wrist.
    const start = new Vector3(from.x * m, from.y, from.z), at = v(1), line = at.clone().sub(start);
    const far = clamp(line.length(), Math.abs(a - b) + 0.05, 0.995 * (a + b)), ahead = line.normalize();
    const aside = v(4); aside.addScaledVector(ahead, -aside.dot(ahead)).normalize();
    const c = clamp((a * a + far * far - b * b) / (2 * a * far), -1, 1);
    const upper = ahead.clone().multiplyScalar(c).addScaledVector(aside, Math.sqrt(1 - c * c));
    const lower = ahead.clone().multiplyScalar(far).addScaledVector(upper, -a).normalize();
    // Arms that hang keep to the room and not to the chest.
    const yaw = new Quaternion(0, chest.y, 0, chest.w).normalize(), mirror = (p) => new Vector3(p.x * m, p.y, p.z);
    const share = smoothstep(0, 0.5, on);
    const mix = (hung, own) => mirror(hung).applyQuaternion(yaw).lerp(own.applyQuaternion(chest), share).normalize();
    const pinch = clamp(s[29], 0, 1);
    return {
      upperArm: mix(arm.upper, upper), lowerArm: mix(arm.lower, lower), armSeen: on, own: true, lay: clamp(s[30], 0, 1), raised: s[31] + raised,
      reach: share ? at.applyQuaternion(chest) : null, reaches: share,
      hand: on > 0.01 ? handFrame(v(7), v(10)).premultiply(chest) : null, handSure: smoothstep(0.05, 0.8, on),
      fingers: { ...Object.fromEntries(NAMES.map((name, k) => [name, { bends: [...s.subarray(13 + k * 3, 16 + k * 3)], spread: s[25 + k] }])), thumb: null, pinch: [pinch, 0, 0, 0] },
    };
  }
}
