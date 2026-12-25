// A character ready to be moved: the model, its rig, its face, its hair and
// clothes, and how it is laid over the person or stood on the stage.
import { Quaternion, Vector3 } from 'three';
import { Rig } from './rig.js';
import { FINGERS } from './humanoid.js';
import { Springs } from './springs.js';
import { Body } from './body.js';
import { Touch } from './touch.js';
import { Stance } from './stance.js';
import { Life } from './life.js';
import { Idle } from './idle.js';
import { Helpers } from './helpers.js';
import { Face } from './face.js';
import { createExpressions } from './expressions.js';
import { prepareMaterials } from '../load/materials.js';

const X = new Vector3(1, 0, 0);

export class Avatar {
  // `source`: { model, name, type, vrm?, face?, missing?, dispose? }
  // `soft`: names of bones that carry something soft.
  constructor(source, { fixed, soft } = {}) {
    this.source = source;
    this.name = source.name;
    this.rig = new Rig(source.model, { fixed, helper: source.vrm ? vrmBones(source.vrm) : null });
    this.root = this.rig.root;
    this.root.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.castShadow = true; } });
    this.looks = source.type === 'double' ? null : prepareMaterials(source.model, source.type);
    this.face = new Face(this.rig, createExpressions(source), source.face);
    // VRM files bring settings of their own for hair and clothes.
    this.ownSprings = (source.vrm?.springBoneManager?.joints.size ?? 0) > 0;
    this.springs = this.ownSprings || source.type === 'double' ? null : new Springs(this.rig);
    this.swinging = true;
    this.stance = new Stance(this.rig);
    this.life = new Life(this.rig, soft);
    this.idle = new Idle(this.rig);
    // What can be touched is what does not swing.
    const loose = new Set((this.springs?.joints ?? [...source.vrm?.springBoneManager?.joints ?? []]).map((j) => j.bone));
    this.body = source.type === 'double' ? null : new Body(this.rig, loose);
    // VRM files turn such bones themselves.
    this.helpers = source.vrm || source.type === 'double' ? null : new Helpers(this.rig, loose);
    this.stance.body = this.body;
    this.touch = this.body && new Touch(this.rig, this.body);
    this.touching = true;
    if (this.touch) {
      // Standing at ease is not quite standing still.
      for (const pose of this.idle.stances()) {
        for (let i = 0; i < 5; i++) { this.rig.aim(this.rig.solve(pose)); this.rig.move(1); this.stance.stand(pose, 0.25); }
        this.touch.allow();
        this.springs?.allow(this.body);
      }
      this.stance.reset();
      this.rig.relax();
      this.root.position.set(0, 0, 0);
      this.root.updateMatrixWorld(true);
    }
  }

  get canSwing() { return this.ownSprings || (this.springs?.count ?? 0) > 0; }

  setSwinging(on) {
    this.swinging = on;
    this.settle();
  }

  // Whether the body is solid for the hands, which then touch what the person touches.
  setTouching(on) {
    this.touching = on;
    this.touch?.reset();
  }

  // Lets hair and clothes hang as they do at rest.
  settle() {
    this.touch?.reset();
    this.life.reset();
    this.face.reset();
    this.springs?.reset();
    this.source.vrm?.springBoneManager?.reset();
  }

  // What it does a moment later while there is nobody to copy.
  idles(dt) {
    const pose = this.idle.next(dt);
    if (this.idle.blinks()) this.face.blink();
    return pose;
  }

  // Sets the pose the body moves towards, or one that lies by a `share` on the way back
  // to another. `alone`: the character stands by itself and is not laid over the person.
  aim(pose, { alone = false, other = null, share = 0 } = {}) {
    this.pose = pose;
    const solve = (p) => this.rig.solve(this.life.liven(alone ? this.stance.lay(p.nod ? { ...p, head: p.head.clone().premultiply(new Quaternion().setFromAxisAngle(X, p.nod)) } : p) : p));
    if (other) this.rig.aimBetween(solve(pose), solve(other), share); else this.rig.aim(solve(pose));
  }

  // Lays the character over the person, in camera space.
  placeOver(pose, size = 1, dt = 1 / 30) {
    if (!pose.shoulders) return false;
    const { root, rig } = this;
    this.floor = -Infinity;
    root.quaternion.copy(pose.level);
    root.scale.setScalar(rig.scaleFor(pose.sizes) * size);
    root.updateMatrixWorld(true);
    const off = pose.shoulders.clone().sub(rig.shoulders());
    if (pose.hipsSeen > 0) off.lerp(pose.pelvis.clone().sub(rig.pelvis()), 0.35 * pose.hipsSeen);
    root.position.add(off);
    root.updateMatrixWorld(true);
    // Someone seen from head to foot stands where their feet are.
    if (pose.sizes.legWeight > 0) { root.position.y += this.stance.apart(pose) * 0.85 * pose.sizes.legWeight; root.updateMatrixWorld(true); }
    if (size === 1) this.stance.follow(pose);
    if (this.touching) this.touch?.update(pose, dt);
    return true;
  }

  // Stands the character on the floor of the stage, stepping aside with the person.
  placeOnStage(pose, dt, size = 1) {
    this.stance.stand(pose, dt, size);
    this.floor = 0;
    if (this.touching) this.touch?.update(pose, dt, this.floor);
  }

  // Face, hair and clothes, once the body is in place.
  swing(dt) {
    // After a leap to another place they must not fly after the body.
    const { position, scale } = this.root;
    if (this.lastPlace && position.distanceTo(this.lastPlace) > 0.4 * scale.y) this.settle();
    (this.lastPlace ??= new Vector3()).copy(position);
    this.helpers?.update();
    this.life.update(dt, this.swinging);
    this.face.update(this.pose, dt);
    const { vrm } = this.source;
    if (vrm) {
      vrm.expressionManager?.update();
      vrm.nodeConstraintManager?.update();
      if (this.swinging) vrm.springBoneManager?.update(Math.min(dt, 0.05));
      vrm.materials?.forEach((m) => m.update?.(dt));
    }
    if (!this.swinging || !this.springs) return;
    if (this.body && !this.touching) this.body.update();
    this.springs.update(dt, this.floor);
  }

  dispose() {
    this.root.removeFromParent();
    this.looks?.dispose();
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.dispose();
      o.skeleton?.dispose();
      for (const m of [o.material].flat()) {
        for (const v of Object.values(m)) if (v?.isTexture) { v.source.data?.close?.(); v.dispose(); }
        m.dispose();
      }
    });
    this.source.dispose?.();
  }
}

// VRM files say themselves which bone is which.
function vrmBones({ humanoid }) {
  const bone = (name) => humanoid.getRawBoneNode(name) ?? null;
  const list = (...names) => names.map(bone).filter(Boolean);
  const map = { base: [], hips: bone('hips'), head: bone('head'), spine: list('spine', 'chest', 'upperChest'), neck: list('neck'), jaw: bone('jaw') };
  for (const side of ['left', 'right']) {
    const fingers = {};
    for (const finger of FINGERS) {
      const F = side + finger[0].toUpperCase() + finger.slice(1);
      const chain = list(...(finger === 'thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal']).map((p) => F + p));
      if (chain.length) fingers[finger] = chain;
    }
    const part = map[side] = { fingers, clavicle: bone(`${side}Shoulder`), toes: bone(`${side}Toes`) };
    for (const role of ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot', 'Eye']) part[role[0].toLowerCase() + role.slice(1)] = bone(side + role);
  }
  return { map, source: 'vrm' };
}
