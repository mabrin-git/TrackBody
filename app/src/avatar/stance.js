// Stands the character on the floor. A foot that is down stays where it is, the knees
// bend as the body moves above the feet, a foot steps after a body that has moved too
// far, and both leave the floor when the person jumps.
//
// Legs the camera sees are copied; most of the time it sees none, and then all of
// this follows from how head and shoulders move.
import { Matrix4, Quaternion, Vector3 } from 'three';
import { maskOf } from './body.js';
import { Follower } from './motion.js';

const UP = new Vector3(0, 1, 0), SIDE = new Vector3(1, 0, 0), AHEAD = new Vector3(0, 0, 1);
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const towards = (dt, seconds) => 1 - Math.exp(-dt / seconds);
const between = (from, to) => new Quaternion().setFromUnitVectors(from, to);
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const heading = (v) => Math.atan2(v.x, v.z);
const SEAT = 0.11, KNEE = 0.055; // how high hips and knees are above a floor they rest on
const ANKLE = 0.08; // how high the ankles of a person are who stands on it
const LIES = maskOf('trunk', 'neck'); // what someone may lie on
const GIVE = 0.015; // how much softer than its surface a body is that lies there
const APART = 0.5; // how far from where it seems to be the body may be carried by feet that stand, metres

export class Stance {
  // The character has to stand in its rest pose.
  constructor(rig) {
    this.rig = rig;
    rig.root.updateMatrixWorld(true);
    const { map, soles } = rig;
    this.body = null; // what is known of the character's surface
    this.legs = ['left', 'right'].filter((side) => map[side].upperLeg && map[side].lowerLeg && map[side].foot).map((side) => {
      const { upperLeg: upper, lowerLeg: lower, foot, toes } = map[side];
      const a = this.#at(upper).distanceTo(this.#at(lower)), b = this.#at(lower).distanceTo(this.#at(foot));
      return {
        side, upper, lower, foot, toes, a, b, high: soles.get(foot), low: toes ? soles.get(toes) : 0,
        // From the ankle to the ball of the foot, on which the heel is raised.
        ball: toes ? this.#at(toes).sub(this.#at(foot)) : new Vector3(0, -0.8 * soles.get(foot), 0.12), straight: toes?.quaternion.clone(), roll: 0,
        rest: this.#rotation(foot), toe: heading(new Vector3(side === 'left' ? 0.12 : -0.12, 0, 1)),
        at: new Vector3(), off: new Vector3(), last: new Vector3(), yaw: 0, flat: 1, speed: 0, down: false, seen: false, step: null, goal: new Vector3(),
      };
    });
    if (this.legs.length < 2) this.legs = [];
    this.reset();
  }

  reset() {
    this.usual = null; // where the person stands most of the time
    this.shown = null; // where the character stands
    this.leap = null;
    this.air = 0;
    this.load = 0; // -1: all the weight is on the right leg, 1: on the left one
    this.weight = new Follower(1);
    this.held = [0, 0]; // how far aside and ahead the feet that stand hold the body
    this.holder = new Follower(2);
    for (const leg of this.legs) { leg.step = null; leg.fresh = true; leg.spots = null; leg.loose = 0; leg.holds = 0; leg.pace = 1; }
  }

  // In the character's own space, in which it is 1.7 m tall.
  #at(bone) { return this.rig.root.worldToLocal(bone.getWorldPosition(new Vector3())); }

