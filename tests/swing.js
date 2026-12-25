// Hair and clothes: do they hang still, trail behind a movement and come to rest?
import { Vector3 } from 'three';
import { Avatar } from '/app/src/avatar/avatar.js';
import { idlePose, fromYawPitchRoll } from '/app/src/avatar/solver.js';
import { build } from './skeletons.js';

export function swing(scheme = 'biped') {
  const { model, roles } = build(scheme, { arms: 0.6 });
  const avatar = new Avatar({ model, name: scheme, type: 'glb' });
  const names = avatar.springs.joints.map((j) => j.bone.userData.name ?? j.bone.name);
  const onHead = (b) => { for (let p = b.parent; p; p = p.parent) if (p === avatar.rig.map.head) return true; return false; };
  const tip = avatar.springs.joints.filter((j) => onHead(j.bone)).at(-1);
  if (!tip) return { joints: avatar.springs.count, names: names.join(', '), note: 'nothing loose on the head' };
  const where = () => tip.bone.getWorldPosition(new Vector3());
  const run = (pose, seconds) => {
    const path = [];
    for (let i = 0; i < seconds * 60; i++) { avatar.aim(pose); avatar.rig.move(1); avatar.placeOnStage(pose, 1 / 60); avatar.swing(1 / 60); path.push(where()); }
    return path;
  };
  const still = idlePose(0);
  const calm = run(still, 2);
  const drift = calm.at(-1).distanceTo(calm.at(-30));
  const bow = { ...still, head: fromYawPitchRoll(0, 0.9, 0), chest: fromYawPitchRoll(0, 0.9, 0) };
  const bowed = run(bow, 0.05).at(-1), settled = run(bow, 3).at(-1);
  const stiff = new Vector3();
  avatar.springs.reset(); stiff.copy(where());
  const back = run(still, 3).at(-1);
  return {
    joints: avatar.springs.count, names: names.join(', '), drift, lag: bowed.distanceTo(settled), hangsLower: stiff.y - settled.y, returns: back.distanceTo(calm.at(-1)),
    finite: [settled, back].every((p) => Number.isFinite(p.x + p.y + p.z)),
    roles: roles.size,
  };
}
