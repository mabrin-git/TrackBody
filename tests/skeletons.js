// Synthetic characters for testing: one body, many ways of naming and orienting
// its bones. Metres, y up, facing +z, the character's left side at +x.
import { Bone, BufferGeometry, Float32BufferAttribute, Group, Matrix4, MeshBasicMaterial, Quaternion, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three';

const SIDES = { left: 1, right: -1 };
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'little'];

// role -> [parent role, position]; `side.` roles are mirrored.
function body({ arms = 0 } = {}) {
  const out = {
    hips: [null, [0, 0.95, 0]], spine0: ['hips', [0, 1.05, -0.01]], spine1: ['spine0', [0, 1.18, -0.02]], spine2: ['spine1', [0, 1.3, -0.02]],
    neck: ['spine2', [0, 1.46, -0.02]], head: ['neck', [0, 1.55, 0]], headEnd: ['head', [0, 1.75, 0]], jaw: ['head', [0, 1.58, 0.03]],
  };
  for (const [side, m] of Object.entries(SIDES)) {
    const shoulder = new Vector3(0.17, 1.42, -0.02);
    // `arms`: how far the arms hang down from the T-pose, radians
    const place = (x, y, z) => {
      const p = new Vector3(x, y, z).sub(shoulder).applyAxisAngle(new Vector3(0, 0, 1), -arms).add(shoulder);
      return [p.x * m, p.y, p.z];
    };
    const p = (x, y, z) => [x * m, y, z];
    Object.assign(out, {
      [`${side}.eye`]: ['head', p(0.032, 1.63, 0.08)],
      [`${side}.clavicle`]: ['spine2', p(0.03, 1.41, 0)],
      [`${side}.upperArm`]: [`${side}.clavicle`, place(0.17, 1.42, -0.02)],
      [`${side}.lowerArm`]: [`${side}.upperArm`, place(0.44, 1.42, -0.03)],
      [`${side}.hand`]: [`${side}.lowerArm`, place(0.69, 1.42, -0.02)],
      [`${side}.upperLeg`]: ['hips', p(0.09, 0.91, 0)],
      [`${side}.lowerLeg`]: [`${side}.upperLeg`, p(0.1, 0.5, 0.01)],
      [`${side}.foot`]: [`${side}.lowerLeg`, p(0.1, 0.09, -0.02)],
      [`${side}.toes`]: [`${side}.foot`, p(0.105, 0.02, 0.1)],
      [`${side}.toesEnd`]: [`${side}.toes`, p(0.105, 0.02, 0.17)],
    });
    const z = { index: 0.03, middle: 0.008, ring: -0.014, little: -0.034 };
    for (const f of FINGERS) {
      for (let i = 0; i < 4; i++) {
        const at = f === 'thumb'
          ? place(0.71 + i * 0.026, 1.41 - i * 0.004, 0.01 + i * 0.024)
          : place(0.78 + i * (i ? 0.03 : 0) - (f === 'little' ? 0.008 : 0), 1.42, z[f] - 0.02);
        out[`${side}.${f}${i}`] = [i ? `${side}.${f}${i - 1}` : `${side}.hand`, at];
      }
    }
  }
  return out;
}

const two = (l, r) => ({ left: l, right: r });
const finger = (make) => (f, i, side) => make(f, i, side);
const Cap = (s) => s[0].toUpperCase() + s.slice(1);

