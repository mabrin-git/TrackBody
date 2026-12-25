// Feeds the camera picture to the tracking threads and puts their answers
// together. Everything is reported in unmirrored picture coordinates, and
// "left" always means the person's own left.
import { focalLength } from './geometry.js';
import { HandShape, handScale } from './hand.js';
import { Net, describeDoubt, describeHand, placeBody } from './depth.js';
import { Sides } from './sides.js';

const FACE_PX = 416;
const HAND_PX = 384;
const HEAD_METRES = 0.46; // side of the square cut around the head
const HAND_METRES = 0.46;
const FACE_METRES = 0.2; // forehead to chin, as the face model sees it
const STALE = 0.4; // seconds without an answer before a body part counts as lost
const NEAR = 300; // milliseconds for which a hand is looked for where it was seen last
const DOUBT = -0.2; // above it what was found is taken for something else than the hand
const WIDER = [1.5, 1, 0.7, 1]; // sizes of the cut-out in which a hand is looked for that does not turn up

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

class Lane {
  constructor(role, base) {
    this.role = role;
    this.base = base;
    this.busy = false;
    this.ready = false;
    this.cost = 0;
    this.job = null;
    this.frame = 0; // number of the camera frame it last worked on
  }

  async open(delegate) {
    this.worker?.terminate();
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.busy = this.ready = false;
    await new Promise((resolve, reject) => {
      this.worker.onerror = (event) => reject(new Error(event.message || 'worker did not start'));
      this.worker.onmessage = ({ data }) => (data.type === 'ready' ? resolve() : reject(new Error(data.message)));
      this.worker.postMessage({ type: 'load', role: this.role, base: this.base, delegate });
    });
    this.delegate = delegate;
    this.ready = true;
    this.worker.onmessage = ({ data }) => {
      this.busy = false;
      if (data.type === 'result') {
        this.cost += (data.cost - this.cost) * 0.1;
        this.onresult?.(data, this.job);
        this.onfree?.();
      } else {
        this.onfail?.(new Error(data.message));
      }
    };
    this.worker.onerror = (event) => { this.busy = false; this.onfail?.(new Error(event.message)); };
  }

  send(message, transfer, job) {
    this.busy = true;
    this.job = job;
    this.worker.postMessage({ type: 'frame', ...message }, transfer);
  }
}

const STRIDE = 0.1; // how far a cut-out may move at once without the model losing the hand, in its own size
const GROWTH = 0.2; // and by how much it may grow or shrink

// A square cut-out that stays where it is until its subject comes near the edge.
// Every move makes the model behind it search anew (`afresh`), because a model looks for
// its subject where it was in the last cut-out.
class Crop {
  constructor(slack) { this.slack = slack; this.rect = null; this.sent = null; this.held = false; }
  aim(cx, cy, size) {
    const r = this.rect;
    if (!r || Math.max(Math.abs(cx - r.cx), Math.abs(cy - r.cy)) > r.size * this.slack || size > r.size * 1.35 || size < r.size * 0.65) this.rect = { cx, cy, size };
    return this.rect;
  }
  // To be called when the cut-out goes to the model: does it have to search anew?
  send() { const afresh = this.sent !== this.rect; this.sent = this.rect; return afresh; }
  clear() { this.rect = null; }
}

// A hand that is hard to make out can be followed where it would not be found anew. For
// this the model is led over from one cut-out to the next in small steps, all of them in
// the same picture. Returns the part of the picture for it, and the steps, or null if the
// new place is somewhere else altogether.
function wayOver(from, { rect, cover }) {
  const move = Math.hypot(rect.cx - from.cx, rect.cy - from.cy) / Math.min(rect.size, from.size), grow = Math.abs(Math.log(rect.size / from.size));
  if (move > 0.6 || grow > 0.8) return null;
  const count = Math.ceil(Math.max(move / STRIDE, grow / GROWTH)) - 1;
  if (count < 1) return { steps: [] };
  const low = (k) => Math.min(rect[k] - rect.size / 2, from[k] - from.size / 2), high = (k) => Math.max(rect[k] + rect.size / 2, from[k] + from.size / 2);
  const [x0, y0] = [low('cx'), low('cy')], size = Math.max(high('cx') - x0, high('cy') - y0);
  const steps = Array.from({ length: count }, (_, i) => {
    const u = (i + 1) / (count + 1), at = (k) => from[k] + (rect[k] - from[k]) * u, wide = at('size');
    const moved = (v, k) => 0.5 + (rect[k] + (v - 0.5) * rect.size - at(k)) / wide;
    return { x: (at('cx') - wide / 2 - x0) / size, y: (at('cy') - wide / 2 - y0) / size, size: wide / size, cover: cover && { x: moved(cover.x, 'cx'), y: moved(cover.y, 'cy'), angle: cover.angle } };
  });
  return { steps, rect: { cx: x0 + size / 2, cy: y0 + size / 2, size }, px: Math.min(Math.round(HAND_PX * size / Math.min(rect.size, from.size)), 640) };
}

