// Turns the tracker's points into a pose for the rig: which way the pelvis,
// chest and head face, where every limb points and how far the fingers bend.
//
// The tracking models judge a person as if the camera looked straight at them.
// Someone at the edge of the picture is therefore reported slightly turned, so
// every part is first rotated by the angle of the line of sight to it. They are
// also poor at telling how far away arms and hands are; depth.js puts that right.
//
// The pose is given in a level frame: y is up in the room, whichever way the
// camera tilts. `level` leads from that frame to camera space.
import { Matrix4, Quaternion, Vector3 } from 'three';
import { OneEuro, focalLength, smoothing } from '../tracking/geometry.js';
import { describeArm, describeBody, describeHead, describePalm, EDGES, placeBody } from '../tracking/depth.js';
import { frame, handFrame } from './rig.js';

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const AHEAD = new Vector3(0, 0, -1);
const JOINTS = {
  left: { shoulder: 11, elbow: 13, wrist: 15, pinky: 17, index: 19, thumb: 21, hip: 23, knee: 25, ankle: 27, heel: 29, toes: 31 },
  right: { shoulder: 12, elbow: 14, wrist: 16, pinky: 18, index: 20, thumb: 22, hip: 24, knee: 26, ankle: 28, heel: 30, toes: 32 },
};
// Everyone's face at rest is another one. This much of a shape may belong to it.
const USUAL = [
  [/^eyeBlink/, 0.3], [/^eyeSquint/, 0.45], [/^eyeWide/, 0.25], [/^browDown/, 0.35], [/^browInnerUp/, 0.4], [/^browOuterUp/, 0.45],
  [/^mouthSmile/, 0.12], [/^mouthFrown/, 0.12], [/^(mouthPress|mouthShrug|mouthRoll|mouthStretch)/, 0.15], [/^(mouthLeft|mouthRight|jawLeft|jawRight)/, 0.1], [/^jawOpen/, 0.06],
];
const FRESH = 0.35; // seconds for which an answer about face or hands still counts
const fresh = (reading, t) => !!reading && t - reading.time / 1000 < FRESH * Math.max(reading.sureness ?? 1, 0.3);
const RELAXED = { bends: [0.28, 0.4, 0.22], spread: 0 };
// Points of a hand that may touch something, for a relaxed hand: thumb to little
// fingertip and the middle of the palm. Metres from the wrist, forwards, towards the
// index finger and out of the palm.
export const SPOTS = [[0.1, 0.055, 0.035], [0.155, 0.025, 0.04], [0.165, 0.002, 0.045], [0.152, -0.02, 0.045], [0.125, -0.042, 0.04], [0.055, 0, 0.012]];
const HAND_POINTS = [4, 8, 12, 16, 20];
const LEAN = 0.7; // how far a camera may be tilted
const MIRRORED = [1, -1, -1, -1, 1, 1]; // what becomes of the left and the upward axis of a body in the mirror
const EYES = new Vector3(0, 0.08, 0.085); // from where the head sits on the neck to between the eyes
const HEAD_AHEAD = 0.03; // how far that place on the neck is in front of the shoulders, usually
const HEAD_STRAYS = { side: 0.025, front: 0.04, deep: 0.035 }; // how far it is from there now and then, and how far off its distance is read
const ASTRAY = 0.12; // seconds for which a hand that was lost is thought to be about where it was
const FASTEST = 7; // metres a second: no hand in front of a camera is quicker,
const SPRING = 130; // nor does it gain more speed than this within a second
// Points at both sides of a face, which keep their distance whatever it does, and how far
// above and in front of the neck they are.
const RULER = [[33, 263, 0.08, 0.07], [234, 454, 0.06, 0.01], [127, 356, 0.08, 0.01]];
const FACE_SPANS = [[33, 263, 0.089], [10, 152, 0.179], [234, 454, 0.144]]; // points of an average face and how far apart they are

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const lerp = (a, b, t) => a + (b - a) * t;

function towards(from, to, amount) {
  if (amount >= 1) return to.clone();
  const q = new Quaternion().setFromUnitVectors(from, to);
  return from.clone().applyQuaternion(new Quaternion().slerp(q, Math.max(amount, 0))).normalize();
}

const shortest = (from, to) => new Quaternion().setFromUnitVectors(from, to);

// Wrists only bend so far.
function bendAtMost(hand, forearm, most) {
  const ahead = X.clone().applyQuaternion(hand);
  const angle = ahead.angleTo(forearm);
  return angle <= most ? hand : hand.clone().premultiply(new Quaternion().slerp(shortest(ahead, forearm), 1 - most / angle));
}

function limit(q, max) {
  const angle = 2 * Math.acos(clamp(Math.abs(q.w), 0, 1));
  return angle > max ? new Quaternion().slerp(q, max / angle) : q;
}

// Rotation from "straight ahead of the camera" to a point of the picture.
function lineOfSight(u, v, width, height) {
  const f = focalLength(width, height);
  const d = new Vector3((u - 0.5) * width / f, -(v - 0.5) * height / f, -1).normalize();
  return new Quaternion().setFromUnitVectors(AHEAD, d);
}

// The One Euro filter for rotations, which may also be kept from turning faster
// than `most` radians per second.
class SteadyTurn {
  constructor(minCutoff, beta, most = Infinity) { this.minCutoff = minCutoff; this.beta = beta; this.most = most; this.value = new Quaternion(); this.time = null; }
  reset() { this.time = null; }
  // What it is attached to has turned, and takes it along.
  carry(q) { this.value.premultiply(q); }
  filter(q, t) {
    const dt = this.time === null ? 1 : t - this.time;
    if (this.time === null || dt > 0.6 || dt < 0) { this.value.copy(q); this.speed = 0; } else if (dt > 0) {
      const angle = this.value.angleTo(q);
      this.speed += (angle / dt - this.speed) * smoothing(dt, 1);
      this.value.slerp(q, Math.min(smoothing(dt, this.minCutoff + this.beta * this.speed), this.most * dt / Math.max(angle, 1e-6)));
    }
    this.time = t;
    return this.value.clone();
  }
}

// How sure we are that a part is being tracked. It sets off gently and arrives gently
// (critically damped), and is as good as there after three times the `seconds`.
class Trust {
  constructor() { this.value = 0; this.speed = 0; this.time = null; }
  update(goal, t, seconds = 0.12) {
    const dt = this.time === null ? 1 : Math.max(t - this.time, 0), rate = 1.58 / seconds;
    this.time = t;
    const off = this.value - goal, pull = this.speed + rate * off, left = Math.exp(-rate * dt);
    const value = goal + (off + pull * dt) * left;
    this.value = clamp(value, 0, 1);
    this.speed = value === this.value ? (this.speed - rate * pull * dt) * left : 0;
    return this.value;
  }
}

// The body model follows every frame but now and then loses a wrist for a moment;
// the hand model is slower and knows exactly where the wrist is. So the wrist
// moves with the body model and is held to the place where the hand model saw it.
class SteadyWrist {
  constructor() { this.path = []; this.off = new Vector3(); this.slip = new Vector3(); this.reading = null; this.hand = null; this.astray = null; this.bend = new Vector3(); }

  // Whether the body model has just taken something else for the hand.
  lost(t) { return typeof this.slipped === 'number' && t - this.slipped < ASTRAY; }

  // `wrist` is given from the middle of the shoulders, which are at `from` in
  // camera space; `sure` says how well the body model sees it, `outside` that it is
  // beyond the edge of the picture. Returns how far to move it. `this.hand` is then the
  // newest reading of the hand worth believing, `this.bend` says how far to move the elbow.
  follow(wrist, elbow, from, t, sure, reading, outside) {
    const { path, off, slip } = this;
    const hand = fresh(this.hand, t) ? this.hand : null;
    const before = path.at(-1);
    const dt = before ? t - before.t : Infinity;
    const slips = before ? before.slips.clone() : new Vector3();
    if (dt > 0.5) {
      path.length = 0;
      for (const v of [off, slip, slips]) v.set(0, 0, 0);
    } else {
      const jump = (o) => before.shown.clone().sub(wrist).sub(o);
      const back = off.clone().sub(slip);
      // The body model had slipped off the wrist and is back on it.
      if (jump(back).lengthSq() < jump(off).lengthSq()) { off.copy(back); slips.sub(slip); slip.set(0, 0, 0); }
      // A quick hand it cannot make out it puts somewhere outside the picture. When it is
      // back inside, it has found the hand again.
      if (this.astray && !outside) { off.sub(slip); slips.sub(slip); slip.set(0, 0, 0); this.slipped = null; }
      const more = jump(off);
      if (hand || !outside) this.astray = null;
      else if (more.length() > 0.03 + 2.5 * dt) this.astray ??= t;
      // A hand that was on its way already may well be quick, but it does not start like that.
      const earlier = path.at(-2), pace = earlier ? dt / (before.t - earlier.t) : 0;
      const odd = pace ? more.clone().addScaledVector(before.wrist.clone().sub(earlier.wrist), pace) : more;
      if (this.astray ? t - this.astray < ASTRAY : hand && Math.min(more.length(), odd.length()) > 0.05 + 4 * dt) {
        // Nobody is that quick: wait for what the hand model says.
        for (const v of [off, slip, slips]) v.add(more);
        this.slipped ??= t;
      } else {
        const less = Math.exp(-dt / 0.3);
        off.z *= less; slip.z *= less;
        // It says nothing. So the person is that quick.
        if (!this.astray && t - this.slipped > 0.09) { off.sub(slip); slip.multiplyScalar(Math.exp(-dt / 0.06)); off.add(slip); }
      }
      if (slip.lengthSq() < 1e-4) this.slipped = null;
    }
    const now = { t, wrist: wrist.clone(), from: from.clone(), sure, forearm: null, slips };
    // How deep the elbow is was judged by the wrist, so it is wrong as well.
    if (before && this.lost(t)) this.bend.copy(before.elbow).sub(elbow); else this.bend.multiplyScalar(Math.exp(-Math.min(dt, 1) / 0.06));
    now.elbow = elbow.clone().add(this.bend);
    path.push(now);
    if (path.length > 30) path.shift();
    if (!hand && !(t - this.astray < ASTRAY)) for (const v of [off, slip]) v.multiplyScalar(Math.exp(-Math.min(dt, 1) / 0.15));
    if (reading && reading !== this.reading) this.#read(reading, slips);
    now.shown = wrist.clone().add(off);
    return off;
  }

