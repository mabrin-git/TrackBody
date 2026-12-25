// Works out which bone of an unknown skeleton is the head, the left elbow and so
// on. Bone names are read first (Mixamo, 3ds Max Biped, Unreal, VRM/VRoid,
// Rigify, Maya, Daz, Character Creator, MikuMikuDance in Japanese or English).
// When the names say nothing, the shape of the skeleton is used instead.
import { Vector3 } from 'three';

// The name in the file; loaders replace characters they do not like.
export const boneName = (b) => String(b.userData.name ?? b.userData.originalName ?? b.name);

export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'little'];

const NOISE = new Set(['bip', 'biped', 'valve', 'cc', 'base', 'mixamorig', 'j', 'def', 'org', 'armature', 'character',
  'bone', 'adj', 'jnt', 'joint', 'jt', 'skn', 'sk', 'bn', 'b', 'c', 'm', 'bind', 'rig', 'avatar', 'skeleton', 'sec']);
const HELPER = /twist|roll|捩|捻|^ik|ik$|ik親|pole|target|ctrl|control|helper|aux|dummy|socket|attach|prop|weapon|holder|locator|mch|volume|correct|part|キャンセル|補助|ダミー/;
const TIP = /end|tip|nub|先$/;

// "Bip001 L UpperArm_012" -> { side: 'left', key: 'upperarm', digits: '' }
function describe(name) {
  const text = name.normalize('NFKC').replace(/^.*[:|]/, '');
  let side = /左/.test(text) ? 'left' : /右/.test(text) ? 'right' : null;
  const words = (text.replace(/[左右]/g, '').match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+|[^\x00-\x7f]+/g) ?? []).map((w) => w.toLowerCase());
  const kept = [];
  let digits = '';
  let skipNumber = false;
  for (let word of words) {
    if (/^\d+$/.test(word)) {
      if (!skipNumber) digits += word;
      skipNumber = false;
      continue;
    }
    skipNumber = false;
    if (word === 'l' || word === 'lft' || word === 'lf') { side ??= 'left'; continue; }
    if (word === 'r' || word === 'rgt' || word === 'rt') { side ??= 'right'; continue; }
    const glued = /^(left|right)(.*)$/.exec(word) ?? /^(l|r)(?=(?:upperarm|lowerarm|forearm|thigh|calf|clavicle|hand|foot|toe|shoulder|shin|shldr|collar)s?$)(.*)$/.exec(word);
    if (glued) {
      side ??= glued[1][0] === 'l' ? 'left' : 'right';
      word = glued[2];
    } else {
      const tail = /^(.+?)(left|right)$/.exec(word);
      if (tail && !/^(b|up|f)$/.test(tail[1])) { side ??= tail[2]; word = tail[1]; }
    }
    if (!word) continue;
    if (NOISE.has(word)) { skipNumber = word === 'bip' || word === 'mixamorig' || word === 'character'; continue; }
    kept.push(word);
  }
  return { side, key: kept.join(''), digits };
}

// Sketchfab adds a running number to every node name ("Spine_07"). Real
// numbering such as "spine_01" repeats, a running number does not.
function stripRunningNumbers(names) {
  const tails = names.map((n) => /_(\d+)$/.exec(n)?.[1]);
  const numbered = tails.filter(Boolean);
  const isRunning = numbered.length > names.length * 0.85 && names.length > 12
    && new Set(numbered).size > numbered.length * 0.95;
  return isRunning ? names.map((n) => n.replace(/_\d+$/, '')) : names;
}

class Skeleton {
  constructor(bones) {
    this.bones = bones;
    this.set = new Set(bones);
    this.at = new Map(bones.map((b) => [b, b.getWorldPosition(new Vector3())]));
    const names = stripRunningNumbers(bones.map((b) => boneName(b)));
    this.info = new Map(bones.map((b, i) => [b, describe(names[i])]));
    this.parent = new Map();
    this.children = new Map(bones.map((b) => [b, []]));
    for (const bone of bones) {
      let p = bone.parent;
      while (p && !this.set.has(p)) p = p.parent;
      this.parent.set(bone, p ?? null);
      if (p) this.children.get(p).push(bone);
    }
    this.size = new Map();
    const count = (b) => {
      if (!this.size.has(b)) this.size.set(b, 1 + this.children.get(b).reduce((n, c) => n + count(c), 0));
      return this.size.get(b);
    };
    bones.forEach(count);
    const ys = bones.map((b) => this.at.get(b).y);
    this.low = Math.min(...ys);
    this.height = Math.max(Math.max(...ys) - this.low, 1e-6);
  }

