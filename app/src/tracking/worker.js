// Tracking thread. The app starts three of these, one per role (body, face,
// hands), so the models run side by side and each keeps its own pace.
import {
  FilesetResolver, PoseLandmarker, FaceLandmarker, HandLandmarker, ImageSegmenter,
} from '../../lib/mediapipe/vision_bundle.mjs';
import { focalLength } from './geometry.js';
import { LightMeter, develop } from './light.js';

// Nothing leaves this computer. The library would otherwise post usage statistics
// to Google, so requests to any other address are refused before they start.
const localFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href);
  return url.origin === location.origin || url.protocol === 'blob:' || url.protocol === 'data:'
    ? localFetch(input, init)
    : Promise.reject(new TypeError('Outside requests are switched off'));
};

const MASK_PX = 256;
const PATIENCE = 350; // milliseconds without a trace of the legs after which they are looked for anew
const known = new Map(); // the last pictures in which a face and hands were found, while the camera is on
let role = null;
let onforget = null;
let lastTime = 0;

function makeCanvas(width, height = width) {
  const canvas = new OffscreenCanvas(width, height);
  return { canvas, ctx: canvas.getContext('2d', { alpha: false }) };
}

function pack(landmarks, withVisibility) {
  const stride = withVisibility ? 4 : 3;
  const out = new Float32Array(landmarks.length * stride);
  landmarks.forEach((p, i) => {
    out[i * stride] = p.x;
    out[i * stride + 1] = p.y;
    out[i * stride + 2] = p.z;
    if (withVisibility) out[i * stride + 3] = p.visibility ?? 1;
  });
  return out;
}

function packWorld(landmarks) {
  const out = pack(landmarks, false);
  for (let i = 0; i < out.length; i += 3) { out[i + 1] *= -1; out[i + 2] *= -1; }
  return out;
}

// Quick hands blur and drop out of the outline of the person, so the forearms and
// hands that the body model sees are added to it.
function addHands({ data, width, height }, { image, world }, frame) {
  const aspect = frame.width / frame.height; // lengths are in heights of the picture
  const at = (i) => [image[i * 4] * aspect, image[i * 4 + 1]];
  const gap = (a, b) => Math.hypot(at(a)[0] - at(b)[0], at(a)[1] - at(b)[1]);
  const metres = (a, b) => Math.hypot(world[a * 3] - world[b * 3], world[a * 3 + 1] - world[b * 3 + 1]);
  const trunk = [[11, 12], [11, 23], [12, 24], [0, 11], [0, 12]];
  const f = focalLength(frame.width, frame.height) / frame.height;
  const depth = f * trunk.reduce((s, [a, b]) => s + metres(a, b), 0) / trunk.reduce((s, [a, b]) => s + gap(a, b), 1e-6);

  const cover = ([x0, y0], [x1, y1], r) => {
    const sx = width / aspect, sy = height;
    const dx = x1 - x0, dy = y1 - y0, long = dx * dx + dy * dy || 1e-9;
    const right = Math.min(width - 1, Math.ceil((Math.max(x0, x1) + r) * sx)), bottom = Math.min(height - 1, Math.ceil((Math.max(y0, y1) + r) * sy));
    for (let j = Math.max(0, Math.floor((Math.min(y0, y1) - r) * sy)); j <= bottom; j++) {
      for (let i = Math.max(0, Math.floor((Math.min(x0, x1) - r) * sx)); i <= right; i++) {
        const x = (i + 0.5) / sx - x0, y = (j + 0.5) / sy - y0;
        const k = Math.min(Math.max((x * dx + y * dy) / long, 0), 1);
        const ax = x - dx * k, ay = y - dy * k; // from the nearest point of the bone
        const inside = 1 - Math.sqrt(ax * ax + ay * ay) / r;
        if (inside > 0) data[j * width + i] = Math.max(data[j * width + i], Math.min(inside * 4, 1) * 255);
      }
    }
  };
  for (const [elbow, wrist, pinky, index] of [[13, 15, 17, 19], [14, 16, 18, 20]]) {
    if (image[wrist * 4 + 3] < 0.5) continue;
    const nearer = world[wrist * 3 + 2] - (world[11 * 3 + 2] + world[12 * 3 + 2]) / 2;
    const size = f / Math.max(depth - nearer, 0.25); // heights of the picture per metre
    const [w, p, q] = [wrist, pinky, index].map(at);
    cover(at(elbow), w, 0.06 * size);
    cover(w, [w[0] + ((p[0] + q[0]) / 2 - w[0]) * 1.2, w[1] + ((p[1] + q[1]) / 2 - w[1]) * 1.2], 0.11 * size);
  }
}