  #read(reading, slips) {
    const { off } = this;
    this.reading = reading;
    const then = this.#at(reading.time / 1000);
    if (then) {
      const f = focalLength(reading.width, reading.height);
      const depth = -(then.from.z + then.wrist.z + off.z);
      const x = (reading.image[0] - 0.5) * reading.width / f * depth - then.from.x - then.wrist.x;
      const y = (0.5 - reading.image[1]) * reading.height / f * depth - then.from.y - then.wrist.y;
      // What the body model has slipped since then.
      const since = slips.clone().sub(then.slips);
      // Far from a wrist in plain view there is no hand, only something like one.
      if (then.sure > 0.5 && Math.min(Math.hypot(x, y), Math.hypot(x + since.x - off.x, y + since.y - off.y)) > 0.16) return;
      const share = then.sure > 0.5 ? 0.6 : 0.9;
      off.x += (x + since.x - off.x) * share;
      off.y += (y + since.y - off.y) * share;
      if (!(reading.time / 1000 < this.slipped)) { this.slip.set(0, 0, 0); this.slipped = null; }
    }
    this.hand = reading;
  }

  #at(t) { return this.path.findLast((p) => p.t <= t + 1e-4); }

  // Which way the forearm pointed when a hand was read.
  keepForearm(direction) { const now = this.path.at(-1); if (now) now.forearm = direction.clone(); }
  forearmAt(t) { return this.#at(t)?.forearm ?? null; }
  // How far from the camera the wrist was then.
  depthAt(t) { const p = this.#at(t); return p ? Math.max(-(p.from.z + p.wrist.z), 0.15) : null; }
}

export class Solver {
  constructor() {
    this.setSteadiness(0.5);
    this.reset();
  }

  // 0: quickest and a little nervous, 1: calm and a little late.
  setSteadiness(amount) {
    this.steadiness = amount;
    const slow = lerp(3.2, 0.7, amount), quick = lerp(1.6, 0.45, amount);
    this.filters = {
      body: new OneEuro(99, slow * 0.8, quick * 9),
      picture: new OneEuro(66, slow * 1.6, quick * 30),
      depth: new OneEuro(1, slow * 0.3, quick * 2.4),
      whole: new OneEuro(21, slow * 0.8, quick * 2.4),
      posture: new OneEuro(4, slow * 0.6, quick * 20),
      head: new SteadyTurn(slow, quick * 3),
      left: new OneEuro(63, slow, quick * 26),
      right: new OneEuro(63, slow, quick * 26),
      leftTurn: new SteadyTurn(slow * 1.5, quick * 3, 16),
      rightTurn: new SteadyTurn(slow * 1.5, quick * 3, 16),
    };
  }

  reset() {
    Object.values(this.filters).forEach((f) => f.reset());
    this.trust = {};
    this.tilt = null;
    this.tiltTime = 0;
    this.sizes = null;
    this.last = {};
    this.hand = { left: null, right: null };
    this.wrists = { left: new SteadyWrist(), right: new SteadyWrist() };
    this.closeness = { left: null, right: null };
    this.told = { left: null, right: null }; // what each hand tells about its arm
    this.palms = { left: null, right: null }; // how each hand is turned, as far as the arm tells
    this.swing = { left: null, right: null }; // each arm as it was shown last, and how fast it moved
    this.clear = {}; // when each hand was last seen well
    this.ruler = null; // how large the face is, by which to tell how far away it is
    this.usual = null; // how head and shoulders are held most of the time
    this.usualNod = null; // how far the head is bent most of the time, as the camera sees it
    this.palm = { size: 0.72, seen: 0 }; // of the person's hands, next to what hand.js takes for granted
    this.headTurn = null;
    this.heads = []; // what the network made of the head in the last pictures
    this.faceTurn = null;
    this.headOff = { turn: new Quaternion(), count: 0 }; // how the face model usually differs from it
    this.heading = null; // which way the chest has faced of late
    this.face = null;
    this.usualFace = new Map(); // what the shapes of the face are most of the time
    this.pose = null;
  }

  // Forgets the learned camera tilt, so the present stance becomes "upright".
  straighten() { this.tilt = null; this.tiltTime = 0; this.usualNod = null; }

  #trust(name, goal, t, seconds) { return (this.trust[name] ??= new Trust()).update(goal, t, seconds); }

  // `tracked`: { body, face, left, right, nets } from the tracker, t in seconds.
  // Returns the pose, or null as long as there is nobody to follow.
  update({ body, face, left, right, nets }, t) {
    if (!body) return null;
    const { width, height } = body;
    const seen = (i) => body.image[i * 4 + 3];

    // Everything below works with points in camera space, metres.
    const placed = body.points ? body : placeBody(body);
    const points = placed.points.slice();
    let { place } = placed;
    const whole = place && nets ? this.#whole(placed, body, nets.body, t) : null;
    const depths = place && nets ? this.#deepen(points, placed, body, { left, right }, nets.arm, whole, t) : null;
    if (place) {
      const by = this.#distance(face, body, place, points, depths?.head, whole ? Math.exp(-whole.far) : 1, t);
      place = place.map((v) => v * by);
      points.forEach((v, i) => { points[i] = v * by; });
      this.#alignWithPicture(points, place, body);
      this.#holdWrists(points, place, body, { left, right }, t);
    }
    this.filters.body.filter(points, t);
    const picture = new Float32Array(66);
    for (let i = 0; i < 33; i++) { picture[i * 2] = body.image[i * 4]; picture[i * 2 + 1] = body.image[i * 4 + 1]; }
    this.filters.picture.filter(picture, t);

    const camera = (i) => new Vector3().fromArray(points, i * 3);
    const middle = (a, b) => camera(a).add(camera(b)).multiplyScalar(0.5);
    // The trunk of someone whose head points at the camera hides hips and legs, which are
    // then about where the model supposes them to be.
    const behind = whole ? 0.95 * this.#trust('behind', smoothstep(0.6, 0.85, whole.chest.up.z), t, 0.2) : 0;
    const hipsSeen = this.#trust('hips', Math.min(Math.max(smoothstep(0.25, 0.65, Math.min(seen(23), seen(24))), behind), this.#inside(body, 23, 24)), t, 0.25);

    // Tilt of the camera, learned from how the person holds themselves on average.
    const spine = middle(11, 12).sub(middle(23, 24)).normalize();
    if (whole) spine.copy(whole.chest.up);
    this.#learnTilt(spine, t);
    const level = new Quaternion().setFromAxisAngle(X, this.tilt);
    const unlevel = level.clone().invert();
    const at = (i) => camera(i).applyQuaternion(unlevel);
    const between = (a, b) => at(b).sub(at(a)).normalize();

    // Trunk.
    const across = between(12, 11), span = at(11).distanceTo(at(12));
    let chest, hips;
    if (!whole) {
      const up = towards(Y, spine.clone().applyQuaternion(unlevel), 0.55 + 0.45 * hipsSeen);
      chest = frame(...square(across, up));
      // Shoulders that are not level are partly a trunk that leans and partly one
      // shoulder raised higher than the other.
      const askew = Math.asin(clamp(across.dot(up), -0.6, 0.6)) * lerp(0.8, 0.5, hipsSeen);
      chest.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), askew));
      const hipLine = between(24, 23).lerp(new Vector3().copy(X).applyQuaternion(chest), 1 - 0.85 * hipsSeen).normalize();
      hips = frame(...square(hipLine, towards(Y, up, 0.5)));
    }
    else [chest, hips] = [whole.chest, whole.hips].map(({ left, up }) => frame(...square(left.clone().applyQuaternion(unlevel), up.clone().applyQuaternion(unlevel))));
    hips = chest.clone().multiply(limit(chest.clone().invert().multiply(hips), whole ? 1 : 0.8));
    const uneven = span * across.dot(Y.clone().applyQuaternion(chest)); // one shoulder raised higher than the other
    hips.premultiply(this.#stayBehind(chest, t, 1 - hipsSeen));

    const pose = { hips, chest, level, time: t };
    pose.head = this.#head(face, body, place && nets?.head ? this.#headSeen(placed, body, nets.head) : null, chest, unlevel, seen, t);
    pose.nod = this.#nod(level.clone().multiply(pose.head), fresh(face, t), t);
    this.#expression(face, pose, t);
    const origin = middle(11, 12);
    if (place) {
      pose.eyes = this.#eyes(face, body, picture, place, origin, depths?.head, pose.head, unlevel, t);
      pose.eyes.sure = this.#trust('eyes', fresh(face, t) ? 1 : 0, t, 0.2);
      pose.viewer = new Vector3(...place).add(origin).negate().applyQuaternion(unlevel); // where the camera is, from the middle of the shoulders
    }

    // Limbs. Whatever is out of sight eases into a relaxed stance.
    const facing = yawOnly(chest), stance = yawOnly(hips);
    const legs = this.#legs(body, camera, t, behind);
    for (const side of ['left', 'right']) {
      const m = side === 'left' ? 1 : -1;
      const j = JOINTS[side];
      const { hand } = this.wrists[side];
      const found = fresh(hand, t) ? hand.sureness ?? 1 : 0;
      const handSeen = this.#trust(`${side}Hand`, found, t, 0.1);
      // When both models see the hand, the arm comes at once.
      const there = Math.max(handSeen, found * smoothstep(0.25, 0.5, seen(j.wrist)));
      const elbow = this.#trust(`${side}Elbow`, Math.max(smoothstep(0.15, 0.5, seen(j.elbow)), there * 0.85), t, there > handSeen ? 0.07 : 0.12);
      const wrist = this.#trust(`${side}Wrist`, Math.max(smoothstep(0.2, 0.5, Math.min(seen(j.wrist), seen(j.elbow) + 0.2)) * this.#real(body, side, t), there), t, there > handSeen ? 0.07 : 0.12);
      const relaxed = (x, y, z, q) => new Vector3(x * m, y, z).normalize().applyQuaternion(q);
      const limb = pose[side] = {
        upperArm: towards(relaxed(0.16, -1, 0.02, facing), between(j.shoulder, j.elbow), elbow),
        lowerArm: towards(relaxed(0.06, -1, 0.2, facing), between(j.elbow, j.wrist), wrist),
        hand: null, fingers: null,
      };
      const aside = this.#aside(side, limb, body, at, facing, found, t);
      const palm = place && nets?.palm && wrist > 0.05 ? this.#palmSeen(side, placed, body, nets.palm, t).premultiply(unlevel) : null;
      this.#hand(side, hand, limb, palm, wrist, between, j, unlevel, this.#pressed(side, hand, limb, body, at, unlevel, t), t);
      if (aside.amount > 0.01) limb.hand?.slerp(handFrame(new Vector3(0.1 * m, -1, 0.15), new Vector3(-m, 0, 0.35)).premultiply(facing), aside.amount);
      limb.armSeen = Math.min(elbow, wrist);
      limb.reach = at(j.wrist).sub(at(11).add(at(12)).multiplyScalar(0.5)).add(aside.step);
      this.#touching(side, limb, depths?.gaps[side], handSeen, t);

      const { knee, ankle } = legs[side];
      limb.upperLeg = towards(relaxed(0.05, -1, 0.03, stance), between(j.hip, j.knee), knee);
      limb.lowerLeg = towards(relaxed(0.02, -1, -0.05, stance), between(j.knee, j.ankle), ankle);
      // The foot of a shin that lies on the floor points the same way as the shin.
      const flat = relaxed(0.12, -Math.tan(0.61), 1, stance).lerp(limb.lowerLeg.clone().setY(limb.lowerLeg.y - 0.25), 1 - smoothstep(0.3, 0.7, -limb.lowerLeg.y)).normalize();
      limb.foot = towards(flat, between(j.ankle, j.toes), ankle * smoothstep(0.4, 0.75, seen(j.toes)));
      limb.legSeen = Math.min(knee, ankle);
      limb.footSeen = this.#trust(`${side}Foot`, smoothstep(0.4, 0.75, seen(j.ankle)), t, 0.2); // the ankle itself, not only where it must be
      limb.stretch = at(j.ankle).sub(at(j.hip)); // from the hip to the ankle, in metres of the person
      // Shins that the trunk hides lie on the floor rather than stick up behind it.
      const high = Math.max(limb.lowerLeg.y, 0) * behind * (1 - limb.footSeen);
      if (high > 0.01) {
        limb.stretch.y -= high * at(j.knee).distanceTo(at(j.ankle));
        limb.lowerLeg.setY(limb.lowerLeg.y - high).normalize();
        limb.foot.lerp(limb.lowerLeg.clone().setY(limb.lowerLeg.y - 0.25), Math.min(4 * high, 1)).normalize();
      }
      for (const joint of ['hip', 'knee']) limb[joint] = at(j[joint]).sub(at(11).add(at(12)).multiplyScalar(0.5));
    }

    if (pose.eyes) {
      this.#onLegs(pose, hipsSeen, t);
      this.#onFloor(pose, at, hipsSeen, t);
      for (const side of ['left', 'right']) this.#hide(side, pose, at, t);
      this.#together(pose, t);
      this.#posture(pose, uneven, span, t);
    }
    this.#swift(pose, t);
    this.#placement(pose, body, picture, camera, middle, place, hipsSeen, t);
    return (this.pose = pose);
  }

  // Nobody's hand is somewhere else from one picture to the next. When the model loses a
  // quick one and finds it elsewhere, the arm swings over there, as fast as an arm can.
  #swift(pose, t) {
    const { upperArm: upper, lowerArm: lower } = this.sizes ?? { upperArm: 0.28, lowerArm: 0.25 };
    for (const side of ['left', 'right']) {
      const limb = pose[side], was = this.swing[side], dt = was ? t - was.t : 0;
      const joints = () => { const elbow = limb.upperArm.clone().multiplyScalar(upper); return [elbow, elbow.clone().addScaledVector(limb.lowerArm, lower)]; };
      let [elbow, wrist] = joints(), speed = 0;
      if (dt > 0 && dt < 0.25) {
        const way = Math.max(wrist.distanceTo(was.wrist), 1.3 * elbow.distanceTo(was.elbow)), most = Math.min(FASTEST, was.speed + SPRING * dt) * dt;
        if (way > most) {
          const share = most / way, { arm } = was;
          for (const part of ['upperArm', 'lowerArm']) limb[part] = arm[part].clone().applyQuaternion(new Quaternion().slerp(shortest(arm[part], limb[part]), share)).normalize();
          if (limb.hand && arm.hand) limb.hand = arm.hand.clone().slerp(limb.hand, share);
          if (limb.spots && arm.spots) limb.spots = limb.spots.map((p, k) => arm.spots[k].clone().lerp(p, share));
          limb.reach = arm.reach.clone().lerp(limb.reach, share);
          [elbow, wrist] = joints();
        }
        speed = Math.min(way, most) / dt;
      }
      this.swing[side] = { t, speed, elbow, wrist, arm: { upperArm: limb.upperArm, lowerArm: limb.lowerArm, hand: limb.hand, spots: limb.spots, reach: limb.reach } };
    }
  }

  // How far each knee and ankle can be relied on. `behind`: how far the trunk hides them.
  #legs(body, camera, t, behind) {
    const sides = ['left', 'right'], seen = (i) => smoothstep(0.3, 0.6, body.image[i * 4 + 3]);
    const both = (joint, own) => {
      const inside = sides.map((side) => this.#inside(body, JOINTS[side][joint])), sure = sides.map((side, k) => Math.max(own(side), behind) * inside[k]);
      // A leg hidden by the other one is about where the model supposes it to be.
      return sides.map((side, k) => this.#trust(side + joint, Math.max(sure[k], 0.95 * sure[1 - k] * inside[k]), t, 0.2));
    };
    const knees = both('knee', (side) => seen(JOINTS[side].knee));
    // The knee hides the ankle of a shin that points away from the camera.
    const ankles = both('ankle', (side) => {
      const { knee, ankle } = JOINTS[side];
      return Math.max(seen(ankle), knees[sides.indexOf(side)] * smoothstep(0.35, 0.7, camera(knee).sub(camera(ankle)).normalize().z));
    });
    return { left: { knee: knees[0], ankle: ankles[0] }, right: { knee: knees[1], ankle: ankles[1] } };
  }

  // Hands about as low as feet, knees or seat rest on the floor. Those that carry the body
  // lie flat.
  #onFloor(pose, at, hipsSeen, t) {
    const sides = ['left', 'right'], middle = at(11).add(at(12)).multiplyScalar(0.5).y;
    let floor = Infinity, sure = 0;
    for (const side of sides) {
      const limb = pose[side], j = JOINTS[side], seen = limb.legSeen * hipsSeen;
      sure = Math.max(sure, seen);
      const heel = lerp(0.08, 0.13, smoothstep(0.6, 0.95, -limb.foot.y));
      if (seen > 0.3) floor = Math.min(floor, at(j.hip).y - 0.11, at(j.knee).y - 0.055, at(j.ankle).y - heel);
    }
    // Arms that hold up a trunk which is level reach down to the floor as well.
    const level = smoothstep(0.7, 0.45, Math.abs(Y.clone().applyQuaternion(pose.chest).y));
    if (floor < Infinity) for (const side of sides) floor = lerp(floor, Math.min(floor, at(JOINTS[side].wrist).y - 0.05), level * pose[side].armSeen * smoothstep(0.5, 0.8, -pose[side].lowerArm.y));
    if (floor < Infinity) pose.seat = (at(23).y + at(24).y) / 2 - floor; // how high the hips are above it
    const ahead = Y.clone().applyQuaternion(pose.chest).setY(0);
    for (const side of sides) {
      const limb = pose[side], j = JOINTS[side], wrist = at(j.wrist);
      const fingers = at(j.index).add(at(j.pinky)).multiplyScalar(0.5).sub(wrist);
      const high = limb.reach.y + Math.min(limb.spots ? limb.spots[5].y : 0.6 * fingers.y, 0) + middle - floor;
      limb.prop = this.#trust(`${side}Prop`, sure * limb.armSeen * (1 - limb.lap) * smoothstep(0.24, 0.12, high), t, 0.15);
      const flat = limb.prop * smoothstep(0.35, 0.65, -limb.lowerArm.y);
      if (flat < 0.01) continue;
      const forward = fingers.setY(0).addScaledVector(ahead, 0.04);
      if (forward.lengthSq() < 1e-5) continue;
      const turn = handFrame(forward, Y.clone().cross(forward).multiplyScalar(side === 'left' ? -1 : 1));
      limb.hand = limb.hand ? limb.hand.slerp(turn, flat) : turn;
      limb.handSure = Math.max(limb.handSure, flat);
      for (const finger of ['index', 'middle', 'ring', 'little']) limb.fingers[finger].bends = limb.fingers[finger].bends.map((b) => lerp(b, 0.06, flat));
    }
  }

  // Someone who turns their shoulders leaves the hips behind at first, and then lets
  // them follow. Hips that cannot be seen do as much.
  #stayBehind(chest, t, amount) {
    const now = yawPitchRoll(chest).yaw, before = this.heading;
    const dt = before ? t - before.time : Infinity;
    const slow = dt < 1 ? before.slow + wrap(now - before.slow) * smoothing(dt, 0.13) : now;
    this.heading = { slow, time: t };
    return new Quaternion().setFromAxisAngle(Y, -0.45 * clamp(wrap(now - slow), -1.2, 1.2) * amount);
  }

  // How trunk and legs lie in space, as the camera sees it. The network is asked twice,
  // the second time about the mirror image, in which left and right have changed places.
  // Whatever is outside the picture the body model only makes up, so it is left out.
  #whole(placed, body, net, t) {
    const known = EDGES.map((joints, k) => this.#trust(`edge${k}`, this.#inside(body, ...joints), t, 0.15));
    const [own, other] = [1, -1].map((m) => net.run(describeBody(placed, body, m, known)));
    const n = own.map((v, i) => (v + (i < 12 ? other[i] * MIRRORED[i % 6] : i === 12 ? other[i] : i === 13 ? -other[i] : other[i === 20 ? i : i < 17 ? i + 3 : i - 3])) / 2);
    // Torn between two directions the network gives the short mean of both. Then what was
    // known a moment ago counts for more, and also while the body model sees no shoulders.
    const was = t - (this.last.whole?.t ?? -9) < 0.5 ? this.last.whole.n : n, clear = smoothstep(0.25, 0.6, body.clear ?? 1);
    for (const i of [0, 3, 6, 9]) {
      const long = Math.max(Math.hypot(n[i], n[i + 1], n[i + 2]), 1e-3), sure = was === n ? 1 : clear * smoothstep(0.3, 0.7, long);
      for (let k = i; k < i + 3; k++) n[k] = lerp(was[k], n[k] / long, sure);
    }
    this.filters.whole.filter(n, t);
    this.last.whole = { t, n: n.slice() };
    // Thighs that seem to point a little towards the camera or away from it are most likely
    // those of straight legs.
    for (const i of [14, 17]) n[i] *= n[i] ** 2 / (n[i] ** 2 + 0.004);
    const v = (i) => new Vector3().fromArray(n, i).normalize();
    return { chest: { left: v(0), up: v(3) }, hips: { left: v(6), up: v(9) }, back: n[12], apart: n[13], legs: { left: n.slice(14, 17), right: n.slice(17, 20) }, far: n[20] };
  }

  // Corrects how far elbows, wrists, shoulders, hips and legs are from the camera.
  // A hand that was found tells a good deal about the arm. What it told does not come all
  // at once, and when the hand is lost it holds on for a while, the shorter the more the
  // arm moves.
  #armSeen(side, placed, body, hands, net, t) {
    const other = side === 'left' ? 'right' : 'left', bare = net.run(describeArm(side, placed, body, { [other]: hands[other] }));
    const all = hands[side] ? net.run(describeArm(side, placed, body, hands)) : bare;
    const { shoulder, wrist } = JOINTS[side], at = [0, 1].map((k) => placed.points[wrist * 3 + k] - placed.points[shoulder * 3 + k]);
    const was = this.told[side], dt = was ? t - was.t : 1;
    const gone = hands[side] ? dt / 0.06 : dt / 0.6 + Math.max(Math.hypot(at[0] - (was?.at[0] ?? 0), at[1] - (was?.at[1] ?? 0)) - 0.004, 0) / 0.12;
    const share = dt < 0.5 ? 1 - Math.exp(-gone) : 1;
    const more = bare.map((v, i) => { const now = was?.more[i] ?? 0; return now + (all[i] - v - now) * share; });
    this.told[side] = { t, at, more };
    return bare.map((v, i) => v + more[i]);
  }

  #deepen(points, placed, body, hands, net, whole, t) {
    const z = (i) => points[i * 3 + 2];
    const mid = (z(11) + z(12)) / 2;
    const [left, right] = ['left', 'right'].map((side) => this.#armSeen(side, placed, body, hands, net, t));
    for (const [side, n] of [['left', left], ['right', right]]) {
      const j = JOINTS[side];
      points[j.elbow * 3 + 2] += (mid + n[0] - z(j.elbow)) * this.#inside(body, j.elbow);
      const more = (mid + n[1] - z(j.wrist)) * this.#inside(body, j.wrist);
      for (const i of [j.wrist, j.pinky, j.index, j.thumb]) points[i * 3 + 2] += more;
    }
    // Each arm was looked at alone, so both have their say about the trunk.
    const twist = (left[2] - right[2]) / 2;
    points[11 * 3 + 2] = mid + twist; points[12 * 3 + 2] = mid - twist;
    const seen = this.#inside(body, 23, 24);
    for (const [side, half] of [['left', 0.5], ['right', -0.5]]) {
      const j = JOINTS[side], [thigh, shin, foot] = whole.legs[side], heel = z(j.heel) - z(j.ankle);
      const hip = mid + whole.back + half * whole.apart, knee = hip + thigh, ankle = knee + shin;
      for (const [i, depth] of [[j.hip, hip], [j.knee, knee], [j.ankle, ankle], [j.heel, ankle + heel], [j.toes, ankle + foot]]) points[i * 3 + 2] += (depth - z(i)) * seen;
    }
    return { head: (left[4] + right[4]) / 2, gaps: { left: left.slice(5), right: right.slice(5) } };
  }

  // The model's 3D points stray from the picture by several centimetres, while its
  // 2D points sit right on the joints. So each joint keeps its depth and moves
  // sideways until it is exactly where the picture shows it.
  #alignWithPicture(points, place, body) {
    const { image, width, height } = body;
    const f = focalLength(width, height);
    for (let i = 11; i < 33; i++) {
      const sure = smoothstep(0.3, 0.7, image[i * 4 + 3]) * this.#inside(body, i);
      const depth = -(place[2] + points[i * 3 + 2]);
      if (!sure || depth < 0.15) continue;
      const x = (image[i * 4] - 0.5) * width / f * depth - place[0];
      const y = -(image[i * 4 + 1] - 0.5) * height / f * depth - place[1];
      points[i * 3] += (x - points[i * 3]) * sure;
      points[i * 3 + 1] += (y - points[i * 3 + 1]) * sure;
    }
  }

  #holdWrists(points, place, body, hands, t) {
    const at = (i) => new Vector3().fromArray(points, i * 3);
    const middle = at(11).add(at(12)).multiplyScalar(0.5);
    const from = new Vector3(...place).add(middle);
    for (const side of ['left', 'right']) {
      const j = JOINTS[side];
      const sure = smoothstep(0.4, 0.8, body.image[j.wrist * 4 + 3]) * this.#inside(body, j.wrist);
      const held = this.wrists[side];
      const off = held.follow(at(j.wrist).sub(middle), at(j.elbow).sub(middle), from, t, sure, hands[side], this.#inside(body, j.wrist) < 0.5);
      for (const i of [j.wrist, j.pinky, j.index]) at(i).add(off).toArray(points, i * 3);
      at(j.elbow).add(held.bend).toArray(points, j.elbow * 3);
    }
  }

  // A wrist made out only vaguely is a guess if the elbow is out of the picture, or if it
  // is where the hand of the other arm was found.
  #real(body, side, t) {
    const { image, width, height } = body, j = JOINTS[side], one = side === 'left' ? 'right' : 'left', other = JOINTS[one];
    const far = (a, b) => Math.hypot((image[a * 4] - image[b * 4]) * width, (image[a * 4 + 1] - image[b * 4 + 1]) * height);
    const twin = fresh(this.wrists[one].hand, t) ? 1 - smoothstep(0.2, 0.4, far(j.wrist, other.wrist) / Math.max(far(11, 12), 1)) : 0;
    return Math.max(smoothstep(0.55, 0.85, image[j.wrist * 4 + 3]), this.#inside(body, j.elbow) * (1 - twin));
  }

  // 1 while the joints are inside the picture, 0 when they are well outside.
  #inside(body, ...joints) {
    return Math.min(...joints.map((i) => {
      const u = body.image[i * 4], v = body.image[i * 4 + 1];
      return 1 - smoothstep(0, 0.08, Math.max(-u, u - 1, -v, v - 1));
    }));
  }

  // People hold themselves upright most of the time, so what counts is how the spine is
  // seen for more than half of the last minutes, however far they bend in between.
  // Someone who lies there, or is on all fours, says nothing about the camera.
  #learnTilt(spine, t) {
    const angle = Math.atan2(spine.z, spine.y), upright = smoothstep(0.55, 0.8, Math.hypot(spine.y, spine.z)) * (1 - smoothstep(0.75, 1, Math.abs(angle)));
    const goal = clamp(angle, -LEAN, LEAN), n = 81, step = 2 * LEAN / (n - 1);
    if (this.tilt === null) { this.tilt = goal * upright; this.tiltTime = t; this.leans = new Float64Array(n); }
    const dt = clamp(t - this.tiltTime, 0.001, 0.2) * upright, { leans } = this;
    this.tiltTime = t;
    const x = (goal + LEAN) / step, k = Math.min(Math.floor(x), n - 2), fade = Math.exp(-dt / 60);
    if (dt < 1e-6) return;
    let all = dt;
    for (let i = 0; i < n; i++) all += (leans[i] *= fade);
    leans[k] += dt * (k + 1 - x);
    leans[k + 1] += dt * (x - k);
    let i = 0, left = all * 0.45; // forwards more often than back
    while (i < n - 1 && left > leans[i]) left -= leans[i++];
    const usual = (i - 0.5 + left / Math.max(leans[i], 1e-9)) * step - LEAN;
    this.tilt += (usual - this.tilt) * (1 - Math.exp(-dt / 0.5));
  }

  // How the head is turned, as the camera sees it, going by what the body model marks of
  // it. The network is asked twice, the second time about the mirror image.
  #headSeen(placed, body, net) {
    const [own, other] = [1, -1].map((m) => net.run(describeHead(placed, body, m)));
    const n = own.map((v, i) => (v + other[i] * (i % 3 ? 1 : -1)) / 2);
    const ahead = new Vector3().fromArray(n), up = new Vector3().fromArray(n, 3);
    const x = up.cross(ahead).normalize();
    return frame(x, ahead.normalize().clone().cross(x));
  }

  // The face model knows exactly how a head is turned, as long as it sees the face from
  // the front. The network knows it roughly, but in every picture and from the side as
  // well. So it tells how the head has moved since the face was read, and takes over
  // where the face is lost from sight.
  #head(face, body, rough, chest, unlevel, seen, t) {
    const readable = fresh(face, t), { heads, headOff } = this;
    if (rough && (Math.max(seen(7), seen(8)) < 0.4 || seen(0) < 0.3)) rough = null;
    if (rough) heads.push({ t, turn: rough });
    if (heads.length > 15) heads.shift();
    if (readable && this.last.face !== face) {
      this.last.face = face;
      let u = 0, v = 0;
      for (const i of [1, 33, 263, 152, 10]) { u += face.image[i * 3] / 5; v += face.image[i * 3 + 1] / 5; }
      const own = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(new Matrix4().fromArray(face.matrix)));
      const turn = lineOfSight(u, v, face.width, face.height).multiply(own);
      const then = heads.findLast((h) => h.t <= face.time / 1000 + 1e-4)?.turn ?? null;
      this.faceTurn = { turn, then };
      if (then && new Vector3(0, 0, 1).applyQuaternion(own).z > 0.85) headOff.turn.slerp(limit(then.clone().invert().multiply(turn), 0.3), 1 / Math.min(++headOff.count, 60));
    }
    const held = this.#trust('faceTurn', readable ? 1 : 0, t, readable ? 0.06 : 0.15);
    let head = readable ? this.faceTurn.turn.clone() : null;
    if (rough) {
      const { turn, then } = this.faceTurn ?? {};
      head = rough.clone().multiply(headOff.turn);
      const sight = lineOfSight(body.image[0], body.image[1], body.width, body.height);
      const aside = new Vector3(0, 0, 1).applyQuaternion(head).angleTo(new Vector3(0, 0, 1).applyQuaternion(sight));
      const known = held * (1 - smoothstep(0.7, 1.1, aside));
      if (turn && known) {
        // What little it trembles is not worth following.
        const since = then ? then.clone().invert().multiply(rough) : new Quaternion();
        head.slerp(turn.clone().multiply(new Quaternion().slerp(since, smoothstep(0.03, 0.14, since.angleTo(new Quaternion())))), known);
      }
    }
    if (head) head.premultiply(unlevel);
    const { yaw, pitch, roll } = yawPitchRoll(chest.clone().invert().multiply(head ?? chest));
    // On the back of a head both models now and then imagine a face that looks into
    // the camera. No neck turns that far, and where the ears are is a guess then.
    const away = Math.abs(yawPitchRoll(chest).yaw) > 1.9;
    if (Math.abs(yaw) > 1.9 || (away && !readable)) head = null;
    const sure = this.#trust('head', head ? 1 : 0, t, 0.2);
    if (head) {
      head = chest.clone().multiply(fromYawPitchRoll(clamp(yaw, -1.4, 1.4), clamp(pitch, -0.95, 0.95), clamp(roll, -0.8, 0.8)));
      this.headTurn = this.filters.head.filter(head, t);
    }
    const neutral = yawOnly(chest);
    return this.headTurn ? neutral.slerp(this.headTurn, sure) : neutral;
  }

  // Laid over the person, the head is turned exactly as theirs. A character that stands by
  // itself is to look at the viewer when the person looks at their screen, wherever the
  // camera is and however well its tilt is known. Returns by how much its head has to be
  // nodded for that. `head`: as the camera sees it.
  #nod(head, readable, t) {
    const { yaw, pitch } = yawPitchRoll(head);
    const usual = this.usualNod ??= { value: 0, age: 0, time: t };
    const dt = clamp(t - usual.time, 0, 0.2);
    usual.time = t;
    if (readable && Math.abs(yaw) < 0.5) {
      usual.age += dt;
      usual.value += (clamp(pitch, -0.45, 0.45) - usual.value) * (usual.age > 0.05 ? 1 - Math.exp(-dt / clamp(usual.age, 0.05, 20)) : 1);
    }
    return (this.tilt - 0.85 * usual.value) * lerp(1, 0.5, smoothstep(0.4, 1.3, Math.abs(yaw)));
  }

  // How far away someone is the body model tells by how large they look, and gets it wrong
  // when limbs point at the camera: whoever stretches out both arms seems to step back by a
  // fifth. The network knows of that (`by`). A face stays as large as it is, so if there is
  // one it has the last word. Returns what all lengths have to be multiplied by.
  #distance(face, { image, width, height }, place, points, ahead = 0.02, by, t) {
    const read = -(place[2] + (points[11 * 3 + 2] + points[12 * 3 + 2]) / 2) * by, f = focalLength(width, height);
    const r = this.ruler ??= { long: 0, age: 0, goal: 1, right: 1, face: null, time: t, reads: [] };
    const dt = clamp(t - r.time, 0, 0.2);
    r.time = t;
    // With it where nose and ears are in the picture.
    r.reads.push({ t, read, spot: [0, 1].map((k) => (image[k] + image[7 * 4 + k] + image[8 * 4 + k]) / 3 * (k ? height : width) / f) });
    if (r.reads.length > 8) r.reads.shift();
    // How much the top of the head and the face point at the camera.
    const [top, front] = [Y, new Vector3(0, 0, 1)].map((v, i) => (this.pose ? v.clone().applyQuaternion(this.pose.head).applyQuaternion(this.pose.level).z : i));
    const sure = fresh(face, t) ? smoothstep(0.35, 0.7, front) : 0;
    if (sure && face !== r.face) {
      const when = face.time / 1000, at = (i, k) => face.image[i * 3 + k];
      const near = r.reads.reduce((a, b, i) => (Math.abs(b.t - when) < Math.abs(r.reads[a].t - when) ? i : a), 0), then = r.reads[near].read;
      let wide = 0, off = 0;
      for (const [a, b, up, out] of RULER) {
        const w = Math.hypot((at(a, 0) - at(b, 0)) * width, (at(a, 1) - at(b, 1)) * height, (at(a, 2) - at(b, 2)) * width) / f;
        wide += w; off += w * (ahead + up * top + out * front);
      }
      // Next to nothing is learnt of the size of the face while a limb points at the camera.
      const mid = (points[11 * 3 + 2] + points[12 * 3 + 2]) / 2, out = Math.max(...[13, 14, 15, 16, 25, 26].map((i) => Math.abs(points[i * 3 + 2] - mid)));
      // One that moves is blurred and seems larger, by up to a third at a metre a second.
      const gone = r.face ? Math.max(when - r.face.time / 1000, 0.01) : 9;
      const spot = [(at(234, 0) + at(454, 0)) / 2 * width / f, (at(234, 1) + at(454, 1)) / 2 * height / f];
      const speed = (a, b, time) => Math.hypot(a[0] - b[0], a[1] - b[1]) * then / Math.max(time, 0.01);
      let quick = gone < 0.3 ? speed(spot, r.spot, gone) : 0;
      for (const i of [near, near + 1]) if (r.reads[i - 1] && r.reads[i]) quick = Math.max(quick, speed(r.reads[i].spot, r.reads[i - 1].spot, r.reads[i].t - r.reads[i - 1].t));
      const calm = 1 / (1 + (quick / 0.3) ** 6);
      const past = r.face ? Math.min(gone, 0.2) * sure * calm / (1 + (out / 0.3) ** 4) : 0;
      r.face = face; r.spot = spot;
      r.age += past;
      const long = wide * then - off;
      r.long += (long - r.long) * (r.long ? 1 - Math.exp(-past / clamp(r.age, 0.05, 40)) : 1);
      r.goal += (clamp((r.long + off) / (wide * then), 0.7, 1.4) - r.goal) * calm;
      r.goal += (1 - r.goal) * (1 - calm) * (1 - Math.exp(-Math.min(gone, 0.2) / 2));
    }
    r.right += (lerp(1, r.goal, this.#trust('ruler', sure, t, 0.5)) - r.right) * (1 - Math.exp(-dt / 0.1));
    return r.right * by;
  }

  // Where the eyes are, from the middle of the shoulders, and how large the face is:
  // 1 stands for an average one. For touching a face where the person touches theirs.
  #eyes(face, body, picture, place, origin, depth = 0.02, head, unlevel, t) {
    const { width, height } = body;
    const f = focalLength(width, height);
    const last = this.last.eyes ??= { size: 1, x: 0, y: 0, age: 0 };
    // Between the eyes, 8 cm above and in front of where the head sits on the neck.
    const front = EYES.clone().applyQuaternion(head).applyQuaternion(unlevel.clone().invert());
    const far = Math.max(-(place[2] + origin.z + depth + front.z), 0.2);
    const u = (picture[2 * 2] + picture[5 * 2]) / 2, v = (picture[2 * 2 + 1] + picture[5 * 2 + 1]) / 2;
    if (fresh(face, t) && face !== last.face) {
      last.face = face;
      const k = 1 / Math.min(++last.age, 12);
      const at = (i, k2) => face.image[i * 3 + k2];
      const size = FACE_SPANS.reduce((s, [a, b, span]) => s + Math.hypot((at(a, 0) - at(b, 0)) * width, (at(a, 1) - at(b, 1)) * height, (at(a, 2) - at(b, 2)) * width) / span / 3, 0) * far / f;
      last.size += (clamp(size, 0.6, 1.5) - last.size) * k;
      // The body model marks the eyes a little off, always the same way.
      const x = (at(33, 0) + at(263, 0)) / 2 - (body.image[2 * 4] + body.image[5 * 4]) / 2, y = (at(33, 1) + at(263, 1)) / 2 - (body.image[2 * 4 + 1] + body.image[5 * 4 + 1]) / 2;
      if (Math.hypot(x * width, y * height) * far / f < 0.05) { last.x += (x - last.x) * k; last.y += (y - last.y) * k; }
    }
    const spot = new Vector3((u + last.x - 0.5) * width / f * far, -(v + last.y - 0.5) * height / f * far, -far);
    return { spot: spot.sub(new Vector3(...place)).sub(origin).applyQuaternion(unlevel), size: last.size };
  }

  // Where the head sits on the neck, from the middle of the shoulders, and by how much
  // each shoulder is raised next to what is usual for this person. All in metres.
  #posture(pose, uneven, span, t) {
    const { eyes, chest, head, left, right, viewer } = pose;
    const unchest = chest.clone().invert();
    const joint = eyes.spot.clone().sub(EYES.clone().multiplyScalar(eyes.size).applyQuaternion(head)).applyQuaternion(unchest);
    // What the picture shows is certain, how far away the head is far less so. Along the
    // line of sight it is where a head is most likely to be: in the middle and a little ahead.
    const sight = viewer.clone().sub(eyes.spot).normalize().applyQuaternion(unchest);
    const { side, front, deep } = HEAD_STRAYS;
    joint.addScaledVector(sight, -(joint.x * sight.x / side ** 2 + (joint.z - HEAD_AHEAD) * sight.z / front ** 2) / (1 / deep ** 2 + (sight.x / side) ** 2 + (sight.z / front) ** 2));
    const usual = this.usual ??= { x: 0, y: 0.48 * span, z: HEAD_AHEAD, uneven: 0, age: 0, time: t };
    const dt = clamp(t - usual.time, 0, 0.2);
    usual.time = t;
    usual.age += dt;
    const learn = (seconds) => 1 - Math.exp(-dt / Math.min(seconds, usual.age + 0.3));
    // Shoulders are raised for a while; the neck is not longer than usual for long.
    usual.y += (joint.y - usual.y) * (joint.y > usual.y ? learn(1) : learn(12));
    usual.x += (clamp(joint.x, -0.03, 0.03) - usual.x) * learn(20);
    usual.z += (clamp(joint.z, 0, 0.06) - usual.z) * learn(20);
    usual.uneven += (clamp(uneven, -0.02, 0.02) - usual.uneven) * learn(20);

    // Seen from the side, there is no telling.
    const { yaw } = yawPitchRoll(chest);
    const sure = 1 - smoothstep(0.45, 0.9, Math.abs(yaw));
    // A neck that leans is not as high either.
    const both = Math.max(usual.y - joint.y - ((joint.x - usual.x) ** 2 + (joint.z - usual.z) ** 2) / 0.22 - 0.004, 0);
    const now = new Float32Array([clamp(joint.x, -0.08, 0.08), clamp(joint.z, -0.04, 0.12), both * sure, (uneven - usual.uneven) / 2 * sure]);
    this.filters.posture.filter(now, t);
    pose.offset = new Vector3(now[0], 0, now[1]);
    pose.offsetSure = eyes.sure * (1 - smoothstep(1.3, 1.9, Math.abs(yaw)));
    left.raised = clamp(now[2] + now[3], -0.02, 0.08);
    right.raised = clamp(now[2] - now[3], -0.02, 0.08);
  }

  // A hand below the lower edge of the picture is where the model takes it to be, mostly in
  // the lap. Someone who stands has it on the thigh of its own side, not in the middle.
  #aside(side, limb, body, at, facing, found, t) {
    const j = JOINTS[side], m = side === 'left' ? 1 : -1;
    const lowest = Math.max(...[j.wrist, j.pinky, j.index].map((i) => body.image[i * 4 + 1]));
    const away = this.#trust(`${side}Away`, smoothstep(0.9, 0.97, lowest) * (1 - found) * (1 - this.#inside(body, 25, 26)), t, 0.2);
    const low = at(j.wrist).sub(at(11).add(at(12)).multiplyScalar(0.5)).applyQuaternion(facing.clone().invert());
    const amount = away * smoothstep(-0.12, -0.26, low.y), step = new Vector3(m * amount * Math.max(0.17 - low.x * m, 0), 0, 0).applyQuaternion(facing);
    limb.lowerArm.multiplyScalar(at(j.elbow).distanceTo(at(j.wrist))).add(step).normalize();
    return { amount, step };
  }

  // Which places of a hand may touch something, and how near they are to it.
  #touching(side, limb, gaps, handSeen, t) {
    limb.spots = null;
    limb.touch = 0;
    limb.gap = 0.2;
    if (!limb.hand) return;
    const own = this.hand[side], m = side === 'left' ? 1 : -1;
    const held = this.trust[`${side}Held`]?.value ?? 0;
    limb.spots = SPOTS.map(([x, y, z], k) => {
      const usual = new Vector3(x, y, z * m);
      if (own) usual.lerp(own.spots[k], held);
      return usual.applyQuaternion(limb.hand); // from the wrist
    });
    if (!gaps) return;
    const c = this.closeness[side];
    const near = c && this.wrists[side].lost(t) ? c.near : Math.min(...gaps.subarray(0, 6));
    const dt = c ? t - c.t : 1;
    const now = this.closeness[side] = c && dt < 0.5 && dt >= 0 ? c : { near, speed: 1, touch: false, reach: limb.reach.clone() };
    if (dt > 0) {
      // Hands that touch something rest there, or stroke along slowly.
      const speed = now.reach.distanceTo(limb.reach) / Math.max(dt, 1e-3);
      now.speed += (speed - now.speed) * (1 - Math.exp(-dt / 0.12));
      now.near += (near - now.near) * (1 - Math.exp(-dt / 0.09));
      now.reach.copy(limb.reach);
      now.t = t;
    }
    const gap = now.near + lerp(-0.02, 0.03, smoothstep(0.08, 0.7, now.speed));
    now.touch = gap < (now.touch ? 0.1 : 0.07);
    limb.gap = now.touch ? 0 : Math.max(gap - 0.03, 0.02);
    limb.touch = this.#trust(`${side}Touch`, now.touch ? limb.armSeen : 0, t, 0.08);
  }

  // Hands that lie on a thigh or a knee: the network that tells how near a hand is to
  // something knows nothing about legs.
  #onLegs(pose, hipsSeen, t) {
    const across = X.clone().applyQuaternion(yawOnly(pose.hips));
    for (const side of ['left', 'right']) {
      const limb = pose[side];
      let best = 0;
      for (const leg of limb.spots ? [pose.left, pose.right] : []) {
        const sure = leg.legSeen * hipsSeen;
        if (sure < 0.05) continue;
        const palm = limb.reach.clone().add(limb.spots[5]), sight = pose.viewer.clone().sub(palm).normalize();
        const line = leg.knee.clone().sub(leg.hip), off = palm.sub(leg.hip);
        // The distance from the camera counts for less: it is little more than a guess.
        const flat = (v) => v.clone().addScaledVector(sight, -0.6 * v.dot(sight)), way = flat(line);
        off.addScaledVector(line, -clamp(flat(off).dot(way) / Math.max(way.lengthSq(), 1e-4), 0, 1.1));
        // On its upper side, or on the front of someone who stands.
        const front = line.clone().cross(across).addScaledVector(Y, 0.1 * line.length()).normalize(), deep = off.dot(sight);
        const lies = smoothstep(-0.02, 0.05, off.dot(front)) * smoothstep(0.34, 0.24, Math.abs(deep));
        best = Math.max(best, sure * lies * smoothstep(0.22, 0.16, off.addScaledVector(sight, -deep).length()));
      }
      // An arm that just hangs down beside a leg does not lie on it.
      best *= smoothstep(0.1, 0.2, limb.reach.clone().applyQuaternion(pose.chest.clone().invert()).z);
      limb.lap = this.#trust(`${side}Lap`, best * limb.armSeen * smoothstep(0.8, 0.25, this.closeness[side]?.speed ?? 1), t, 0.12);
      limb.touch = Math.max(limb.touch, limb.lap);
    }
  }

  // A hand that is over the head in the picture and yet cannot be found there is behind it.
  // So is one that the arm leads to behind the back or the neck.
  #hide(side, pose, at, t) {
    const limb = pose[side], j = JOINTS[side], m = side === 'left' ? 1 : -1;
    const { eyes, head, chest } = pose, size = eyes.size;
    const middle = at(11).add(at(12)).multiplyScalar(0.5);
    const inHead = (p) => p.clone().sub(eyes.spot).applyQuaternion(head.clone().invert()).divideScalar(size).add(new Vector3(0, 0, 0.085)); // from the middle of the head
    const wrist = inHead(limb.reach), palm = inHead(at(j.pinky).add(at(j.index)).multiplyScalar(0.5).sub(middle));
    const last = this.last[side];
    if (last && last.sure > 0.75 && last.label === (side === 'left' ? 'Left' : 'Right')) this.clear[side] = last.time / 1000;
    const lost = t - (this.clear[side] ?? -9);
    const low = limb.reach.clone().applyQuaternion(chest.clone().invert());
    const over = smoothstep(0.125, 0.085, Math.abs(palm.x)) * smoothstep(-0.2, -0.14, palm.y) * smoothstep(0.17, 0.12, palm.y) * smoothstep(0.1, 0.04, wrist.z);
    const behind = smoothstep(-0.02, -0.07, low.z) * smoothstep(0.26, 0.2, Math.abs(low.x)) * smoothstep(0.35, 0.2, low.y);
    const goal = smoothstep(0.2, 0.35, lost) * Math.max(over, behind) * limb.armSeen;
    const hidden = limb.hidden = this.#trust(`${side}Hidden`, goal, t, 0.12);
    limb.lay = hidden;
    if (hidden < 0.01) return;
    const high = smoothstep(-0.05, 0.05, low.y); // at the head or the neck, not at the back
    const inRoom = (v) => v.applyQuaternion(head);
    limb.reach.add(inRoom(new Vector3(0, 0, Math.min(-0.1 - wrist.z, 0) * size * hidden * high)));
    limb.reach.add(new Vector3(0, 0, Math.min(-0.13 - low.z, 0) * hidden * (1 - high)).applyQuaternion(chest));
    // The elbow stays where the picture shows it, as far away as suits the arm.
    const shoulder = at(j.shoulder).sub(middle), elbow = at(j.elbow).sub(middle), { sizes } = this.pose ?? {};
    if (sizes) {
      const ray = elbow.clone().sub(pose.viewer).normalize(), e = new Vector3(), ahead = new Vector3(0, 0, 1).applyQuaternion(chest);
      let best = 0, least = Infinity;
      for (let d = -0.2; d < 0.205; d += 0.01) {
        e.copy(elbow).addScaledVector(ray, d);
        const off = (e.distanceTo(shoulder) - sizes.upperArm) ** 2 + (e.distanceTo(limb.reach) - sizes.lowerArm) ** 2 * high + 0.03 * d * d + 0.1 * (e.dot(ahead) + 0.1 * (1 - high)) ** 2;
        if (off < least) { least = off; best = d; }
      }
      elbow.addScaledVector(ray, best * hidden);
      limb.upperArm = elbow.clone().sub(shoulder).normalize();
      // The trunk hides how far a forearm goes on behind it, not which way.
      const way = limb.reach.clone().sub(elbow), more = sizes.lowerArm / Math.max(way.length(), 0.05) - 1;
      if (more > 0) limb.reach.addScaledVector(way, more * hidden * (1 - high));
    }
    limb.lowerArm = limb.reach.clone().sub(elbow).normalize();
    for (const finger of ['index', 'middle', 'ring', 'little']) {
      const f = limb.fingers[finger];
      f.bends = f.bends.map((b, i) => lerp(b, RELAXED.bends[i], hidden));
      f.spread *= 1 - hidden;
    }
    limb.fingers.pinch = limb.fingers.pinch.map((p) => p * (1 - hidden));
    // The palm lies on the back of the head, with the thumb down, or the back of the hand
    // on that of the trunk.
    const turn = handFrame(new Vector3(-m, -0.4, -0.1), Y).premultiply(chest).slerp(handFrame(inRoom(new Vector3(-m, 0.25, -0.12)), inRoom(new Vector3(0, -1, 0.1))), high);
    limb.hand = limb.hand ? limb.hand.slerp(turn, hidden) : turn;
  }

  // Palms that face each other with next to nothing between them are pressed together.
  // Each hand was read alone, and a few centimetres or degrees would make them cross.
  #together({ left, right, viewer }, t) {
    const facing = (limb, m) => new Vector3(0, 0, m).applyQuaternion(limb.hand);
    let amount = 0, one, two, apart;
    if (left.spots && right.spots) {
      [one, two] = [facing(left, 1), facing(right, -1)];
      apart = left.reach.clone().add(left.spots[5]).sub(right.reach).sub(right.spots[5]);
      const sight = viewer.clone().sub(left.reach).normalize();
      const off = apart.clone().addScaledVector(sight, -0.6 * apart.dot(sight)).length();
      amount = smoothstep(0.35, 0.75, -one.dot(two)) * smoothstep(0.1, 0.055, off) * Math.min(left.armSeen, right.armSeen);
    }
    amount = this.#trust('together', amount, t, 0.07);
    if (amount < 0.01 || !one) return;
    const across = two.sub(one).normalize(); // from the right hand to the left one
    const middle = left.reach.clone().add(left.spots[5]).add(right.reach).add(right.spots[5]).multiplyScalar(0.5);
    const ahead = [left, right].map((limb) => X.clone().applyQuaternion(limb.hand));
    ahead.forEach((v) => v.addScaledVector(across, -v.dot(across)).normalize());
    // Hands that lie across each other stay that way.
    const along = smoothstep(1.1, 0.6, ahead[0].angleTo(ahead[1]));
    const common = ahead[0].clone().add(ahead[1]).normalize();
    [left, right].forEach((limb, k) => {
      const x = ahead[k].lerp(common, along).normalize(), z = across.clone().negate();
      const turn = frame(x, z.clone().cross(x), z);
      const was = limb.hand.clone();
      limb.hand.slerp(turn, amount);
      const more = limb.hand.clone().multiply(was.invert());
      const palm = limb.spots[5].clone();
      limb.spots = limb.spots.map((p) => p.clone().applyQuaternion(more));
      // Each palm on its own side of where they meet.
      const goal = middle.clone().addScaledVector(across, k ? -0.004 : 0.004).sub(limb.spots[5]);
      const now = limb.reach.clone().add(palm).sub(limb.spots[5]);
      limb.reach.copy(now.lerp(goal, amount));
    });
    left.pressed = right.pressed = amount;
  }

  #expression(face, pose, t) {
    const readable = fresh(face, t);
    const amount = this.#trust('face', readable ? 1 : 0, t, 0.2);
    if (readable && face !== this.face?.from) this.face = this.#readFace(face, this.face);
    pose.shapes = null; pose.jaw = 0; pose.gaze = { yaw: 0, pitch: 0 };
    if (!this.face || amount < 0.02) return;
    const { shapes, yaw, pitch } = this.face;
    pose.shapes = shapes;
    pose.shapesAmount = amount;
    pose.jaw = smoothstep(0.03, 0.75, shapes.jawOpen) * amount;
    pose.gaze.yaw = yaw * amount;
    pose.gaze.pitch = pitch * amount;
  }

  // What a new look at the face says, apart from what is usual for this person.
  #readFace(face, before) {
    const s = face.shapes, dt = before ? clamp((face.time - before.from.time) / 1000, 0, 0.5) : 0;
    const shapes = {};
    for (const [name, value] of Object.entries(s)) {
      const most = USUAL.find(([re]) => re.test(name))?.[1];
      const calm = most ? this.#usually(name, value, dt, 0, most) : 0;
      shapes[name] = clamp((value - calm) / (1 - calm), 0, 1);
    }
    // Lids are quicker than the camera: what they are about to do counts. And they
    // close together, unless one of them clearly does not.
    const next = (name) => shapes[name] + 0.8 * clamp(before ? shapes[name] - before.lids[name] : 0, -0.4, 0.4);
    const lids = { eyeBlinkLeft: shapes.eyeBlinkLeft, eyeBlinkRight: shapes.eyeBlinkRight };
    const left = next('eyeBlinkLeft'), right = next('eyeBlinkRight'), apart = Math.sign(left - right) * Math.max(Math.abs(left - right) - 0.12, 0) * 0.65;
    shapes.eyeBlinkLeft = clamp((left + right) / 2 + apart, 0, 1);
    shapes.eyeBlinkRight = clamp((left + right) / 2 - apart, 0, 1);
    // People look at the screen and not at the camera above it.
    const yaw = (s.eyeLookOutLeft + s.eyeLookInRight - s.eyeLookInLeft - s.eyeLookOutRight) / 2 * 0.42;
    const pitch = (s.eyeLookDownLeft + s.eyeLookDownRight - s.eyeLookUpLeft - s.eyeLookUpRight) / 2 * 0.3;
    return { from: face, shapes, lids, yaw: yaw - this.#usually('yaw', yaw, dt, -0.1, 0.1), pitch: pitch - this.#usually('pitch', pitch, dt, -0.12, 0.16) };
  }

  // The middle of all values so far: one that is above it as often as below.
  #usually(name, value, dt, least, most) {
    const known = this.usualFace.get(name) ?? { value: 0, time: 0 };
    known.time += dt;
    const wanted = clamp(value, least, most);
    const step = known.time < 2 ? Math.max(dt, 0.02) / Math.max(known.time, 0.1) * Math.abs(wanted - known.value) : 0.02 * dt;
    known.value += clamp(wanted - known.value, -step, step);
    this.usualFace.set(name, known);
    return known.value;
  }

  // A hand that cannot be found although it has to be right beside the other one is
  // taken to be pressed against it: hands in prayer, clapping, clasped.
  #pressed(side, hand, limb, body, at, unlevel, t) {
    const n = side === 'left' ? 'right' : 'left', j = JOINTS[side];
    const other = this.wrists[n].hand, own = this.hand[n];
    const unsure = 1 - (fresh(hand, t) ? hand.sureness ?? 1 : 0);
    let amount = 0;
    if (unsure > 0.1 && fresh(other, t) && own) {
      const { width, height, image } = body;
      const cm = 100 * other.depth * this.palm.size / focalLength(width, height);
      const middle = (k) => (image[j.pinky * 4 + k] + image[j.index * 4 + k]) / 2 - [5, 9, 13, 17].reduce((s, i) => s + other.image[i * 3 + k] / 4, 0);
      amount = smoothstep(17, 10, Math.hypot(middle(0) * width, middle(1) * height) * cm) * unsure;
    }
    amount = this.#trust(`${side}Pressed`, amount, t, 0.12);
    if (amount < 0.02 || !own) return null;
    // Palm against palm, each on its own arm: it reaches for where the other hand is.
    const turn = unlevel.clone().multiply(own.turn);
    const ahead = X.clone().applyQuaternion(turn);
    const way = at(JOINTS[n].wrist).addScaledVector(ahead, 0.11).sub(at(j.wrist)).setZ(0);
    const far = smoothstep(0.03, 0.08, way.length());
    const meets = ahead.clone().addScaledVector(way.normalize(), 2 * far).normalize();
    turn.premultiply(shortest(ahead, meets));
    // Unless it was turned quite another way when it was last seen.
    const before = this.hand[side], age = this.last[side] ? t - this.last[side].time / 1000 : Infinity;
    if (before && age < 3) {
      const was = unlevel.clone().multiply(before.turn).premultiply(shortest(before.forearm, limb.lowerArm));
      amount *= 1 - Math.exp(-age / 1.5) * smoothstep(0.8, 1.4, was.angleTo(turn));
    }
    return { amount, turn, fingers: own.fingers };
  }

  // How a hand is turned that is too small to be read, or too blurred.
  #palmSeen(side, placed, body, net, t) {
    const m = side === 'left' ? 1 : -1, was = this.palms[side], fits = was && t - was.t < 0.5;
    if (!fits || !this.wrists[side].lost(t)) {
      const now = net.run(describePalm(side, placed, body)), share = fits ? 1 - Math.exp(-(t - was.t) / 0.08) : 1;
      this.palms[side] = { t, turn: fits ? was.turn.map((v, i) => lerp(v, now[i], share)) : Array.from(now) };
    }
    const [x, y, z, u, v, w] = this.palms[side].turn;
    return handFrame(new Vector3(x * m, y, z), new Vector3(u * m, v, w));
  }

  #hand(side, hand, limb, rough, wristSeen, between, j, unlevel, pressed, t) {
    const forearm = limb.lowerArm;
    const wrist = this.wrists[side];
    if (hand && this.last[side] !== hand) {
      const before = this.hand[side], apart = this.last[side] ? (hand.time - this.last[side].time) / 1000 : Infinity;
      this.last[side] = hand;
      this.hand[side] = { ...this.#readHand(side, hand, wrist.depthAt(hand.time / 1000)), forearm: wrist.forearmAt(hand.time / 1000) ?? forearm.clone() };
      if (before && apart < 0.3) this.#weigh(side, hand, before, this.hand[side], unlevel, apart);
    }
    const own = this.hand[side];
    const readable = fresh(hand, t);
    // Lost from sight for a moment, a hand stays the way it was on its arm.
    const held = this.#trust(`${side}Held`, readable ? hand.sureness ?? 1 : 0, t, readable ? 0.1 : 0.4);
    // Without a clear view of the hand the body model still knows roughly how it is turned.
    if (!rough && wristSeen > 0.05) {
      const forward = between(j.wrist, j.index).add(between(j.wrist, j.pinky));
      const across = between(j.pinky, j.index);
      if (forward.lengthSq() > 0.1 && forward.clone().normalize().cross(across).length() > 0.2) rough = handFrame(forward, across);
    }
    const seen = own ? unlevel.clone().multiply(own.turn).premultiply(shortest(own.forearm, forearm)) : null;
    let goal = seen && rough ? rough.slerp(seen, held) : held > 0.05 ? seen : rough;
    const like = pressed?.amount ?? 0;
    if (like) goal = goal ? goal.clone().slerp(pressed.turn, like) : pressed.turn;
    const steady = this.filters[`${side}Turn`];
    if (this.last[`${side}Forearm`]) steady.carry(shortest(this.last[`${side}Forearm`], forearm));
    this.last[`${side}Forearm`] = forearm.clone();
    wrist.keepForearm(forearm);
    limb.handSure = this.#trust(`${side}Turned`, goal ? 1 : 0, t, 0.2);
    limb.hand = goal ? steady.filter(bendAtMost(goal, forearm, 1.35), t) : limb.handSure > 0.02 ? steady.value.clone() : null;

    limb.fingers = {};
    for (const finger of ['index', 'middle', 'ring', 'little']) {
      const f = own?.fingers[finger], g = pressed?.fingers[finger];
      limb.fingers[finger] = {
        bends: RELAXED.bends.map((b, i) => lerp(f ? lerp(b, f.bends[i], held) : b, g ? g.bends[i] : b, like)),
        spread: lerp(f ? f.spread * held : 0, g ? g.spread : 0, like),
      };
    }
    limb.fingers.thumb = own?.fingers.thumb ?? null;
    limb.fingers.thumbSure = held;
    limb.fingers.pinch = [0, 1, 2, 3].map((k) => this.#trust(`${side}Pinch${k}`, (readable && own?.pinch?.[k]) || 0, t, 0.05));
  }

  // A blurred hand is now and then misread: turned over, with the thumb for the little
  // finger. The model gives itself away then: it is not sure whether it sees a left or a
  // right hand, or takes it for the other one. And nobody turns a hand over in an instant.
  #weigh(side, hand, before, now, unlevel, apart) {
    const own = hand.label === (side === 'left' ? 'Left' : 'Right');
    const was = before.turn.clone().premultiply(unlevel).premultiply(shortest(before.forearm, now.forearm)).premultiply(unlevel.clone().invert());
    const far = was.angleTo(now.turn), most = 0.5 + 14 * apart;
    const share = Math.min(own ? lerp(0.5, 1, smoothstep(0.55, 0.85, hand.sure)) : 0.4, far > most ? most / far : 1);
    if (share > 0.99) return;
    now.turn = was.slerp(now.turn, share);
    const { fingers } = now, old = before.fingers;
    for (const name of ['index', 'middle', 'ring', 'little']) {
      fingers[name].bends = fingers[name].bends.map((b, i) => lerp(old[name].bends[i], b, share));
      fingers[name].spread = lerp(old[name].spread, fingers[name].spread, share);
    }
    fingers.thumb = fingers.thumb.map((d, i) => old.thumb[i].clone().lerp(d, share).normalize());
    now.spots = now.spots.map((p, i) => before.spots[i].clone().lerp(p, Math.max(share, 0.6)));
  }

  // The points of a hand -> which way it faces and how each finger bends. `depth`:
  // how far away the body model has its wrist.
  #readHand(side, hand, depth) {
    const points = this.filters[side].filter(hand.points.slice(), hand.time / 1000);
    const at = (i) => new Vector3().fromArray(points, i * 3);
    const wrist = at(0);
    const knuckles = [5, 9, 13, 17].map(at);
    const forward = knuckles.reduce((s, k) => s.add(k), new Vector3()).multiplyScalar(0.25).sub(wrist);
    const turn = handFrame(forward, at(5).sub(at(17)));
    const back = turn.clone().invert();
    const sign = side === 'left' ? 1 : -1;
    const inHand = (a, b) => at(b).sub(at(a)).normalize().applyQuaternion(back); // x forward, y to the index finger, z out of the plane
    const fingers = {};
    ['index', 'middle', 'ring', 'little'].forEach((name, n) => {
      const first = 5 + n * 4;
      const angles = [0, 1, 2].map((i) => {
        const d = inHand(first + i, first + i + 1);
        return { angle: Math.atan2(d.z * sign, d.x), side: d.y };
      });
      const root = clamp(angles[0].angle, -0.5, 1.7);
      fingers[name] = {
        bends: [root, clamp(wrap(angles[1].angle - angles[0].angle), 0, 1.95), clamp(wrap(angles[2].angle - angles[1].angle), 0, 1.5)],
        spread: clamp(Math.asin(clamp(angles[0].side, -1, 1)), -0.4, 0.4),
      };
    });
    fingers.thumb = [1, 2, 3].map((i) => inHand(i, i + 1));

    // How large the hands of this person are shows after a while.
    const { palm } = this;
    if (depth) palm.size += (clamp(depth / hand.depth, 0.5, 1.1) - palm.size) / Math.min(++palm.seen + 10, 200);
    const f = focalLength(hand.width, hand.height), far = depth ?? hand.depth * palm.size;
    const place = (i) => {
      const nearer = points[i * 3 + 2] * palm.size, d = far - nearer;
      const ray = (k, size) => (hand.image[i * 3 + k] - 0.5) * size / f * d - (hand.image[k] - 0.5) * size / f * far;
      return new Vector3(ray(0, hand.width), -ray(1, hand.height), nearer).applyQuaternion(back);
    };
    const middle = [0, 5, 9, 17].reduce((s, i) => s.addScaledVector(place(i), 0.25), new Vector3());
    return { turn, fingers, spots: [...HAND_POINTS.map(place), middle], pinch: hand.pinch };
  }

  // Where the person is, and how big, for laying the character over them.
  #placement(pose, body, picture, camera, middle, place, hipsSeen, t) {
    if (place) this.last.place = place;
    const spot = this.last.place;
    if (!spot) return;
    const { width, height } = body;
    const f = focalLength(width, height);
    const shoulders = middle(11, 12), hips = middle(23, 24);
    const depth = new Float32Array([Math.max(-(spot[2] + shoulders.z), 0.15)]);
    this.filters.depth.filter(depth, t);
    const project = (u, v, d) => new Vector3((u - 0.5) * width / f * d, -(v - 0.5) * height / f * d, -d);
    const pair = (a, b, d) => project((picture[a * 2] + picture[b * 2]) / 2, (picture[a * 2 + 1] + picture[b * 2 + 1]) / 2, d);
    pose.shoulders = pair(11, 12, depth[0]);
    pose.pelvis = pair(23, 24, Math.max(depth[0] + shoulders.z - hips.z, 0.15));
    pose.hipsSeen = hipsSeen;
    for (const side of ['left', 'right']) {
      for (const name of ['ankle', 'toes']) {
        const i = JOINTS[side][name];
        pose[side][name] = project(picture[i * 2], picture[i * 2 + 1], Math.max(depth[0] + shoulders.z - camera(i).z, 0.15));
      }
    }

    // Lengths of the person, averaged for as long as they stay in view.
    const legs = Math.min(pose.left.legSeen, pose.right.legSeen);
    const leg = (j) => camera(j.hip).distanceTo(camera(j.knee)) + camera(j.knee).distanceTo(camera(j.ankle));
    const now = {
      neck: shoulders.distanceTo(middle(2, 5)),
      torso: shoulders.distanceTo(hips),
      leg: (leg(JOINTS.left) + leg(JOINTS.right)) / 2,
      shoulders: camera(11).distanceTo(camera(12)),
    };
    for (const [name, from, to, usual] of [['upperArm', 'shoulder', 'elbow', 0.78], ['lowerArm', 'elbow', 'wrist', 0.7]]) {
      const lengths = Object.values(JOINTS).filter((j) => Math.min(body.image[j[from] * 4 + 3], body.image[j[to] * 4 + 3]) > 0.6)
        .map((j) => camera(j[from]).distanceTo(camera(j[to])));
      now[name] = lengths.length ? lengths.reduce((a, b) => a + b) / lengths.length : this.sizes?.[name] ?? now.shoulders * usual;
    }
    const sizes = this.sizes ??= { ...now, age: 0, time: t };
    const dt = clamp(t - sizes.time, 0, 0.2);
    sizes.time = t;
    sizes.age += dt;
    const k = 1 - Math.exp(-dt / clamp(sizes.age, 0.2, 6));
    for (const name of Object.keys(now)) sizes[name] += (now[name] - sizes[name]) * k;
    const { neck, torso, leg: legLength, shoulders: across, upperArm, lowerArm } = sizes;
    pose.sizes = { neck, torso, leg: legLength, shoulders: across, upperArm, lowerArm, torsoWeight: hipsSeen, legWeight: hipsSeen * legs };

    // An arm that cannot be seen hangs down, and its hand with it.
    for (const [side, m] of [['left', 0.5], ['right', -0.5]]) {
      const limb = pose[side];
      const relaxed = new Vector3(across * m, 0, 0).applyQuaternion(pose.chest)
        .addScaledVector(limb.upperArm, upperArm).addScaledVector(limb.lowerArm, lowerArm);
      limb.reach = relaxed.lerp(limb.reach, limb.armSeen);
    }
  }
}

