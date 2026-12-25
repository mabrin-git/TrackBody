// How far elbows, wrists and hands are from the camera.
//
// The tracking models mark joints in the picture very well, but they are poor at
// depth: a hand on the chest is reported some 15 cm in front of it, and every
// fifth hand is tilted the wrong way. Two small networks put that right. They
// were trained on some thousand pictures of virtual actors, for whom the true
// place of every joint is known, with the answers of the same tracking models.
//
// Everything is described as for a left arm; a right one is looked at in the
// mirror. No dependencies besides the camera maths.
import { fitTranslation, focalLength } from './geometry.js';

const SIDES = {
  left: { m: 1, own: [11, 13, 15, 19, 17, 21], other: [14, 16], hip: 23, ears: [7, 8], label: 'Left', opposite: 'right' },
  right: { m: -1, own: [12, 14, 16, 20, 18, 22], other: [13, 15], hip: 24, ears: [8, 7], label: 'Right', opposite: 'left' },
};
export const ARM_INPUTS = 61;
// Metres from the middle of the shoulders towards the camera; then how far the
// fingertips, the palm and the wrist are from the rest of the body, at most 0.2.
export const ARM_OUTPUTS = ['elbow', 'wrist', 'shoulder', 'hips', 'head', 'thumb', 'index', 'middle', 'ring', 'little', 'palm', 'gapWrist'];
export const HAND_INPUTS = 135, DOUBT_INPUTS = 142;
export const HAND_OUTPUTS = 31; // forward 3, towards the index finger 3, bends 4 x 3, spreads 4, bones of the thumb 3 x 3

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// The body in camera space: `points` from its own origin, which is at `place`.
// The model judges a person as if the camera looked straight at them, so first
// everything is turned by the angle of the line of sight to them.
export function placeBody({ image, world, width, height }) {
  const f = focalLength(width, height);
  let u = 0, v = 0, sum = 0;
  for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    const x = image[i * 4], y = image[i * 4 + 1];
    if (x < 0 || x > 1 || y < 0 || y > 1) continue;
    const w = image[i * 4 + 3];
    u += x * w; v += y * w; sum += w;
  }
  const points = world.slice();
  if (sum > 0.5) {
    // The shortest turn from straight ahead to that direction.
    const x = (u / sum - 0.5) * width / f, y = -(v / sum - 0.5) * height / f, long = Math.hypot(x, y, 1);
    const a = x / long, b = y / long, c = 1 / long, k = 1 / (1 + c);
    for (let i = 0; i < points.length; i += 3) {
      const p = points[i], q = points[i + 1], r = points[i + 2];
      points[i] = (1 - a * a * k) * p - a * b * k * q - a * r;
      points[i + 1] = -a * b * k * p + (1 - b * b * k) * q - b * r;
      points[i + 2] = a * p + b * q + c * r;
    }
  }
  const place = fitTranslation(points, image, width, height, 0.5) ?? fitTranslation(points, image, width, height, 0.1);
  return { points, place };
}

