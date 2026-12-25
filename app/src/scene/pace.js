// Decides at which refreshes of the display a picture is drawn. The character should
// move as smoothly as the display allows. But the tracking works on the same graphics
// chip, and when it no longer gets through what the camera sends, it comes first.
const SMOOTH = 21; // milliseconds between two pictures at most
const ENOUGH = 36; // the same when the tracking gets through less than half of its work
const PATIENCE = 6000; // milliseconds before more pictures are tried again; twice as long every time

export class Pace {
  constructor() {
    this.refresh = 1000 / 60; // milliseconds between two refreshes
    this.least = Infinity;
    this.seen = this.count = this.last = this.strain = this.again = 0;
    this.every = 1; // at every refresh, every second one and so on
    this.patience = PATIENCE;
    this.share = 1;
  }

  // To be asked at every refresh.
  due(now) {
    const gap = now - this.last;
    this.last = now;
    if (gap > 3) this.least = Math.min(this.least, gap);
    if (++this.seen >= 90) { this.refresh = Math.min(this.least, 34); this.least = Infinity; this.seen = 0; }
    if (++this.count < this.every) return false;
    this.count = 0;
    return true;
  }

  // To be told a few times a second how many pictures came and how many of them were
  // looked at; the tracking has done enough with thirty a second.
  adapt(came, done, seconds, now) {
    const enough = Math.min(came, 30 * seconds);
    if (enough < 1) return;
    this.share += (Math.min(done / enough, 1) - this.share) * 0.3;
    this.strain = this.share < 0.8 ? this.strain + 1 : 0;
    if (this.strain > 4 && this.refresh * (this.every + 1) < (this.share < 0.5 ? ENOUGH : SMOOTH)) {
      this.every++;
      this.strain = 0;
      this.again = now + this.patience;
      this.patience *= 2;
    } else if (this.every > 1 && this.share > 0.93 && now > this.again) this.every--;
  }

  // Nothing is tracked any more.
  rest() { this.every = 1; this.strain = 0; this.share = 1; this.patience = PATIENCE; }
}
