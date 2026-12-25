// Drives any humanoid skeleton from a pose described in human terms.
//
// The model is first turned upright, facing +z with its left side at +x, and
// its rest pose is recorded. A pose is then expressed as a rotation of every
// bone away from that rest pose, measured in world axes ("delta"), so it makes
// no difference how the bones of a particular model are oriented.
import { Box3, Group, Matrix4, Quaternion, Vector3 } from 'three';
import { boneName, findHumanoid, FINGERS } from './humanoid.js';

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);
const BACK = new Vector3(0, 0, -1);
const HEIGHT = 1.7;
const TWIST = /twist|roll|捩|捻/i;
// Ankle to toes of a person standing on flat ground, as the tracker sees it.
const HUMAN_FOOT = new Vector3(0, -Math.sin(0.61), Math.cos(0.61));

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const turn = (axis, angle) => new Quaternion().setFromAxisAngle(axis, angle);
const between = (from, to) => new Quaternion().setFromUnitVectors(from, to);

// Rotation whose x, y and z axes are the given ones; a third may be left out.
export function frame(x, y, z = new Vector3().crossVectors(x, y)) {
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

// Hand axes: fingers forward, towards the index finger, and their cross product.
export function handFrame(forward, side) {
  const f = forward.clone().normalize();
  const s = side.clone().addScaledVector(f, -side.dot(f)).normalize();
  return frame(f, s);
}

function signedAngle(from, to, axis) {
  const a = from.clone().addScaledVector(axis, -from.dot(axis));
  const b = to.clone().addScaledVector(axis, -to.dot(axis));
  return Math.atan2(new Vector3().crossVectors(a, b).dot(axis), a.dot(b));
}

function limitAngle(q, max) {
  const angle = 2 * Math.acos(clamp(Math.abs(q.w), 0, 1));
  return angle > max ? new Quaternion().slerp(q, max / angle) : q;
}

export class Rig {
  // Throws an Error with .code = 'no-skeleton' or 'not-human' when it cannot work.
  constructor(model, { fixed = {}, helper = null } = {}) {
    this.model = model;
    this.root = new Group();
    this.upright = new Group();
    this.root.add(this.upright);
    this.upright.add(model);
    this.meshes = [];
    model.traverse((o) => { if (o.isSkinnedMesh) this.meshes.push(o); });

    const bones = this.bones = collectBones(model, this.meshes);
    if (!bones.length) throw Object.assign(new Error('no skeleton'), { code: 'no-skeleton' });
    const bind = restoreBindPose(model, this.meshes);
    this.wasPosed = bind.moved;
    this.axes = bind.axes;
    model.updateMatrixWorld(true);
    const found = helper ?? this.#find(bones, fixed);
    if (!found) throw Object.assign(new Error('not a humanoid skeleton'), { code: 'not-human', bones });
    this.map = found.map;
    this.source = found.source;

    this.#putAside();
    this.#standUpright();
    this.#measure();
    this.#findTwists();
    this.#measureEyes();
    this.#buildParts();
  }

  // The shape of a skeleton only makes sense the right way up, and some files
  // have z up. Names work in any orientation, so the first try usually does it.
  #find(bones, fixed) {
    for (const tilt of [0, -Math.PI / 2, Math.PI / 2]) {
      this.upright.rotation.set(tilt, 0, 0);
      this.upright.updateMatrixWorld(true);
      const found = findHumanoid(bones, fixed);
      if (found) return found;
    }
    return null;
  }

  // Weapons often float beside the body until an animation puts them into a hand.
  // There is none here, so whatever touches nothing of the body is left out.
  #putAside() {
    const { map } = this;
    const at = (b) => b.getWorldPosition(new Vector3());
    const body = new Map(); // bone -> how far from it something may begin
    const tall = at(map.head).distanceTo(at(map.left.foot ?? map.hips ?? map.left.hand));
    for (const b of [...map.base, map.hips, ...map.spine, ...map.neck, map.head]) if (b) body.set(b, 0.28 * tall);
    for (const { eye, fingers, ...limb } of [map.left, map.right]) for (const b of [...Object.values(limb), ...Object.values(fingers).flat()]) if (b) body.set(b, 0.17 * tall);
    const p = new Vector3();
    this.aside = this.meshes.filter((mesh) => {
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      const step = Math.max(1, Math.floor(position.count / 400));
      for (let i = 0; i < position.count; i += step) {
        let main = 0;
        for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, main)) main = k;
        let bone = mesh.skeleton.bones[skinIndex.getComponent(i, main)];
        while (bone && !body.has(bone)) bone = bone.parent;
        if (!bone || mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld).distanceTo(at(bone)) < body.get(bone)) return false;
      }
      return true;
    });
    // Better everything than nothing at all.
    if (this.aside.length === this.meshes.length) this.aside = [];
    for (const mesh of this.aside) mesh.visible = false;
    this.meshes = this.meshes.filter((m) => m.visible);
  }

  // Turn, scale and move the model so it stands on the origin facing +z.
  #standUpright() {
    const { map, upright } = this;
    upright.rotation.set(0, 0, 0);
    upright.updateMatrixWorld(true);
    const at = (b) => b.getWorldPosition(new Vector3());
    const left = at(map.left.upperArm).sub(at(map.right.upperArm)).normalize();
    const base = map.hips ?? map.spine[0] ?? null;
    let up = base ? at(map.head).sub(at(base)) : Y.clone();
    if (up.lengthSq() < 1e-10) up = Y.clone();
    up.addScaledVector(left, -up.dot(left)).normalize();
    const measured = frame(left, up);
    // Models are built along the axes; a curved spine should not tilt them.
    const snapped = this.axes.clone().multiply(snapToAxes(this.axes.clone().invert().multiply(measured)));
    upright.quaternion.copy((snapped.angleTo(measured) < 0.45 ? snapped : measured).invert());
    upright.updateMatrixWorld(true);
    const box = this.#bounds();
    const height = Math.max(box.max.y - box.min.y, 1e-6);
    upright.scale.setScalar(HEIGHT / height);
    upright.updateMatrixWorld(true);
    const placed = this.#bounds();
    const middle = map.hips ? at(map.hips) : placed.getCenter(new Vector3());
    upright.position.set(-middle.x, -placed.min.y, -middle.z);
    upright.updateMatrixWorld(true);
    this.box = this.#bounds();
  }

  #bounds() {
    const box = new Box3();
    if (this.meshes.length) {
      const p = new Vector3();
      for (const mesh of this.meshes) {
        const count = mesh.geometry.attributes.position.count;
        const step = Math.max(1, Math.floor(count / 4000));
        for (let i = 0; i < count; i += step) box.expandByPoint(mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld));
      }
    }
    if (box.isEmpty()) box.setFromObject(this.model);
    return box;
  }

  #measure() {
    const { map } = this;
    const at = (b) => b.getWorldPosition(new Vector3());
    const direction = (a, b, otherwise) => {
      const d = at(b).sub(at(a));
      return d.lengthSq() > 1e-10 ? d.normalize() : otherwise.clone();
    };
    const mid = (a, b) => at(a).add(at(b)).multiplyScalar(0.5);
    // Shoulders that hang on the neck would lean along with it.
    const hangs = (bone, from) => { for (let b = bone; b; b = b.parent) if (b === from) return true; return false; };
    this.rest = { neck: map.neck.length && !hangs(map.left.upperArm, map.neck[0]) ? at(map.head).sub(at(map.neck[0])) : null };
    const hipsAt = map.left.upperLeg && map.right.upperLeg ? mid(map.left.upperLeg, map.right.upperLeg)
      : map.hips ? at(map.hips) : null;
    const shouldersAt = mid(map.left.upperArm, map.right.upperArm);
    this.rest.nape = this.rest.neck && at(map.neck[0]).sub(shouldersAt); // where the neck begins, from the middle of the shoulders
    const length = (a, b) => (a && b ? at(a).distanceTo(at(b)) : 0);
    // Eyes sit about 8 cm above and in front of the joint at the base of the skull.
    const eyes = map.left.eye && map.right.eye ? mid(map.left.eye, map.right.eye) : at(map.head).add(new Vector3(0, 0.08, 0.08));
    this.size = {
      shoulders: length(map.left.upperArm, map.right.upperArm),
      torso: hipsAt ? hipsAt.distanceTo(shouldersAt) : 0.5,
      arm: length(map.left.upperArm, map.left.lowerArm) + length(map.left.lowerArm, map.left.hand),
      leg: map.left.lowerLeg ? length(map.left.upperLeg, map.left.lowerLeg) + length(map.left.lowerLeg, map.left.foot) : 0,
      neck: eyes.distanceTo(shouldersAt),
      height: this.box.max.y - this.box.min.y,
      headY: at(map.head).y,
      hipsY: hipsAt?.y ?? 0,
      shouldersY: shouldersAt.y,
    };

    // How high the joints of the feet are while standing.
    this.soles = new Map();
    for (const { foot, toes } of [map.left, map.right]) for (const b of [foot, toes]) if (b) this.soles.set(b, at(b).y);

    for (const side of ['left', 'right']) {
      const part = map[side];
      const sign = side === 'left' ? 1 : -1;
      const rest = this.rest[side] = { sign };
      rest.upperArm = direction(part.upperArm, part.lowerArm, X.clone().multiplyScalar(sign));
      rest.lowerArm = direction(part.lowerArm, part.hand, rest.upperArm);
      rest.upperLength = length(part.upperArm, part.lowerArm);
      rest.lowerLength = length(part.lowerArm, part.hand);
      // Elbows bend forwards and knees backwards from the rest pose.
      rest.elbow = new Vector3().crossVectors(rest.upperArm, Z).normalize();
      if (part.upperLeg) {
        rest.upperLeg = direction(part.upperLeg, part.lowerLeg, Y.clone().negate());
        rest.lowerLeg = direction(part.lowerLeg, part.foot, rest.upperLeg);
        rest.knee = new Vector3().crossVectors(rest.upperLeg, BACK).normalize();
      }
      // From the middle of the shoulders to the collarbone, and on to the shoulder.
      rest.collar = part.clavicle ? at(part.clavicle).sub(shouldersAt) : new Vector3();
      rest.shoulder = at(part.upperArm).sub(shouldersAt).sub(rest.collar);
      const { fingers } = part;
      const knuckles = ['index', 'middle', 'ring', 'little'].filter((f) => fingers[f]).map((f) => fingers[f][0]);
      if (knuckles.length >= 2) {
        const center = knuckles.reduce((sum, b) => sum.add(at(b)), new Vector3()).divideScalar(knuckles.length);
        rest.hand = handFrame(center.sub(at(part.hand)), at(knuckles[0]).sub(at(knuckles.at(-1))));
      } else {
        // No fingers to go by: palms face down with the arms stretched out.
        rest.hand = handFrame(rest.lowerArm, Z);
      }
      const f = rest.forward = X.clone().applyQuaternion(rest.hand);
      const s = rest.across = Y.clone().applyQuaternion(rest.hand);
      const n = rest.normal = Z.clone().applyQuaternion(rest.hand);
      const palm = rest.palm = n.clone().multiplyScalar(sign);
      rest.curl = new Vector3().crossVectors(f, palm);
      // Forearm roll at which the thumb points up: the middle of its range.
      rest.neutralRoll = signedAngle(palm, Z, rest.lowerArm);

      rest.fingers = {};
      for (const finger of FINGERS) {
        const chain = fingers[finger];
        if (!chain) continue;
        const directions = chain.map((b, i) => {
          const next = chain[i + 1] ?? b.children.find((c) => c.isBone || c.isObject3D && !c.isMesh);
          return next && at(next).distanceTo(at(b)) > 1e-4 ? direction(b, next, f) : null;
        });
        directions.forEach((d, i) => { directions[i] = d ?? directions[i - 1] ?? f.clone(); });
        const bends = directions.map((d, i) => (i === 0
          ? Math.atan2(d.dot(palm), d.dot(f))
          : signedAngle(directions[i - 1], d, rest.curl)));
        rest.fingers[finger] = { directions, bends, spread: Math.asin(clamp(directions[0].dot(s), -1, 1)) };
      }
    }
    this.root.updateMatrixWorld(true);
  }

  // Many skeletons have bones along the forearm that do nothing but roll. Shared
  // out among them, the turn of a hand wrings neither the wrist nor the elbow.
  #findTwists() {
    for (const side of ['left', 'right']) {
      const { lowerArm, hand } = this.map[side];
      const found = [];
      const walk = (b) => {
        for (const c of b.children) {
          if (c === hand || !this.bones.includes(c)) continue;
          if (TWIST.test(boneName(c))) found.push(c);
          walk(c);
        }
      };
      walk(lowerArm);
      const middle = found.length ? this.skinAlong([lowerArm, ...found], lowerArm, hand) : new Map();
      const twists = found.filter((b) => middle.has(b)).map((bone) => ({ bone, share: clamp(middle.get(bone), 0, 1) }));
      const own = twists.length ? Math.min(0.5, middle.get(lowerArm) ?? 1, ...twists.map((t) => t.share)) : 0.5;
      Object.assign(this.rest[side], { twists, ownRoll: Math.max(own, 0) });
    }
  }

  // Drawn eyes are flat, and the bone that turns them sits deep in the head: turned as
  // far as a real eye they would slip behind the lids. `gaze`: how much less they turn.
  #measureEyes() {
    const p = new Vector3();
    for (const side of ['left', 'right']) {
      const { eye } = this.map[side];
      this.rest[side].gaze = 1;
      if (!eye) continue;
      const at = eye.getWorldPosition(new Vector3()), box = new Box3();
      for (const mesh of this.meshes) {
        const slot = mesh.skeleton.bones.indexOf(eye);
        if (slot < 0) continue;
        const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
        for (let i = 0; i < position.count; i++) {
          let weight = 0;
          for (let k = 0; k < 4; k++) if (skinIndex.getComponent(i, k) === slot) weight += skinWeight.getComponent(i, k);
          if (weight > 0.5) box.expandByPoint(mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld).sub(at));
        }
      }
      if (!box.isEmpty()) this.rest[side].gaze = clamp((box.max.x - box.min.x) / 2 / Math.max(box.max.z, 1e-3), 0.1, 1);
    }
  }

  // Where the skin of each bone sits on average on the way from one joint to
  // another: 0 at the first, 1 at the second.
  skinAlong(bones, from, to) {
    const start = from.getWorldPosition(new Vector3());
    const line = to.getWorldPosition(new Vector3()).sub(start);
    const sums = new Map();
    const p = new Vector3();
    for (const mesh of this.meshes) {
      const slots = mesh.skeleton.bones.map((b) => bones.indexOf(b));
      if (slots.every((s) => s < 0)) continue;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      for (let i = 0; i < position.count; i++) {
        for (let k = 0; k < 4; k++) {
          const bone = bones[slots[skinIndex.getComponent(i, k)]];
          const weight = bone ? skinWeight.getComponent(i, k) : 0;
          if (weight < 0.1) continue;
          const t = mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld).sub(start).dot(line) / line.lengthSq();
          const [sum, all] = sums.get(bone) ?? [0, 0];
          sums.set(bone, [sum + weight * t, all + weight]);
        }
      }
    }
    return new Map([...sums].map(([bone, [sum, all]]) => [bone, sum / all]));
  }

  // The middle of the skin a bone carries, or null if it carries none.
  skinMiddle(bone) {
    const p = new Vector3(), sum = new Vector3();
    let all = 0;
    for (const mesh of this.meshes) {
      const slot = mesh.skeleton.bones.indexOf(bone);
      if (slot < 0) continue;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      for (let i = 0; i < position.count; i++) {
        let weight = 0;
        for (let k = 0; k < 4; k++) if (skinIndex.getComponent(i, k) === slot) weight += skinWeight.getComponent(i, k);
        if (weight < 0.1) continue;
        sum.addScaledVector(mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld), weight);
        all += weight;
      }
    }
    return all ? sum.divideScalar(all) : null;
  }

  // The list of driven bones, parents first.
  #buildParts() {
    const { map } = this;
    const parts = this.parts = [];
    const index = this.index = new Map();
    const add = (name, bone) => {
      if (!bone || index.has(bone)) return;
      const parentWorld = new Quaternion();
      bone.parent.matrixWorld.decompose(new Vector3(), parentWorld, new Vector3());
      index.set(bone, parts.length);
      parts.push({
        name, bone, parentWorld, parentInverse: parentWorld.clone().invert(),
        mirrored: bone.parent.matrixWorld.determinant() < 0,
        delta: new Quaternion(), target: bone.quaternion.clone(), now: bone.quaternion.clone(), above: null, restLocal: bone.quaternion.clone(),
      });
    };
    (map.base ?? []).forEach((b, i) => add(`base${i}`, b));
    add('hips', map.hips);
    map.spine.forEach((b, i) => add(`spine${i}`, b));
    map.neck.forEach((b, i) => add(`neck${i}`, b));
    add('head', map.head);
    add('jaw', map.jaw);
    for (const side of ['left', 'right']) {
      const part = map[side];
      for (const role of ['eye', 'clavicle', 'upperArm', 'lowerArm', 'hand', 'upperLeg', 'lowerLeg', 'foot']) add(`${side}.${role}`, part[role]);
      for (const finger of FINGERS) part.fingers[finger]?.forEach((b, i) => add(`${side}.${finger}${i}`, b));
      this.rest[side].twists.forEach(({ bone }, i) => add(`${side}.twist${i}`, bone));
    }
    this.byName = new Map(parts.map((p) => [p.name, p]));
    this.legSpine = 0;
    for (let b = map.left.upperLeg?.parent; b; b = b.parent) this.legSpine = Math.max(this.legSpine, map.spine.indexOf(b) + 1);
    if (this.legSpine >= map.spine.length) this.legSpine = 0;
    for (const p of parts) {
      let a = p.bone.parent;
      while (a && !index.has(a)) a = a.parent;
      p.above = a ? parts[index.get(a)] : null;
    }
    const depth = (p) => (p.above ? depth(p.above) + 1 : 0);
    parts.sort((a, b) => depth(a) - depth(b));
  }

  // How far every bone turns away from its rest pose to take up `pose`.
  // Returns a Map from part name to quaternion. Eyes and jaw: see look().
  solve(pose) {
    const out = new Map();
    const { map } = this;
    const { hips, chest, head } = pose;
    out.set('hips', hips.clone());
    (map.base ?? []).forEach((_, i) => out.set(`base${i}`, hips.clone()));
    // Vertebrae that also carry the legs stay with the pelvis.
    const fixed = this.legSpine;
    map.spine.forEach((_, i) => out.set(`spine${i}`, i < fixed ? hips.clone()
      : hips.clone().slerp(chest, (i + 1 - fixed) / (map.spine.length - fixed))));
    const lean = this.#lean(pose);
    map.neck.forEach((_, i) => out.set(`neck${i}`, chest.clone().slerp(head, (i + 1) / (map.neck.length + 1)).premultiply(lean)));
    out.set('head', head.clone());
    const scale = this.scaleFor(pose.sizes);
    const [left, right] = ['left', 'right'].map((side) => this.#solveCollar(side, pose[side], (pose[side].raised ?? 0) / scale, chest, out));
    for (const side of ['left', 'right']) {
      const limb = pose[side];
      const [from, to] = side === 'left' ? [right, left] : [left, right];
      let { upperArm: upper, lowerArm: lower } = limb;
      if (limb.reach) {
        const exact = this.#reachTrue(side, limb, limb.reach.clone().divideScalar(scale).addScaledVector(from, 0.5).addScaledVector(to, -0.5), chest, pose.sizes && (pose.sizes.upperArm + pose.sizes.lowerArm) / scale);
        const share = limb.reaches ?? 1; // how much the place of the wrist counts, next to the way the arm points
        [upper, lower] = share === 1 ? exact : [upper.clone().lerp(exact[0], share).normalize(), lower.clone().lerp(exact[1], share).normalize()];
      }
      this.#solveArm(side, limb, upper, lower, chest, out);
      if (map[side].upperLeg) this.#solveLeg(side, limb, hips, out);
    }
    return out;
  }

  // Metres of the person per unit of the character, from the lengths they share.
  scaleFor(sizes) {
    if (!sizes) return 1;
    const own = this.size;
    // Of someone seen from head to foot the height counts, not how broad they are.
    const broad = 0.5 * (1 - (own.leg ? sizes.legWeight : 0));
    const parts = [
      [sizes.neck, own.neck, 1], [sizes.shoulders, own.shoulders, broad], [sizes.upperArm + sizes.lowerArm, own.arm, broad],
      [sizes.torso, own.torso, sizes.torsoWeight], [sizes.leg, own.leg, sizes.legWeight],
    ];
    let person = 0, character = 0;
    for (const [p, c, w] of parts) if (c) { person += p * w; character += c * w; }
    return person / character;
  }

  // The turn of the neck that brings the head to where the person has theirs.
  // `offset`: how far to the side and to the front of the middle of the shoulders the head
  // sits on the neck, in metres of the person along the axes of the chest.
  #lean({ offset, offsetSure = 1, chest, head, sizes }) {
    const { neck, nape } = this.rest;
    if (!offset || !neck) return new Quaternion();
    const now = neck.clone().applyQuaternion(chest.clone().slerp(head, 0.5));
    const { x, z } = offset.clone().divideScalar(this.scaleFor(sizes)).sub(nape);
    const goal = new Vector3(x, neck.y, z).applyQuaternion(chest).lerp(now, 1 - offsetSure);
    return limitAngle(between(now.normalize(), goal.normalize()), 0.5);
  }

  // The collarbone follows the arm part of the way up and forward, or a shoulder that
  // is raised by itself. Returns where that takes the shoulder.
  #solveCollar(side, { upperArm }, raised, chest, out) {
    const { sign, collar, shoulder } = this.rest[side];
    const along = clamp(upperArm.dot(Y.clone().applyQuaternion(chest)), 0, 1) * 0.42;
    const own = Math.asin(clamp(raised / Math.max(Math.abs(shoulder.x), 0.03), -0.2, 0.6));
    const lift = own > 0 ? Math.max(along, own) : along + own;
    const reach = clamp(upperArm.dot(Z.clone().applyQuaternion(chest)), -0.4, 1) * 0.18;
    const turned = chest.clone().multiply(turn(Z, sign * lift)).multiply(turn(Y, -sign * reach));
    out.set(`${side}.clavicle`, turned);
    return collar.clone().applyQuaternion(chest).add(shoulder.clone().applyQuaternion(this.map[side].clavicle ? turned : chest));
  }

  // Brings the wrist to `goal`, seen from the shoulder. With directions alone a
  // character with other shoulders and arms than the person would cross its
  // wrists, or miss the cheek the person is touching. The elbow keeps to its side,
  // and an arm held straight stays straight, however long the character's is.
  // `long`: the length of the person's arm.
  #reachTrue(side, { upperArm, lowerArm }, goal, chest, long = 0) {
    const { upperLength: a, lowerLength: b, sign } = this.rest[side];
    const own = upperArm.clone().multiplyScalar(a).addScaledVector(lowerArm, b);
    const copied = own.length(), wanted = goal.length();
    if (copied < 1e-3 * (a + b) || wanted < 1e-3 * (a + b)) return [upperArm, lowerArm];
    const bent = Math.max(smoothstep(0.2, 1, upperArm.angleTo(lowerArm)), 1 - smoothstep(0.8 * long, 0.95 * long, wanted));
    const far = copied + (clamp(wanted, Math.abs(a - b) + 0.12 * (a + b), 0.998 * (a + b)) - copied) * bent;
    // The directions of an arm that is folded up hardly say where its wrist is, nor to
    // which side the elbow goes. Then it goes down and a little outwards.
    const clear = smoothstep(0.08, 0.35, copied / (a + b));
    const swing = limitAngle(between(own.normalize(), goal.clone().normalize()), 0.9 + 2.3 * (1 - clear));
    const ahead = own.applyQuaternion(swing);
    const aside = upperArm.clone().applyQuaternion(new Quaternion().slerp(swing, clear));
    aside.addScaledVector(new Vector3(sign * 0.4, -1, 0).applyQuaternion(chest), 0.35 * (1 - clear));
    aside.addScaledVector(ahead, -aside.dot(ahead));
    if (aside.lengthSq() < 1e-6) return [ahead, ahead.clone()];
    const along = clamp((a * a + far * far - b * b) / (2 * a * far), -1, 1);
    const upper = ahead.clone().multiplyScalar(along).addScaledVector(aside.normalize(), Math.sqrt(1 - along * along));
    return [upper, ahead.multiplyScalar(far).addScaledVector(upper, -a).normalize()];
  }

  #solveArm(side, limb, upper, lower, chest, out) {
    const rest = this.rest[side];
    const upperArm = this.#aimWithHinge(chest, rest.upperArm, rest.elbow, upper, lower, 2.7);
    const lowerArm = between(rest.lowerArm.clone().applyQuaternion(upperArm).normalize(), lower).multiply(upperArm);
    const hand = lowerArm.clone();
    const straight = lowerArm.clone();
    let roll = 0;
    if (limb.hand) {
      hand.slerp(limb.hand.clone().multiply(rest.hand.clone().invert()), limb.handSure ?? 1);
      // Part of the hand's roll belongs to the forearm: half, if it is a single bone.
      const relative = lowerArm.clone().invert().multiply(hand);
      roll = 2 * Math.atan2(relative.x * rest.lowerArm.x + relative.y * rest.lowerArm.y + relative.z * rest.lowerArm.z, relative.w);
      while (roll > rest.neutralRoll + Math.PI) roll -= 2 * Math.PI;
      while (roll < rest.neutralRoll - Math.PI) roll += 2 * Math.PI;
      lowerArm.multiply(turn(rest.lowerArm, roll * rest.ownRoll));
    }
    rest.twists.forEach(({ share }, i) => out.set(`${side}.twist${i}`, straight.clone().multiply(turn(rest.lowerArm, roll * share))));
    out.set(`${side}.upperArm`, upperArm);
    out.set(`${side}.lowerArm`, lowerArm);
    out.set(`${side}.hand`, hand);
    this.#solveFingers(side, limb.fingers, hand, out);
  }

  // Points a long bone along `aim` and rolls it so that its hinge (elbow or
  // knee) lies in the plane of the bent limb. A straight limb has no such
  // plane, so there the bone simply keeps the roll of the body.
  #aimWithHinge(parent, restAim, restHinge, aim, next, limit) {
    const inherited = restAim.clone().applyQuaternion(parent).normalize();
    const delta = between(inherited, aim).multiply(parent);
    const hinge = new Vector3().crossVectors(aim, next);
    const bent = hinge.length();
    if (bent > 1e-3) {
      const angle = signedAngle(restHinge.clone().applyQuaternion(delta), hinge, aim);
      const roll = clamp(angle, -limit, limit) * (aim.dot(next) > 0 ? smoothstep(0.12, 0.5, bent) : smoothstep(0.02, 0.2, bent));
      delta.premultiply(turn(aim, roll));
    }
    return delta;
  }

  #solveFingers(side, fingers, hand, out) {
    const rest = this.rest[side];
    for (const finger of FINGERS) {
      const own = rest.fingers[finger];
      if (!own) continue;
      const count = own.directions.length;
      if (finger === 'thumb') {
        const aims = fingers?.thumb;
        own.directions.forEach((d, i) => {
          const aim = aims?.[aims.length - count + i];
          const local = aim
            ? limitAngle(between(d, aim.clone().applyQuaternion(rest.hand).normalize()), 1.3)
            : new Quaternion();
          out.set(`${side}.thumb${i}`, hand.clone().multiply(new Quaternion().slerp(local, fingers?.thumbSure ?? 1)));
        });
        continue;
      }
      const bend = fingers?.[finger];
      const delta = hand.clone();
      if (bend) delta.multiply(turn(rest.normal, (bend.spread - own.spread) * Math.max(0, Math.cos(bend.bends[0]))));
      for (let i = 0; i < count; i++) {
        if (bend) delta.multiply(turn(rest.curl, bend.bends[i] - own.bends[i]));
        out.set(`${side}.${finger}${i}`, delta.clone());
      }
    }
  }

  #solveLeg(side, limb, hips, out) {
    const rest = this.rest[side];
    const upperLeg = this.#aimWithHinge(hips, rest.upperLeg, rest.knee, limb.upperLeg, limb.lowerLeg, 0.9);
    const lowerLeg = between(rest.lowerLeg.clone().applyQuaternion(upperLeg).normalize(), limb.lowerLeg).multiply(upperLeg);
    let foot = lowerLeg;
    if (limb.foot) {
      // Compared with a human foot, not with the model's own: a model in high
      // heels keeps standing on its toes.
      const swing = between(HUMAN_FOOT.clone().applyQuaternion(lowerLeg), limb.foot);
      foot = limitAngle(swing, 0.9).multiply(lowerLeg);
    }
    out.set(`${side}.upperLeg`, upperLeg);
    out.set(`${side}.lowerLeg`, lowerLeg);
    out.set(`${side}.foot`, foot.clone());
  }

  // Takes the rotations from solve() as the new goal for every bone.
  aim(deltas) {
    const q = new Quaternion(), above = new Quaternion();
    for (const part of this.parts) {
      const delta = deltas.get(part.name);
      if (!delta) continue;
      // The turn relative to the bone above.
      q.copy(part.delta.copy(delta).normalize());
      if (part.above) q.premultiply(above.copy(part.above.delta).invert());
      this.#within(part, q);
    }
  }

  // Sets the goal of a bone from its turn relative to the driven bone above it, which
  // is given in the axes of the room.
  #within(part, q) {
    q.premultiply(part.parentInverse).multiply(part.parentWorld);
    if (part.mirrored) { q.y = -q.y; q.z = -q.z; }
    part.target.copy(q.multiply(part.restLocal)).normalize();
  }

  // Turns the eyes and opens the jaw: they have a pace of their own. Angles as seen
  // from the head; `jaw`: 0 to 1.
  look(yaw, pitch, jaw = 0) {
    const set = (name, q) => {
      const part = this.byName.get(name);
      if (!part) return;
      this.#within(part, q);
      part.bone.quaternion.copy(part.now.copy(part.target));
    };
    for (const side of ['left', 'right']) {
      const { gaze } = this.rest[side];
      set(`${side}.eye`, turn(Y, yaw * gaze).multiply(turn(X, pitch * gaze)));
    }
    set('jaw', turn(X, jaw * 0.32));
  }

  // The same, but by a `share` on the way back to the rotations in `others`.
  aimBetween(deltas, others, share) {
    this.aim(others);
    const from = this.parts.map((part) => part.target.clone());
    this.aim(deltas);
    this.parts.forEach((part, i) => part.target.slerp(from[i], share));
  }

  // How far an arm still is from where the pose has it, in radians.
  late(side) {
    return Math.max(...['upperArm', 'lowerArm'].map((role) => { const part = this.byName.get(`${side}.${role}`); return part ? part.now.angleTo(part.target) : 0; }));
  }

  // Moves the bones towards their goal; `amount` 1 gets there at once. A bone that is
  // far behind hurries: only small movements are worth calming. What is done to the
  // bones afterwards (see touch.js) is forgotten by the next move.
  move(amount, hurry = 0) {
    for (const part of this.parts) {
      const late = hurry && amount < 1 ? part.now.angleTo(part.target) * hurry : 0;
      part.bone.quaternion.copy(part.now.slerp(part.target, late ? 1 - (1 - amount) ** (1 + late) : amount));
    }
  }

  // Turns a bone, with all that hangs on it, by a rotation in the character's own
  // axes. The matrices of the bones above have to be up to date.
  turn(bone, rotation) {
    this.#inside.multiplyMatrices(this.#inverse.copy(this.root.matrixWorld).invert(), bone.parent.matrixWorld);
    const mirrored = this.#inside.determinant() < 0;
    this.#inside.decompose(this.#ignored, this.#parent, this.#ignored);
    const q = this.#parent.clone().invert().multiply(rotation).multiply(this.#parent);
    if (mirrored) { q.y = -q.y; q.z = -q.z; }
    bone.quaternion.premultiply(q).normalize();
  }
  #inside = new Matrix4(); #inverse = new Matrix4(); #parent = new Quaternion(); #ignored = new Vector3();

  relax() {
    for (const { bone, restLocal, target, delta, now } of this.parts) {
      bone.quaternion.copy(restLocal); target.copy(restLocal); now.copy(restLocal); delta.identity();
    }
  }

  // World positions of the middle of the shoulders and of the hips.
  shoulders(out = new Vector3()) {
    const { left, right } = this.map;
    return out.copy(left.upperArm.getWorldPosition(new Vector3()))
      .add(right.upperArm.getWorldPosition(new Vector3())).multiplyScalar(0.5);
  }

  pelvis(out = new Vector3()) {
    const { left, right, hips } = this.map;
    if (left.upperLeg && right.upperLeg) {
      return out.copy(left.upperLeg.getWorldPosition(new Vector3()))
        .add(right.upperLeg.getWorldPosition(new Vector3())).multiplyScalar(0.5);
    }
    return hips ? hips.getWorldPosition(out) : this.shoulders(out).add(new Vector3(0, -this.size.torso, 0));
  }
}

