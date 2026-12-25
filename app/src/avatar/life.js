// What a living body does by itself, whatever it copies: it breathes, the deeper and
// faster the more it has just moved, arms that nobody sees swing after the shoulders
// they hang from, and what is soft gives a little when it is shaken.
import { Quaternion, Vector3 } from 'three';

const X = new Vector3(1, 0, 0);
const CALM = 0.22, SPENT = 0.55; // breaths a second at rest and after hard work
const LIVELY = 1.6; // metres per second at which hands and head are hard at work
const GIVE = 0.007; // metres soft parts give at most, for a height of 1.7 m

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const ease = (t) => t * t * (3 - 2 * t);
const towards = (dt, seconds) => 1 - Math.exp(-dt / seconds);
const between = (from, to) => new Quaternion().setFromUnitVectors(from, to);

// A weight on a spring. `pace`: how fast it swings, radians per second; `calm`: how much
// of that is damped, 1 being all.
class Weight {
  constructor(pace, calm) { Object.assign(this, { pace, calm }); this.at = new Vector3(); this.speed = new Vector3(); this.last = new Vector3(); this.fresh = true; }

  // Follows `goal`, a place in the room, and tells how far off it is.
  follow(goal, dt, off) {
    const { at, speed, last, pace, calm } = this;
    if (this.fresh || goal.distanceTo(last) > 0.3) { at.copy(goal); last.copy(goal); speed.set(0, 0, 0); this.fresh = false; return off.set(0, 0, 0); }
    const steps = Math.ceil(dt * 200), h = dt / steps, damp = 2 * calm * pace;
    const pull = this.#pull, went = this.#went.subVectors(goal, last).divideScalar(dt);
    for (let i = 1; i <= steps; i++) {
      pull.lerpVectors(last, goal, i / steps).sub(at).multiplyScalar(pace * pace * h).addScaledVector(went, damp * h).addScaledVector(speed, -damp * h);
      speed.addScaledVector(pull, 1 / (1 + damp * h));
      at.addScaledVector(speed, h);
    }
    last.copy(goal);
    return off.subVectors(at, goal);
  }
  #pull = new Vector3(); #went = new Vector3();
}

// The further something is moved, the harder it gets.
const give = (off, most) => off.multiplyScalar(most / (most + off.length()));

export class Life {
  // `soft`: names of bones that carry something soft. The character stands in its rest pose.
  constructor(rig, soft = []) {
    this.rig = rig;
    this.phase = 0;
    this.effort = 0; // 0: at rest, 1: out of breath
    this.watched = [rig.map.head, rig.map.left.hand, rig.map.right.hand].map((bone) => ({ bone, last: new Vector3(), speed: 0 }));
    // `hang`: from the shoulder to the wrist as the pose has it; `off`: how far the wrist swings away from there.
    this.arms = ['left', 'right'].map((side) => ({ side, hang: new Vector3(), off: new Vector3(), weight: new Weight(6.2, 0.34) }));
    const { size, root } = rig;
    const byName = new Map(rig.bones.map((b) => [b.userData.name ?? b.name, b]));
    this.soft = soft.map((name) => byName.get(name)).filter(Boolean).map((bone) => {
      // The middle of what it carries, seen from the bone.
      const middle = new Vector3(), kids = bone.children.filter((b) => b.isBone), p = new Vector3();
      for (const kid of kids) middle.add(kid.getWorldPosition(p));
      middle.divideScalar(Math.max(kids.length, 1));
      const tail = bone.worldToLocal(middle.clone());
      return { bone, tail, rest: bone.quaternion.clone(), long: tail.length() * bone.getWorldScale(p).x / root.scale.x, weight: new Weight(21, 0.5) };
    }).filter((s) => s.long > 0.01 * size.height);
    this.fresh = true;
  }

  reset() { this.fresh = true; }