function bounds(points, width, height) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i] * width, y = points[i + 1] * height;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, size: Math.max(x1 - x0, y1 - y0) };
}

// Landmarks from crop coordinates back to normalised picture coordinates.
function uncrop(points, rect, width, height) {
  const x0 = rect.cx - rect.size / 2, y0 = rect.cy - rect.size / 2;
  for (let i = 0; i < points.length; i += 3) {
    points[i] = (x0 + points[i] * rect.size) / width;
    points[i + 1] = (y0 + points[i + 1] * rect.size) / height;
    points[i + 2] = points[i + 2] * rect.size / width;
  }
  return points;
}

function cut(source, rect, px) {
  const x = Math.round(rect.cx - rect.size / 2), y = Math.round(rect.cy - rect.size / 2);
  const size = Math.max(2, Math.round(rect.size));
  return createImageBitmap(source, x, y, size, size, { resizeWidth: px, resizeHeight: px, resizeQuality: 'low' });
}

export class Tracker {
  constructor(base) {
    this.base = base;
    this.nets = null; // what corrects the depth of arms and hands
    this.wantMask = false;
    this.frame = 0; // how many pictures have come
    this.frameTime = 0;
    this.answers = 0; // for how many of them the body is known
    this.lanes = { body: new Lane('body', base), face: new Lane('face', base), hands: new Lane('hands', base) };
    this.lanes.body.onresult = (data, job) => this.#gotBody(data, job);
    this.lanes.face.onresult = (data, job) => this.#gotFace(data, job);
    this.lanes.hands.onresult = (data, job) => this.#gotHands(data, job);
    for (const lane of Object.values(this.lanes)) {
      lane.onfail = (error) => this.#recover(lane, error);
      lane.onfree = () => this.#pump();
    }
    this.faceCrop = new Crop(0.17);
    this.sides = new Sides();
    this.hand = {
      left: { crop: new Crop(0.2), joints: [15, 17, 19], elbow: 13, shape: new HandShape('left'), last: null, astray: 0, hits: 0, hit: 0, known: null, rumour: null },
      right: { crop: new Crop(0.2), joints: [16, 18, 20], elbow: 14, shape: new HandShape('right'), last: null, astray: 0, hits: 0, hit: 0, known: null, rumour: null },
    };
    this.reset();
  }

  reset() {
    this.body = this.face = this.left = this.right = null;
    this.light = { lift: 1, soft: 0 };
    this.bodies = []; // the last few, newest first
    this.sides.reset();
    this.bodyTimes = [];
    this.faceBox = null;
    this.faceCrop.clear();
    for (const h of [this.hand.left, this.hand.right]) { h.last = h.known = h.rumour = null; h.astray = 0; h.hits = 0; h.misses = 0; h.crop.clear(); h.shape.reset(); }
  }

  // Loads the models: on the graphics card, or on the processor if that fails.
  async load(onProgress = () => {}) {
    let done = 0;
    const net = async (name) => {
      const answer = await fetch(new URL(`models/${name}.bin`, this.base));
      if (!answer.ok) throw new Error(`${name}.bin: ${answer.status}`);
      return new Net(new Float32Array(await answer.arrayBuffer()));
    };
    Promise.all([net('arms'), net('hands'), net('sure'), net('body'), net('head'), net('palm')])
      .then(([arm, hand, sure, body, head, palm]) => { this.nets = { arm, hand, sure, body, head, palm }; }, (e) => console.warn('depth is left as the models see it', e));
    await Promise.all(Object.values(this.lanes).map(async (lane) => {
      try {
        await lane.open('GPU');
      } catch (error) {
        console.warn(`${lane.role}: falling back to the processor`, error);
        await lane.open('CPU');
      }
      onProgress(++done / 3);
    }));
  }

