// Checks that a rig of any make takes up a pose given in human terms.
import { Quaternion, Vector3, Euler } from 'three';
import { Rig, frame, handFrame } from '/app/src/avatar/rig.js';
import { SCHEMES, build } from './skeletons.js';

const v = (x, y, z) => new Vector3(x, y, z).normalize();
const euler = (x, y, z) => new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ'));
const deg = (r) => r * 180 / Math.PI;

const curled = (b, spread = 0) => ({ bends: [b, b * 1.1, b * 0.7], spread });
const fingers = (b) => ({ index: curled(b, 0.1), middle: curled(b, 0), ring: curled(b, -0.05), little: curled(b, -0.12) });

export const POSES = {
  idle: {
    hips: euler(0, 0, 0), chest: euler(0, 0, 0), head: euler(0, 0, 0),
    left: { upperArm: v(0.15, -1, 0), lowerArm: v(0.05, -1, 0.15), hand: null, fingers: null, upperLeg: v(0, -1, 0), lowerLeg: v(0, -1, 0), foot: null },
    right: { upperArm: v(-0.15, -1, 0), lowerArm: v(-0.05, -1, 0.15), hand: null, fingers: null, upperLeg: v(0, -1, 0), lowerLeg: v(0, -1, 0), foot: null },
  },
  // right hand waving, left hand in front of the chest, head turned
  wave: {
    hips: euler(0.05, 0.1, 0), chest: euler(0.1, 0.35, -0.08), head: euler(-0.2, -0.5, 0.15),
    left: { upperArm: v(0.35, -0.9, 0.25), lowerArm: v(-0.55, 0.3, 0.75), hand: frame(v(-0.8, 0.4, 0.4), v(0.35, 0.92, -0.2).addScaledVector(v(-0.8, 0.4, 0.4), -v(0.35, 0.92, -0.2).dot(v(-0.8, 0.4, 0.4))).normalize()), fingers: fingers(1.1), upperLeg: v(0.1, -1, 0.1), lowerLeg: v(0.05, -1, -0.1), foot: v(0.3, -0.5, 0.8) },
    // fingers up, palm to the viewer: for the right hand index points to +x
    right: { upperArm: v(-0.8, 0.1, 0.3), lowerArm: v(-0.2, 0.95, 0.2), hand: handFrame(v(-0.05, 1, 0), v(1, 0.05, 0)), fingers: fingers(0.05), upperLeg: v(-0.1, -1, 0), lowerLeg: v(-0.1, -1, 0), foot: v(-0.2, -0.55, 0.8) },
  },
  sit: {
    hips: euler(-0.1, -0.3, 0), chest: euler(0.15, -0.2, 0.1), head: euler(0.3, 0.2, 0),
    left: { upperArm: v(0.2, -0.9, 0.4), lowerArm: v(-0.1, -0.2, 1), hand: handFrame(v(0, -0.1, 1), v(-0.2, 1, 0.1)), fingers: fingers(0.5), upperLeg: v(0.2, -0.2, 1), lowerLeg: v(0, -1, 0.1), foot: v(0.1, -0.2, 1) },
    right: { upperArm: v(-0.2, -0.9, 0.4), lowerArm: v(0.1, -0.2, 1), hand: handFrame(v(0, -0.1, 1), v(0.2, 1, 0.1)), fingers: fingers(0.5), upperLeg: v(-0.2, -0.2, 1), lowerLeg: v(0, -1, 0.1), foot: v(-0.1, -0.2, 1) },
  },
};

const at = (b) => b.getWorldPosition(new Vector3());
const dir = (a, b) => at(b).sub(at(a)).normalize();

// Largest differences, in degrees, between the pose asked for and the pose taken.
export function measure(rig, pose) {
  rig.aim(rig.solve(pose));
  rig.move(1);
  rig.root.updateMatrixWorld(true);
  const off = {};
  const note = (name, angle) => { off[name] = Math.max(off[name] ?? 0, Math.abs(deg(angle))); };
  const { map } = rig;
  for (const side of ['left', 'right']) {
    const want = pose[side], part = map[side], rest = rig.rest[side];
    note('upperArm', dir(part.upperArm, part.lowerArm).angleTo(want.upperArm));
    note('lowerArm', dir(part.lowerArm, part.hand).angleTo(want.lowerArm));
    if (part.upperLeg) {
      note('upperLeg', dir(part.upperLeg, part.lowerLeg).angleTo(want.upperLeg));
      note('lowerLeg', dir(part.lowerLeg, part.foot).angleTo(want.lowerLeg));
    }
    if (want.hand && Object.keys(part.fingers).length > 2) {
      const knuckles = ['index', 'middle', 'ring', 'little'].filter((f) => part.fingers[f]).map((f) => at(part.fingers[f][0]));
      const center = knuckles.reduce((a, b) => a.add(b), new Vector3()).divideScalar(knuckles.length);
      const first = at(part.fingers.index[0]), last = at(part.fingers.little[0]);
      note('hand', handFrame(center.sub(at(part.hand)), first.sub(last)).angleTo(want.hand));
      if (want.fingers) {
        const f = new Vector3(1, 0, 0).applyQuaternion(want.hand), n = new Vector3(0, 0, 1).applyQuaternion(want.hand);
        const palm = n.multiplyScalar(rest.sign);
        for (const finger of ['index', 'middle', 'ring', 'little']) {
          const chain = part.fingers[finger];
          const bends = want.fingers[finger].bends;
          const tip = dir(chain[1], chain[2]);
          const total = bends[0] + bends[1];
          note('finger', Math.atan2(tip.dot(palm), tip.dot(f)) - total);
        }
      }
    }
  }
  return off;
}