  // The same pose with a breath in it, and with the swing of arms that hang down.
  liven(pose) {
    const t = this.phase % 1;
    const full = t < 0.42 ? ease(t / 0.42) : 1 - ease((t - 0.42) / 0.58);
    const deep = (0.55 + 1.1 * this.effort) * (full - 0.4);
    const chest = pose.chest.clone().multiply(new Quaternion().setFromAxisAngle(X, -0.02 * deep));
    const head = pose.head.clone().multiply(new Quaternion().setFromAxisAngle(X, 0.007 * deep));
    const [left, right] = this.arms.map((arm) => this.#hang(arm, pose, 0.006 * deep));
    return { ...pose, chest, head, left, right };
  }

  #hang({ side, hang, off }, pose, raised) {
    const limb = pose[side], { upperLength: a, lowerLength: b } = this.rig.rest[side];
    const upper = limb.upperArm, lower = limb.lowerArm;
    const free = 1 - (limb.armSeen ?? 0);
    hang.copy(upper).multiplyScalar(a).addScaledVector(lower, b);
    const made = { ...limb, raised: (limb.raised ?? 0) + raised };
    if (free < 0.02 || off.lengthSq() < 1e-8) return made;
    const from = hang.clone().normalize(), long = a + b;
    const to = hang.clone().addScaledVector(off, free);
    // Left behind by a fall, a hand can only rise by going outwards.
    const up = clamp(off.y / long, 0, 0.25) * free, risen = up * up / (up + 0.02);
    if (risen > 0) to.add(new Vector3(side === 'left' ? 1 : -1, 0, 0.25).applyQuaternion(pose.chest).multiplyScalar(0.7 * long * (Math.sqrt(2 * risen + risen * risen + 0.0144) - 0.12)));
    const swing = between(from, to.normalize());
    // The forearm swings a little further than the upper arm.
    made.upperArm = upper.clone().applyQuaternion(new Quaternion().slerp(swing, 0.85));
    made.lowerArm = lower.clone().applyQuaternion(swing).applyQuaternion(new Quaternion().slerp(swing, 0.25));
    if (limb.reach) {
      const { upperArm, lowerArm } = pose.sizes ?? { upperArm: a, lowerArm: b };
      made.reach = limb.reach.clone().addScaledVector(upper, -upperArm).addScaledVector(lower, -lowerArm).addScaledVector(made.upperArm, upperArm).addScaledVector(made.lowerArm, lowerArm);
    }
    return made;
  }

  // Call once the body has taken its pose and its place. `giving`: whether soft parts give.
  update(dt, giving = true) {
    if (!(dt > 1e-4)) return;
    this.phase += dt * (CALM + (SPENT - CALM) * this.effort);
    const { rig } = this, { root } = rig, scale = root.scale.x, p = new Vector3();
    if (this.fresh) {
      for (const w of this.watched) { w.bone.getWorldPosition(w.last); w.speed = 0; }
      for (const { weight } of [...this.arms, ...this.soft]) weight.fresh = true;
      for (const arm of this.arms) arm.off.set(0, 0, 0);
      this.fresh = false;
    }
    let work = 0;
    for (const w of this.watched) {
      w.bone.getWorldPosition(p);
      w.speed += (Math.min(p.distanceTo(w.last) / dt / scale, 6) - w.speed) * towards(dt, 0.3);
      w.last.copy(p);
      work += w.speed / this.watched.length;
    }
    const goal = clamp((work - 0.25) / LIVELY, 0, 1);
    this.effort += (goal - this.effort) * towards(dt, goal > this.effort ? 7 : 14);

    const back = root.quaternion.clone().invert();
    for (const { side, hang, off, weight } of this.arms) {
      if (hang.lengthSq() < 1e-6) continue;
      // Only the shoulder moves it up and down: an arm that is let down does not bounce.
      const down = hang.clone().applyQuaternion(root.quaternion).setY(-hang.length());
      rig.map[side].upperArm.getWorldPosition(p).addScaledVector(down, scale);
      give(weight.follow(p, dt, off).divideScalar(scale).applyQuaternion(back), 0.7 * hang.length());
    }
    for (const s of this.soft) this.#shake(s, dt, scale, giving);
  }

  // Soft parts are small weights on springs.
  #shake({ bone, tail, rest, long, weight }, dt, scale, giving) {
    const { goal, off, way, q, parent } = this.#own;
    bone.quaternion.copy(rest);
    if (!giving) return;
    bone.updateMatrix();
    bone.matrixWorld.multiplyMatrices(bone.parent.matrixWorld, bone.matrix);
    weight.follow(bone.localToWorld(goal.copy(tail)), dt, off);
    give(off, GIVE * scale * this.rig.size.height / 1.7).divideScalar(long * scale);
    bone.parent.getWorldQuaternion(parent).multiply(rest);
    way.copy(tail).applyQuaternion(parent).normalize();
    off.add(way).normalize();
    parent.invert();
    q.setFromUnitVectors(way.applyQuaternion(parent), off.applyQuaternion(parent));
    bone.quaternion.multiply(q);
    bone.updateMatrix();
  }
  #own = { goal: new Vector3(), off: new Vector3(), way: new Vector3(), q: new Quaternion(), parent: new Quaternion() };
}
