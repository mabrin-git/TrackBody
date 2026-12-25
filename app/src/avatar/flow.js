// Carries the character from one camera picture to the next. Poses come some thirty
// times a second and at uneven intervals, while the display shows up to 165 pictures
// in that time. So the poses are strung on a smooth curve through time, and what is
// drawn is where that curve was a moment ago. It may run a little ahead of the newest
// pose, which saves half of the wait; when the next one turns out to be elsewhere, the
// difference fades without a jolt.
import { Quaternion, Vector3 } from 'three';

const FADE = 0.03; // seconds in which a wrong guess is made good
const AHEAD = 0.04; // seconds by which the curve is drawn out at the most when no pose comes
const LOST = 0.25; // seconds without a pose after which the curve starts anew

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/* What a pose consists of */

const NUMBER = { size: 1, read: (v, to, i) => { to[i] = v; }, write: (from, i) => from[i] };
const SHARE = { ...NUMBER, steady: true }; // never beyond the values it is given
const SPOT = { size: 3, read: (v, to, i) => { v.toArray(to, i); }, write: (from, i) => new Vector3().fromArray(from, i) };
const WAY = { ...SPOT, write: (from, i) => { const v = new Vector3().fromArray(from, i); return v.lengthSq() > 1e-4 ? v.normalize() : v.set(0, -1, 0); } };
const TURN = {
  size: 4, turn: true, read: (q, to, i) => { q.toArray(to, i); },
  write: (from, i) => { const q = new Quaternion().fromArray(from, i); return q.lengthSq() > 1e-4 ? q.normalize() : q.identity(); },
};
const FINGER = { bends: [NUMBER, NUMBER, NUMBER], spread: NUMBER };
const LIMB = {
  upperArm: WAY, lowerArm: WAY, upperLeg: WAY, lowerLeg: WAY, foot: WAY, ankle: SPOT, toes: SPOT, stretch: SPOT, hip: SPOT, knee: SPOT,
  hand: TURN, handSure: SHARE, armSeen: SHARE, legSeen: SHARE, footSeen: SHARE, reach: SPOT, raised: NUMBER, touch: SHARE, gap: SHARE, hidden: SHARE, lay: SHARE, lap: SHARE, prop: SHARE,
  spots: [SPOT, SPOT, SPOT, SPOT, SPOT, SPOT],
  fingers: { index: FINGER, middle: FINGER, ring: FINGER, little: FINGER, thumb: [WAY, WAY, WAY], thumbSure: SHARE, pinch: [SHARE, SHARE, SHARE, SHARE] },
};
const POSE = {
  hips: TURN, chest: TURN, head: TURN, level: TURN, nod: NUMBER, jaw: NUMBER, gaze: { yaw: NUMBER, pitch: NUMBER }, shapesAmount: SHARE,
  shoulders: SPOT, pelvis: SPOT, hipsSeen: SHARE, seat: NUMBER, offset: SPOT, offsetSure: SHARE, viewer: SPOT, eyes: { spot: SPOT, size: NUMBER, sure: SHARE },
  sizes: { neck: NUMBER, torso: NUMBER, leg: NUMBER, shoulders: NUMBER, upperArm: NUMBER, lowerArm: NUMBER, torsoWeight: SHARE, legWeight: SHARE },
  left: LIMB, right: LIMB,
};

const leaves = []; // { at, size, steady, turn } in the order of `known`
let size = 0;
function plan(part) {
  if (part.read) { const node = { ...part, at: size, index: leaves.length }; size += part.size; leaves.push(node); return node; }
  const keys = Object.keys(part);
  return { index: leaves.length, list: Array.isArray(part), keys, parts: keys.map((k) => plan(part[k])) };
}
const PLAN = plan(POSE), SIZE = size;

function pack(node, value, one) {
  if (!node.read) node.keys.forEach((key, i) => pack(node.parts[i], value?.[key], one));
  else if (value !== null && value !== undefined) { one.known[node.index] = 1; node.read(value, one.values, node.at); }
}