// Every joint used by a skin, plus the bones that hang between and below them.
function collectBones(model, meshes) {
  const joints = new Set();
  for (const mesh of meshes) mesh.skeleton.bones.forEach((b) => b && joints.add(b));
  model.traverse((o) => { if (o.isBone) joints.add(o); });
  for (const joint of [...joints]) {
    const between = [];
    for (let p = joint.parent; p && p !== model; p = p.parent) {
      if (joints.has(p)) { between.forEach((b) => joints.add(b)); break; }
      between.push(p);
    }
  }
  const list = [];
  model.traverse((o) => { if (joints.has(o)) list.push(o); });
  return list;
}

// Files often store the character in a pose. The skin remembers where the bones
// were when it was attached, which is the neutral stance needed here. Every skin
// keeps those places in its own coordinates, so they are joined through the
// bones the skins share. Returns whether the model had to be put back and which
// way the axes of the drawing board point now.
function restoreBindPose(model, meshes) {
  model.updateMatrixWorld(true);
  const rotation = (m) => { const q = new Quaternion(); m.decompose(new Vector3(), q, new Vector3()); return q; };
  const skeletons = [...new Set(meshes.map((m) => m.skeleton))].sort((a, b) => b.bones.length - a.bones.length);
  const order = new Map();
  model.traverse((o) => order.set(o, order.size));
  const rest = new Map(); // bone -> world matrix in the bind pose
  let moved = 0;
  let axes = null;
  for (const { bones, boneInverses } of skeletons) {
    const joints = bones.map((bone, i) => ({ bone, inverse: boneInverses[i] }))
      .filter((j) => j.bone && order.has(j.bone) && Math.abs(j.inverse.determinant()) > 1e-12)
      .sort((a, b) => order.get(a.bone) - order.get(b.bone));
    if (!joints.length) continue;
    const shared = joints.find((j) => rest.has(j.bone));
    const anchor = shared ?? joints[0];
    const space = (shared ? rest.get(shared.bone) : anchor.bone.matrixWorld).clone().multiply(anchor.inverse);
    axes ??= rotation(space);
    for (const { bone, inverse } of joints) {
      if (rest.has(bone)) continue;
      const world = space.clone().multiply(inverse.clone().invert());
      rest.set(bone, world);
      if (rotation(world).angleTo(rotation(bone.matrixWorld)) > 0.06) moved++;
    }
  }
  axes ??= new Quaternion();
  if (moved < 2) return { moved: false, axes };
  model.traverse((o) => {
    const world = rest.get(o);
    if (world) {
      o.matrix.copy(o.parent.matrixWorld).invert().multiply(world);
      o.matrix.decompose(o.position, o.quaternion, o.scale);
    }
    o.updateWorldMatrix(false, false);
  });
  return { moved: true, axes };
}

// The nearest of the 24 orientations that line up with the axes.
function snapToAxes(q) {
  const x = X.clone().applyQuaternion(q), y = Y.clone().applyQuaternion(q);
  const nearest = (v, banned) => {
    const c = [v.x, v.y, v.z];
    let best = -1;
    for (let i = 0; i < 3; i++) if (i !== banned && (best < 0 || Math.abs(c[i]) > Math.abs(c[best]))) best = i;
    const out = new Vector3().setComponent(best, Math.sign(c[best]) || 1);
    return [out, best];
  };
  const [ny, axis] = nearest(y, -1);
  const [nx] = nearest(x, axis);
  return frame(nx, ny);
}