  async #recover(lane, error) {
    console.warn(`${lane.role} tracking stopped`, error);
    if (lane.recovering) return;
    lane.recovering = true;
    lane.ready = false;
    lane.failures = (lane.failures ?? 0) + 1;
    try {
      await lane.open(lane.failures > 2 ? 'CPU' : 'GPU');
    } catch (second) {
      this.onerror?.(second);
    }
    lane.recovering = false;
  }

  // Follows a playing <video>. A thread that finishes takes the newest frame at
  // once and skips any it missed, so the delay never builds up.
  follow(video) {
    this.stop();
    this.video = video;
    const run = this.run = {};
    const next = () => { if (this.run === run) video.requestVideoFrameCallback(onFrame); };
    const onFrame = (now) => {
      if (this.run !== run) return;
      next();
      this.tick(now);
    };
    next();
  }

  // A new camera frame is on screen.
  tick(now) {
    this.frame++;
    this.frameTime = now;
    this.#pump();
  }

  stop() {
    this.run = null;
    this.video = null;
    for (const lane of Object.values(this.lanes)) if (lane.ready) lane.worker.postMessage({ type: 'forget' });
    this.reset();
  }

  #pump() {
    const source = this.video;
    if (!source || source.readyState < 2 || !source.videoWidth) return;
    const width = source.videoWidth, height = source.videoHeight, time = this.frameTime;
    const { body, face, hands } = this.lanes;
    const free = (lane) => lane.ready && !lane.busy && lane.frame !== this.frame;
    if (free(body)) {
      body.busy = true;
      body.frame = this.frame;
      createImageBitmap(source).then(
        (frame) => body.send({ frame, time, wantMask: this.wantMask }, [frame], { width, height, time, run: this.run }),
        () => { body.busy = false; },
      );
    }
    // The body is followed on every frame. Face and hands share what time is left,
    // one at a time: all three at once would choke a laptop graphics chip.
    if (face.busy || hands.busy) return;
    const faceFirst = free(face) && (face.frame <= hands.frame || !free(hands));
    if (!this.body) {
      const lane = faceFirst ? face : hands;
      if (free(lane)) this.#keepWarm(lane, time);
      return;
    }
    if (faceFirst) {
      face.frame = this.frame;
      const rect = this.#aimFace(width, height);
      if (rect) {
        face.busy = true;
        const afresh = this.faceCrop.send();
        cut(source, rect, FACE_PX).then(
          (frame) => face.send({ frame, light: this.#lightFor(rect, FACE_PX, 0.5), time, afresh }, [frame], { rect, width, height, time, run: this.run }),
          () => { face.busy = false; },
        );
        return;
      }
      this.face = null;
    }
    if (free(hands)) {
      hands.frame = this.frame;
      const pair = this.#aimHands(width, height, time);
      if (pair) {
        hands.busy = true;
        for (const h of pair) {
          if (!h) continue;
          const from = h.crop.held ? h.crop.sent : null;
          h.afresh = h.crop.send() && h.crop.held;
          h.way = h.afresh && from ? wayOver(from, h) : null;
        }
        Promise.all(pair.flatMap((h) => [h && cut(source, h.rect, HAND_PX), h?.way?.rect && cut(source, h.way.rect, h.way.px)])).then(
          (frames) => hands.send(
            { crops: pair.map((h, i) => h && { frame: frames[2 * i], light: this.#lightFor(h.rect, HAND_PX), cover: h.cover, afresh: h.afresh, way: h.way && { frame: frames[2 * i + 1], steps: h.way.steps } }), size: HAND_PX, time },
            frames.filter(Boolean), { pair, width, height, time, run: this.run },
          ),
          () => { hands.busy = false; },
        );
      } else this.left = this.right = null;
    }
  }

  // With nobody in the picture the graphics chip would have so little to do that it slows
  // down, and up again soon after, and each time every picture stops for half a second.
  // So the models go over the last thing they knew until somebody is back.
  #keepWarm(lane, time) {
    lane.frame = this.frame;
    for (const crop of [this.faceCrop, this.hand.left.crop, this.hand.right.crop]) { crop.sent = null; crop.held = true; }
    lane.send({ again: true, time }, [], { run: null });
  }

  // What light.js says about the picture, for a part of it that is cut out. A face is
  // read better when it stays a little sharper.
  #lightFor(rect, px, share = 1) { return { lift: this.light.lift, soft: this.light.soft * share * px / rect.size }; }

  // Pixels per metre at the depth of one body joint.
  #scaleAt(joint, width, height) {
    const depth = -(this.body.points[joint * 3 + 2] + this.body.place[2]);
    return focalLength(width, height) / Math.max(depth, 0.2);
  }

  #aimFace(width, height) {
    const { body, faceCrop } = this;
    let expected = null;
    if (body?.place) {
      let x = 0, y = 0;
      for (const i of [0, 2, 5, 7, 8]) { x += body.image[i * 4]; y += body.image[i * 4 + 1]; }
      expected = { cx: x / 5 * width, cy: y / 5 * height, size: HEAD_METRES * this.#scaleAt(0, width, height) };
    }
    const box = this.faceBox;
    if (box && expected && Math.hypot(box.cx - expected.cx, box.cy - expected.cy) > expected.size * 0.5) this.faceBox = null;
    let rect;
    if (this.faceBox) rect = faceCrop.aim(box.cx, box.cy, box.size * HEAD_METRES / FACE_METRES);
    else if (expected) rect = faceCrop.aim(expected.cx, expected.cy, expected.size);
    else rect = faceCrop.aim(width / 2, height / 2, Math.max(width, height));
    const half = rect.size / 2;
    const outside = rect.cx + half < 0 || rect.cx - half > width || rect.cy + half < 0 || rect.cy - half > height;
    return outside ? null : rect;
  }

  #aimHand(hand, width, height, time) {
    const { body } = this;
    const { crop } = hand;
    if (hand.last && time - hand.last.time > NEAR) hand.last = null;
    const { last } = hand;
    const [wrist, pinky, index] = hand.joints;
    const at = (i) => [body.image[i * 4] * width, body.image[i * 4 + 1] * height];
    if (body.place && (last || body.image[wrist * 4 + 3] > 0.2)) {
      const size = HAND_METRES * this.#scaleAt(wrist, width, height), zoom = !last && hand.misses > 4 ? WIDER[(hand.misses - 5) % WIDER.length] : 1;
      const [wx, wy] = at(wrist), [px, py] = at(pinky), [ix, iy] = at(index);
      const cx = wx + ((px + ix) / 2 - wx) * 1.1, cy = wy + ((py + iy) / 2 - wy) * 1.1;
      // Close to the camera the body model now and then believes a hand has left the
      // picture. For a while the place where it was just seen counts for more, unless it
      // is not there any longer.
      const gone = cx < 0 || cx > width || cy < 0 || cy > height || body.image[wrist * 4 + 3] < 0.4;
      const near = last && Math.hypot(last.cx - cx, last.cy - cy) < size * (hand.misses > 1 && !gone ? 0.25 : 0.5);
      hand.astray = last && !near && gone ? hand.astray + 1 : 0;
      if (near || (last && gone && hand.astray <= 8)) {
        // How large it has to be the hand knows no better than the arm.
        const rect = crop.aim(last.cx, last.cy, Math.sqrt(size * clamp(HAND_METRES * last.scale, size * 0.5, size * 2)));
        return { crop, rect, middle: [last.cx, last.cy], wrist: near ? [wx, wy] : last.wrist, size };
      }
      if (cx > -size / 3 && cx < width + size / 3 && cy > -size / 3 && cy < height + size / 3) {
        if (zoom !== 1) crop.clear();
        return { crop, rect: crop.aim(cx, cy, size * zoom), middle: [cx, cy], wrist: [wx, wy], size, zoom };
      }
    }
    hand.last = null;
    hand.astray = 0;
    crop.clear();
    return null;
  }

  #aimHands(width, height, time) {
    const left = this.#aimHand(this.hand.left, width, height, time);
    const right = this.#aimHand(this.hand.right, width, height, time);
    if (!left && !right) return null;
    if (left && right) {
      left.cover = coverOther(left, right);
      right.cover = coverOther(right, left);
    }
    return [left, right];
  }

  #gotBody({ body, mask, frame, light }, { width, height, time, run }) {
    if (run !== this.run) { frame.close(); return; }
    this.light = light;
    if (body) {
      this.sides.settle(body, time, !!this.face && time - this.face.time < 500);
      this.body = { ...body, width, height, time, clear: this.sides.clear };
      Object.assign(this.body, placeBody(this.body));
      this.bodies.unshift(this.body);
      this.bodies.length = Math.min(this.bodies.length, 5);
    } else {
      // Without a body the other models only guess.
      this.body = this.face = this.left = this.right = this.faceBox = null;
      this.bodies.length = 0;
      this.sides.reset();
    }
    this.answers++;
    this.bodyTimes.push(performance.now());
    if (this.bodyTimes.length > 30) this.bodyTimes.shift();
    this.onframe?.({ frame, mask, body: this.body, width, height, time });
  }

  #gotFace({ face }, { rect, width, height, time, run }) {
    if (run !== this.run || !this.body) return;

    if (face) {
      const image = uncrop(face.points, rect, width, height);
      const box = bounds(image, width, height);
      // Half covered by a hand, the face now and then shrinks to an eye and a cheek.
      const usual = this.body.place ? box.size / (FACE_METRES * this.#scaleAt(0, width, height)) : 1;
      if (usual > 0.55 && usual < 1.8) {
        this.faceBox = box;
        this.face = { image, matrix: face.matrix, shapes: face.shapes, rect, width, height, time };
        this.onface?.(this.face);
        return;
      }
    }
    this.faceBox = null;
    this.faceCrop.sent = null;
    this.#expire('face', time);
  }

  #gotHands({ hands }, { pair, width, height, time, run }) {
    if (run !== this.run || !this.body) return;
    // The body as it was in the same picture: a fast hand is soon somewhere else.
    const body = this.bodies.reduce((a, b) => (Math.abs(b.time - time) < Math.abs(a.time - time) ? b : a), this.body);
    const found = hands.map((hand, n) => {
      if (pair[n]) pair[n].crop.held = !!hand;
      const own = this.hand[n ? 'right' : 'left'];
      own.misses = hand || !pair[n] ? 0 : own.misses + 1;
      if (!hand) return null;
      const image = uncrop(hand.points, pair[n].rect, width, height);
      return { image, world: hand.world, label: hand.label, sure: hand.sure, box: bounds(image, width, height), width, height, time };
    });
    this.#whose(found, pair, body);
    ['left', 'right'].forEach((side, n) => {
      const hand = found[n];
      const own = this.hand[side];
      const large = pair[n]?.zoom > 1; // in a large cut-out a hand is found, but hardly read
      let sure = hand && this.#believe(own, hand, body, (pair[n] ?? pair[1 - n]).size);
      if (sure && large) sure = null;
      if (hand && sure !== false) own.last = { ...hand.box, scale: large ? pair[n].size / HAND_METRES : handScale(hand, width, height), wrist: [hand.image[0] * width, hand.image[1] * height], time };
      if (sure) {
        Object.assign(hand, own.shape.read(hand, forearmOf(own, body), this.#guess(side, hand, own, body)));
        // A hand that turns up once and is gone again was probably none.
        own.hits = own.hits * Math.exp((own.hit - time) / 300) + 1;
        own.hit = time;
        hand.sureness = Math.min(own.hits / 3, 1);
        this[side] = hand;
      } else {
        // To be looked for once more where the body model sees it.
        if (sure !== null) { own.last = null; own.crop.sent = null; }
        this.#expire(side, time);
      }
    });
    this.onhands?.(this.left, this.right);
  }

  // A hand is not suddenly somewhere else. What turns up at another place of the arm,
  // or turned another way, than a moment ago, and not where the body model sees the
  // wrist, has to be found three times in a row before it counts, and what comes out of
  // nothing twice. Returns true, false, or null for a hand that has to be found again but
  // may well be one.
  #believe(own, { image, width, height, time }, body, size) {
    const px = (i) => [image[i * 3] * width / size * HAND_METRES, image[i * 3 + 1] * height / size * HAND_METRES];
    const [wrist, index, middle, little] = [px(0), px(5), px(9), px(17)];
    const arm = [0, 1].map((k) => body.image[own.joints[0] * 4 + k] * (k ? height : width) / size * HAND_METRES);
    const now = { time, at: [0, 1].map((k) => (wrist[k] + index[k] + little[k]) / 3 - arm[k]), palm: [0, 1].map((k) => middle[k] - wrist[k]) };
    const off = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const like = (o) => o && time - o.time < 500 && off(o.at, now.at) < 0.07 && off(o.palm, now.palm) < 0.09;
    if (!like(own.known) && off(wrist, arm) > 0.03) {
      const other = own.known && time - own.known.time < 500;
      own.rumour = { ...now, count: (like(own.rumour) ? own.rumour.count : 0) + 1 };
      if (own.rumour.count < (other ? 3 : 2)) return other ? false : null;
    }
    own.known = now;
    own.rumour = null;
    return true;
  }

  // What the network makes of a hand, turned back to the side it belongs to.
  #guess(side, hand, own, body) {
    if (!this.nets || !body.place) return null;
    const m = side === 'left' ? 1 : -1;
    const n = this.nets.hand.run(describeHand(side, hand, armOf(own, body)));
    return {
      forward: [n[0] * m, n[1], n[2]], across: [n[3] * m, n[4], n[5]],
      bends: [6, 9, 12, 15].map((i) => [n[i], n[i + 1], n[i + 2]]), spreads: [n[18], n[19], n[20], n[21]],
      thumb: [22, 25, 28].map((i) => [n[i], n[i + 1], n[i + 2]]),
    };
  }

  // Hands that come close or cross are easily taken for one another. Whose hand has
  // been found is judged by whose wrist is near and by which hand it looks like.
  #whose(found, pair, body) {
    const { image, width, height } = body;
    const against = (hand, n) => {
      const wrist = pair[n]?.wrist ?? [image[(15 + n) * 4] * width, image[(15 + n) * 4 + 1] * height];
      const size = pair[n]?.size ?? pair[1 - n].size;
      const off = Math.hypot(hand.image[0] * width - wrist[0], hand.image[1] * height - wrist[1]) / size;
      return Math.min(off, 1) + (hand.label === (n ? 'Right' : 'Left') ? 0 : 0.3 * hand.sure);
    };
    const [a, b] = found;
    if (a && b) {
      let apart = 0;
      for (let i = 0; i < 63; i += 3) apart += Math.hypot((a.image[i] - b.image[i]) * width, (a.image[i + 1] - b.image[i + 1]) * height) / 21;
      if (apart < 0.25 * Math.max(a.box.size, b.box.size)) {
        // Both models look at the same hand.
        const owner = against(a, 0) + against(b, 0) <= against(a, 1) + against(b, 1) ? 0 : 1;
        found[1 - owner] = null;
      } else if (against(a, 0) + against(b, 1) > against(a, 1) + against(b, 0) + 0.2) [found[0], found[1]] = [b, a];
    } else if (a || b) {
      const n = a ? 0 : 1, hand = a ?? b;
      if (against(hand, n) > against(hand, 1 - n) + 0.3) { found[n] = null; found[1 - n] = hand; }
    }
    // Now and then a neck or a sleeve is taken for a hand.
    ['left', 'right'].forEach((side, n) => {
      const hand = found[n];
      if (!hand) return;
      if (this.nets && body.place) [hand.doubt] = this.nets.sure.run(describeDoubt(side, hand, body, armOf(this.hand[side], body)));
      if (hand.doubt > DOUBT || against(hand, n) > 0.95) found[n] = null;
    });
  }

  #expire(part, time) {
    if (this[part] && time - this[part].time > STALE * 1000 * Math.max(this[part].sureness ?? 1, 0.3)) this[part] = null;
  }

  get fps() {
    const t = this.bodyTimes;
    if (t.length < 5 || performance.now() - t[t.length - 1] > 1000) return 0;
    return (t.length - 1) * 1000 / (t[t.length - 1] - t[0]);
  }
}