const along = (a, b) => { const d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], l = Math.hypot(...d) || 1; return d.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// What the arm network gets to see. `hands`: { left, right }, readings with
// { image, points, depth, label, sure } or null.
export function describeArm(side, { points, place }, { image, width, height }, hands, out = new Float32Array(ARM_INPUTS)) {
  const { m, own, other, hip, ears, label, opposite } = SIDES[side];
  const f = focalLength(width, height);
  const z = (i) => points[i * 3 + 2];
  const mid = (z(11) + z(12)) / 2, depth = -(place[2] + mid);
  const mx = ((image[44] + image[48]) / 2 - 0.5) * width / f, my = -((image[45] + image[49]) / 2 - 0.5) * height / f;
  let n = 0;
  const put = (...v) => { for (const x of v) out[n++] = x; };
  // Sideways and up as if it were as far away as the shoulders; then its depth.
  const flat = (x, y) => [clamp(((x - 0.5) * width / f - mx) * depth * m, -1.5, 1.5), clamp((-(y - 0.5) * height / f - my) * depth, -1.5, 1.5)];
  const at = (i) => flat(image[i * 4], image[i * 4 + 1]);
  const joint = (i) => { const p = at(i); put(p[0] * 3, p[1] * 3, (z(i) - mid) * 3); return p; };
  const [shoulder, elbow, wrist] = own.map(joint);
  other.forEach(joint);
  const hips = [at(23), at(24)];
  put((hips[0][0] + hips[1][0]) * 1.5, (hips[0][1] + hips[1][1]) * 1.5, ((z(23) + z(24)) / 2 - mid) * 3, (z(hip) - z(47 - hip)) * 3);
  joint(0);
  ears.forEach(joint);
  const upper = Math.hypot(elbow[0] - shoulder[0], elbow[1] - shoulder[1]), lower = Math.hypot(wrist[0] - elbow[0], wrist[1] - elbow[1]);
  put(upper * 4, lower * 4, Math.sqrt(Math.max(0.065 - upper * upper, 0)) * 4, Math.sqrt(Math.max(0.06 - lower * lower, 0)) * 4);
  put(mx * m * 2, my * 2, 1 / depth);
  const hand = hands[side];
  if (hand) {
    const p = (i) => [hand.points[i * 3] * m, hand.points[i * 3 + 1], hand.points[i * 3 + 2]];
    const forward = along(p(9), p(0)), out1 = cross(forward, along(p(5), p(17)));
    const middle = p(12).map((x) => x * 6), index = p(8).map((x) => x * 6);
    put(1, clamp(hand.depth / depth - 1.2, -0.7, 0.7) * 3, ...forward, ...out1, ...middle, ...index,
      (hand.label === label ? 1 : -1) * hand.sure);
  } else put(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  const second = hands[opposite];
  if (second) {
    put(1, clamp(second.depth / depth - 1.2, -0.7, 0.7) * 3);
  } else put(0, 0);
  return out;
}

// What the network for the whole body gets to see: how trunk and legs lie in space, of
// people in any stance and from any side. `m`: 1, or -1 for what it looks like in the
// mirror.
const WHOLE = [[0, 0], [7, 8], [8, 7], [11, 12], [12, 11], [13, 14], [14, 13], [15, 16], [16, 15], [23, 24], [24, 23], [25, 26], [26, 25], [27, 28], [28, 27], [29, 30], [30, 29], [31, 32], [32, 31]];
export const BODY_POINTS = WHOLE.length;
// What may be outside the picture, where the body model only makes it up: for each part its
// joints in WHOLE, and the same as joints of the model. Elbow and wrist of one side and of
// the other, the hips, knee and foot of one side and of the other.
const PARTS = [[5], [7], [6], [8], [9, 10], [11], [13, 15, 17], [12], [14, 16, 18]];
export const EDGES = [[13], [15], [14], [16], [23, 24], [25], [27], [26], [28]];
const SWAPPED = [2, 3, 0, 1, 4, 7, 8, 5, 6];
export const BODY_INPUTS = 72 + PARTS.length;
// Which way the left side of the chest is, which way its top; the same for the hips. Then,
// in metres towards the camera: the middle of the hips from that of the shoulders, the left
// hip from the right one, and along the left and right thigh, shin and foot. Last the logarithm
// of how much further away someone seems to be than they are.
// `known`: for each of the PARTS 1 if it is inside the picture, 0 if it is not.
export const BODY_OUTPUTS = 21;
export function describeBody({ points, place }, { image, width, height }, m = 1, known = null, out = new Float32Array(BODY_INPUTS)) {
  const f = focalLength(width, height);
  const z = (i) => points[i * 3 + 2];
  const mid = (z(11) + z(12)) / 2, depth = -(place[2] + mid);
  const mx = ((image[44] + image[48]) / 2 - 0.5) * width / f, my = -((image[45] + image[49]) / 2 - 0.5) * height / f;
  const side = m > 0 ? 0 : 1;
  let n = 0;
  for (const pair of WHOLE) {
    const i = pair[side];
    out[n++] = clamp(((image[i * 4] - 0.5) * width / f - mx) * depth * m, -1.8, 1.8) * 3;
    out[n++] = clamp((-(image[i * 4 + 1] - 0.5) * height / f - my) * depth, -1.8, 1.8) * 3;
    out[n++] = clamp(z(i) - mid, -1.8, 1.8) * 3;
  }
  out[n++] = mx * m * 2; out[n++] = my * 2; out[n++] = 1 / depth;
  return leaveOut(stretches(out), known && (m > 0 ? known : SWAPPED.map((i) => known[i])));
}

export function leaveOut(out, known) {
  PARTS.forEach((list, k) => {
    const is = out[72 + k] = known ? known[k] : 1;
    if (is === 1) return;
    for (const i of list) for (let r = 0; r < 3; r++) out[i * 3 + r] *= is;
    // Trunk, thighs and shins that end there.
    for (const s of [[], [], [], [], [1, 2, 4], [2, 3], [3], [4, 5], [5]][k]) { out[60 + s * 2] *= is; out[61 + s * 2] *= is; }
  });
  return out;
}

// How long trunk and legs look, and how much is missing: what points towards the camera or
// away from it looks short.
export function stretches(out) {
  let n = 60;
  const put = (a, b, long) => {
    const [x, y] = [0, 1].map((r) => a.reduce((s, i) => s + out[i * 3 + r], 0) / a.length - b.reduce((s, i) => s + out[i * 3 + r], 0) / b.length);
    const is = Math.hypot(x, y);
    out[n++] = is; out[n++] = Math.sqrt(Math.max(long * long * 9 - is * is, 0));
  };
  put([3], [4], 0.34); put([3, 4], [9, 10], 0.5);
  for (const [hip, knee, ankle] of [[9, 11, 13], [10, 12, 14]]) { put([hip], [knee], 0.42); put([knee], [ankle], 0.42); }
  return out;
}

// What the head network gets to see: where the body model has eyes, ears, nose and
// mouth, seen from their middle, and the shoulders. It goes on where the face model
// loses a face, and says which way the face looks and which way the crown of the head.
const FACE = [[0, 0], [1, 4], [2, 5], [3, 6], [4, 1], [5, 2], [6, 3], [7, 8], [8, 7], [9, 10], [10, 9]];
export const HEAD_INPUTS = 42;
export const HEAD_OUTPUTS = 6;
export function describeHead({ points, place }, { image, width, height }, m = 1, out = new Float32Array(HEAD_INPUTS)) {
  const f = focalLength(width, height);
  const z = (i) => points[i * 3 + 2];
  const depth = -(place[2] + (z(11) + z(12)) / 2);
  const mean = (get) => FACE.reduce((s, [i]) => s + get(i) / FACE.length, 0);
  const cx = mean((i) => image[i * 4]), cy = mean((i) => image[i * 4 + 1]), cz = mean(z);
  let n = 0;
  const put = (i, size) => {
    out[n++] = clamp((image[i * 4] - cx) * width / f * depth * m * size, -4, 4);
    out[n++] = clamp(-(image[i * 4 + 1] - cy) * height / f * depth * size, -4, 4);
    out[n++] = (z(i) - cz) * size;
  };
  for (const pair of FACE) put(pair[m > 0 ? 0 : 1], 10);
  for (const i of m > 0 ? [11, 12] : [12, 11]) put(i, 3);
  out[n++] = (cx - 0.5) * width / f * m * 2; out[n++] = -(cy - 0.5) * height / f * 2; out[n++] = 1 / depth;
  return out;
}

// What the hand network gets to see. `arm`: { elbow: [u, v], wrist: [u, v] in the
// picture, slope: how much the forearm comes towards the camera, scale: pixels
// per metre at the shoulders }.
export function describeHand(side, { image, world, label, sure, width, height }, arm, out = new Float32Array(HAND_INPUTS)) {
  const { m, label: right } = SIDES[side];
  const f = focalLength(width, height);
  const x = (i) => image[i * 3] * width * m, y = (i) => -image[i * 3 + 1] * height;
  let cx = 0, cy = 0;
  for (const i of [0, 5, 9, 13, 17]) { cx += x(i) / 5; cy += y(i) / 5; }
  let size = 0;
  for (let i = 0; i < 21; i++) size += (x(i) - cx) ** 2 + (y(i) - cy) ** 2;
  size = Math.max(Math.sqrt(size / 21), 1);
  let n = 0;
  for (let i = 0; i < 21; i++) { out[n++] = (x(i) - cx) / size; out[n++] = (y(i) - cy) / size; }
  for (let i = 0; i < 21; i++) out[n++] = clamp(-image[i * 3 + 2] * width / size, -3, 3);
  for (let i = 0; i < 21; i++) { out[n++] = world[i * 3] * m * 12; out[n++] = world[i * 3 + 1] * 12; out[n++] = world[i * 3 + 2] * 12; }
  const dx = (arm.elbow[0] - arm.wrist[0]) * width * m, dy = -(arm.elbow[1] - arm.wrist[1]) * height, long = Math.hypot(dx, dy) || 1;
  out[n++] = dx / long; out[n++] = dy / long; out[n++] = clamp(long / arm.scale * 4, 0, 2); out[n++] = clamp(arm.slope, -1, 1);
  out[n++] = (image[0] - 0.5) * width / f * m * 2; out[n++] = -(image[1] - 0.5) * height / f * 2;
  out[n++] = clamp(size / arm.scale * 20, 0, 4); out[n++] = (label === right ? 1 : -1) * sure; out[n++] = 1;
  return out;
}

// What the network for hands gets to see that are too small to be read, or too blurred:
// the arm, and the three points of the hand that the body model knows. It says which way
// the hand points and which way the index finger is from the little one.
const PALM = new Float32Array(ARM_INPUTS);
export const PALM_INPUTS = 53, PALM_OUTPUTS = 6;
export function describePalm(side, placed, body, out = new Float32Array(PALM_INPUTS)) {
  const { m, own: [, , wrist, ...points] } = SIDES[side], { image, width, height } = body;
  out.set(describeArm(side, placed, body, {}, PALM).subarray(0, 44));
  const near = 10 / PALM[43] / focalLength(width, height);
  let n = 44;
  for (const i of points) {
    out[n++] = clamp((image[i * 4] - image[wrist * 4]) * width * near * m, -4, 4);
    out[n++] = clamp(-(image[i * 4 + 1] - image[wrist * 4 + 1]) * height * near, -4, 4);
    out[n++] = clamp((placed.points[i * 3 + 2] - placed.points[wrist * 3 + 2]) * 10, -4, 4);
  }
  return out;
}

// What tells a hand from something that was taken for one: how it looks, and where
// it is compared with the place where the body model has it.
export function describeDoubt(side, hand, { image, width, height }, { slope, scale }, out = new Float32Array(DOUBT_INPUTS)) {
  const { m, own: [, elbow, wrist, index, pinky], other } = SIDES[side];
  const at = (i) => [image[i * 4], image[i * 4 + 1]];
  describeHand(side, hand, { elbow: at(elbow), wrist: at(wrist), slope, scale }, out);
  const h = hand.image;
  const put = (n, u, v) => { out[n] = clamp(u * width * m / scale * 10, -3, 3); out[n + 1] = clamp(-v * height / scale * 10, -3, 3); };
  const w = at(wrist), o = at(other[1]), a = at(index), b = at(pinky);
  put(135, h[0] - w[0], h[1] - w[1]);
  put(137, (h[15] + h[51] - a[0] - b[0]) / 2, (h[16] + h[52] - a[1] - b[1]) / 2);
  put(139, h[0] - o[0], h[1] - o[1]);
  out[141] = image[wrist * 4 + 3];
  return out;
}

// A plain network: every layer is a table of weights, with nothing below zero
// passed on in between.
export class Net {
  // `data`: Float32Array of [number of layers + 1, sizes..., input means, input
  // scales, output means, output scales, then per layer weights and offsets].
  constructor(data) {
    let n = 0;
    const take = (k) => data.subarray(n, n += k);
    this.sizes = [...take(take(1)[0])];
    const last = this.sizes.at(-1);
    this.shift = take(this.sizes[0]); this.scale = take(this.sizes[0]);
    this.mean = take(last); this.spread = take(last);
    this.layers = this.sizes.slice(1).map((size, k) => ({ from: this.sizes[k], size, weights: take(size * this.sizes[k]), offsets: take(size), out: new Float32Array(size) }));
    this.input = new Float32Array(this.sizes[0]);
  }

  run(x) {
    let now = this.input;
    for (let i = 0; i < now.length; i++) now[i] = clamp((x[i] - this.shift[i]) * this.scale[i], -4, 4);
    this.layers.forEach(({ from, size, weights, offsets, out }, k) => {
      const end = k === this.layers.length - 1;
      for (let j = 0, w = 0; j < size; j++) {
        let sum = offsets[j];
        for (let i = 0; i < from; i++) sum += weights[w++] * now[i];
        out[j] = end || sum > 0 ? sum : 0;
      }
      now = out;
    });
    return now.map((v, i) => v * this.spread[i] + this.mean[i]);
  }
}