  key(b) { return this.info.get(b).key; }
  side(b) { return this.info.get(b).side; }
  helper(b) { return HELPER.test(this.key(b)) && !/neck/.test(this.key(b)); }
  distance(a, b) { return this.at.get(a).distanceTo(this.at.get(b)); }

  ancestors(bone) {
    const list = [];
    for (let p = this.parent.get(bone); p; p = this.parent.get(p)) list.push(p);
    return list;
  }

  descendants(bone) {
    const list = [];
    const walk = (b) => { for (const c of this.children.get(b)) { list.push(c); walk(c); } };
    walk(bone);
    return list;
  }

  depth(bone) { return this.ancestors(bone).length; }

  common(a, b) {
    const up = new Set([a, ...this.ancestors(a)]);
    return [b, ...this.ancestors(b)].find((x) => up.has(x)) ?? null;
  }

  // Bones between `bone` and `stop`, nearest to `bone` first, without helpers
  // and without the second halves of bones that a rig splits in two.
  chain(bone, stop) {
    const all = this.ancestors(bone);
    const end = stop ? all.indexOf(stop) : -1;
    const list = (end < 0 ? all : all.slice(0, end)).filter((b) => !this.helper(b));
    const whole = list.filter((b, i) => {
      const above = list[i + 1];
      return !above || !this.key(b) || this.key(above) !== this.key(b) || !/\d/.test(this.info.get(b).digits);
    });
    // "arm 1, arm 2, arm 3" are different bones after all.
    return whole.length > 1 ? whole : list;
  }

  // The topmost bone whose cleaned-up name matches.
  named(pattern, side, within) {
    const fits = (within ?? this.bones).filter((b) => this.side(b) === side && pattern.test(this.key(b)) && !this.helper(b));
    return fits.sort((a, b) => this.depth(a) - this.depth(b) || this.size.get(b) - this.size.get(a))[0] ?? null;
  }
}

const NAMES = {
  hand: /^(hand|wrist|手首|手)$/,
  foot: /^(foot|ankle|feet|足首)$/,
  toes: /^(toes?|toebase|ball|toesbase|つま先|足先ex|足先)$/,
  head: /^(head|頭)$/,
  jaw: /^(jaw|lowerjaw|jawbone|jawroot|mandible|あご|顎|下顎)$/,
  eye: /^(eye|eyes|eyeball|eyejoint|faceeye|目)$/,
  neck: /^neck|首/,
  hips: /^(hips?|pelvis|下半身|lowerbody)$/,
  lowerArm: /(forearm|lowerarm|lowarm|elbow|ひじ|肘|ulna|radius)/,
  upperArm: /(upperarm|uparm|^arm$|shldr|腕|humerus|uarm)/,
  clavicle: /(clavicle|collar|scapula|^shoulder$|肩)/,
  lowerLeg: /(calf|shin|lowerleg|lowleg|knee|ひざ|膝|tibia)/,
  upperLeg: /(thigh|upleg|upperleg|足|femur|uleg)/,
};

const FINGER_NAMES = {
  thumb: /thumb|親指/, index: /index|^fore|handfore|point|人指|人差/, middle: /middle|^mid|handmid|中指/,
  ring: /ring|third|薬/, little: /little|pink|small|小指/,
};

