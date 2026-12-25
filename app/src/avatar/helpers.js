// Small bones that keep the skin in shape. Beside the joints of a game character there
// are bones that no animation moves: the game itself turns each of them part of the way
// from one limb to the next, so that an elbow stays pointed, a wrist does not get thin
// and a shoulder is not wrung like a towel. Here the same is done, last of all, from how
// the limbs have come to lie.
import { Quaternion, Vector3 } from 'three';
import { boneName } from './humanoid.js';

// `swing`: how much of the bend at `to` it takes part in, and `roll`: how much of the
// turn about the limb. `moves`: it sits beside the joint and is carried around it.
// `tip`: skin on the outside of the bend comes out to a point, as bones make it.
const KINDS = [
  { name: /elbow/i, from: 'upperArm', to: 'lowerArm', swing: 0.5, roll: 0, tip: 0.5 },
  { name: /finesse|wrist.*(fix|half)/i, from: 'forearm', to: 'hand', swing: 0.5, roll: 0.5 },
  { name: /up(per)?_?arm.*(twist|roll)|腕捩/i, from: 'clavicle', to: 'upperArm', swing: 1, roll: 'skin' },
  { name: /clavicle_?a$/i, from: 'clavicle', to: 'upperArm', swing: 0.5, roll: 0 },
  { name: /coat.*clavicle/i, skip: true },
  { name: /clavicle_?c$/i, from: 'chest', to: 'upperArm', swing: 0.22, roll: 0, moves: true },
  { name: /clavicle_?b$/i, from: 'chest', to: 'neck', swing: 0.5, roll: 0.5 },
  { name: /coat_?neck/i, from: 'chest', to: 'neck', swing: 0.3, roll: 0.3 },
  { name: /knee/i, from: 'upperLeg', to: 'lowerLeg', swing: 0.5, roll: 0, tip: 0.35 },
  { name: /foot_?fix|ankle.*(fix|half)/i, from: 'lowerLeg', to: 'foot', swing: 0.5, roll: 0.5 },
  { name: /thigh.*(twist|roll)|up(per)?_?leg.*(twist|roll)/i, from: 'hips', to: 'upperLeg', swing: 1, roll: 'skin' },
  { name: /pelvis_?0?1$/i, from: 'hips', to: 'upperLeg', swing: 0.4, roll: 0.15, moves: true },
  { name: /pelvis_?0?2$/i, from: 'hips', to: 'upperLeg', swing: 0.3, roll: 0.15, moves: true },
  { name: /pelvis_?0?3$/i, from: 'hips', to: 'upperLeg', swing: 0.25, roll: 0.1, moves: true },
  { name: /pelvis_?0?4$/i, from: 'hips', to: 'upperLeg', swing: 0.45, roll: 0.15, moves: true },
];
const NEXT = { upperArm: 'lowerArm', lowerArm: 'hand', upperLeg: 'lowerLeg', lowerLeg: 'foot' };

export class Helpers {
  // The character stands in its rest pose; `loose`: the bones that swing.
  constructor(rig, loose = new Set()) {
    this.rig = rig;
    this.limbs = new Map(); // bone -> { bone, rest, back, now, turned }
    this.list = [];
    const { map, bones, size } = rig;
    const at = (b) => b.getWorldPosition(new Vector3());
    const driven = new Set(rig.parts.map((p) => p.bone));
    for (const bone of bones) {
      if (driven.has(bone) || loose.has(bone) || !bone.parent) continue;
      const kind = KINDS.find((k) => k.name.test(boneName(bone)));
      if (!kind || kind.skip || bone.parent.matrixWorld.determinant() < 0) continue;
      const place = at(bone), side = place.x > 0 ? 'left' : 'right', part = map[side];
      const pick = {
        ...part, chest: map.spine.at(-1), neck: map.neck[0], hips: map.hips, clavicle: part.clavicle ?? map.spine.at(-1),
        forearm: rig.rest[side].twists.toSorted((a, b) => a.share - b.share).at(-1)?.bone ?? part.lowerArm,
      };
      const from = pick[kind.from], to = pick[kind.to];
      if (!from || !to || at(to).distanceTo(place) > 0.14 * size.height) continue;
      const next = NEXT[kind.to] ? pick[NEXT[kind.to]] : null;
      const axis = next ? at(next).sub(at(to)).normalize() : kind.to === 'hand' ? rig.rest[side].forward.clone() : new Vector3(0, 1, 0);
      this.list.push({
        bone, from: this.#limb(from), to: this.#limb(to), kind, side, axis, next, swing: kind.swing, roll: kind.roll,
        turned: bone.getWorldQuaternion(new Quaternion()), aside: kind.moves || kind.tip ? place.clone().sub(at(to)) : null,
        before: at(to).sub(at(from)).normalize(), out: kind.tip ? rig.skinMiddle(bone)?.sub(place) ?? null : null,
        rest: { quaternion: bone.quaternion.clone(), position: bone.position.clone() },
      });
    }
    // How far along the limb the skin of a bone sits says how much of its roll it takes.
    const rolls = this.list.filter((h) => h.roll === 'skin');
    for (const h of rolls) {
      const same = rolls.filter((o) => o.to === h.to).map((o) => o.bone);
      h.roll = Math.min(Math.max(rig.skinAlong(same, h.to.bone, h.next).get(h.bone) ?? 0.5, 0), 1);
    }
    const depth = (b) => (b.parent ? depth(b.parent) + 1 : 0);
    this.list.sort((a, b) => depth(a.bone) - depth(b.bone));
  }

