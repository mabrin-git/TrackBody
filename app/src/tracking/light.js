// The models see badly in the dark, and a grainy picture makes them tremble and lose the
// hands. So what they get to see is brighter and smoother than the picture on screen, as
// far as that is needed.

const PIECE = 8; // pixels; in 8 × 8 small pieces of the picture its grain is measured
const FACE = 16, WIDE = 32, HIGH = 18; // pixels of the small pictures of the face and of the whole
const EVERY = 400; // milliseconds from one measurement to the next
const BRIGHT = 130; // how bright a face should be, of 255; a little less will do

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// Says what is to be done: { lift: how many times brighter, soft: pixels of blur }.
export class LightMeter {
  constructor() {
    const side = PIECE * PIECE;
    this.ctx = new OffscreenCanvas(side + WIDE, side).getContext('2d', { alpha: false, willReadFrequently: false });
    this.reset();
  }

  reset() { this.light = { lift: 1, soft: 0 }; this.grain = 0; this.same = 0; this.before = null; this.count = 0; this.next = 0; }

  // `points`: the person in the picture as the body model sees them, or null; t in milliseconds.
  look(frame, points, t) {
    if (this.before || t >= this.next) {
      const now = this.#read(frame, points);
      // Two pictures in a row tell how grainy they are.
      if (this.before) { this.#judge(this.before, now, frame.width); this.before = null; this.next = t + EVERY; } else this.before = now;
    }
    return this.light;
  }

  #read(frame, points) {
    const { ctx } = this, { width, height } = frame, side = PIECE * PIECE;
    for (let i = 0; i < side; i++) {
      const across = i % PIECE, down = (i - across) / PIECE;
      const x = Math.round((across + 0.5) / PIECE * width - PIECE / 2), y = Math.round((down + 0.5) / PIECE * height - PIECE / 2);
      ctx.drawImage(frame, x, y, PIECE, PIECE, across * PIECE, down * PIECE, PIECE, PIECE);
    }
    ctx.drawImage(frame, side, FACE, WIDE, HIGH);
    const face = points && faceOf(points, width, height);
    if (face) ctx.drawImage(frame, face.x, face.y, face.size, face.size, side, 0, FACE, FACE);
    const { data } = ctx.getImageData(0, 0, side + WIDE, side);
    const grey = new Float32Array(data.length / 4);
    for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
    return { grey, face: !!face, nobody: !points };
  }

  #judge(before, { grey, face, nobody }, width) {
    const side = PIECE * PIECE, row = side + WIDE;
    const pieces = [];
    for (let i = 0; i < side; i++) {
      const start = (i - i % PIECE) * row + (i % PIECE) * PIECE;
      let sum = 0, squares = 0, bright = 0;
      for (let y = 0; y < PIECE; y++) {
        for (let x = 0; x < PIECE; x++) {
          const at = start + y * row + x, d = grey[at] - before.grey[at];
          sum += d; squares += d * d; bright += grey[at] / side;
        }
      }
      // Black and white have no grain. Nor does it count that something moves.
      if (bright > 6 && bright < 246) pieces.push(Math.sqrt(Math.max(squares - sum * sum / side, 0) / (side - 1) / 2));
    }
    pieces.sort((a, b) => a - b);
    const grain = pieces.length > 8 ? pieces[Math.floor(pieces.length * 0.4)] : 0;

    const { light } = this, share = this.count++ < 2 ? 1 : 0.3;
    const middle = (x0, y0, w, h) => { let s = 0; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) s += grey[y * row + x]; return s / w / h; };
    let lift = light.lift;
    if (face) lift = clamp(BRIGHT / middle(side + 3, 3, FACE - 6, FACE - 6) - 0.3, 1, 5);
    else if (nobody) lift = clamp(0.7 * BRIGHT / middle(side, FACE, WIDE, HIGH), 1, 4);
    // Some cameras send the same picture twice when it is dark, which says nothing.
    this.same = grain ? 0 : this.same + 1;
    if (grain || this.same > 4) this.grain += (grain - this.grain) * share;
    lift = light.lift + (lift - light.lift) * share;
    this.light = { lift, soft: clamp((this.grain * lift - 1.5) / 3.5, 0, 1.5) * 0.8 * width / 1280 };
  }
}

// Where the face is, if it is turned towards the camera.
function faceOf(points, width, height) {
  const at = (i) => [points[i * 4] * width, points[i * 4 + 1] * height];
  const [nose, left, right, one, other] = [0, 7, 8, 9, 10].map(at);
  const size = left[0] - right[0], mouth = (one[1] + other[1]) / 2;
  if (size < 12 || points[3] < 0.5) return null;
  const x = (left[0] + right[0]) / 2, y = nose[1];
  if (x < 0 || x > width || y < 0 || y > height || Math.abs(mouth - y) > size) return null;
  return { x: x - size / 2, y: y - size / 2, size };
}

// Prepares a picture for a model. `room` keeps the canvas; `soft` counts in pixels of the picture.
export function develop(picture, { lift, soft }, room) {
  if (lift < 1.1 && soft < 0.2) return picture;
  const { width, height } = picture;
  let { ctx } = room;
  if (ctx?.canvas.width !== width || ctx.canvas.height !== height) ctx = room.ctx = new OffscreenCanvas(width, height).getContext('2d', { alpha: false });
  const bright = `brightness(${lift.toFixed(3)})`;
  ctx.filter = bright;
  ctx.drawImage(picture, 0, 0);
  if (soft >= 0.2) {
    // Over the sharp one, because blur fades out towards the edges.
    ctx.filter = `${bright} blur(${soft.toFixed(2)}px)`;
    ctx.drawImage(picture, 0, 0);
  }
  return ctx.canvas;
}
