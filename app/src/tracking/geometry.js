// Camera maths shared by the tracking worker and the main thread. No dependencies.
//
// "Camera space" everywhere below is the three.js one: x to the right of the
// picture, y up, the camera at the origin looking along -z. MediaPipe world
// landmarks (x right, y down, z away from the camera) become (x, -y, -z).

// Laptop and USB webcams cluster around a 75 degree diagonal field of view.
const HALF_DIAGONAL_TAN = Math.tan((75 / 2) * Math.PI / 180);

export function focalLength(width, height) {
  return Math.hypot(width, height) / 2 / HALF_DIAGONAL_TAN;
}

export function verticalFov(width, height) {
  return 2 * Math.atan(height / 2 / focalLength(width, height)) * 180 / Math.PI;
}

// Where the body has to stand so that its 3D landmarks project onto its 2D ones.
//   points: Float32Array [x, y, z] * n, metres, camera orientation, any origin
//   image:  Float32Array [u, v, z, visibility] * n, normalised picture coordinates
// Linear least squares over the visible joints. Returns [x, y, z] or null.
export function fitTranslation(points, image, width, height, minVisibility = 0.5) {
  const f = focalLength(width, height);
  let sw = 0, sx = 0, sy = 0, srr = 0, b1 = 0, b2 = 0, b3 = 0, used = 0;
  const n = points.length / 3;
  for (let i = 0; i < n; i++) {
    const visibility = image[i * 4 + 3];
    const u = image[i * 4], v = image[i * 4 + 1];
    if (visibility < minVisibility || u < -0.1 || u > 1.1 || v < -0.1 || v > 1.1) continue;
    const w = visibility * visibility;
    const rx = (u - 0.5) * width / f;
    const ry = -(v - 0.5) * height / f;
    const X = points[i * 3], Y = points[i * 3 + 1], Z = points[i * 3 + 2];
    const e1 = -rx * Z - X, e2 = -ry * Z - Y;
    sw += w; sx += w * rx; sy += w * ry; srr += w * (rx * rx + ry * ry);
    b1 += w * e1; b2 += w * e2; b3 += w * (rx * e1 + ry * e2);
    used++;
  }
  if (used < 5) return null;
  const d = srr - (sx * sx + sy * sy) / sw;
  if (d < 1e-6) return null;
  const tz = (b3 - (sx * b1 + sy * b2) / sw) / d;
  if (!(tz < -0.15)) return null; // behind the camera: the fit is meaningless
  return [(b1 - sx * tz) / sw, (b2 - sy * tz) / sw, tz];
}

// One Euro filter (Casiez et al. 2012): steady when still, quick when moving.
export class OneEuro {
  constructor(size, minCutoff = 1.2, beta = 0.6, derivativeCutoff = 1) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.derivativeCutoff = derivativeCutoff;
    this.value = new Float32Array(size);
    this.speed = new Float32Array(size);
    this.time = null;
  }

  reset() { this.time = null; }

  // t in seconds; writes the filtered values back into `input`
  filter(input, t) {
    const { value, speed } = this;
    const n = value.length;
    const dt = this.time === null ? 0 : t - this.time;
    if (this.time === null || dt > 0.5 || dt < 0) {
      value.set(input.subarray(0, n));
      speed.fill(0);
      this.time = t;
      return input;
    }
    if (dt > 0) {
      this.time = t;
      const kd = smoothing(dt, this.derivativeCutoff);
      for (let i = 0; i < n; i++) {
        const d = (input[i] - value[i]) / dt;
        speed[i] += (d - speed[i]) * kd;
        const k = smoothing(dt, this.minCutoff + this.beta * Math.abs(speed[i]));
        value[i] += (input[i] - value[i]) * k;
      }
    }
    input.set(value);
    return input;
  }
}

// Share of the way to go in `dt` seconds for a low-pass filter of `cutoff` hertz.
export function smoothing(dt, cutoff) {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
}