// What the plan does not know is taken from `like`.
function unpack(node, values, known, like) {
  if (node.read) return known[node.index] ? node.write(values, node.at) : like;
  if (!known[node.index]) return like;
  const made = node.list ? [] : { ...like };
  node.keys.forEach((key, i) => { made[key] = unpack(node.parts[i], values, known, like?.[key]); });
  return made;
}

// The same pose, but believed by a `share` only: of someone who comes or goes.
export function fade(pose, share) {
  const limb = (l) => ({ ...l, armSeen: (l.armSeen ?? 0) * share, handSure: (l.handSure ?? 0) * share, legSeen: (l.legSeen ?? 0) * share, touch: (l.touch ?? 0) * share, prop: (l.prop ?? 0) * share });
  return { ...pose, shapesAmount: (pose.shapesAmount ?? 0) * share, left: limb(pose.left), right: limb(pose.right) };
}

export class Flow {
  constructor() { this.ahead = 0.5; this.reset(); }

  reset() {
    this.line = []; // the last poses, oldest first
    this.clock = null; // the moment that is drawn, in the time of the pictures
    this.now = null;
    this.lag = null; // how long after its picture a pose arrives
    this.gap = 1 / 30; // between two pictures
    this.off = new Float64Array(SIZE); // what is left of wrong guesses, and how it changes
    this.drift = new Float64Array(SIZE);
    this.value = new Float64Array(SIZE);
    this.speed = new Float64Array(SIZE);
  }

  // How far the curve may run ahead of the newest pose: 0 not at all, which is
  // smoothest, 1 so far that nothing is waited for.
  setHaste(share) { this.ahead = clamp(share, 0, 1); }

  // A `pose` for the picture taken at `time`, known since `now`. Seconds.
  push(pose, time, now) {
    const { line } = this;
    const last = line.at(-1);
    if (last && time <= last.time) return;
    const one = { time, pose, values: new Float64Array(SIZE), slopes: new Float64Array(SIZE), known: new Uint8Array(leaves.length) };
    pack(PLAN, pose, one);

    const gap = last ? time - last.time : 0;
    this.lag = this.lag === null || gap > 1 ? now - time : this.lag + (now - time - this.lag) * 0.1;
    if (gap > 0 && gap < 0.15) this.gap += (gap - this.gap) * 0.1;
    const shown = this.clock !== null;
    if (shown) this.#shown(this.clock);
    if (gap > LOST) line.length = 0;
    for (const { index, at, size: n, turn } of leaves) {
      const before = line.at(-1);
      if (!before) break;
      if (!one.known[index]) { for (let i = at; i < at + n; i++) one.values[i] = before.values[i]; continue; }
      if (!before.known[index]) {
        // Something that has only now come up starts where it is.
        for (const old of line) { for (let i = at; i < at + n; i++) { old.values[i] = one.values[i]; old.slopes[i] = 0; } old.known[index] = 1; }
        for (let i = at; i < at + n; i++) { this.value[i] = one.values[i]; this.speed[i] = 0; }
      } else if (turn) {
        // The same rotation can be written in two ways.
        let dot = 0;
        for (let i = at; i < at + n; i++) dot += one.values[i] * before.values[i];
        if (dot < 0) for (let i = at; i < at + n; i++) one.values[i] *= -1;
      }
    }
    line.push(one);
    if (line.length > 4) line.shift();
    this.#slopes();
    if (!shown) return;
    // From where it is now the character moves over to the new curve.
    const { value, speed, off, drift } = this;
    const was = value.slice(), went = speed.slice();
    this.#curve(this.clock);
    for (const { at, size: n, turn } of leaves) {
      let flip = 1;
      if (turn) { let dot = 0; for (let i = at; i < at + n; i++) dot += was[i] * value[i]; if (dot < 0) flip = -1; }
      for (let i = at; i < at + n; i++) { off[i] = was[i] * flip - value[i]; drift[i] = went[i] * flip - speed[i]; }
    }
  }