// The graphics card prepares each part of a model when it is first used, which can
// take seconds on a new computer. So every model is made to see its subject in a
// meaningless picture once, by believing anything, and only then gets sensible.
async function rehearse(task, picky) {
  const { canvas, ctx } = makeCanvas(320);
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `hsl(${i * 47} 60% ${30 + (i * 29) % 50}%)`;
    ctx.fillRect((i * 83) % 300, (i * 131) % 300, 40 + (i * 17) % 90, 40 + (i * 31) % 90);
  }
  for (let i = 0; i < 2; i++) task.detectForVideo(canvas, ++lastTime).close?.();
  await task.setOptions(picky);
  return task;
}
const gullible = (options) => Object.fromEntries(Object.keys(options).map((k) => [k, 0.0001]));

const roles = {
  async body(files, model) {
    const picky = { minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 };
    const pose = await rehearse(await PoseLandmarker.createFromOptions(files(), {
      baseOptions: model('pose_landmarker_full.task'), runningMode: 'VIDEO', numPoses: 1, ...gullible(picky),
    }), picky);
    const person = await ImageSegmenter.createFromOptions(files(), {
      baseOptions: model('selfie_segmenter.tflite'), runningMode: 'VIDEO',
      outputConfidenceMasks: true, outputCategoryMask: false,
    });
    const small = makeCanvas(MASK_PX);
    person.segmentForVideo(small.canvas, ++lastTime).close(); // the same rehearsal
    const look = (frame, t) => {
      const result = pose.detectForVideo(frame, t);
      const body = result.landmarks.length
        ? { image: pack(result.landmarks[0], true), world: packWorld(result.worldLandmarks[0]) }
        : null;
      result.close?.();
      return body;
    };
    let astray = null, patience = PATIENCE;
    const meter = new LightMeter(), room = {};
    onforget = () => meter.reset();

    return ({ frame, wantMask }, t) => {
      const picture = develop(frame, meter.light, room);
      let body = look(picture, t);
      // Someone who rolls over or gets up quickly may leave the model behind, which then
      // goes on looking for the legs in the wrong place. So it has to find the person anew,
      // but less and less often as long as that does not help: legs may be behind a table.
      const legs = body ? legsSeen(body) : 1;
      if (legs > 0.35) { astray = null; if (legs > 0.6) patience = PATIENCE; } else if (t - (astray ??= t) > patience) {
        const again = look(picture, t = forget(pose, t + 1));
        if (again && legsSeen(again) > legs + 0.2) patience = PATIENCE; else patience = Math.min(patience * 3, 30000);
        body = again ?? body;
        astray = null;
      }
      let mask = null;
      if (wantMask) {
        small.ctx.drawImage(picture, 0, 0, MASK_PX, MASK_PX);
        const outline = person.segmentForVideo(small.canvas, t);
        const layer = outline.confidenceMasks[outline.confidenceMasks.length - 1];
        mask = { data: layer.getAsUint8Array().slice(), width: layer.width, height: layer.height };
        outline.close();
        if (body) addHands(mask, body, frame);
      }
      // The frame goes back with its result, so the picture on screen always
      // matches the pose and the outline that were found in it.
      return [{ body, mask, frame, light: meter.look(frame, body?.image, t) }, mask ? [frame, mask.data.buffer] : [frame]];
    };
  },

  async face(files, model) {
    const picky = { minFaceDetectionConfidence: 0.4, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5 };
    const face = await rehearse(await FaceLandmarker.createFromOptions(files(), {
      baseOptions: model('face_landmarker.task'), runningMode: 'VIDEO', numFaces: 1,
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true, ...gullible(picky),
    }), picky);
    const room = {};
    return ({ frame, light, afresh, again }, t) => {
      if (again) { repeat(face, 'face', t); return [{ face: null }]; }
      if (afresh) t = forget(face, t);
      const result = face.detectForVideo(develop(frame, light, room), t);
      if (!result.faceLandmarks.length) { frame.close(); return [{ face: null }]; }
      keep('face', frame);
      const shapes = result.faceBlendshapes[0].categories;
      return [{
        face: {
          points: pack(result.faceLandmarks[0], false),
          matrix: Float32Array.from(result.facialTransformationMatrixes[0].data),
          shapes: Object.fromEntries(shapes.map((c) => [c.categoryName, c.score])),
        },
      }];
    };
  },

  // Each hand has a model of its own, which follows it from frame to frame in its
  // own cut-out of the picture. When the cut-out has moved a third one searches the new
  // place. If it finds the hand they change places. If it does not, the one that still
  // has the hand is led over there.
  async hands(files, model) {
    const picky = { minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 };
    const create = async () => rehearse(await HandLandmarker.createFromOptions(files(), {
      baseOptions: model('hand_landmarker.task'), runningMode: 'VIDEO', numHands: 1, ...gullible(picky),
    }), picky);
    const own = [await create(), await create(), await create()], SPARE = 2;
    let small = null, idle = true; // whether the spare one holds nothing
    const room = {};
    // Hides the other hand when it is close by.
    const covered = (picture, cover, size) => {
      if (!cover) return picture;
      small ??= makeCanvas(size);
      const { ctx } = small;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(picture, 0, 0, size, size);
      ctx.translate(cover.x * size, cover.y * size);
      ctx.rotate(cover.angle);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, -2 * size, 4 * size, 4 * size);
      return small.canvas;
    };

    return ({ crops, size, again }, t) => {
      if (again) { own.slice(0, SPARE).forEach((hand, n) => repeat(hand, n, t)); return [{ hands: [null, null] }]; }
      const hands = crops.map((crop, n) => {
        if (!crop) return null;
        const look = (picture, cover, task = own[n]) => task.detectForVideo(covered(develop(picture, crop.light, room), cover, size), ++lastTime);
        let result = null;
        if (crop.afresh) {
          if (!idle) forget(own[SPARE], ++lastTime);
          result = look(crop.frame, crop.cover, own[SPARE]);
          idle = !result.landmarks.length;
          if (!idle) { [own[n], own[SPARE]] = [own[SPARE], own[n]]; crop.way?.frame?.close(); }
          else if (!crop.way || !lead(crop.way, size, (picture, cover) => look(picture, cover).landmarks.length)) forget(own[n], ++lastTime);
          else result = null;
        }
        result ??= look(crop.frame, crop.cover);
        if (!result.landmarks.length) { crop.frame.close(); return null; }
        keep(n, crop.frame);
        const label = result.handedness[0]?.[0];
        return { points: pack(result.landmarks[0], false), world: packWorld(result.worldLandmarks[0]), label: label?.categoryName ?? '', sure: label?.score ?? 0 };
      });
      return [{ hands }];
    };
  },
};