  #limb(bone) {
    let limb = this.limbs.get(bone);
    if (!limb) {
      limb = { bone, back: bone.getWorldQuaternion(new Quaternion()).invert(), now: new Quaternion(), at: new Vector3() };
      this.limbs.set(bone, limb);
    }
    return limb;
  }

  reset() {
    for (const { bone, rest } of this.list) { bone.quaternion.copy(rest.quaternion); bone.position.copy(rest.position); }
  }

  // Call once the limbs lie where they belong and the matrices are up to date.
  update() {
    if (!this.list.length) return;
    for (const limb of this.limbs.values()) {
      limb.bone.getWorldQuaternion(limb.now).multiply(limb.back);
      limb.at.setFromMatrixPosition(limb.bone.matrixWorld);
    }
    const { swing, twist, q, p, side, out } = this.#own, scale = this.rig.root.scale.x;
    for (const h of this.list) {
      // From one limb to the next: a bend, after a roll about the axis of the limb.
      twist.copy(h.from.now).invert().multiply(h.to.now);
      if (twist.w < 0) twist.set(-twist.x, -twist.y, -twist.z, -twist.w);
      const along = twist.x * h.axis.x + twist.y * h.axis.y + twist.z * h.axis.z;
      swing.copy(twist);
      const long = Math.hypot(along, twist.w);
      if (long > 1e-3) twist.set(h.axis.x * along / long, h.axis.y * along / long, h.axis.z * along / long, twist.w / long); else twist.identity();
      swing.multiply(q.copy(twist).invert());
      q.identity().slerp(swing, h.swing).premultiply(h.from.now);
      q.multiply(swing.identity().slerp(twist, h.roll));
      const { bone } = h, above = bone.parent;
      if (h.aside) {
        p.copy(h.aside).applyQuaternion(q);
        if (h.out) {
          // Where the surfaces of the two limbs would meet, though not all the way.
          const outer = side.copy(h.before).applyQuaternion(h.from.now).sub(out.copy(h.axis).applyQuaternion(h.to.now));
          const wide = outer.length();
          if (wide > 1e-3) {
            const far = out.copy(h.out).applyQuaternion(q).dot(outer.divideScalar(wide));
            p.addScaledVector(outer, Math.max(far, 0) * Math.min(1 / Math.sqrt(Math.max(1 - wide * wide / 4, 0.01)) - 1, h.kind.tip));
          }
        }
        bone.position.copy(above.worldToLocal(p.multiplyScalar(scale).add(h.to.at)));
      }
      bone.quaternion.copy(above.getWorldQuaternion(twist).invert().multiply(q).multiply(h.turned));
      bone.updateMatrix();
      bone.matrixWorld.multiplyMatrices(above.matrixWorld, bone.matrix);
    }
  }
  #own = { swing: new Quaternion(), twist: new Quaternion(), q: new Quaternion(), p: new Vector3(), side: new Vector3(), out: new Vector3() };
}