  // How fast everything moves at each pose. The newest one has no successor yet.
  #slopes() {
    const { line } = this, n = line.length;
    for (let k = Math.max(n - 2, 0); k < n; k++) {
      const [a, b, c] = [line[k - 1], line[k], line[k + 1]];
      const first = a ? 1 / (b.time - a.time) : 0, second = c ? 1 / (c.time - b.time) : 0;
      const share = a && c ? (b.time - a.time) / (c.time - a.time) : 0;
      const before = !c && a && line[k - 2] ? line[k - 2] : null;
      const older = before ? 1 / (a.time - before.time) : 0, further = before ? 0.5 * (b.time - a.time) / (b.time - before.time) : 0;
      for (const { at, size: m, steady } of leaves) {
        for (let i = at; i < at + m; i++) {
          if (steady || (!a && !c)) { b.slopes[i] = 0; continue; }
          const into = a ? (b.values[i] - a.values[i]) * first : 0, outOf = c ? (c.values[i] - b.values[i]) * second : 0;
          if (a && c) b.slopes[i] = into + (outOf - into) * share;
          else if (c) b.slopes[i] = outOf;
          else b.slopes[i] = into + (before ? (into - (a.values[i] - before.values[i]) * older) * further : 0);
        }
      }
    }
  }

  // Where the curve is at the moment `t`, and how fast it moves there.
  #curve(t) {
    const { line, value, speed } = this;
    const end = line.at(-1);
    if (t >= end.time || line.length < 2) {
      const over = Math.max(t - end.time, 0), left = Math.exp(-over / AHEAD), way = AHEAD * (1 - left);
      for (let i = 0; i < SIZE; i++) { value[i] = end.values[i] + end.slopes[i] * way; speed[i] = end.slopes[i] * left; }
      return end;
    }
    let k = line.length - 2;
    while (k > 0 && line[k].time > t) k--;
    const a = line[k], b = line[k + 1], h = b.time - a.time, u = clamp((t - a.time) / h, 0, 1);
    const u2 = u * u, u3 = u2 * u;
    const p1 = 3 * u2 - 2 * u3, p0 = 1 - p1, m0 = (u3 - 2 * u2 + u) * h, m1 = (u3 - u2) * h;
    const v1 = (6 * u - 6 * u2) / h, w0 = 3 * u2 - 4 * u + 1, w1 = 3 * u2 - 2 * u;
    for (let i = 0; i < SIZE; i++) {
      value[i] = p0 * a.values[i] + p1 * b.values[i] + m0 * a.slopes[i] + m1 * b.slopes[i];
      speed[i] = v1 * (b.values[i] - a.values[i]) + w0 * a.slopes[i] + w1 * b.slopes[i];
    }
    return b;
  }

  // The curve with what is left of wrong guesses.
  #shown(t) {
    const one = this.#curve(t);
    for (let i = 0; i < SIZE; i++) { this.value[i] += this.off[i]; this.speed[i] += this.drift[i]; }
    return one;
  }

  // The pose to be drawn at the moment `now`, or null when there is none.
  at(now) {
    if (!this.line.length) return null;
    const dt = this.now === null ? 0 : clamp(now - this.now, 0, 0.1);
    this.now = now;
    const goal = now - this.lag - this.gap * (1 - this.ahead);
    if (this.clock === null || Math.abs(goal - this.clock) > 0.2) this.clock = goal;
    else { this.clock += dt; this.clock += (goal - this.clock) * (1 - Math.exp(-dt / 0.3)); }
    const { off, drift } = this, left = Math.exp(-dt / FADE);
    for (let i = 0; i < SIZE; i++) {
      const push = drift[i] + off[i] / FADE;
      off[i] = (off[i] + push * dt) * left;
      drift[i] = (drift[i] - push * dt / FADE) * left;
    }
    const one = this.#shown(this.clock);
    return { ...unpack(PLAN, this.value, one.known, one.pose), time: this.clock };
  }
}