// How well knees and ankles are seen that should be inside the picture.
function legsSeen({ image, world }) {
  if (Math.min(image[47], image[51]) < 0.5) return 1; // not even the shoulders are
  // Someone who lies there with the head towards the camera, or leans far over, hides them.
  const trunk = [0, 1, 2].map((k) => world[33 + k] + world[36 + k] - world[69 + k] - world[72 + k]);
  if (Math.abs(trunk[2]) > 0.7 * Math.hypot(...trunk)) return 1;
  const seen = (i) => { const x = image[i * 4], y = image[i * 4 + 1]; return x < 0.03 || x > 0.97 || y < 0.03 || y > 0.97 ? 1 : image[i * 4 + 3]; };
  return Math.min(Math.max(seen(25), seen(26)), Math.max(seen(27), seen(28)));
}

function keep(name, picture) { known.get(name)?.close(); known.set(name, picture); }
function repeat(task, name, t) { if (known.has(name)) task.detectForVideo(known.get(name), t); }

// Leads a model over to a new cut-out in small steps. `look` shows it one of them and says
// whether it still sees its subject.
let part = null;
function lead({ frame, steps }, size, look) {
  if (steps.length) part ??= makeCanvas(size);
  const kept = steps.every((s) => {
    part.ctx.drawImage(frame, s.x * frame.width, s.y * frame.height, s.size * frame.width, s.size * frame.height, 0, 0, size, size);
    return look(part.canvas, s.cover);
  });
  frame?.close();
  return kept;
}

// A model looks for its subject where it saw it last. When the cut-out has moved
// that is the wrong place, and what it reports is distorted for several frames. A
// look at an empty picture makes it search afresh. Returns the time to go on with.
let nothing = null;
function forget(task, t) {
  nothing ??= makeCanvas(64);
  task.detectForVideo(nothing.canvas, t).close?.();
  return (lastTime = t + 1);
}

async function load(data) {
  const engine = await FilesetResolver.forVisionTasks(new URL('lib/mediapipe/wasm', data.base).href, true);
  // The engine is kept packed, at less than a third of its size.
  const packed = await fetch(`${engine.wasmBinaryPath}.gz`);
  if (!packed.ok) throw new Error(`the engine of the models: ${packed.status}`);
  const unpacked = await new Response(packed.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  engine.wasmBinaryPath = URL.createObjectURL(new Blob([unpacked], { type: 'application/wasm' }));
  // Each model needs its own copy of the engine, and a module script runs only
  // once per address, so every model asks for it under a slightly different one.
  let copies = 0;
  const files = () => ({ ...engine, wasmLoaderPath: `${engine.wasmLoaderPath}?copy=${++copies}` });
  const model = (name) => ({ modelAssetPath: new URL(`models/${name}`, data.base).href, delegate: data.delegate });
  return roles[data.role](files, model);
}

self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    try {
      role = await load(data);
      postMessage({ type: 'ready' });
    } catch (error) {
      postMessage({ type: 'failed', message: String(error?.message ?? error) });
    }
    return;
  }
  if (data.type === 'forget') {
    for (const picture of known.values()) picture.close();
    known.clear();
    onforget?.();
    return;
  }
  const started = performance.now();
  try {
    const t = lastTime = Math.max(lastTime + 1, Math.round(data.time));
    const [result, transfer = []] = role(data, t);
    postMessage({ type: 'result', cost: performance.now() - started, ...result }, transfer);
  } catch (error) {
    data.frame?.close();
    postMessage({ type: 'failed', message: String(error?.message ?? error) });
  }
};
