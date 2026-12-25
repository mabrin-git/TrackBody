// Which side of the body is the left one.
//
// Somebody who is seen from behind the body model now and then takes for somebody who looks
// at the camera. From one picture to the next left and right have changed places, and the
// character would spin round and back again. In a true turn one shoulder passes in front of
// the other; here they shrink into each other and come out on the wrong sides.
const PAIRS = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];
const SHRUNK = 0.6; // how close together shoulders may come to say anything
const BEFORE = 0.5; // seconds after which anything may have happened
const NEW = 0.3; // seconds in which it is still open which side is which
const PATIENCE = 0.4; // seconds after which a model that insists is believed,
const DOUBTFUL = 0.1; // or ten times as long if the face says otherwise

function exchange(points, size) {
  for (const [a, b] of PAIRS) for (let k = 0; k < size; k++) { const v = points[a * size + k]; points[a * size + k] = points[b * size + k]; points[b * size + k] = v; }
}

export class Sides {
  constructor() { this.reset(); }

  reset() {
    this.last = null; // from the right shoulder to the left one when they were last seen clearly, and when
    this.usual = 0; // how far apart they are
    this.clear = 1; // and how far now, as a share of that: shoulders that have shrunk into each other tell nothing
    this.time = 0;
    this.since = null; // when left and right were settled
    this.doubt = 0;
  }

  // Puts right what the model has mixed up. `time` in milliseconds; `faced`: whether a face is seen.
  settle({ image, world }, time, faced) {
    const across = [0, 1, 2].map((k) => world[33 + k] - world[36 + k]), wide = Math.hypot(...across);
    const gone = Math.max((time - this.time) / 1000, 0);
    this.time = time;
    this.usual = Math.max(wide, this.usual * Math.exp(-gone / 3));
    this.clear = wide / Math.max(this.usual, 1e-3);
    const clear = this.clear > SHRUNK, { last } = this;
    let mixed = false;
    if (last && time - last.time < 1000 * BEFORE) {
      const alike = across.reduce((sum, v, k) => sum + v * last.across[k], 0) / (wide * Math.hypot(...last.across) || 1);
      mixed = alike < (clear ? -0.3 : 0);
    }
    if (mixed && time - this.since < 1000 * NEW) { mixed = false; this.since = time; }
    this.since ??= time;
    if (mixed) {
      // Whoever looks at the camera has the left shoulder on the right in the picture.
      this.doubt += gone * ((across[0] > 0) === faced ? 1 : DOUBTFUL);
      if (this.doubt > PATIENCE) { mixed = false; this.since = time; }
    }
    if (mixed) { exchange(image, 4); exchange(world, 3); } else this.doubt = 0;
    if (clear) this.last = { time, across: across.map((v) => (mixed ? -v : v)) };
    return mixed;
  }
}
