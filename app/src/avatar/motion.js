// How things with weight move.

// Follows a goal so that neither its place nor its speed ever leaps: it gathers way,
// and comes to rest where it is going without swinging past.
export class Follower {
  constructor(size) {
    this.value = new Float64Array(size);
    this.speed = new Float64Array(size);
    this.fresh = true; // the first goal is taken up at once
  }

  reset() { this.fresh = true; }

  // `seconds`: how much it lags behind; two thirds of the way take about twice as long.
  // `most`: how fast the place given by the first three values may move.
  follow(goal, dt, seconds, most = Infinity) {
    const { value, speed } = this;
    if (this.fresh) { value.set(goal); speed.fill(0); this.fresh = false; return value; }
    const left = Math.exp(-dt / seconds);
    // Something far away draws no harder than what is within reach.
    const near = most < Infinity ? Math.min(2 * most * seconds / Math.max(Math.hypot(value[0] - goal[0], value[1] - goal[1], value[2] - goal[2]), 1e-9), 1) : 1;
    for (let i = 0; i < value.length; i++) {
      const off = (value[i] - goal[i]) * near, push = speed[i] + off / seconds;
      value[i] += (off + push * dt) * left - off;
      speed[i] = (speed[i] - push * dt / seconds) * left;
    }
    return value;
  }
}