// Splits a limb into its two long bones: `end` is the wrist or the ankle.
function limb(s, end, chain, lower, upper) {
  if (chain.length < 2) return null;
  const named = (pattern) => chain.filter((b) => pattern.test(s.key(b)));
  let low = named(lower)[0] ?? null;
  let up = null;
  if (low) {
    const above = chain.slice(chain.indexOf(low) + 1);
    up = above.find((b) => upper.test(s.key(b))) ?? above[0] ?? null;
  } else if (named(upper).length) {
    up = named(upper).at(-1);
    low = chain[Math.max(0, chain.indexOf(up) - 1)];
    if (low === up) low = null;
  }
  const ratio = low && up ? s.distance(up, low) / Math.max(s.distance(low, end), 1e-6) : 0;
  if (ratio > 0.45 && ratio < 2.2) return [up, low];
  // Names were no help: the two bones of a limb are about equally long.
  let best = null;
  for (let i = 0; i < chain.length - 1; i++) {
    for (let j = i + 1; j < chain.length; j++) {
      const a = s.distance(end, chain[i]), b = s.distance(chain[i], chain[j]);
      const score = Math.abs(Math.log(Math.max(b, 1e-6) / Math.max(a, 1e-6))) - (a + b) / s.height;
      if (!best || score < best.score) best = { score, pair: [chain[j], chain[i]] };
    }
  }
  return best?.pair ?? null;
}

function fingerChains(s, hand) {
  const below = s.descendants(hand).filter((b) => !s.helper(b));
  const found = {};
  for (const finger of FINGERS) {
    const list = below.filter((b) => FINGER_NAMES[finger].test(s.key(b)));
    if (list.length) found[finger] = list;
  }
  if (Object.keys(found).length < 3) {
    // 3ds Max numbering: Finger0, Finger01, Finger02 is the thumb, Finger1.. the index
    const byNumber = {};
    for (const b of below) {
      const { key, digits } = s.info.get(b);
      if (/^finger$/.test(key) && digits && +digits[0] < 5) (byNumber[FINGERS[+digits[0]]] ??= []).push(b);
    }
    if (Object.keys(byNumber).length >= 3) Object.assign(found, byNumber);
  }
  if (Object.keys(found).length < 3) Object.assign(found, fingersByShape(s, hand));

  const result = {};
  for (const [finger, list] of Object.entries(found)) {
    let chain = [...list].sort((a, b) => s.depth(a) - s.depth(b));
    // one bone per level, in case a rig hangs extras on the fingers
    chain = chain.filter((b, i) => i === 0 || s.ancestors(b).includes(chain[0]));
    chain = chain.filter((b, i) => i === 0 || s.depth(b) !== s.depth(chain[i - 1]));
    chain = chain.filter((b) => !/metacarpal|carpal/.test(s.key(b)) || finger === 'thumb');
    if (chain.length > 1 && TIP.test(s.key(chain.at(-1)))) chain.pop();
    if (chain.length > 3 && !s.children.get(chain.at(-1)).length) chain.pop();
    while (chain.length > 3) chain.shift();
    if (chain.length) result[finger] = chain;
  }
  return result;
}

function fingersByShape(s, hand) {
  const longest = (b) => {
    const next = s.children.get(b).map(longest).sort((x, y) => y.length - x.length)[0] ?? [];
    return [b, ...next];
  };
  let roots = s.children.get(hand);
  while (roots.length === 1 && s.children.get(roots[0]).length > 2) roots = s.children.get(roots[0]);
  const chains = roots.map(longest).filter((c) => c.length >= 2);
  if (chains.length < 4 || chains.length > 6) return {};
  const wrist = s.at.get(hand);
  const direction = (c) => s.at.get(c.at(-1)).clone().sub(s.at.get(c[0])).normalize();
  const mean = chains.reduce((v, c) => v.add(direction(c)), new Vector3()).normalize();
  const oddness = (c) => (1 - direction(c).dot(mean)) - s.at.get(c[0]).distanceTo(wrist) / s.height;
  const thumb = [...chains].sort((a, b) => oddness(b) - oddness(a))[0];
  const rest = chains.filter((c) => c !== thumb)
    .sort((a, b) => s.distance(a[0], thumb[0]) - s.distance(b[0], thumb[0]));
  const out = { thumb };
  ['index', 'middle', 'ring', 'little'].forEach((f, i) => { if (rest[i]) out[f] = rest[i]; });
  return out;
}