// A person with their hands in telling places. `reach`: from the middle of the shoulders to the wrist, metres.
const PERSON = { neck: 0.25, torso: 0.45, leg: 0.83, shoulders: 0.36, upperArm: 0.28, lowerArm: 0.25, torsoWeight: 1, legWeight: 1 };
const PLACES = {
  'hands together': [[0.04, -0.18, 0.34], [0.5, -1, -0.2]],
  'hand on cheek': [[0.09, 0.15, 0.14], [0.6, -1, 0.3]],
  'hands on hips': [[0.17, -0.42, 0.03], [1, 0, -0.6]],
  'arms crossed': [[-0.1, -0.2, 0.2], [0.8, -1, 0.1]],
  'arms out': [[0.71, 0, 0], [0, -1, 0]],
};
function arm([[x, y, z], [ex, ey, ez]], m) {
  const { upperArm: a, lowerArm: b, shoulders } = PERSON;
  const reach = new Vector3(x * m, y, z);
  const line = reach.clone().sub(new Vector3(shoulders / 2 * m, 0, 0));
  const far = Math.min(line.length(), (a + b) * 0.9999);
  line.normalize();
  const elbow = new Vector3(ex * m, ey, ez);
  elbow.addScaledVector(line, -elbow.dot(line)).normalize();
  const along = (a * a + far * far - b * b) / (2 * a * far);
  const upperArm = line.clone().multiplyScalar(along).addScaledVector(elbow, Math.sqrt(1 - along * along));
  return { upperArm, lowerArm: line.multiplyScalar(far).addScaledVector(upperArm, -a).normalize(), reach, hand: null, fingers: null, upperLeg: v(0.05 * m, -1, 0), lowerLeg: v(0, -1, 0), foot: null };
}

// How far, in centimetres of the person, the wrists are from where they belong;
// for straight arms, by how many degrees they are bent.
function reachError(rig, place) {
  const straight = place === 'arms out';
  const still = euler(0, 0, 0);
  const pose = { hips: still, chest: euler(0, 0.4, 0.1), head: still, sizes: PERSON, left: arm(PLACES[place], 1), right: arm(PLACES[place], -1) };
  for (const side of ['left', 'right']) for (const k of ['upperArm', 'lowerArm', 'reach']) pose[side][k].applyQuaternion(pose.chest);
  rig.aim(rig.solve(pose));
  rig.move(1);
  rig.root.updateMatrixWorld(true);
  const { left, right } = rig.map;
  const middle = at(left.upperArm).add(at(right.upperArm)).multiplyScalar(0.5);
  return Math.max(...[[left, pose.left], [right, pose.right]].map(([part, want]) => (straight
    ? deg(dir(part.upperArm, part.lowerArm).angleTo(dir(part.lowerArm, part.hand)))
    : at(part.hand).sub(middle).multiplyScalar(rig.scaleFor(PERSON)).distanceTo(want.reach) * 100)));
}

export function run(say) {
  const variants = { plain: {}, 'A-pose': { arms: 0.8 }, 'z up, cm': { zUp: true, scale: 0.01 }, posed: { posed: true }, mirrored: { mirrored: true }, swapped: { swapped: true }, slim: { narrow: 0.05 } };
  let bad = 0, total = 0;
  for (const scheme of Object.keys(SCHEMES)) {
    for (const [variant, options] of Object.entries(variants)) {
      total++;
      let text = '', fail = false;
      try {
        const { model, roles } = build(scheme, { ...options, seed: total });
        const rig = new Rig(model);
        const box = rig.box;
        if (Math.abs(box.max.y - box.min.y - 1.7) > 1e-3 || Math.abs(box.min.y) > 1e-3) { fail = true; text += ` box ${box.min.y.toFixed(3)}..${box.max.y.toFixed(3)}`; }
        if (rig.wasPosed !== (variant === 'posed')) { fail = true; text += ` wasPosed=${rig.wasPosed}`; }
        const before = at(rig.map.left.hand).x > 0 && dir(rig.map.left.foot, rig.map.left.toes).z > 0.5;
        if (!before) { fail = true; text += ' does not face forward'; }
        for (const [name, pose] of Object.entries(POSES)) {
          const off = measure(rig, pose);
          const worst = Object.entries(off).filter(([k, a]) => a > (k === 'finger' ? 4 : 1) || Number.isNaN(a));
          if (worst.length) { fail = true; text += `\n       ${name}: ${worst.map(([k, a]) => `${k} ${a.toFixed(1)}°`).join(', ')}`; }
        }
        for (const place of Object.keys(PLACES)) {
          const off = reachError(rig, place);
          if (!(off < (place === 'arms out' ? 3 : 1))) { fail = true; text += `\n       ${place}: ${off.toFixed(1)}`; }
        }
      } catch (e) { fail = true; text = ` ${e.message}\n${e.stack}`; }
      if (fail) bad++;
      say(`${fail ? 'FAIL' : 'ok  '} ${scheme} / ${variant}${text}`, fail);
    }
  }
  say(`${total - bad} of ${total} moved correctly`, bad > 0);
}