// Every scheme: names for the roles of the body, `parents` that differ from the
// default, and `extra` bones: [name, parent role, position, more?].
export const SCHEMES = {
  mixamo: {
    names: { hips: 'mixamorig:Hips', spine0: 'mixamorig:Spine', spine1: 'mixamorig:Spine1', spine2: 'mixamorig:Spine2', neck: 'mixamorig:Neck', head: 'mixamorig:Head', headEnd: 'mixamorig:HeadTop_End' },
    side: (s) => { const S = `mixamorig:${Cap(s)}`; return { eye: S + 'Eye', clavicle: S + 'Shoulder', upperArm: S + 'Arm', lowerArm: S + 'ForeArm', hand: S + 'Hand', upperLeg: S + 'UpLeg', lowerLeg: S + 'Leg', foot: S + 'Foot', toes: S + 'ToeBase', toesEnd: S + 'Toe_End' }; },
    finger: finger((f, i, s) => `mixamorig:${Cap(s)}Hand${f === 'little' ? 'Pinky' : Cap(f)}${i + 1}`),
  },
  biped: {
    names: { hips: 'Bip001 Pelvis', spine0: 'Bip001 Spine', spine1: 'Bip001 Spine1', spine2: 'Bip001 Spine2', neck: 'Bip001 Neck', head: 'Bip001 Head', headEnd: 'Bip001 HeadNub' },
    side: (s) => { const S = `Bip001 ${s === 'left' ? 'L' : 'R'} `; return { eye: `Bone_Eye_${S[7]}`, clavicle: S + 'Clavicle', upperArm: S + 'UpperArm', lowerArm: S + 'Forearm', hand: S + 'Hand', upperLeg: S + 'Thigh', lowerLeg: S + 'Calf', foot: S + 'Foot', toes: S + 'Toe0', toesEnd: S + 'Toe0Nub' }; },
    finger: finger((f, i, s) => `Bip001 ${s === 'left' ? 'L' : 'R'} Finger${FINGERS.indexOf(f)}${i === 3 ? 'Nub' : i || ''}`),
    parents: { 'left.clavicle': 'neck', 'right.clavicle': 'neck', spine0: 'hips' },
    extra: [['Bip001 L UpArmTwist', 'left.upperArm', [0.25, 1.42, -0.02]], ['Bip001 L ForeTwist', 'left.lowerArm', [0.5, 1.42, -0.02]], ['Bip001 R ForeTwist', 'right.lowerArm', [-0.5, 1.42, -0.02]],
      ['Bone_Skirt_F_01', 'hips', [0, 0.9, 0.1], [0, 0.7, 0.14], [0, 0.5, 0.16]], ['Bone_Hair_B_01', 'head', [0, 1.65, -0.08], [0, 1.5, -0.14], [0, 1.3, -0.16], [0, 1.1, -0.16]],
      ['Bone_Hand_Bag_L', 'left.hand', [0.8, 1.3, 0]], ['Bone_Coat_L_01', 'spine2', [0.12, 1.4, -0.1], [0.14, 1.1, -0.15], [0.15, 0.8, -0.16]]],
  },
  bipedOld: {
    names: { hips: 'Bip01 Pelvis', spine0: 'Bip01 Spine', spine1: 'Bip01 Spine1', spine2: 'Bip01 Spine2', neck: 'Bip01 Neck', head: 'Bip01 Head', headEnd: null },
    side: (s) => { const S = `Bip01 ${s === 'left' ? 'L' : 'R'} `; return { eye: null, clavicle: S + 'Clavicle', upperArm: S + 'UpperArm', lowerArm: S + 'Forearm', hand: S + 'Hand', upperLeg: S + 'Thigh', lowerLeg: S + 'Calf', foot: S + 'Foot', toes: S + 'Toe0', toesEnd: null }; },
    finger: finger((f, i, s) => (i === 3 ? null : `Bip01 ${s === 'left' ? 'L' : 'R'} Finger${FINGERS.indexOf(f)}${i || ''}`)),
    parents: { 'left.clavicle': 'neck', 'right.clavicle': 'neck', 'left.upperLeg': 'spine0', 'right.upperLeg': 'spine0' },
  },
  unreal: {
    names: { hips: 'pelvis', spine0: 'spine_01', spine1: 'spine_02', spine2: 'spine_03', neck: 'neck_01', head: 'head', headEnd: null },
    side: (s) => { const S = s[0]; return { eye: null, clavicle: `clavicle_${S}`, upperArm: `upperarm_${S}`, lowerArm: `lowerarm_${S}`, hand: `hand_${S}`, upperLeg: `thigh_${S}`, lowerLeg: `calf_${S}`, foot: `foot_${S}`, toes: `ball_${S}`, toesEnd: null }; },
    finger: finger((f, i, s) => (i === 3 ? null : `${f === 'little' ? 'pinky' : f}_0${i + 1}_${s[0]}`)),
    extra: [['ik_foot_root', null, [0, 0, 0]], ['ik_foot_l', null, [0.1, 0.09, -0.02]], ['ik_foot_r', null, [-0.1, 0.09, -0.02]], ['ik_hand_root', null, [0, 0, 0]], ['ik_hand_gun', null, [-0.69, 1.42, 0]], ['ik_hand_l', null, [0.69, 1.42, 0]], ['ik_hand_r', null, [-0.69, 1.42, 0]],
      ['upperarm_twist_01_l', 'left.upperArm', [0.3, 1.42, -0.02]], ['lowerarm_twist_01_l', 'left.lowerArm', [0.55, 1.42, -0.02]], ['calf_twist_01_l', 'left.lowerLeg', [0.1, 0.3, 0]]],
  },
  vroid: {
    names: { hips: 'J_Bip_C_Hips', spine0: 'J_Bip_C_Spine', spine1: 'J_Bip_C_Chest', spine2: 'J_Bip_C_UpperChest', neck: 'J_Bip_C_Neck', head: 'J_Bip_C_Head', headEnd: null },
    side: (s) => { const S = `J_Bip_${Cap(s)[0]}_`; return { eye: `J_Adj_${Cap(s)[0]}_FaceEye`, clavicle: S + 'Shoulder', upperArm: S + 'UpperArm', lowerArm: S + 'LowerArm', hand: S + 'Hand', upperLeg: S + 'UpperLeg', lowerLeg: S + 'LowerLeg', foot: S + 'Foot', toes: S + 'ToeBase', toesEnd: S + 'ToeBase_end' }; },
    finger: finger((f, i, s) => `J_Bip_${Cap(s)[0]}_${Cap(f)}${i < 3 ? i + 1 : '3_end'}`),
    extra: [['J_Sec_Hair1_01', 'head', [0, 1.7, 0.08], [0, 1.6, 0.12]], ['J_Sec_L_Bust1', 'spine2', [0.08, 1.3, 0.1], [0.08, 1.3, 0.14]], ['J_Sec_L_CoatSkirtBack', 'hips', [0.1, 0.8, -0.1], [0.1, 0.6, -0.1]]],
  },
  rigify: {
    names: { hips: 'DEF-spine', spine0: 'DEF-spine.001', spine1: 'DEF-spine.002', spine2: 'DEF-spine.003', neck: 'DEF-spine.004', head: 'DEF-spine.006', headEnd: null },
    side: (s) => { const S = `.${Cap(s)[0]}`; return { eye: `DEF-eye_master${S}`, clavicle: 'DEF-shoulder' + S, upperArm: 'DEF-upper_arm' + S, lowerArm: 'DEF-forearm' + S, hand: 'DEF-hand' + S, upperLeg: 'DEF-thigh' + S, lowerLeg: 'DEF-shin' + S, foot: 'DEF-foot' + S, toes: 'DEF-toe' + S, toesEnd: null }; },
    finger: finger((f, i, s) => (i === 3 ? null : `DEF-${f === 'thumb' ? 'thumb' : `f_${f === 'little' ? 'pinky' : f}`}.0${i + 1}.${Cap(s)[0]}`)),
    split: { 'left.upperArm': 'DEF-upper_arm.L.001', 'left.lowerArm': 'DEF-forearm.L.001', 'left.upperLeg': 'DEF-thigh.L.001', 'left.lowerLeg': 'DEF-shin.L.001', 'right.upperArm': 'DEF-upper_arm.R.001', 'right.lowerArm': 'DEF-forearm.R.001', 'right.upperLeg': 'DEF-thigh.R.001', 'right.lowerLeg': 'DEF-shin.R.001' },
  },
  maya: {
    names: { hips: 'Root_M', spine0: 'Spine1_M', spine1: 'Spine2_M', spine2: 'Chest_M', neck: 'Neck_M', head: 'Head_M', headEnd: 'HeadEnd_M', jaw: 'Jaw_M' },
    side: (s) => { const S = `_${Cap(s)[0]}`; return { eye: 'Eye' + S, clavicle: 'Scapula' + S, upperArm: 'Shoulder' + S, lowerArm: 'Elbow' + S, hand: 'Wrist' + S, upperLeg: 'Hip' + S, lowerLeg: 'Knee' + S, foot: 'Ankle' + S, toes: 'Toes' + S, toesEnd: 'ToesEnd' + S }; },
    finger: finger((f, i, s) => `${f === 'little' ? 'Pinky' : Cap(f)}Finger${i + 1}_${Cap(s)[0]}`),
  },
  daz: {
    names: { hips: 'hip', spine0: 'abdomenLower', spine1: 'abdomenUpper', spine2: 'chestLower', neck: 'neckLower', head: 'head', headEnd: null, jaw: 'lowerJaw' },
    side: (s) => { const S = s[0]; return { eye: S + 'Eye', clavicle: S + 'Collar', upperArm: S + 'ShldrBend', lowerArm: S + 'ForearmBend', hand: S + 'Hand', upperLeg: S + 'ThighBend', lowerLeg: S + 'Shin', foot: S + 'Foot', toes: S + 'Toe', toesEnd: null }; },
    finger: finger((f, i, s) => (i === 3 ? null : `${s[0]}${{ thumb: 'Thumb', index: 'Index', middle: 'Mid', ring: 'Ring', little: 'Pinky' }[f]}${i + 1}`)),
    split: { 'left.upperArm': 'lShldrTwist', 'right.upperArm': 'rShldrTwist', 'left.lowerArm': 'lForearmTwist', 'right.lowerArm': 'rForearmTwist', 'left.upperLeg': 'lThighTwist', 'right.upperLeg': 'rThighTwist' },
  },
  characterCreator: {
    names: { hips: 'CC_Base_Pelvis', spine0: 'CC_Base_Waist', spine1: 'CC_Base_Spine01', spine2: 'CC_Base_Spine02', neck: 'CC_Base_NeckTwist01', head: 'CC_Base_Head', headEnd: null, jaw: 'CC_Base_JawRoot' },
    side: (s) => { const S = `CC_Base_${Cap(s)[0]}_`; return { eye: S + 'Eye', clavicle: S + 'Clavicle', upperArm: S + 'Upperarm', lowerArm: S + 'Forearm', hand: S + 'Hand', upperLeg: S + 'Thigh', lowerLeg: S + 'Calf', foot: S + 'Foot', toes: S + 'ToeBase', toesEnd: null }; },
    finger: finger((f, i, s) => (i === 3 ? null : `CC_Base_${Cap(s)[0]}_${{ thumb: 'Thumb', index: 'Index', middle: 'Mid', ring: 'Ring', little: 'Pinky' }[f]}${i + 1}`)),
    extra: [['CC_Base_L_UpperarmTwist01', 'left.upperArm', [0.2, 1.42, -0.02]], ['CC_Base_L_ForearmTwist01', 'left.lowerArm', [0.5, 1.42, -0.02]], ['CC_Base_L_ThighTwist01', 'left.upperLeg', [0.09, 0.8, 0]], ['CC_Base_L_BigToe1', 'left.toes', [0.1, 0.02, 0.12]], ['CC_Base_L_Breast', 'spine2', [0.08, 1.3, 0.08]]],
  },
  mmd: {
    names: { hips: '下半身', spine0: '上半身', spine1: null, spine2: '上半身2', neck: '首', head: '頭', headEnd: null },
    side: (s) => { const S = s === 'left' ? '左' : '右'; return { eye: S + '目', clavicle: S + '肩', upperArm: S + '腕', lowerArm: S + 'ひじ', hand: S + '手首', upperLeg: S + '足', lowerLeg: S + 'ひざ', foot: S + '足首', toes: S + 'つま先', toesEnd: null }; },
    finger: finger((f, i, s) => (i === 3 ? null : `${s === 'left' ? '左' : '右'}${{ thumb: '親指', index: '人指', middle: '中指', ring: '薬指', little: '小指' }[f]}${'０１２３'[f === 'thumb' ? i : i + 1]}`)),
    parents: { spine0: 'center' }, center: ['センター', [0, 0.95, 0]], split: { 'left.upperArm': '左腕捩', 'right.upperArm': '右腕捩', 'left.lowerArm': '左手捩', 'right.lowerArm': '右手捩' },
    extra: [['左足ＩＫ', null, [0.1, 0.09, -0.02]], ['右足ＩＫ', null, [-0.1, 0.09, -0.02]], ['両目', 'head', [0, 1.7, 0]], ['左スカート前', 'hips', [0.05, 0.85, 0.1], [0.05, 0.6, 0.12]]],
  },
  plain: {
    names: { hips: 'Hips', spine0: 'Spine', spine1: null, spine2: 'Chest', neck: 'Neck', head: 'Head', headEnd: null },
    side: (s) => { const S = `.${Cap(s)[0]}`; return { eye: 'Eye' + S, clavicle: 'Shoulder' + S, upperArm: 'Upper Arm' + S, lowerArm: 'Lower Arm' + S, hand: 'Hand' + S, upperLeg: 'Upper Leg' + S, lowerLeg: 'Lower Leg' + S, foot: 'Foot' + S, toes: 'Toe' + S, toesEnd: null }; },
    finger: finger((f, i, s) => (i === 3 ? null : `${{ thumb: 'Thumb', index: 'Index', middle: 'Middle', ring: 'Ring', little: 'Little' }[f]} ${['Proximal', 'Intermediate', 'Distal'][i]}.${Cap(s)[0]}`)),
  },
  unnamed: {
    names: { hips: 'a', spine0: 'a', spine1: 'a', spine2: 'a', neck: 'a', head: 'a', headEnd: null },
    side: () => ({ eye: 'a', clavicle: 'a', upperArm: 'a', lowerArm: 'a', hand: 'a', upperLeg: 'a', lowerLeg: 'a', foot: 'a', toes: 'a', toesEnd: null }),
    finger: () => 'a', number: (i) => `Bone.${String(i).padStart(3, '0')}`,
    extra: [['a', 'head', [0, 1.7, -0.1], [0, 1.5, -0.14], [0, 1.3, -0.15]], ['a', 'hips', [0.12, 0.85, 0.05], [0.14, 0.6, 0.06], [0.15, 0.4, 0.06]], ['a', 'hips', [-0.12, 0.85, 0.05], [-0.14, 0.6, 0.06], [-0.15, 0.4, 0.06]]],
  },
};

