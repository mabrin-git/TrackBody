// The motion of everything that hangs on a body: hair, ribbons, the tails of a coat.
// Each bone is a stick with a weight at its end; the sticks hang on one another, so
// that a pull at the top runs down the strand as a wave, and the longer a strand is,
// the slower it swings. All numbers lie in flat arrays; no objects are made on the way.
//
// Lengths are given for a scale of 1; places and speeds are those of the world.
const RATE = 900; // small steps in a second
const FASTEST = 7, WILDEST = 22; // metres and radians per second; whatever is quicker is a leap, no movement
const SLACK = 0.35; // radians
const NEVER = -1;
const STILL = 0, SWING = 1, SETTLE = 2;

export class Strands {
  // `list`, parents first: { up: number of the stick it hangs on or -1, hold: number of
  // the place on the body it hangs on, off: where it starts, seen from there or from the
  // end of the stick above, turn: its rotation compared with that, axis, length, weight,
  // support: what keeps the artist's shape up, in units of gravity, home: where its end
  // is at rest, seen from the place on the body, shape and bend: how strongly it is
  // drawn there and to its own bow (1/s²), damp and drag (1/s), carry, limit (radians) }
  constructor(list, holds) {
    const n = this.count = list.length;
    const flat = (size, of) => { const out = new Float64Array(n * size); list.forEach((s, i) => { const v = of(s); if (size === 1) out[i] = v; else for (let k = 0; k < size; k++) out[i * size + k] = v[k]; }); return out; };
    this.up = Int32Array.from(list, (s) => s.up);
    this.hold = Int32Array.from(list, (s) => s.hold);
    this.off = flat(3, (s) => s.off);
    this.turn = flat(4, (s) => s.turn);
    this.axis = flat(3, (s) => s.axis);
    this.length = flat(1, (s) => s.length);
    this.ease = flat(1, (s) => 1 / s.weight);
    this.support = flat(3, (s) => s.support);
    this.home = flat(3, (s) => s.home);
    this.shape = flat(1, (s) => s.shape);
    this.bend = flat(1, (s) => s.bend);
    this.damp = flat(1, (s) => s.damp);
    this.drag = flat(1, (s) => s.drag);
    this.carry = flat(1, (s) => s.carry);
    // Beyond the limit it is held back more and more, and a good deal further on it stops.
    this.limit = flat(1, (s) => Math.cos(s.limit)); this.wide = flat(1, (s) => Math.sin(s.limit));
    this.last = flat(1, (s) => Math.cos(s.limit + SLACK)); this.wider = flat(1, (s) => Math.sin(s.limit + SLACK));
    this.phase = flat(1, (s) => s.phase);
    this.x = new Float64Array(n * 3); // the ends of the sticks
    this.v = new Float64Array(n * 3);
    this.old = new Float64Array(n * 3);
    this.head = new Float64Array(n * 3); // where the sticks start
    this.q = new Float64Array(n * 4); // how they are turned
    this.way = new Float64Array(n * 3); // where they would point without any swinging
    this.pull = new Float64Array(n * 3);
    this.links = []; // [stick, stick, shortest, longest]
    // The places on the body: where they were, are, and are in between; and how they move.
    const m = this.holds = holds;
    this.p0 = new Float64Array(m * 3); this.p1 = new Float64Array(m * 3); this.p = new Float64Array(m * 3);
    this.q0 = new Float64Array(m * 4); this.q1 = new Float64Array(m * 4); this.o = new Float64Array(m * 4);
    this.lie = new Float64Array(m * 4); // how the ground they swing over is turned
    this.speed = new Float64Array(m * 3); this.spin = new Float64Array(m * 3);
    this.scale = 1;
    this.clock = 0;
  }

  // The place `k` on the body is now at (x, y, z), turned by (a, b, c, d); `lie`: the
  // same, but only as far as it has turned about the upright.
  place(k, x, y, z, a, b, c, d, lie) {
    const { p0, p1, q0, q1 } = this, i = k * 3, j = k * 4;
    p0[i] = p1[i]; p0[i + 1] = p1[i + 1]; p0[i + 2] = p1[i + 2];
    q0[j] = q1[j]; q0[j + 1] = q1[j + 1]; q0[j + 2] = q1[j + 2]; q0[j + 3] = q1[j + 3];
    p1[i] = x; p1[i + 1] = y; p1[i + 2] = z;
    const s = a * q0[j] + b * q0[j + 1] + c * q0[j + 2] + d * q0[j + 3] < 0 ? -1 : 1;
    q1[j] = a * s; q1[j + 1] = b * s; q1[j + 2] = c * s; q1[j + 3] = d * s;
    this.lie.set(lie, j);
  }