  #rotation(bone) {
    const q = new Quaternion();
    new Matrix4().copy(this.rig.root.matrixWorld).invert().multiply(bone.matrixWorld).decompose(new Vector3(), q, new Vector3());
    return q;
  }

  // Someone whose seat is on the floor and whose trunk is almost level lies there flat.
  lay(pose) {
    const lies = pose.pelvis ? smoothstep(0.32, 0.2, pose.seat ?? 1) * (pose.hipsSeen ?? 0) : 0;
    if (lies < 0.01) return pose;
    const spine = UP.clone().applyQuaternion(pose.chest), rise = Math.asin(clamp(spine.y, -1, 1));
    const flat = lies * (1 - smoothstep(0.2, 0.6, Math.abs(rise)));
    if (flat < 0.01) return pose;
    const along = spine.clone().setY(0).normalize(), lower = new Quaternion().slerp(between(spine, along), flat);
    // On the back or on the front, not a little to the side.
    const level = (q) => {
      const turned = q.clone().premultiply(lower), front = AHEAD.clone().applyQuaternion(turned), way = UP.clone().multiplyScalar(Math.sign(front.y) || 1);
      way.addScaledVector(along, -way.dot(along)).normalize();
      front.addScaledVector(along, -front.dot(along)).normalize();
      return turned.premultiply(new Quaternion().slerp(between(front, way), flat * (1 - smoothstep(0.2, 0.6, front.angleTo(way)))));
    };
    return { ...pose, chest: level(pose.chest), hips: level(pose.hips), head: pose.head.clone().premultiply(lower) };
  }

  // Puts the character, whose bones have taken up `pose`, on the floor of the stage.
  stand(pose, dt, size = 1) {
    const { rig, legs } = this;
    const { root } = rig;
    root.quaternion.identity();
    root.scale.setScalar(size);
    root.position.set(0, 0, 0);
    root.updateMatrixWorld(true);
    if (legs.length) this.#rests(pose);

    const goal = this.#wanted(pose, dt);
    // Someone who comes into the picture or leaves it does not make the character leap.
    const person = !!pose.pelvis;
    if (this.shown && this.person !== person) this.glide = this.shown.clone().sub(goal);
    this.person = person;
    if (this.glide) { this.glide.multiplyScalar(Math.exp(-dt / 0.5)); goal.add(this.glide); if (this.glide.length() < 0.002) this.glide = null; }
    this.shown = goal.clone();

    const pelvis = rig.pelvis();
    root.position.set(goal.x - pelvis.x, (goal.y + this.air) * size, goal.z - pelvis.z);
    root.updateMatrixWorld(true);
    if (!legs.length) return;
    this.#anchor(pose, dt);
    this.#feet(pose, dt, size);
    this.#shiftWeight(pose, dt);

    // The body comes down as far as the legs need to reach the floor.
    let lower = 0;
    for (const leg of legs) {
      const hip = leg.upper.getWorldPosition(new Vector3()), long = (leg.a + leg.b) * size * 0.9992;
      const flat = Math.hypot(hip.x - leg.goal.x, hip.z - leg.goal.z);
      const most = leg.goal.y + Math.sqrt(Math.max(long * long - flat * flat, 0));
      if (leg.down || leg.step || this.air < 0.015) lower = Math.max(lower, hip.y - most);
    }
    root.position.y -= lower;
    root.updateMatrixWorld(true);
    for (const leg of legs) {
      this.#rollFoot(leg, dt, size);
      this.#reach(leg, root.worldToLocal(leg.goal.clone()), new Quaternion().setFromAxisAngle(UP, leg.yaw).multiply(new Quaternion().setFromAxisAngle(SIDE, leg.roll)), leg.flat);
      if (!leg.toes) continue;
      // The toes stay on the floor while the heel is raised.
      leg.toes.quaternion.copy(leg.straight);
      if (Math.abs(leg.roll) > 0.01) rig.turn(leg.toes, new Quaternion().setFromAxisAngle(SIDE.clone().applyAxisAngle(UP, leg.yaw), -0.8 * Math.max(leg.roll, 0) * leg.flat));
      leg.toes.updateMatrixWorld(true);
    }
  }

  // A foot that stays where it is in the picture stays where it is on the floor as well,
  // and carries the body. How far away someone is can be told much less exactly than where
  // they are seen, and seems to change whenever they squat or bend down.
  #anchor(pose, dt) {
    const { legs, rig } = this, sum = [0, 0];
    let sure = 0;
    for (const leg of legs) {
      const { ankle, toes } = pose[leg.side];
      leg.holds = 0;
      if (!leg.seen || !ankle || !this.usual) { leg.spots = null; leg.pace = 1; continue; }
      // While the heel is raised the toes stay where they are.
      const spots = [ankle, toes ?? ankle].map((p) => [p.x, p.y].map((v) => v / -p.z * this.usual.far));
      leg.spots ??= spots.map((now) => ({ now, mark: now, pace: 1 }));
      let moved = 9;
      leg.spots.forEach((s, k) => {
        const [x, y] = spots[k];
        if (dt > 0) s.pace += (Math.hypot(x - s.now[0], y - s.now[1]) / dt - s.pace) * towards(dt, 0.025);
        s.now = spots[k];
        if (!leg.down) s.mark = s.now;
        moved = Math.min(moved, Math.hypot(x - s.mark[0], y - s.mark[1]));
        s.mark = s.mark.map((v, i) => v + (s.now[i] - v) * towards(dt, 2));
      });
      leg.pace = Math.min(leg.spots[0].pace, leg.spots[1].pace);
      if (!leg.down || this.air > 0.015) continue;
      leg.holds = 1 - smoothstep(0.05, 0.09, moved);
      const foot = leg.foot.getWorldPosition(new Vector3());
      sum[0] += (leg.at.x - foot.x) * leg.holds;
      sum[1] += (leg.at.z - foot.z) * leg.holds;
      sure += leg.holds;
    }
    const slow = Math.exp(-dt / (legs.some((leg) => leg.seen) ? 1.5 : 4));
    const goal = this.held.map((v, i) => (sure > 0.01 ? lerp(v * slow, sum[i] / sure, Math.min(sure, 1)) : v * slow));
    const far = Math.hypot(...goal), less = Math.min(APART / Math.max(far, 1e-6), 1);
    if (less < 1) for (const leg of legs) leg.holds = 0; // too far: they have to follow
    this.held = this.holder.follow(goal.map((v) => v * less), dt, 0.12);
    rig.root.position.x += this.held[0];
    rig.root.position.z += this.held[1];
    rig.root.updateMatrixWorld(true);
  }

  // How high the hips are when the trunk lies on the floor the way it is held now, and
  // how much higher than their middle each of them is.
  #rests(pose) {
    const { legs } = this;
    const hips = legs.map((leg) => this.#at(leg.upper).y), middle = (hips[0] + hips[1]) / 2;
    const level = Math.abs(UP.clone().applyQuaternion(pose.chest).y);
    this.rests = this.body && (level < 0.75 || this.low > 0.5) ? middle - this.body.lowest(LIES) - GIVE : 0;
    // Hips that are not quite level do not count.
    legs.forEach((leg, k) => { const off = hips[k] - middle; leg.above0 = Math.sign(off) * Math.max(Math.abs(off) - 0.03, 0); });
  }

  // The hip above the leg that carries the body is higher than the other one.
  #shiftWeight(pose, dt) {
    const { rig, legs } = this, { map } = rig;
    if (!map.hips || !map.spine.length || rig.legSpine) return;
    const [left, right] = legs.map((leg) => leg.goal), step = legs.find((leg) => leg.step);
    const across = left.clone().sub(right).setY(0), wide = across.length();
    let goal = 0;
    if (step) goal = step.side === 'left' ? -0.8 : 0.8;
    else if (wide > 0.05) goal = clamp(rig.pelvis().addScaledVector(left, -0.5).addScaledVector(right, -0.5).dot(across) / (0.4 * wide * wide), -1, 1);
    if (this.air > 0.015) goal = 0;
    [this.load] = this.weight.follow([goal], dt, 0.1);
    const roll = 0.075 * this.load * (1 - (pose.hipsSeen ?? 0));
    if (Math.abs(roll) < 0.002) return;
    rig.turn(map.hips, new Quaternion().setFromAxisAngle(AHEAD, roll));
    map.hips.updateMatrixWorld(true);
    // The back makes up for it.
    const bones = map.spine.slice(0, 2);
    for (const bone of bones) { rig.turn(bone, new Quaternion().setFromAxisAngle(AHEAD, -roll / bones.length)); bone.updateMatrixWorld(true); }
  }

  // On its way to another place the heel comes up first and touches the floor first; in
  // the air the toes point down.
  #rollFoot(leg, dt, size) {
    const u = leg.step?.high ? Math.min(leg.step.time / leg.step.span, 1) : 0;
    const arc = (a, b) => { const v = clamp((u - a) / (b - a), 0, 1); return Math.sin(Math.PI * v) ** 2; };
    const goal = u ? 0.5 * arc(0, 0.62) - 0.14 * arc(0.55, 1.05) : !leg.seen && !leg.step ? 0.5 * smoothstep(0.015, 0.09, this.air) : 0;
    leg.roll += (goal - leg.roll) * towards(dt, 0.02);
    // The ball of the foot must not go through the floor.
    const { y, z } = leg.ball, sin = Math.sin(leg.roll), cos = Math.cos(leg.roll);
    const lower = Math.max(z * sin - y * cos + y, 0) * size;
    if (leg.step) leg.goal.y = Math.max(leg.goal.y, leg.high * size + lower * 0.95);
  }

  // Where the pelvis should be: aside and ahead of the middle of the stage, and how much
  // lower than when standing.
  #wanted(pose, dt) {
    if (!pose.pelvis) { this.usual = null; this.air *= Math.exp(-dt / 0.1); return new Vector3(pose.shift ?? 0, 0, 0); }
    // All of it from one place, so that it matters little how the camera is tilted.
    const from = this.usual?.from ?? pose.shoulders.clone();
    const unlevel = pose.level.clone().invert();
    const pelvis = pose.pelvis.clone().sub(from).applyQuaternion(unlevel), shoulders = pose.shoulders.clone().sub(from).applyQuaternion(unlevel);
    const scale = this.rig.scaleFor(pose.sizes);
    const tall = UP.clone().applyQuaternion(pose.chest).y * pose.sizes.torso;
    const x = (pelvis.x + shoulders.x) / 2, z = (pelvis.z + shoulders.z) / 2, y = lerp(shoulders.y - tall, pelvis.y, pose.hipsSeen);
    const seen = Math.min(pose.left.legSeen, pose.right.legSeen) * pose.hipsSeen > 0.6;
    const u = this.usual ??= { from, x, z, high: y, y, up: 0, age: 0, near: z, far: -pose.shoulders.z, seen, one: 0, two: 0, head: 0, rates: [0, 0, 0], surge: 0, low: 0, tall: 0, copied: 0 };
    u.age += dt;
    u.far += (-pose.shoulders.z - u.far) * towards(dt, 2);
    u.x += (x - u.x) * towards(dt, 25);
    u.z += (z - u.z) * towards(dt, 25);
    u.near += (z - u.near) * towards(dt, 0.2);
    if (dt > 0) u.up += ((y - u.y) / dt - u.up) * towards(dt, 0.05);
    u.y = y;
    // How high the feet and the pelvis are, going by the picture alone: where a joint is
    // in the picture is certain, how far away it is little more than a guess.
    const height = (p) => p.y / -p.z * u.far;
    const [one, two] = ['left', 'right'].map((side) => (seen ? height(pose[side].ankle) : 0));
    const feet = Math.min(one, two);
    const head = height(pose.shoulders);
    if (seen !== u.seen) { Object.assign(u, { seen, one, two, head, low: feet, rates: [0, 0, 0], surge: 0, tall: 0 }); this.leap = null; }
    // Someone who sits down in front of the camera does not get shorter legs by it, and a
    // leg that points at the camera is not a measure of how long they are.
    const straight = Math.max(0.93 * pose.sizes.leg, ...(seen ? [pose.left.stretch, pose.right.stretch].filter((v) => Math.abs(v.z) < 0.35 * v.length()).map((v) => v.length()) : []));
    if (!u.tall) u.tall = straight;
    u.tall += (straight - u.tall) * (straight > u.tall ? towards(dt, 0.15) : towards(dt, 15));
    u.copied += ((seen ? 1 : 0) - u.copied) * towards(dt, 0.2);
    // Whoever leaps, however little, throws the whole body up first, and then both feet leave
    // the floor. Getting up leaves them where they are.
    if (dt > 0) {
      u.rates = [one - u.one, two - u.two, head - u.head].map((way, i) => lerp(u.rates[i], way / dt, towards(dt, 0.04)));
      u.surge = Math.max(u.surge - 5 * dt, u.rates[2]);
    }
    u.one = one; u.two = two; u.head = head;

    // Nobody gets up as quickly as they jump, and only then both feet leave the floor.
    const now = seen ? feet : y;
    if (this.leap) {
      // Whoever leaps comes down again at once. Feet that stay up there have only gone
      // further away.
      const { leap } = this;
      leap.time += dt;
      if (dt > 0) leap.rate = lerp(leap.rate ?? 1, (now - (leap.now ?? now)) / dt, towards(dt, 0.03));
      leap.now = now;
      leap.still = Math.abs(leap.rate) < 0.35 ? (leap.still ?? 0) + dt : 0;
      const hangs = leap.still > 0.22;
      if (hangs) { u.low = feet; u.high = Math.max(u.high, y); }
      if (hangs || leap.time > 0.8 || (leap.time > 0.1 && now < leap.from + 0.01)) { this.leap = null; this.landing = hangs ? 0.12 : 0.02; }
    } else if (u.age > 0.5 && (seen ? u.surge > 0.5 && Math.min(u.rates[0], u.rates[1]) > 0.12 : u.up > 1.15 && y > u.high - 0.06)) this.leap = { from: seen ? u.low : Math.max(u.high, y - u.up * 0.05), time: 0 };
    if (!this.leap) {
      u.high += (y - u.high) * (y > u.high ? towards(dt, 0.25) : towards(dt, 12));
      u.low += (feet - u.low) * (feet < u.low ? 1 : towards(dt, 0.25));
    } else if (seen) u.low = this.leap.from = Math.min(this.leap.from, feet);
    const air = this.leap ? clamp((now - this.leap.from) / scale - 0.015, 0, 0.6) : 0;
    this.air += (air - this.air) * towards(dt, this.leap ? 0.02 : this.landing ?? 0.02);

    // Knees that look a little bent are not worth believing.
    const believe = (low, doubt) => low * low / (low + doubt), trust = (low) => low * (1 - Math.exp(-((low / 0.07) ** 2)));
    const leg = this.rig.size.leg || 0.8;
    const guessed = Math.min(believe(Math.max((u.high - y) / scale, 0), 0.06), 0.62 * leg);
    const copied = seen && this.legs.length ? this.#lowered(pose, u.tall, trust, dt) : this.low ?? 0;
    this.low = lerp(guessed, copied, u.copied);
    return new Vector3(clamp(x - u.x, -0.9, 0.9), -this.low, clamp((u.near - u.z) * 0.8, -0.8, 0.5));
  }

  // How much lower than on straight legs the hips are, going by the legs of the person:
  // the foot or the knee that reaches down furthest carries them, or the floor does.
  #lowered(pose, tall, trust, dt) {
    const { legs } = this;
    // Hips almost as low as the ankles, and knees that are not above them: someone sits on
    // the floor. Legs that go on where the trunk ends are those of someone who lies there or
    // holds themselves up on their hands.
    const spine = UP.clone().applyQuaternion(pose.chest);
    const seated = Math.min(...legs.map(({ side }) => (1 - smoothstep(0.34, 0.46, -pose[side].stretch.y / tall)) * (1 - smoothstep(0.1, 0.3, pose[side].upperLeg.y)) * (1 - smoothstep(0.55, 0.85, -spine.dot(pose[side].upperLeg)))));
    // How high the hips of the person are, going by the feet that can be seen.
    const knee = (leg) => tall * leg.a / (leg.a + leg.b) * -pose[leg.side].upperLeg.y + KNEE;
    const high = Math.max(...legs.map((leg) => Math.max(lerp(0, ANKLE - pose[leg.side].stretch.y, pose[leg.side].footSeen ?? 1), knee(leg))));
    let up = Math.max(SEAT, this.rests), kneels = 0, sum = 0, knees = 0;
    for (const leg of legs) {
      const { stretch, upperLeg, lowerLeg, foot } = pose[leg.side], long = stretch.length(), bent = leg.a * -upperLeg.y + KNEE - leg.above0;
      // A knee on the floor stays there, whatever heels the other foot stands on.
      leg.kneels = (1 - smoothstep(0.06, 0.16, high - knee(leg))) * smoothstep(0.4, 0.7, -upperLeg.y);
      leg.lies = Math.max(1 - smoothstep(0.3, 0.7, -lowerLeg.y), leg.kneels, seated); // a foot below a shin that lies on the floor lies there as well
      // Whoever stands on their toes there has the ankle that much higher.
      leg.under = lerp(leg.high, Math.max(0.06, 0.02 + 0.14 * -(foot?.y ?? 0)), leg.lies);
      // A leg that is raised a little above the hips lies on the floor like them.
      const down = -stretch.y / long;
      leg.above = (1 - trust(1 - Math.min(long / tall, 1))) * (leg.a + leg.b) * (down > 0 ? down : Math.min(1.2 * (down + 0.17), 0)) - leg.above0;
      // The feet of someone who sits do not carry them: heels raise only the knees.
      const sits = smoothstep(0.6, 0.3, -upperLeg.y) * (1 - leg.lies);
      up = Math.max(up, leg.above + lerp(leg.under, Math.min(leg.under, ANKLE), sits), bent);
      kneels = Math.max(kneels, leg.kneels); sum += leg.kneels; knees += leg.kneels * bent;
    }
    // Hands on the floor hold up whoever lies on their arms.
    const held = Math.max(pose.left.prop ?? 0, pose.right.prop ?? 0) * smoothstep(0.7, 0.45, Math.abs(spine.y));
    if (held > 0) up = Math.max(up, held * (pose.seat ?? 0) * (legs[0].a + legs[0].b) / tall);
    if (sum > 0) up = lerp(up, knees / sum, kneels);
    // A foot that looks a little higher than the other one may just as well be further away
    // than it seems, the more so the steeper the camera looks down on it. As long as it is
    // not on its way up, it stands on the floor like the other one.
    this.lifts = {};
    const carried = legs.map((leg) => leg.above + leg.under), apart = Math.abs(carried[0] - carried[1]), both = Math.max(...carried) > up - 0.005;
    this.apart0 ??= apart;
    if (dt > 0) this.parting = Math.max((this.parting ?? 0) * Math.exp(-dt / 0.35), smoothstep(0.15, 0.4, (this.parts = lerp(this.parts ?? 0, (apart - this.apart0) / dt, towards(dt, 0.05)))));
    this.apart0 = apart;
    let doubt = 0;
    legs.forEach((leg, k) => {
      const at = pose[leg.side].ankle.clone().applyQuaternion(pose.level.clone().invert()), steep = Math.min(Math.abs(at.y) / Math.max(Math.hypot(at.x, at.z), 0.3), 0.6);
      const goal = 0.04 + (0.3 * steep + 0.35 * this.#leansOn(pose, leg)) * (1 - this.parting);
      leg.doubt = (leg.doubt ?? goal) + (goal - (leg.doubt ?? goal)) * towards(dt, 0.1);
      this.lifts[leg.side] = Math.max(up - carried[k] - leg.doubt, 0) * (1 - leg.kneels);
      if (carried[k] < Math.max(...carried)) doubt = leg.doubt;
    });
    // Two feet that both stand there know equally much about how high the hips are.
    if (both && doubt) up -= 0.5 * apart * (1 - smoothstep(0.5 * doubt, doubt, apart)) * (1 - kneels) * (1 - seated);
    up = Math.max(lerp(up, SEAT, seated), this.rests);
    return Math.max(Math.max(...legs.map((leg) => leg.a + leg.b + leg.high)) - up, 0);
  }

  // Whoever holds their body between their feet, far from either of them, stands on both.
  // How certain it is that this foot carries some of the weight.
  #leansOn(pose, leg) {
    const other = this.legs[leg === this.legs[0] ? 1 : 0];
    const flat = (v) => v.clone().setY(0);
    const body = flat(UP.clone().applyQuaternion(pose.chest).multiplyScalar(0.5 * pose.sizes.torso)); // from the hips
    const own = flat(pose[leg.side].stretch), carries = flat(pose[other.side].stretch);
    const across = own.clone().sub(carries), wide = across.length();
    if (wide < 0.3) return 0;
    const share = body.sub(carries).dot(across) / (wide * wide); // 0: all of it on the other one
    return smoothstep(0.2, 0.4, share) * smoothstep(0.12, 0.24, share * wide);
  }

  // Decides for each foot whether it stands, steps or swings, and where it is.
  #feet(pose, dt, size) {
    const { legs } = this;
    const p = new Vector3();
    for (const leg of legs) {
      const limb = pose[leg.side];
      leg.seen = (limb.legSeen ?? 0) * (pose.hipsSeen ?? 0) > (leg.seen ? 0.35 : 0.6);
      const own = leg.own = leg.foot.getWorldPosition(new Vector3()); // where the copied pose has it
      leg.told = !!limb.stand; // or a place it was given
      if (leg.told) own.set(limb.stand.x * size, 0, limb.stand.z * size);
      leg.lift = leg.seen ? this.lifts?.[leg.side] ?? 0 : 0;
      leg.floor = leg.seen ? leg.under ?? leg.high : leg.high; // how high the ankle is above the floor
      // A foot on its way comes down a little closer to where the person seems to be.
      leg.loose = leg.down || !leg.seen ? 0 : leg.loose + (1 - leg.loose) * towards(dt, 0.15);
      own.x -= 0.35 * leg.loose * this.held[0];
      own.z -= 0.35 * leg.loose * this.held[1];
      own.y = (leg.floor + leg.lift + this.air) * size;
      const turn = limb.foot && Math.hypot(limb.foot.x, limb.foot.z) > 0.15 ? wrap(heading(limb.foot) - leg.toe) : leg.yaw;
      if (leg.fresh) { leg.at.copy(own).setY(leg.floor * size); leg.last.copy(own); leg.yaw = turn; leg.speed = 0; leg.off.set(0, 0, 0); leg.down = true; leg.flat = 1; leg.fresh = false; }
      if (dt > 0) leg.speed += (Math.hypot(own.x - leg.last.x, own.z - leg.last.z) / dt - leg.speed) * towards(dt, 0.05);
      leg.last.copy(own);
      leg.turn = turn;
      leg.far = Math.hypot(own.x - leg.at.x, own.z - leg.at.z);
    }
    const flying = this.air > 0.015;
    for (const leg of legs) {
      const other = legs[leg === legs[0] ? 1 : 0];
      if (flying || leg.seen) {
        // Copied: held to the spot while it is down.
        if (leg.step) { leg.off.subVectors(leg.goal, leg.own); leg.step = null; leg.down = false; }
        if (leg.down && (flying || leg.lift > 0.02 || (leg.holds < 0.5 && (leg.far > 0.08 || leg.speed > 0.6)))) { leg.down = false; leg.off.subVectors(leg.at, leg.own); }
        if (!leg.down) {
          leg.off.multiplyScalar(Math.exp(-dt / 0.07));
          // A foot that stands in the picture does so on the floor, while the body may still be on its way.
          if (!flying && leg.lift < 0.01 && leg.speed < (leg.pace < 0.25 ? 2 : 0.3)) { leg.down = true; leg.at.copy(leg.own).add(leg.off).setY(leg.floor * size); }
        }
      } else {
        // Out of sight: it stands until the body has gone too far, then steps after it.
        if (!leg.down && !leg.step) { leg.step = { from: leg.own.clone().add(leg.off), time: 0, span: 0.16, high: 0 }; }
        const twist = Math.abs(wrap(leg.turn - leg.yaw));
        // One that is told where to stand waits until the other leg carries the body.
        const free = !leg.told || this.load * (leg.side === 'left' ? 1 : -1) < 0.3;
        if (leg.down && !leg.step && !other.step && free && (leg.far > (leg.told ? 0.025 : 0.11) || twist > (leg.told ? 0.1 : 0.5))) {
          // Going to the left, the left foot is the first to step.
          const first = other.down && other.far > leg.far * 0.8 && (leg.own.x - leg.at.x) * (leg.side === 'left' ? 1 : -1) < 0 && other.far > 0.06;
          if (!first) { leg.step = { from: leg.at.clone(), time: 0, span: leg.told ? 0.46 : clamp(0.34 - leg.far * 0.25, 0.2, 0.34), high: (leg.told ? 0.012 : 0.035) + 0.12 * Math.min(leg.far, 0.4) }; leg.down = false; }
        }
      }
      if (leg.step) {
        const { step } = leg;
        step.time += dt;
        const u = Math.min(step.time / step.span, 1), s = u * u * (3 - 2 * u);
        leg.goal.copy(step.from).lerp(p.copy(leg.own).setY(leg.high * size), s);
        leg.goal.y += step.high * Math.sin(Math.PI * u) * size;
        leg.yaw += wrap(leg.turn - leg.yaw) * towards(dt, 0.07);
        if (u >= 1) { leg.at.copy(leg.goal).setY(leg.high * size); leg.step = null; leg.down = true; }
      } else if (leg.down) leg.goal.copy(leg.at.setY(leg.floor * size));
      else {
        leg.goal.copy(leg.own).add(leg.off);
        leg.goal.y = Math.max(leg.goal.y, leg.floor * size); // not into the floor
        leg.yaw += wrap(leg.turn - leg.yaw) * towards(dt, 0.07);
      }
      // On the floor a foot lies flat, in the air it is held as the person holds it.
      const flat = leg.down || leg.step || !leg.seen ? 1 : leg.lift < 0.05 && !flying ? 0.7 : 0;
      leg.flat += (flat * (leg.seen ? 1 - (leg.lies ?? 0) : 1) - leg.flat) * towards(dt, 0.06);
    }
  }

  // Lets the feet of a character that is laid over the person stand where theirs do.
  follow(pose) {
    const { rig, legs } = this;
    const { root } = rig;
    for (const leg of legs) {
      const limb = pose[leg.side];
      const sure = smoothstep(0.5, 0.9, (limb.legSeen ?? 0) * (pose.hipsSeen ?? 0));
      if (!sure || !limb.ankle) continue;
      const now = this.#at(leg.foot), goal = root.worldToLocal(this.#sole(pose, leg));
      const way = goal.sub(now), far = way.length();
      way.multiplyScalar(sure * Math.max(1 - 0.02 / Math.max(far, 1e-6), 0));
      if (way.length() > 0.002) this.#reach(leg, now.add(way), null, 0);
    }
  }

  // Where the ankle of the character belongs for its sole to be seen where the person's
  // is. How far away it is stays as the pose has it: of that the camera tells little.
  #sole(pose, leg) {
    const up = UP.clone().applyQuaternion(pose.level);
    const goal = pose[leg.side].ankle.clone().addScaledVector(up, leg.high * this.rig.root.scale.y - 0.085);
    return goal.multiplyScalar(leg.foot.getWorldPosition(new Vector3()).z / goal.z);
  }

  // How much higher than the character's the feet of the person are seen.
  apart(pose) {
    if (!this.legs.length || !pose.left.ankle) return 0;
    return this.legs.reduce((sum, leg) => sum + this.#sole(pose, leg).y - leg.foot.getWorldPosition(new Vector3()).y, 0) / this.legs.length;
  }

  // Bends a leg so that the ankle comes to `goal`, given in the character's own space.
  // `turn`: how the foot is turned when it lies flat; `flat`: how much it does.
  #reach(leg, goal, turn, flat) {
    const { rig } = this;
    const { a, b } = leg;
    const hip = this.#at(leg.upper), knee = this.#at(leg.lower), ankle = this.#at(leg.foot);
    const before = this.#rotation(leg.foot);
    const line = goal.clone().sub(hip), far = clamp(line.length(), 0.3 * (a + b), 0.9995 * (a + b));
    line.normalize();
    const old = ankle.clone().sub(hip).normalize();
    // The knee keeps to its side; that of a straight leg bends to where the toes point.
    const aside = knee.clone().sub(hip);
    aside.addScaledVector(old, -aside.dot(old));
    const ahead = new Vector3(0, 0, 1).applyQuaternion(before.clone().multiply(leg.rest.clone().invert()));
    aside.addScaledVector(ahead.addScaledVector(old, -ahead.dot(old)).normalize(), 0.03).applyQuaternion(between(old, line));
    aside.addScaledVector(line, -aside.dot(line)).normalize();
    const along = clamp((a * a + far * far - b * b) / (2 * a * far), -1, 1);
    const thigh = line.clone().multiplyScalar(along).addScaledVector(aside, Math.sqrt(1 - along * along));
    const shin = line.clone().multiplyScalar(far).addScaledVector(thigh, -a).normalize();
    const first = between(knee.clone().sub(hip).normalize(), thigh);
    const second = between(ankle.clone().sub(knee).applyQuaternion(first).normalize(), shin);
    rig.turn(leg.upper, first);
    leg.upper.updateMatrixWorld(true);
    rig.turn(leg.lower, second);
    leg.lower.updateMatrixWorld(true);
    const held = turn ? before.slerp(turn.multiply(leg.rest), flat) : before;
    rig.turn(leg.foot, held.multiply(this.#rotation(leg.foot).invert()));
    leg.foot.updateMatrixWorld(true);
  }
}
