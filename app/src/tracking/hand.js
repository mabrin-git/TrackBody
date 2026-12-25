// Builds a hand in space from its points in the picture.
//
// The hand model marks the joints in the picture very well, but its own idea of
// their depth is poor: a hand seen from the back often comes out edge-on. So the
// depth is worked out here. The palm is a stiff plate of known shape, which leaves
// two ways it can be tilted; a small network that has seen many hands (depth.js)
// tells which. Fingers have known lengths and bend one way only.
//
// All lengths are in palm lengths, from the wrist to the middle knuckle. The axes
// inside the hand: forward to the middle knuckle, sideways to the index finger,
// and their cross product. No dependencies.
import { focalLength } from './geometry.js';

export const PALM = 0.095; // metres
const PLATE = [[5, 1.007, 0.26], [9, 1, 0], [13, 0.944, -0.223], [17, 0.803, -0.429]]; // the knuckles, seen from the wrist
const FINGERS = [ // first joint, lengths, usual angle to the side
  [5, [0.46, 0.27, 0.24], 0.08], [9, [0.51, 0.31, 0.25], 0], [13, [0.47, 0.30, 0.25], -0.08], [17, [0.36, 0.22, 0.21], -0.2],
];
const THUMB = [0.45, 0.43, 0.37, 0.29]; // from the wrist to the tip
const BELIEF = 0.7; // how much of the network's tilt goes into the palm, next to the plate's
const ACROSS = 4, ALONG = 1; // how much it counts that a joint is where the picture shows it: beside the finger and along it
const SPREAD = 1, BENDS = 2; // how much it counts what the network thinks of a finger
const SHOWN = 0.35; // how much of a bone of the thumb the picture decides, next to the network
const SEEDS = [[0.05, 0.1], [0.5, 0.9], [1.25, 1.5]]; // bends of an open, a half closed and a closed finger

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Pixels per metre at the hand, for deciding how large a cut-out it needs: how far its
// joints are spread in the picture, and how far the model says they are, seen from there.
export function handScale({ image, world }, width, height) {
  const spread = (points, x, y) => {
    let a = 0, b = 0, sum = 0;
    for (let i = 0; i < 63; i += 3) { a += points[i] * x / 21; b += points[i + 1] * y / 21; }
    for (let i = 0; i < 63; i += 3) sum += (points[i] * x - a) ** 2 + (points[i + 1] * y - b) ** 2;
    return Math.sqrt(sum / 21);
  };
  return spread(image, width, height) / Math.max(spread(world, 1, 1), 0.02);
}

// Least squares: how far the picture moves per palm length forward and sideways.
// `near[k]` makes up for the knuckles not being as far away as the wrist.
function plate(image, width, height, near) {
  let aa = 0, ab = 0, bb = 0;
  const x = [0, 0], y = [0, 0];
  const px = (n) => (image[n * 3] - 0.5) * width, py = (n) => (image[n * 3 + 1] - 0.5) * height;
  PLATE.forEach(([n, a, b], k) => {
    const more = near === 1 ? 1 : near[k];
    const dx = px(n) * more - px(0), dy = py(n) * more - py(0);
    aa += a * a; ab += a * b; bb += b * b;
    x[0] += a * dx; x[1] += b * dx; y[0] += a * dy; y[1] += b * dy;
  });
  const det = aa * bb - ab * ab;
  const solve = ([p, q]) => [(bb * p - ab * q) / det, (aa * q - ab * p) / det];
  return { slopes: [solve(x), solve(y)] };
}

// The two ways a flat plate may be tilted to look like this (DeMenthon's POSIT).
// Each is { turn: rows of a rotation, x right, y down, z away; depth of the wrist }.
function tilts(image, width, height, f) {
  return [1, -1].map((way) => {
    let near = 1, turn, depth;
    for (let round = 0; round < 4; round++) {
      const [i, j] = plate(image, width, height, near).slopes;
      const c = j[0] * j[0] + j[1] * j[1] - i[0] * i[0] - i[1] * i[1], d = -2 * (i[0] * j[0] + i[1] * j[1]);
      const r = Math.sqrt(Math.hypot(c, d)) * way, half = Math.atan2(d, c) / 2;
      const I = [...i, r * Math.cos(half)], J = [...j, r * Math.sin(half)];
      const s = Math.max(Math.hypot(...I), 1e-6);
      const a = I.map((v) => v / s), b = J.map((v) => v / Math.max(Math.hypot(...J), 1e-6));
      turn = [a, b, [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]];
      depth = f / s;
      near = PLATE.map(([, u, v]) => 1 + clamp((u * turn[2][0] + v * turn[2][1]) / depth, -0.5, 0.5));
    }
    return { turn, depth };
  });
}