  // Everything hangs still at its place.
  rest(scale) {
    const { p0, p1, p, q0, q1, o, count, x, v, scale: _ } = this;
    p0.set(p1); p.set(p1); q0.set(q1); o.set(q1);
    this.speed.fill(0); this.spin.fill(0); v.fill(0);
    this.scale = scale;
    for (let i = 0; i < count; i++) this.#aim(i, STILL);
    this.old.set(x);
  }

  // How fast the body moves at the place of end `i`, as if it were part of place `a`.
  along(a, i, out) {
    const { x, p, speed, spin } = this, k = i * 3;
    a *= 3;
    const u = x[k] - p[a], v = x[k + 1] - p[a + 1], w = x[k + 2] - p[a + 2];
    return out.set(speed[a] + spin[a + 1] * w - spin[a + 2] * v, speed[a + 1] + spin[a + 2] * u - spin[a] * w, speed[a + 2] + spin[a] * v - spin[a + 1] * u);
  }

  // Goes on by `dt` seconds in steps of at most `longest`. `scale`: how large the
  // character is now, `gravity`: metres per second², `wind`: how strong a draught is.
  // `after(share, step)` is called after every one of them, to keep strands out of
  // what they must not go through; `share`: how much of the way of the body is done.
  run(dt, longest, scale, gravity, wind, after) {
    const { count, holds, x, p0, p1, p, q0, q1, o, speed, spin, hold } = this;
    if (scale !== this.scale) {
      const k = scale / this.scale;
      for (let i = 0; i < count; i++) for (let r = 0, a = hold[i] * 3; r < 3; r++) x[i * 3 + r] = p0[a + r] + (x[i * 3 + r] - p0[a + r]) * k;
      this.scale = scale;
    }
    const steps = Math.max(Math.ceil(dt / longest - 1e-6), 1), step = dt / steps;
    for (let k = 0; k < holds; k++) {
      const i = k * 3, j = k * 4;
      for (let r = 0; r < 3; r++) speed[i + r] = (p1[i + r] - p0[i + r]) / dt;
      // The turn from before to now, as a vector along its axis.
      const a = -q0[j], b = -q0[j + 1], c = -q0[j + 2], d = q0[j + 3], e = q1[j], f = q1[j + 1], g = q1[j + 2], h = q1[j + 3];
      const u = h * a + e * d + f * c - g * b, w = h * b + f * d + g * a - e * c, s = h * c + g * d + e * b - f * a, t = h * d - e * a - f * b - g * c;
      const sine = Math.sqrt(u * u + w * w + s * s), angle = 2 * Math.atan2(sine, Math.abs(t)), much = sine > 1e-9 ? angle / sine / dt * Math.sign(t || 1) : 0;
      spin[i] = u * much; spin[i + 1] = w * much; spin[i + 2] = s * much;
      const quick = Math.max(Math.hypot(speed[i], speed[i + 1], speed[i + 2]) / (FASTEST * scale), Math.hypot(u, w, s) * Math.abs(much) / WILDEST);
      if (quick > 1) this.#leap(k, 1 - 1 / quick, dt);
    }
    const small = Math.max(Math.ceil(step * RATE), 1), h = step / small;
    for (let n = 0; n < steps; n++) {
      this.clock += step;
      this.#forces(gravity, wind);
      this.#along(step);
      for (let s = 1; s <= small; s++) {
        const share = (n + s / small) / steps;
        for (let k = 0; k < holds * 3; k++) p[k] = p0[k] + (p1[k] - p0[k]) * share;
        for (let k = 0; k < holds * 4; k += 4) {
          let long = 0;
          for (let r = k; r < k + 4; r++) { o[r] = q0[r] + (q1[r] - q0[r]) * share; long += o[r] * o[r]; }
          long = 1 / Math.sqrt(long);
          for (let r = k; r < k + 4; r++) o[r] *= long;
        }
        this.#small(h);
      }
      after?.((n + 1) / steps, step);
    }
  }

