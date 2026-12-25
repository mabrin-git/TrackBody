// What the face does from one drawn picture to the next. The camera is read some fifteen
// times a second; here lids, lips and brows move on between two readings, each as fast
// as it does in life, and the eyes leap from one spot to the next and rest on it. With
// nobody to copy the face blinks by itself.
import { Quaternion, Vector3 } from 'three';
import { boneName } from './humanoid.js';
import { Follower } from './motion.js';

const GROUPS = [ // which shapes go together, and how many seconds they lag behind
  { shapes: /^eye(Blink|Wide)/, seconds: 0.016 },
  { shapes: /^(mouth|jaw|tongue|cheekPuff)/, seconds: 0.026 },
  { shapes: /./, seconds: 0.05 },
];
const BROW = /(eye)?brow/i;
const SHUT = 0.065, KEPT = 0.03, OPENS = 0.17; // a blink, seconds

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (v) => { const t = clamp(v, 0, 1); return t * t * (3 - 2 * t); };
const smoothstep = (a, b, v) => ease((v - a) / (b - a));

export class Face {
  // The character stands in its rest pose. `expressions`: what the face can do, or null;
  // `painted`: a face that is drawn rather than modelled.
  constructor(rig, expressions, painted = null) {
    Object.assign(this, { rig, expressions, painted });
    this.shapes = {}; // the 52 shapes as they are now
    this.groups = GROUPS.map((g) => ({ ...g, names: [] }));
    this.gaze = { yaw: 0, pitch: 0 };
    this.eyes = new Follower(2);
    this.jaw = new Follower(1);
    this.time = 0;
    this.blinkAt = 1.5;
    this.brows = this.#findBrows();
  }

  reset() {
    for (const g of this.groups) g.follower?.reset();
    this.eyes.reset();
    this.jaw.reset();
  }

  // Bones that carry the eyebrows, from the inner end to the outer one.
  #findBrows() {
    const { map, bones, size } = this.rig, found = [];
    const inHead = (b) => { for (let p = b.parent; p; p = p.parent) if (p === map.head) return true; return false; };
    const eyes = ['left', 'right'].map((side) => map[side].eye).filter(Boolean);
    const middle = map.head.getWorldPosition(new Vector3());
    if (eyes.length === 2) middle.copy(eyes[0].getWorldPosition(new Vector3())).add(eyes[1].getWorldPosition(new Vector3())).multiplyScalar(0.5);
    for (const bone of bones) {
      if (!BROW.test(boneName(bone)) || BROW.test(boneName(bone.parent)) || !inHead(bone)) continue;
      const aside = bone.getWorldPosition(new Vector3()).x - middle.x;
      if (Math.abs(aside) < 0.002) continue;
      // Metres up and aside, as the bone above sees them.
      const turned = bone.parent.getWorldQuaternion(new Quaternion()).invert(), scale = bone.parent.getWorldScale(new Vector3());
      const way = (x, y, z) => new Vector3(x, y, z).applyQuaternion(turned).divide(scale);
      found.push({ bone, side: aside > 0 ? 'Left' : 'Right', aside: Math.abs(aside), at: bone.position.clone(), up: way(0, 1, 0), out: way(Math.sign(aside), 0, 0) });
    }
    for (const side of ['Left', 'Right']) {
      const own = found.filter((b) => b.side === side);
      const [near, far] = [Math.min(...own.map((b) => b.aside)), Math.max(...own.map((b) => b.aside))];
      for (const b of own) b.along = far - near > 0.008 ? (b.aside - near) / (far - near) : 0.4;
    }
    this.small = size.height / 1.7 / 1000; // a millimetre of a face of the usual size
    return found;
  }

  // Call once for every drawn picture, with the pose that is shown.
  update(pose, dt) {
    const amount = pose.shapes ? pose.shapesAmount ?? 1 : 0;
    this.time += dt;
    for (const g of this.groups) this.#follow(g, pose.shapes, amount, dt);
    const own = this.#blink(pose.alone ? 0 : amount);
    this.#look(pose.gaze ?? { yaw: 0, pitch: 0 }, dt);
    const [yaw, pitch] = this.eyes.value, [jaw] = this.jaw.follow([pose.jaw ?? 0], dt, GROUPS[1].seconds);
    this.rig.look(yaw, pitch, jaw);
    this.expressions?.set(this.shapes, { yaw, pitch, own });
    this.painted?.update({ shapes: this.shapes, jaw, gaze: { yaw, pitch }, own, calm: 1 - amount });
    this.#raiseBrows(own, pitch);
  }

  #follow(group, shapes, amount, dt) {
    if (shapes) {
      for (const name of Object.keys(shapes)) {
        if (name in this.shapes || this.groups.find((g) => g.shapes.test(name)) !== group) continue;
        this.shapes[name] = 0;
        group.names.push(name);
        group.follower = null;
      }
    }
    const { names } = group;
    if (!names.length) return;
    if (!group.follower) {
      group.follower = new Follower(names.length);
      group.follower.follow(names.map((n) => this.shapes[n]), 0, 1);
      group.goal = new Float64Array(names.length);
    }
    names.forEach((n, i) => { group.goal[i] = (shapes?.[n] ?? 0) * amount; });
    group.follower.follow(group.goal, dt, group.seconds).forEach((v, i) => { this.shapes[names[i]] = clamp(v, 0, 1); });
  }

  // How far the lids are closed by a blink of its own.
  #blink(amount) {
    const since = this.time - this.blinkAt, whole = SHUT + KEPT + OPENS;
    if (since > whole) {
      // Now and then twice in a row.
      this.blinkAt = this.time + (Math.random() < 0.14 ? 0.12 : 1.8 + 4.2 * Math.random());
      return 0;
    }
    if (since <= 0) return 0;
    const shut = since < SHUT ? ease(since / SHUT) : 1 - ease((since - SHUT - KEPT) / OPENS);
    return shut * (1 - smoothstep(0.1, 0.6, amount));
  }

  // Blinks now, as people do when they look somewhere else.
  blink() { if (this.time < this.blinkAt) this.blinkAt = this.time; }

  // Eyes rest on something, however unsure the camera is of it, or leap.
  #look(goal, dt) {
    const { gaze } = this;
    const far = Math.hypot(goal.yaw - gaze.yaw, goal.pitch - gaze.pitch);
    const share = 1 - Math.exp(-dt / lerp(0.45, 0.012, smoothstep(0.02, 0.075, far)));
    gaze.yaw += (goal.yaw - gaze.yaw) * share;
    gaze.pitch += (goal.pitch - gaze.pitch) * share;
    this.eyes.follow([gaze.yaw, gaze.pitch], dt, 0.012);
  }

  #raiseBrows(own, pitch) {
    const s = this.shapes, v = (name) => s[name] ?? 0;
    for (const { bone, side, along, at, up, out } of this.brows) {
      const raised = v('browInnerUp') * 7, outer = v(`browOuterUp${side}`) * 7, down = v(`browDown${side}`) * 6;
      const wide = v(`eyeWide${side}`) * 2.5 - Math.max(pitch, -0.25) * 3, shut = Math.max(v(`eyeBlink${side}`), own) * 0.8;
      const height = lerp(raised + 0.25 * outer, outer + 0.1 * raised, along) + wide - shut - down * lerp(1, 0.1, along);
      bone.position.copy(at).addScaledVector(up, clamp(height, -6, 8) * this.small).addScaledVector(out, (0.12 * raised - 0.35 * down) * (1 - along) * this.small);
    }
  }
}