// The network's guess as rows of a rotation, x right, y down, z away.
function plane({ forward, across }) {
  const long = Math.hypot(...forward) || 1;
  const i = [forward[0] / long, -forward[1] / long, -forward[2] / long];
  const s = [across[0], -across[1], -across[2]], dot = i[0] * s[0] + i[1] * s[1] + i[2] * s[2];
  const over = s.map((v, k) => v - i[k] * dot), broad = Math.hypot(...over) || 1;
  const j = over.map((v) => v / broad);
  const k = [i[1] * j[2] - i[2] * j[1], i[2] * j[0] - i[0] * j[2], i[0] * j[1] - i[1] * j[0]];
  return [0, 1, 2].map((r) => [i[r], j[r], k[r]]);
}

const along = ({ turn }, u, v, w) => turn.map((row) => row[0] * u + row[1] * v + row[2] * w);

export class HandShape {
  constructor(side) { this.sign = side === 'left' ? 1 : -1; this.reset(); }
  reset() { this.before = null; }

  // `hand`: { image, label, width, height, time }. `guess`, from the network: { forward,
  // across: [x right, y up, z to the camera], bends: 4 fingers x 3, spreads: 4, thumb: which
  // way its three bones point, forward, towards the index finger and out of the palm }.
  // `forearm`, if known, is the way the forearm points: no wrist bends back on itself.
  // Returns { points: Float32Array(63) in metres from the wrist, x right, y up, z to
  // the camera; depth: metres from the camera to the wrist; pinch: how much each of the
  // other four fingers seems to meet the thumb, 0 to 1 }.
  read({ image, world, label, width, height, time }, forearm, guess) {
    const f = focalLength(width, height);
    const before = this.before && Math.abs(time - this.before.time) < 300 ? this.before : null;
    const options = tilts(image, width, height, f);
    const perPalm = f / options[0].depth / width; // of the picture's own units
    const deep = (n) => image[n * 3 + 2] / perPalm; // the model's idea of the depth
    const trust = label === (this.sign > 0 ? 'Left' : 'Right') ? 1.5 : 0.6; // less, if it takes this for the other hand
    const thought = guess && plane(guess);
    const costs = options.map((o) => {
      let cost = 0;
      if (thought) return (3 - o.turn.reduce((s, row, k) => s + row[0] * thought[k][0] + row[1] * thought[k][1] + row[2] * thought[k][2], 0)) * 0.6;
      for (const [n, u, v] of PLATE) cost += (along(o, u, v, 0)[2] - deep(n)) ** 2 * trust;
      if (forearm) {
        const ahead = along(o, 1, 0, 0);
        const straight = ahead[0] * forearm[0] - ahead[1] * forearm[1] - ahead[2] * forearm[2];
        cost += Math.max(0.35 - straight, 0) * 1.6;
      }
      if (before) cost += (1 - o.turn.reduce((s, row, k) => s + row[2] * before.turn[k][2], 0)) * 1.2;
      return cost;
    });
    const share = 1 / (1 + Math.exp((costs[0] - costs[1]) / 0.12));
    let pose = mix(options[1], options[0], share);
    if (thought) pose = mix(pose, { turn: thought, depth: pose.depth }, BELIEF);

    const points = new Float32Array(63);
    const put = (n, p) => { points[n * 3] = p[0]; points[n * 3 + 1] = p[1]; points[n * 3 + 2] = p[2]; };
    const wrist = [(image[0] - 0.5) * width / f * pose.depth, (image[1] - 0.5) * height / f * pose.depth, pose.depth];
    for (const [n, u, v] of PLATE) put(n, along(pose, u, v, 0));
    const bends = FINGERS.map((finger, k) => (guess ? this.#bend(finger, pose, wrist, image, width, height, f, [guess.spreads[k], ...guess.bends[k]], put)
      : this.#finger(finger, pose, wrist, image, width, height, f, deep, before?.bends[k], put)));
    if (guess?.thumb) this.#thumbLike(guess.thumb, pose, image, width, height, f / pose.depth, put);
    else this.#thumb(pose, wrist, image, width, height, f, deep, before?.thumb, put);
    this.before = { time, turn: pose.turn, bends, thumb: this.thumb };
    // To metres, and y up, z towards the camera.
    for (let n = 0; n < 63; n += 3) { points[n] *= PALM; points[n + 1] *= -PALM; points[n + 2] *= -PALM; }
    const pinch = meeting(image, world, width, height, f / pose.depth, bends);
    return { points, depth: pose.depth * PALM, bends: guess?.bends ?? null, spreads: guess?.spreads ?? null, pinch };
  }

  // The joints of a finger that is bent like this.
  #joints([first, lengths], pose, [aside, ...bends]) {
    const [, u, v] = PLATE.find(([n]) => n === first);
    const p = along(pose, u, v, 0);
    let angle = 0;
    return bends.map((bend, k) => {
      angle += bend;
      const d = along(pose, Math.cos(angle) * Math.cos(aside), Math.cos(angle) * Math.sin(aside), Math.sin(angle) * this.sign);
      for (let i = 0; i < 3; i++) p[i] += d[i] * lengths[k];
      return [...p];
    });
  }

  // The network knows how fingers bend, the picture which way they point: starting from
  // the bends of the one, a finger gives way until it lies where the other shows it.
  #bend(finger, pose, wrist, image, width, height, f, thought, put) {
    const [first, , usual] = finger, [, u, v] = PLATE.find(([n]) => n === first);
    const root = along(pose, u, v, 0), size = f / pose.depth;
    const at = (p) => { const z = wrist[2] + p[2]; return [f * (wrist[0] + p[0]) / z, f * (wrist[1] + p[1]) / z]; };
    const start = at(root), px = (n, k) => (image[n * 3 + k] - 0.5) * (k ? height : width);
    const seen = [1, 2, 3].map((k) => { // where a joint is, and the way there
      const x = (px(first + k, 0) - px(first, 0)) / size, y = (px(first + k, 1) - px(first, 1)) / size;
      const long = Math.max(Math.hypot(x, y), 1e-3);
      return [x, y, x / long, y / long, lerp(ALONG, ACROSS, smoothstep(0.1, 0.4, long))];
    });
    const errors = (t) => {
      const out = [];
      this.#joints(finger, pose, t).forEach((p, k) => {
        const q = at(p), [sx, sy, ax, ay, across] = seen[k];
        const x = (q[0] - start[0]) / size - sx, y = (q[1] - start[1]) / size - sy;
        out.push((x * ay - y * ax) * across, (x * ax + y * ay) * ALONG);
      });
      t.forEach((v, i) => out.push((v - thought[i]) * (i ? BENDS : SPREAD)));
      return out;
    };
    let t = [...thought];
    for (let round = 0; round < 3; round++) {
      t = step(t, errors(t), errors, 0).map((v, i) => clamp(v, i ? -0.5 : usual - 0.5, i ? 2 : usual + 0.5));
    }
    this.#joints(finger, pose, t).forEach((p, k) => put(finger[0] + 1 + k, p));
    return t;
  }

  // Without the network: the bends that put the joints of a finger where the
  // picture shows them.
  #finger(finger, pose, wrist, image, width, height, f, deep, before, put) {
    const [first, , usual] = finger;
    const [, u, v] = PLATE.find(([n]) => n === first);
    const px = (n) => [(image[n * 3] - 0.5) * width, (image[n * 3 + 1] - 0.5) * height];
    const root = along(pose, u, v, 0);
    const base = px(first);
    const size = f / pose.depth;
    const at = (p) => { const z = wrist[2] + p[2]; return [f * (wrist[0] + p[0]) / z, f * (wrist[1] + p[1]) / z]; };
    const start = at(root);
    const seen = [1, 2, 3].map((k) => { const p = px(first + k); return [(p[0] - base[0]) / size, (p[1] - base[1]) / size, deep(first + k) - deep(first)]; });
    const joints = (t) => this.#joints(finger, pose, t);
    const errors = (t) => {
      const out = [];
      joints(t).forEach((p, k) => {
        const q = at(p);
        out.push(((q[0] - start[0]) / size - seen[k][0]) * 9, ((q[1] - start[1]) / size - seen[k][1]) * 9, (p[2] - root[2] - seen[k][2]) * 0.8);
      });
      out.push((t[0] - usual) * 1.2, (t[3] - 0.65 * t[2]) * 0.8);
      if (before) for (let i = 1; i < 4; i++) out.push((t[i] - before[i]) * 0.12);
      return out;
    };
    const within = (t) => { t[0] = clamp(t[0], usual - 0.45, usual + 0.45); t[1] = clamp(t[1], -0.45, 1.65); t[2] = clamp(t[2], 0, 1.95); t[3] = clamp(t[3], -0.1, 1.45); return t; };
    let best = null, least = Infinity;
    const starts = SEEDS.map(([a, b]) => [usual, a, b, b * 0.6]);
    if (before) starts.push([...before]);
    for (const t of starts) {
      let e = errors(t), cost = e.reduce((s, x) => s + x * x, 0);
      for (let round = 0; round < 5; round++) {
        const next = within(step(t, e, errors));
        const e2 = errors(next), cost2 = e2.reduce((s, x) => s + x * x, 0);
        if (cost2 >= cost - 1e-5) break;
        for (let i = 0; i < 4; i++) t[i] = next[i];
        e = e2; cost = cost2;
      }
      if (cost < least) { least = cost; best = t; }
    }
    joints(best).forEach((p, k) => put(first + 1 + k, p));
    return best;
  }

  // The network knows which way the bones of the thumb point on this hand, the picture
  // what that looks like from here.
  #thumbLike(thought, pose, image, width, height, size, put) {
    const px = (n, k) => (image[n * 3 + k] - 0.5) * (k ? height : width) / size;
    let p = [px(1, 0) - px(0, 0), px(1, 1) - px(0, 1), along(pose, 0.24, 0.24, 0.1 * this.sign)[2]];
    put(1, p);
    this.thumb = [p[2]];
    thought.forEach((d, k) => {
      const long = THUMB[k + 1], way = along(pose, d[0], d[1], d[2] * this.sign), size1 = Math.hypot(...way) || 1;
      for (let i = 0; i < 3; i++) way[i] /= size1;
      for (let i = 0; i < 2; i++) way[i] += ((px(k + 2, i) - px(k + 1, i)) / long - way[i]) * SHOWN;
      const all = Math.hypot(...way) || 1;
      p = p.map((v, i) => v + way[i] / all * long);
      put(k + 2, p);
      this.thumb.push(p[2]);
    });
  }

  // The thumb turns every way, so each of its bones is only given its length: it
  // reaches the line of sight to its end either nearer or further away.
  #thumb(pose, wrist, image, width, height, f, deep, before, put) {
    const ray = [1, 2, 3, 4].map((n) => [(image[n * 3] - 0.5) * width / f, (image[n * 3 + 1] - 0.5) * height / f, 1]);
    let best = null, least = Infinity;
    for (let ways = 0; ways < 16; ways++) {
      let from = [...wrist], last = null, cost = 0;
      const chain = [];
      for (let k = 0; k < 4 && cost < least; k++) {
        const d = ray[k], long = d[0] * d[0] + d[1] * d[1] + 1;
        const middle = (d[0] * from[0] + d[1] * from[1] + from[2]) / long;
        const room = middle * middle - (from[0] ** 2 + from[1] ** 2 + from[2] ** 2 - THUMB[k] ** 2) / long;
        // Seen almost at full length, a bone lies across: small errors should not tilt it.
        const z = middle + (ways >> k & 1 ? 1 : -1) * Math.sqrt(Math.max(room, 0)) * 0.9;
        const p = [d[0] * z, d[1] * z, z];
        const bone = p.map((v, i) => v - from[i]), length = Math.max(Math.hypot(...bone), 1e-6);
        const way = bone.map((v) => v / length);
        cost += (p[2] - wrist[2] - deep(k + 1)) ** 2 * 2;
        if (last) cost += Math.max(Math.acos(clamp(way[0] * last[0] + way[1] * last[1] + way[2] * last[2], -1, 1)) - (k === 1 ? 0.8 : 0.55), 0) ** 2 * 1.5;
        if (k < 2) { // the ball of the thumb stays in front of the palm
          const rel = p.map((v, i) => v - wrist[i]);
          const front = (pose.turn[0][2] * rel[0] + pose.turn[1][2] * rel[1] + pose.turn[2][2] * rel[2]) * this.sign;
          cost += Math.max(-0.02 - front, 0) ** 2 * 8 + Math.max(front - 0.5, 0) ** 2 * 6;
        }
        if (before) cost += (p[2] - wrist[2] - before[k]) ** 2 * 0.6;
        chain.push(rel3(p, wrist)); from = p; last = way;
      }
      if (cost < least) { least = cost; best = chain; }
    }
    this.thumb = best.map((p) => p[2]);
    best.forEach((p, k) => put(k + 1, p));
  }
}