function random(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
}

// Builds a skinned model. Returns { model, roles: Map role -> bone }.
export function build(scheme, { arms = 0, seed = 1, scale = 1, zUp = false, suffix = false, swapped = false, posed = false, mirrored = false, sanitise = false, narrow = 0 } = {}) {
  const def = SCHEMES[scheme];
  const rnd = random(seed * 7919 + 13);
  const plan = body({ arms });
  for (const role of Object.keys(plan)) { // slim shoulders
    if (/\.(upperArm|lowerArm|hand|thumb|index|middle|ring|little)/.test(role)) plan[role][1] = plan[role][1].map((v, i) => (i ? v : v - Math.sign(v) * narrow));
  }
  const nameOf = (role) => {
    if (role in def.names) return def.names[role];
    if (role === 'jaw') return null;
    const [side, part] = role.split('.');
    if (!part) return null;
    const called = swapped ? (side === 'left' ? 'right' : 'left') : side;
    const digit = /^(thumb|index|middle|ring|little)(\d)$/.exec(part);
    return digit ? def.finger(digit[1], +digit[2], called) : def.side(called)[part];
  };
  const list = []; // { role, name, parent (index or -1), at }
  const indexOf = new Map();
  const push = (role, name, parent, at) => { indexOf.set(role, list.length); list.push({ role, name, parent, at: new Vector3(...at) }); };
  if (def.center) push('center', def.center[0], -1, def.center[1]);
  const roles = Object.keys(plan);
  let pending = roles.filter((r) => nameOf(r));
  const parentRole = (role) => {
    let p = def.parents?.[role] ?? plan[role][0];
    while (p && p !== 'center' && !nameOf(p)) p = def.parents?.[p] ?? plan[p][0];
    if (role === 'hips' && def.center) p = 'center';
    return p;
  };
  while (pending.length) {
    const ready = pending.filter((r) => { const p = parentRole(r); return !p || indexOf.has(p); });
    if (!ready.length) throw new Error('cycle: ' + pending);
    for (const role of ready) {
      const p = parentRole(role);
      const middle = p && def.split?.[p] && ['lowerArm', 'hand', 'lowerLeg', 'foot'].includes(role.split('.')[1]);
      let parent = p ? indexOf.get(p) : -1;
      if (middle) {
        const half = plan[p][1].map((v, i) => (v + plan[role][1][i]) / 2);
        push(`split ${p}`, def.split[p], parent, half);
        parent = indexOf.get(`split ${p}`);
      }
      push(role, nameOf(role), parent, plan[role][1]);
    }
    pending = pending.filter((r) => !ready.includes(r));
  }
  (def.extra ?? []).forEach(([name, parent, ...points], k) => points.forEach((at, i) => {
    push(`extra ${k} ${i}`, name.replace(/01$/, `0${i + 1}`), i ? indexOf.get(`extra ${k} ${i - 1}`) : parent ? indexOf.get(parent) : -1, at);
  }));

  const model = new Group();
  const holder = new Group();
  model.add(holder);
  holder.scale.setScalar(scale);
  if (zUp) holder.rotation.x = -Math.PI / 2;
  const tilt = zUp ? new Matrix4().makeRotationX(Math.PI / 2) : new Matrix4();
  const bones = [];
  const world = [];
  list.forEach((item, i) => {
    const bone = new Bone();
    let name = def.number ? def.number(i) : item.name;
    if (suffix) name += `_${String(i).padStart(2, '0')}`;
    bone.name = sanitise ? name.replace(/\s/g, '_').replace(/[\[\].:/]/g, '') : name;
    if (bone.name !== name) bone.userData.name = name;
    const q = new Quaternion(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    const m = new Matrix4().compose(item.at.clone().applyMatrix4(tilt).divideScalar(scale), q, new Vector3(1, 1, mirrored && /^right/.test(item.role) ? -1 : 1));
    world.push(m);
    const local = item.parent < 0 ? m.clone() : world[item.parent].clone().invert().multiply(m);
    local.decompose(bone.position, bone.quaternion, bone.scale);
    (item.parent < 0 ? holder : bones[item.parent]).add(bone);
    bones.push(bone);
  });
  model.updateMatrixWorld(true);

  // One small tetrahedron around every joint, enough for bounding boxes.
  const positions = [], indices = [], weights = [], faces = [];
  list.forEach((item, i) => {
    const size = item.role === 'head' ? 0.12 : 0.03;
    for (const d of [[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]]) {
      const p = item.at.clone().add(new Vector3(...d).multiplyScalar(size)).applyMatrix4(tilt).divideScalar(scale);
      positions.push(p.x, p.y, p.z); indices.push(i, 0, 0, 0); weights.push(1, 0, 0, 0);
    }
    const b = i * 4;
    faces.push(b, b + 1, b + 2, b, b + 2, b + 3, b, b + 3, b + 1, b + 1, b + 3, b + 2);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  geometry.setIndex(faces);
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
  holder.add(mesh);
  model.updateMatrixWorld(true);
  mesh.bind(new Skeleton(bones, world.map((m) => m.clone().invert())), new Matrix4());

  if (posed) {
    const bend = (role, axis, angle) => {
      const bone = bones[indexOf.get(role)];
      const w = bone.getWorldQuaternion(new Quaternion());
      const parent = bone.parent.getWorldQuaternion(new Quaternion());
      bone.quaternion.copy(parent.invert().multiply(new Quaternion().setFromAxisAngle(new Vector3(...axis).normalize(), angle)).multiply(w));
      model.updateMatrixWorld(true);
    };
    bend('left.upperArm', [0, 0, 1], -1.2); bend('left.lowerArm', [0, 1, 0.3], -1.4);
    bend('right.upperArm', [0, 0, 1], 0.9); bend('right.upperLeg', [1, 0, 0], -0.5); bend('right.lowerLeg', [1, 0, 0], 0.8); bend('head', [0, 1, 0], 0.5);
  }
  const map = new Map(list.map((item, i) => [item.role, bones[i]]));
  return { model, roles: map, bones, mesh };
}