// Hands, feet and head by the shape of the skeleton alone.
function endsByShape(s) {
  const center = [...s.at.values()].reduce((sum, p) => sum + p.x, 0) / s.bones.length;
  const x = (b) => s.at.get(b).x - center;
  const y = (b) => (s.at.get(b).y - s.low) / s.height;
  const pairs = [];
  for (const b of s.bones) {
    if (x(b) < s.height * 0.02) continue;
    const p = s.at.get(b);
    const twin = s.bones.find((c) => x(c) < 0 && Math.abs(x(c) + x(b)) < s.height * 0.015
      && Math.abs(s.at.get(c).y - p.y) < s.height * 0.015 && Math.abs(s.at.get(c).z - p.z) < s.height * 0.03
      && s.depth(c) === s.depth(b));
    if (twin) pairs.push([b, twin]);
  }
  const fans = pairs.filter(([b]) => s.children.get(b).filter((c) => s.size.get(c) >= 2).length >= 4 && y(b) > 0.3);
  // Simple characters have mittens: then the hands are what reaches out furthest
  // from the upper body.
  const root = (b) => s.ancestors(b).filter((a) => x(a) > s.height * 0.01).at(-1) ?? b;
  const reaching = pairs.filter(([b]) => y(b) > 0.3 && y(root(b)) > 0.55 && s.ancestors(b).filter((a) => x(a) > s.height * 0.01).length >= 2);
  const hands = [...fans.length ? fans : reaching].sort((a, b) => x(b[0]) - x(a[0]))[0] ?? null;
  // A foot ends the longest straight run downwards: thigh and shin.
  const reach = ([b]) => {
    const up = s.ancestors(b).filter((a) => x(a) > s.height * 0.01);
    return up.length >= 2 ? s.distance(b, up[1]) : 0;
  };
  const feet = pairs.filter(([b]) => y(b) < 0.14 && s.ancestors(b).some((a) => x(a) > s.height * 0.01 && y(a) > 0.35))
    .sort((a, b) => reach(b) - reach(a))[0] ?? null;
  if (!hands || !feet) return null;
  return { hands, feet, head: headAbove(s, s.common(hands[0], hands[1])) };
}

// The head sits on the midline above the chest and carries the most (hair,
// eyes, jaw); without any of those it is the last bone of the neck.
function headAbove(s, chest) {
  if (!chest) return null;
  const middle = s.at.get(chest);
  const central = (b) => Math.abs(s.at.get(b).x - middle.x) < s.height * 0.012;
  const line = s.descendants(chest).filter((b) => central(b) && s.at.get(b).y > middle.y && s.ancestors(b).slice(0, s.depth(b) - s.depth(chest)).every(central));
  const loaded = line.filter((b) => s.children.get(b).length > 1).sort((a, b) => s.children.get(b).length - s.children.get(a).length);
  return loaded[0] ?? line.filter((b) => !TIP.test(s.key(b))).sort((a, b) => s.depth(b) - s.depth(a))[0] ?? null;
}