// The arm behind a hand, as the networks want to know it.
function armOf({ joints: [wrist], elbow }, { points, place, image, width, height }) {
  const z = (i) => points[i * 3 + 2], at = (i) => [image[i * 4], image[i * 4 + 1]];
  const depth = -(place[2] + (z(11) + z(12)) / 2);
  return { elbow: at(elbow), wrist: at(wrist), slope: (z(wrist) - z(elbow)) / 0.25, scale: focalLength(width, height) / Math.max(depth, 0.2) };
}

function forearmOf({ joints: [wrist], elbow }, { points, image }) {
  if (Math.min(image[wrist * 4 + 3], image[elbow * 4 + 3]) < 0.5) return null;
  const d = [0, 1, 2].map((k) => points[wrist * 3 + k] - points[elbow * 3 + k]);
  const long = Math.hypot(...d);
  return long > 0.05 ? d.map((v) => v / long) : null;
}

// The part of a cut-out that lies on the other hand's side of the line half way
// between the two, in cut-out coordinates, or null when the hands are well apart.
function coverOther({ rect, middle, size }, { middle: other }) {
  const dx = other[0] - middle[0], dy = other[1] - middle[1];
  const gap = Math.hypot(dx, dy);
  if (gap < size * 0.1 || gap > size * 1.2) return null;
  const at = (c, m, d) => 0.5 + (m + d / 2 - c) / rect.size;
  return { x: at(rect.cx, middle[0], dx), y: at(rect.cy, middle[1], dy), angle: Math.atan2(dy, dx) };
}