// Whether the tips of the other fingers seem to meet that of the thumb. In the picture
// they lie upon each other often enough by chance: a finger that does so on purpose is
// neither straight nor part of a fist. How far apart the model believes them to be says
// little, unless it is very far.
function meeting(image, world, width, height, size, bends) {
  const between = (n) => Math.hypot(world[12] - world[n * 3], world[13] - world[n * 3 + 1], world[14] - world[n * 3 + 2]);
  const palm = Math.hypot(world[27] - world[0], world[28] - world[1], world[29] - world[2]) || 1;
  return bends.map(([, a, b, c], k) => {
    const tip = 8 + k * 4, flat = Math.hypot((image[12] - image[tip * 3]) * width, (image[13] - image[tip * 3 + 1]) * height) / size;
    return smoothstep(0.38, 0.2, flat) * smoothstep(1.05, 0.8, between(tip) / palm) * smoothstep(0.5, 0.9, a + b + c) * smoothstep(3.2, 2.7, a + b + c);
  });
}

const rel3 = (p, o) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]];

// One Gauss-Newton step for four unknowns.
function step(t, e, errors, stiff = 0.3) {
  const slope = t.map((v, i) => { const s = [...t]; s[i] += 0.01; return errors(s).map((x, k) => (x - e[k]) / 0.01); });
  const m = t.map((_, i) => [...t.map((__, j) => slope[i].reduce((s, x, k) => s + x * slope[j][k], 0) + (i === j ? stiff : 0)), -slope[i].reduce((s, x, k) => s + x * e[k], 0)]);
  for (let i = 0; i < 4; i++) {
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const q = m[r][i] / m[i][i];
      for (let c = i; c < 5; c++) m[r][c] -= q * m[i][c];
    }
  }
  return t.map((v, i) => v + m[i][4] / m[i][i]);
}

// Between two tilts, `share` of the way from the first to the second.
function mix(a, b, share) {
  if (share < 0.02) return a;
  if (share > 0.98) return b;
  const x = a.turn.map((row, k) => row[0] + (b.turn[k][0] - row[0]) * share), y = a.turn.map((row, k) => row[1] + (b.turn[k][1] - row[1]) * share);
  const long = Math.hypot(...x);
  const i = x.map((v) => v / long);
  const dot = i[0] * y[0] + i[1] * y[1] + i[2] * y[2];
  const over = y.map((v, k) => v - i[k] * dot), broad = Math.hypot(...over);
  const j = over.map((v) => v / broad);
  const k = [i[1] * j[2] - i[2] * j[1], i[2] * j[0] - i[0] * j[2], i[0] * j[1] - i[1] * j[0]];
  return { turn: [0, 1, 2].map((r) => [i[r], j[r], k[r]]), depth: a.depth + (b.depth - a.depth) * share };
}