// `bones`: every joint of the model, posed in its bind pose, y up.
// Returns null when no body could be recognised.
export function findHumanoid(bones, fixed = {}) {
  if (bones.length < 8) return null;
  const s = new Skeleton(bones);
  const byName = (name) => (name ? bones.find((b) => boneName(b) === name) ?? null : null);

  let hands = ['left', 'right'].map((side) => s.named(NAMES.hand, side));
  let feet = ['left', 'right'].map((side) => s.named(NAMES.foot, side));
  let head = s.named(NAMES.head, null);
  let source = 'names';
  if (hands.includes(null) || !head) {
    const shape = endsByShape(s);
    if (shape) {
      if (hands.includes(null)) { hands = shape.hands; source = 'shape'; }
      if (feet.includes(null)) feet = shape.feet;
      head ??= shape.head;
    }
  }
  if (!head && !hands.includes(null)) head = headAbove(s, s.common(hands[0], hands[1]));
  hands = hands.map((b, i) => byName(fixed[i ? 'rightHand' : 'leftHand']) ?? b);
  feet = feet.map((b, i) => byName(fixed[i ? 'rightFoot' : 'leftFoot']) ?? b);
  head = byName(fixed.head) ?? head;
  if (hands.includes(null) || !head) return null;

  const chest = s.common(hands[0], hands[1]);
  const hasLegs = !feet.includes(null);
  let hips = hasLegs ? s.common(feet[0], feet[1]) : s.named(NAMES.hips, null);
  hips = byName(fixed.hips) ?? hips;

  // Old Biped rigs hang the thighs on the spine, one bone above the pelvis.
  if (hips && !fixed.hips && !NAMES.hips.test(s.key(hips))) {
    hips = s.ancestors(hips).find((b) => NAMES.hips.test(s.key(b)) && s.distance(b, hips) < s.height * 0.12) ?? hips;
  }

  const map = { hips, base: [], head, spine: [], neck: [], jaw: null, left: {}, right: {} };
  // Bones that carry both the pelvis and the spine turn together with the pelvis.
  if (hips) map.base = s.ancestors(hips).filter((b) => s.distance(b, hips) < s.height * 0.12 && !s.helper(b)).reverse();
  const legRoots = new Set(hips ? [hips, ...s.ancestors(hips)] : []);
  if (chest && !legRoots.has(chest)) {
    map.spine = [chest, ...s.ancestors(chest)].filter((b) => !legRoots.has(b) && !s.helper(b)).reverse();
    // Without legs the topmost ancestors are scene roots, not vertebrae.
    if (!hips) map.spine = map.spine.slice(-3);
  }
  if (chest) {
    const up = s.ancestors(head);
    const top = up.findIndex((b) => b === chest || map.spine.includes(b) || legRoots.has(b));
    map.neck = up.slice(0, top < 0 ? 1 : top).filter((b) => !s.helper(b)).reverse();
    // Biped attaches the collarbones to the neck, which is still a neck.
    while (map.spine.length > 1 && NAMES.neck.test(s.key(map.spine.at(-1)))) map.neck.unshift(map.spine.pop());
  }

  ['left', 'right'].forEach((side, i) => {
    const part = map[side];
    const hand = part.hand = hands[i];
    const arm = s.chain(hand, chest);
    const pair = limb(s, hand, arm, NAMES.lowerArm, NAMES.upperArm);
    if (pair) {
      [part.upperArm, part.lowerArm] = pair;
      const above = arm.slice(arm.indexOf(part.upperArm) + 1);
      part.clavicle = above.find((b) => NAMES.clavicle.test(s.key(b))) ?? above[0] ?? null;
    }
    part.fingers = fingerChains(s, hand);
    if (hasLegs) {
      const foot = part.foot = feet[i];
      const leg = limb(s, foot, s.chain(foot, hips), NAMES.lowerLeg, NAMES.upperLeg);
      if (leg) [part.upperLeg, part.lowerLeg] = leg;
      const below = s.descendants(foot).filter((b) => !s.helper(b));
      part.toes = s.named(NAMES.toes, side, below) ?? s.named(NAMES.toes, null, below)
        ?? below.filter((b) => s.children.get(foot).includes(b)).sort((a, b) => s.size.get(b) - s.size.get(a))[0] ?? null;
    }
    part.eye = s.named(NAMES.eye, side, s.descendants(head));
    for (const role of ['upperArm', 'lowerArm', 'upperLeg', 'lowerLeg']) {
      part[role] = byName(fixed[side + role[0].toUpperCase() + role.slice(1)]) ?? part[role] ?? null;
    }
  });
  map.jaw = s.named(NAMES.jaw, null, s.descendants(head));
  if (!map.left.upperArm || !map.right.upperArm) return null;

  untangleSides(s, map);
  return { map, source, skeleton: s };
}

// Some models name the sides as the viewer sees them. Toes always point
// forward, so they reveal which side is really the left one.
function untangleSides(s, map) {
  const { left, right } = map;
  const across = s.at.get(left.upperArm).clone().sub(s.at.get(right.upperArm));
  const up = s.at.get(map.head).clone().sub(s.at.get(map.hips ?? map.spine[0] ?? left.upperArm));
  const front = new Vector3();
  for (const part of [left, right]) if (part.foot && part.toes) front.add(s.at.get(part.toes)).sub(s.at.get(part.foot));
  if (left.eye && right.eye && front.lengthSq() < 1e-10) {
    front.add(s.at.get(left.eye)).add(s.at.get(right.eye)).multiplyScalar(0.5).sub(s.at.get(map.head));
  }
  front.addScaledVector(up, -front.dot(up) / up.lengthSq());
  if (front.length() < s.height * 0.008) return;
  if (across.cross(up).dot(front) < 0) { map.left = right; map.right = left; }
}