  // Takes everything that hangs at place `k` along for a `share` of its way, as if it
  // had been carried there, and leaves only the rest to be felt.
  #leap(k, share, dt) {
    const { count, x, p0, p1, q0, q1, speed, spin, hold } = this, i = k * 3, j = k * 4;
    const x0 = p0[i], y0 = p0[i + 1], z0 = p0[i + 2];
    let a = spin[i] * dt * share, b = spin[i + 1] * dt * share, c = spin[i + 2] * dt * share;
    const angle = Math.hypot(a, b, c), s = angle > 1e-9 ? Math.sin(angle / 2) / angle : 0.5, d = Math.cos(angle / 2);
    a *= s; b *= s; c *= s;
    for (let r = i; r < i + 3; r++) { p0[r] += (p1[r] - p0[r]) * share; speed[r] *= 1 - share; spin[r] *= 1 - share; }
    const e = q0[j], f = q0[j + 1], g = q0[j + 2], h = q0[j + 3];
    q0[j] = d * e + a * h + b * g - c * f; q0[j + 1] = d * f + b * h + c * e - a * g; q0[j + 2] = d * g + c * h + a * f - b * e; q0[j + 3] = d * h - a * e - b * f - c * g;
    if (q0[j] * q1[j] + q0[j + 1] * q1[j + 1] + q0[j + 2] * q1[j + 2] + q0[j + 3] * q1[j + 3] < 0) for (let r = j; r < j + 4; r++) q0[r] = -q0[r];
    for (let n = 0; n < count; n++) {
      if (hold[n] !== k) continue;
      const m = n * 3, u = x[m] - x0, v = x[m + 1] - y0, w = x[m + 2] - z0;
      const l = 2 * (b * w - c * v), o = 2 * (c * u - a * w), q = 2 * (a * v - b * u);
      x[m] = p0[i] + u + d * l + b * q - c * o; x[m + 1] = p0[i + 1] + v + d * o + c * l - a * q; x[m + 2] = p0[i + 2] + w + d * q + a * o - b * l;
    }
  }

  // Part of the way of the body is gone along with at once.
  #along(step) {
    const { count, x, p, speed, spin, hold, carry } = this;
    for (let i = 0; i < count; i++) {
      const k = i * 3, a = hold[i] * 3, much = carry[i] * step;
      if (!much) continue;
      const u = x[k] - p[a], v = x[k + 1] - p[a + 1], w = x[k + 2] - p[a + 2];
      x[k] += much * (speed[a] + spin[a + 1] * w - spin[a + 2] * v);
      x[k + 1] += much * (speed[a + 1] + spin[a + 2] * u - spin[a] * w);
      x[k + 2] += much * (speed[a + 2] + spin[a] * v - spin[a + 1] * u);
    }
  }

  // Weight and draught.
  #forces(gravity, wind) {
    const { count, pull, support, lie, hold, phase, clock } = this;
    for (let i = 0; i < count; i++) {
      const k = i * 3, q = hold[i] * 4;
      const a = lie[q], b = lie[q + 1], c = lie[q + 2], d = lie[q + 3], x = support[k], y = support[k + 1], z = support[k + 2];
      const u = 2 * (b * z - c * y), v = 2 * (c * x - a * z), w = 2 * (a * y - b * x);
      const t = clock - phase[i];
      const gust = wind * (0.55 + 0.3 * Math.sin(0.53 * t) + 0.15 * Math.sin(1.27 * t + 1));
      pull[k] = gravity * (x + d * u + b * w - c * v) + gust * (Math.sin(0.9 * t) + 0.5 * Math.sin(2.3 * t + 2));
      pull[k + 1] = gravity * (y + d * v + c * u - a * w);
      pull[k + 2] = gravity * (z + d * w + a * v - b * u) + gust * (0.7 * Math.sin(0.7 * t + 1) + 0.4 * Math.sin(1.9 * t));
    }
  }

  #small(h) {
    const { count, up, x, v, old, pull, p, speed, spin, hold, damp, drag, links, ease } = this;
    for (let i = 0; i < count; i++) {
      const k = i * 3, a = hold[i] * 3;
      const rx = x[k] - p[a], ry = x[k + 1] - p[a + 1], rz = x[k + 2] - p[a + 2];
      const c = damp[i] * h, d = 1 / (1 + c + drag[i] * h);
      v[k] = (v[k] + h * pull[k] + c * (speed[a] + spin[a + 1] * rz - spin[a + 2] * ry)) * d;
      v[k + 1] = (v[k + 1] + h * pull[k + 1] + c * (speed[a + 1] + spin[a + 2] * rx - spin[a] * rz)) * d;
      v[k + 2] = (v[k + 2] + h * pull[k + 2] + c * (speed[a + 2] + spin[a] * ry - spin[a + 1] * rx)) * d;
      old[k] = x[k]; old[k + 1] = x[k + 1]; old[k + 2] = x[k + 2];
      x[k] += h * v[k]; x[k + 1] += h * v[k + 1]; x[k + 2] += h * v[k + 2];
    }
    for (let i = 0; i < count; i++) this.#aim(i, SWING, h);
    for (const [i, j, least, most] of links) {
      const a = i * 3, b = j * 3, dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
      const is = Math.sqrt(dx * dx + dy * dy + dz * dz), lo = least * this.scale, hi = most * this.scale;
      if (is < 1e-9 || (is >= lo && is <= hi)) continue;
      const much = 0.5 * (1 - (is > hi ? hi : lo) / is) / (ease[i] + ease[j]), m = much * ease[i], n = much * ease[j];
      x[a] += dx * m; x[a + 1] += dy * m; x[a + 2] += dz * m;
      x[b] -= dx * n; x[b + 1] -= dy * n; x[b + 2] -= dz * n;
    }
    const f = 1 / h;
    for (let k = 0; k < count * 3; k++) v[k] = (x[k] - old[k]) * f;
  }

  // Turns every stick to where its end lies now, from the top of each strand down.
  settle() { for (let i = 0; i < this.count; i++) this.#aim(i, SETTLE); }

  // Puts the start of a stick where it hangs, draws its end to where it belongs and
  // keeps it at its length. STILL: it hangs just as the artist drew it.
  #aim(i, how, h = 0) {
    const { x, old, up, hold, off, turn, axis, length, head, q, way, p, o, home, shape, bend, limit, wide, last, wider, ease, scale } = this;
    const k = i * 3, u = up[i], a = hold[i];
    let A, B, C, D, px, py, pz;
    if (u === NEVER) { const j = a * 4; A = o[j]; B = o[j + 1]; C = o[j + 2]; D = o[j + 3]; px = p[a * 3]; py = p[a * 3 + 1]; pz = p[a * 3 + 2]; } else { const j = u * 4; A = q[j]; B = q[j + 1]; C = q[j + 2]; D = q[j + 3]; px = x[u * 3]; py = x[u * 3 + 1]; pz = x[u * 3 + 2]; }
    // Where it starts.
    let s = off[k], t = off[k + 1], r = off[k + 2];
    if (s || t || r) {
      s *= scale; t *= scale; r *= scale;
      const e = 2 * (B * r - C * t), f = 2 * (C * s - A * r), g = 2 * (A * t - B * s);
      px += s + D * e + B * g - C * f; py += t + D * f + C * e - A * g; pz += r + D * g + A * f - B * e;
    }
    // How it would be turned without swinging.
    const j = i * 4, a2 = turn[j], b2 = turn[j + 1], c2 = turn[j + 2], d2 = turn[j + 3];
    const E = D * a2 + A * d2 + B * c2 - C * b2, F = D * b2 + B * d2 + C * a2 - A * c2, G = D * c2 + C * d2 + A * b2 - B * a2, H = D * d2 - A * a2 - B * b2 - C * c2;
    s = axis[k]; t = axis[k + 1]; r = axis[k + 2];
    const e = 2 * (F * r - G * t), f = 2 * (G * s - E * r), g = 2 * (E * t - F * s);
    const wx = s + H * e + F * g - G * f, wy = t + H * f + G * e - E * g, wz = r + H * g + E * f - F * e;
    const long = length[i] * scale;
    way[k] = wx; way[k + 1] = wy; way[k + 2] = wz;
    let dx = wx, dy = wy, dz = wz;
    if (how !== STILL) {
      let tx = x[k], ty = x[k + 1], tz = x[k + 2];
      if (how === SWING) {
        // To the place it has at rest, seen from the body.
        const j1 = a * 4, a1 = o[j1], b1 = o[j1 + 1], c1 = o[j1 + 2], d1 = o[j1 + 3], hx = home[k] * scale, hy = home[k + 1] * scale, hz = home[k + 2] * scale;
        const e1 = 2 * (b1 * hz - c1 * hy), f1 = 2 * (c1 * hx - a1 * hz), g1 = 2 * (a1 * hy - b1 * hx);
        const gx = p[a * 3] + hx + d1 * e1 + b1 * g1 - c1 * f1, gy = p[a * 3 + 1] + hy + d1 * f1 + c1 * e1 - a1 * g1, gz = p[a * 3 + 2] + hz + d1 * g1 + a1 * f1 - b1 * e1;
        const hh = h * h, m1 = shape[i] * hh, m2 = bend[i] * hh, sum = 1 / (1 + m1 + m2);
        tx = (tx + m1 * gx + m2 * (px + wx * long)) * sum;
        ty = (ty + m1 * gy + m2 * (py + wy * long)) * sum;
        tz = (tz + m1 * gz + m2 * (pz + wz * long)) * sum;
      }
      dx = tx - px; dy = ty - py; dz = tz - pz;
      let is = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (is < 1e-9) { dx = wx; dy = wy; dz = wz; is = 1; } else { dx /= is; dy /= is; dz /= is; }
      // What it hangs on gives way, too.
      if (u !== NEVER && how === SWING) {
        const over = is - long, part = ease[u] / (ease[u] + ease[i]) * over;
        x[u * 3] += dx * part; x[u * 3 + 1] += dy * part; x[u * 3 + 2] += dz * part;
        px += dx * part; py += dy * part; pz += dz * part;
      }
      // Not too far from the way it should go.
      const along = dx * wx + dy * wy + dz * wz;
      if (along < limit[i]) {
        let nx = dx - wx * along, ny = dy - wy * along, nz = dz - wz * along;
        const n = Math.max(Math.sqrt(nx * nx + ny * ny + nz * nz), 1e-9), far = along < last[i];
        const c = far ? last[i] : limit[i], s1 = far ? wider[i] : wide[i], m = far ? 1 : how === SWING ? h / (h + 0.012) : 0;
        nx /= n; ny /= n; nz /= n;
        if (m) {
          let ux = dx + (wx * c + nx * s1 - dx) * m, uy = dy + (wy * c + ny * s1 - dy) * m, uz = dz + (wz * c + nz * s1 - dz) * m;
          is = Math.sqrt(ux * ux + uy * uy + uz * uz);
          ux /= is; uy /= is; uz /= is;
          if (how === SWING) {
            // It is led back without gathering speed, and what drives it on is spent.
            old[k] += (ux - dx) * long; old[k + 1] += (uy - dy) * long; old[k + 2] += (uz - dz) * long;
            const a3 = nx * along - wx * n, b3 = ny * along - wy * n, c3 = nz * along - wz * n;
            const on = (px + ux * long - old[k]) * a3 + (py + uy * long - old[k + 1]) * b3 + (pz + uz * long - old[k + 2]) * c3;
            if (on > 0) { old[k] += a3 * on * m; old[k + 1] += b3 * on * m; old[k + 2] += c3 * on * m; }
          }
          dx = ux; dy = uy; dz = uz;
        }
      }
    }
    x[k] = px + dx * long; x[k + 1] = py + dy * long; x[k + 2] = pz + dz * long;
    head[k] = px; head[k + 1] = py; head[k + 2] = pz;
    // Swung from the one direction to the other.
    let m = wy * dz - wz * dy, n = wz * dx - wx * dz, y = wx * dy - wy * dx, z = 1 + wx * dx + wy * dy + wz * dz;
    if (z < 1e-6) { m = n = y = 0; z = 1; }
    const l = 1 / Math.sqrt(m * m + n * n + y * y + z * z);
    m *= l; n *= l; y *= l; z *= l;
    q[j] = z * E + m * H + n * G - y * F; q[j + 1] = z * F + n * H + y * E - m * G; q[j + 2] = z * G + y * H + m * F - n * E; q[j + 3] = z * H - m * E - n * F - y * G;
  }
}