// Makes the first axis perpendicular to the second.
function square(x, y) {
  const across = x.clone().addScaledVector(y, -x.dot(y));
  if (across.lengthSq() < 1e-6) across.crossVectors(y, new Vector3(0, 0, 1));
  return [across.normalize(), y];
}

function yawOnly(q) {
  const x = X.clone().applyQuaternion(q);
  return new Quaternion().setFromAxisAngle(Y, Math.atan2(-x.z, x.x));
}

export function yawPitchRoll(q) {
  const m = new Matrix4().makeRotationFromQuaternion(q).elements;
  // Euler order YXZ: turn, then nod, then tilt.
  const pitch = Math.asin(clamp(-m[9], -1, 1));
  return Math.abs(m[9]) < 0.9999
    ? { pitch, yaw: Math.atan2(m[8], m[10]), roll: Math.atan2(m[1], m[5]) }
    : { pitch, yaw: Math.atan2(-m[2], m[0]), roll: 0 };
}

export function fromYawPitchRoll(yaw, pitch, roll) {
  return new Quaternion().setFromAxisAngle(Y, yaw)
    .multiply(new Quaternion().setFromAxisAngle(X, pitch))
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), roll));
}

// What the character does when nobody is in front of the camera.
export function idlePose(t) {
  const sway = Math.sin(t * 0.7);
  const q = (yaw, pitch, roll) => fromYawPitchRoll(yaw, pitch, roll);
  const pose = {
    hips: q(0, 0, sway * 0.012), chest: q(0, -0.02, sway * -0.008),
    head: q(Math.sin(t * 0.37) * 0.12, 0.02, 0), level: new Quaternion(),
    jaw: 0, gaze: { yaw: 0, pitch: 0 }, shapes: null, time: t,
  };
  for (const side of ['left', 'right']) {
    const m = side === 'left' ? 1 : -1;
    const v = (x, y, z) => new Vector3(x * m, y, z).normalize();
    pose[side] = {
      upperArm: v(0.17, -1, 0.02), lowerArm: v(0.07, -1, 0.2), hand: null,
      fingers: Object.fromEntries(['index', 'middle', 'ring', 'little'].map((f) => [f, RELAXED])),
      upperLeg: v(0.05, -1, 0.02), lowerLeg: v(0.02, -1, -0.04), foot: v(0.12, -Math.tan(0.61), 1), legSeen: 0,
    };
  }
  return pose;
}

// The same pose as seen in a mirror: the character raises its left hand when the
// person raises the right one, and stays readable itself.
export function mirrorPose(pose) {
  const flip = (v) => new Vector3(-v.x, v.y, v.z);
  const turn = (q) => new Quaternion(q.x, -q.y, -q.z, q.w);
  const limb = (l) => ({
    ...l,
    upperArm: flip(l.upperArm), lowerArm: flip(l.lowerArm), upperLeg: flip(l.upperLeg), lowerLeg: flip(l.lowerLeg), foot: l.foot && flip(l.foot),
    reach: l.reach && flip(l.reach), spots: l.spots && l.spots.map(flip), ankle: l.ankle && flip(l.ankle), toes: l.toes && flip(l.toes), stretch: l.stretch && flip(l.stretch),
    hip: l.hip && flip(l.hip), knee: l.knee && flip(l.knee),
    hand: l.hand && handFrame(flip(X.clone().applyQuaternion(l.hand)), flip(Y.clone().applyQuaternion(l.hand))),
    fingers: l.fingers && { ...l.fingers, thumb: l.fingers.thumb && l.fingers.thumb.map((d) => new Vector3(d.x, d.y, -d.z)) },
  });
  const swapped = pose.shapes && Object.fromEntries(Object.entries(pose.shapes).map(([k, v]) => [
    k.endsWith('Left') ? `${k.slice(0, -4)}Right` : k.endsWith('Right') ? `${k.slice(0, -5)}Left` : k, v]));
  return {
    ...pose, hips: turn(pose.hips), chest: turn(pose.chest), head: turn(pose.head), level: turn(pose.level),
    left: limb(pose.right), right: limb(pose.left), shapes: swapped, gaze: { yaw: -pose.gaze.yaw, pitch: pose.gaze.pitch },
    shoulders: pose.shoulders && flip(pose.shoulders), pelvis: pose.pelvis && flip(pose.pelvis), offset: pose.offset && flip(pose.offset),
    eyes: pose.eyes && { ...pose.eyes, spot: flip(pose.eyes.spot) }, viewer: pose.viewer && flip(pose.viewer),
  };
}
