// "Дубль", the character the app starts with: a stunt-double robot in white
// shells and graphite joints, with clapperboard stripes and a face drawn on its
// visor. Everything is built here, there is no model file behind it.
import {
  Bone, CanvasTexture, CapsuleGeometry, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Quaternion, RepeatWrapping, SRGBColorSpace, SphereGeometry, TorusGeometry, Vector2, Vector3, SplineCurve,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const DOWN = new Vector3(0, -1, 0);

const SKELETON = {
  Hips: [null, 0, 0.985, 0], Spine: ['Hips', 0, 1.06, 0], Spine1: ['Spine', 0, 1.165, 0], Spine2: ['Spine1', 0, 1.27, 0],
  Neck: ['Spine2', 0, 1.475, -0.012], Head: ['Neck', 0, 1.565, 0],
};
const LIMBS = {
  Shoulder: ['Spine2', 0.03, 1.43, 0], Arm: ['Shoulder', 0.187, 1.43, -0.004], ForeArm: ['Arm', 0.205, 1.15, -0.012], Hand: ['ForeArm', 0.215, 0.905, 0.006],
  UpLeg: ['Hips', 0.093, 0.925, 0], Leg: ['UpLeg', 0.1, 0.51, 0.006], Foot: ['Leg', 0.1, 0.095, -0.018], ToeBase: ['Foot', 0.107, 0.03, 0.1], Toe_End: ['ToeBase', 0.107, 0.03, 0.17],
};
const KNUCKLES = { Index: [0.215, 0.815, 0.044], Middle: [0.215, 0.808, 0.018], Ring: [0.215, 0.814, -0.008], Pinky: [0.215, 0.826, -0.031] };
const PHALANGES = { Index: [0.042, 0.027, 0.022], Middle: [0.046, 0.03, 0.023], Ring: [0.042, 0.028, 0.022], Pinky: [0.033, 0.021, 0.02] };
const THUMB = [[0.205, 0.883, 0.03], [0.196, 0.853, 0.056], [0.19, 0.823, 0.069], [0.187, 0.798, 0.076]];

function profile(points, steps = 28) {
  const curve = new SplineCurve(points.map(([r, y]) => new Vector2(r, y)));
  return curve.getPoints(steps).map((p) => new Vector2(Math.max(p.x, 0), p.y));
}

// A turned shape; `sx` and `sz` squash the circle into an oval.
function turned(points, sx = 1, sz = 1, segments = 40) {
  const g = new LatheGeometry(profile([...points].sort((a, b) => a[1] - b[1])), segments);
  g.scale(sx, 1, sz);
  g.computeVertexNormals();
  return g;
}

function stripes() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#f7f7f5'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#17191e';
  for (const x of [-64, 64]) { g.beginPath(); g.moveTo(x, 128); g.lineTo(x + 64, 128); g.lineTo(x + 128, 0); g.lineTo(x + 64, 0); g.fill(); }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

export function createDouble() {
  const shell = new MeshStandardMaterial({ color: '#f3f4f6', roughness: 0.28, metalness: 0.02 });
  const joint = new MeshStandardMaterial({ color: '#262a31', roughness: 0.55, metalness: 0.35 });
  const accent = new MeshStandardMaterial({ color: '#ff6b2c', roughness: 0.4, metalness: 0.05 });
  const visor = new MeshStandardMaterial({ color: '#07080a', roughness: 0.08, metalness: 0.3 });
  const clapper = new MeshStandardMaterial({ map: stripes(), roughness: 0.35, side: DoubleSide });

  const model = new Group();
  model.name = 'Дубль';
  const at = {};
  const bones = {};
  const bone = (name, parent, x, y, z) => {
    const b = bones[name] = new Bone();
    b.name = name;
    at[name] = new Vector3(x, y, z);
    b.position.copy(at[name]);
    if (parent) { b.position.sub(at[parent]); bones[parent].add(b); } else model.add(b);
  };
  const part = (name, geometry, material, position = [0, 0, 0], prepare) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(...position);
    prepare?.(mesh);
    bones[name].add(mesh);
    return mesh;
  };
  const ball = (r) => new SphereGeometry(r, 28, 20);

  for (const [name, [parent, ...p]] of Object.entries(SKELETON)) bone(name, parent, ...p);

  // Trunk
  part('Hips', turned([[0, -0.115], [0.055, -0.112], [0.118, -0.07], [0.142, -0.01], [0.132, 0.03], [0.1, 0.05]], 1.08, 0.78), shell);
  part('Hips', turned([[0.128, 0.018], [0.137, 0.028], [0.133, 0.042], [0.12, 0.05]], 1.08, 0.79), accent);
  for (const [name, count, r0, r1, from] of [['Hips', 2, 0.112, 0.108, 0.056], ['Spine', 4, 0.106, 0.103, 0.004], ['Spine1', 4, 0.104, 0.112, 0.004]]) {
    for (let i = 0; i < count; i++) {
      part(name, new TorusGeometry(r0 + (r1 - r0) * i / count - 0.014, 0.016, 12, 40), joint, [0, from + i * 0.026, 0], (m) => { m.rotation.x = Math.PI / 2; m.scale.set(1.08, 0.8, 1); });
    }
    part(name, new CylinderGeometry(0.092, 0.092, 0.11, 32), joint, [0, 0.05, 0], (m) => m.scale.set(1.05, 1, 0.76));
  }
  const chestLine = [[0.085, -0.002], [0.122, 0.006], [0.146, 0.05], [0.16, 0.105], [0.15, 0.158], [0.105, 0.196], [0.05, 0.207], [0, 0.208]];
  part('Spine2', turned(chestLine, 1.06, 0.76, 56), shell);
  // The clapper across the chest follows the same oval, a hair above it.
  const band = new CylinderGeometry(0.1545, 0.1625, 0.034, 48, 1, true, -0.82, 1.64);
  band.scale(1.065, 1, 0.768);
  clapper.map.repeat.set(5, 0.7);
  part('Spine2', band, clapper, [0, 0.134, 0]);
  part('Spine2', new CylinderGeometry(0.012, 0.012, 0.008, 24), accent, [0.062, 0.078, 0.1115], (m) => { m.rotation.set(Math.PI / 2 - 0.12, 0, -0.42); });
  part('Neck', new CylinderGeometry(0.04, 0.047, 0.12, 28), joint, [0, 0.035, 0.004]);
  for (const y of [0.004, 0.03, 0.056]) part('Neck', new TorusGeometry(0.043, 0.008, 10, 32), joint, [0, y, 0.004], (m) => { m.rotation.x = Math.PI / 2; });

  // Head: a helmet with a wrap-around visor
  part('Head', turned([[0, -0.028], [0.045, -0.026], [0.078, 0.004], [0.094, 0.055], [0.099, 0.11], [0.09, 0.16], [0.062, 0.198], [0.025, 0.213], [0, 0.215]], 0.94, 1.06, 56), shell, [0, 0, 0.006]);
  const face = createFace();
  const screenShape = frontOf([[0.0525, -0.012], [0.0845, 0.012], [0.0985, 0.056], [0.1026, 0.1], [0.0985, 0.136], [0.0915, 0.156]], 1.12, 0.94, 1.06);
  part('Head', screenShape, visor.clone(), [0, 0, 0.0065], (m) => { m.material.alphaMap = face.outline; m.material.transparent = true; });
  part('Head', screenShape, new MeshBasicMaterial({ map: face.texture, transparent: true, depthWrite: false, toneMapped: false }), [0, 0, 0.0072], (m) => { m.renderOrder = 1; });
  part('Head', new CylinderGeometry(0.004, 0.004, 0.05, 12), joint, [0.082, 0.195, -0.02], (m) => { m.rotation.z = -0.25; });
  part('Head', ball(0.008), accent, [0.0885, 0.222, -0.02]);

  for (const [side, m] of [['Left', 1], ['Right', -1]]) {
    for (const [name, [parent, x, y, z]] of Object.entries(LIMBS)) {
      bone(side + name, SKELETON[parent] ? parent : side + parent, x * m, y, z);
    }
    const name = (n) => side + n;
    part('Head', new CylinderGeometry(0.031, 0.034, 0.02, 32), joint, [0.095 * m, 0.082, -0.006], (o) => { o.rotation.z = Math.PI / 2; });
    part('Head', new TorusGeometry(0.0235, 0.0045, 10, 32), accent, [0.1055 * m, 0.082, -0.006], (o) => { o.rotation.y = Math.PI / 2; });

    // Arm
    part(name('Shoulder'), new CapsuleGeometry(0.034, 0.09, 8, 20), joint, [0.09 * m, 0.0, 0], (o) => { o.rotation.z = Math.PI / 2; });
    part(name('Arm'), new SphereGeometry(0.058, 36, 26), shell);
    part(name('Arm'), new TorusGeometry(0.0235, 0.005, 10, 32), accent, [0.0525 * m, 0.004, 0], (o) => { o.rotation.y = Math.PI / 2; });
    limbShell(part, name('Arm'), at[name('Arm')], at[name('ForeArm')], [[0.026, 0.245], [0.043, 0.27], [0.048, 0.38], [0.045, 0.6], [0.037, 0.82], [0.026, 0.88]], shell);
    limbShell(part, name('Arm'), at[name('Arm')], at[name('ForeArm')], [[0.024, 0], [0.024, 1]], joint);
    part(name('ForeArm'), ball(0.036), joint);
    part(name('ForeArm'), new TorusGeometry(0.0265, 0.0055, 10, 32), accent, [0.029 * m, 0, 0], (o) => { o.rotation.y = Math.PI / 2; });
    limbShell(part, name('ForeArm'), at[name('ForeArm')], at[name('Hand')], [[0.024, 0.12], [0.041, 0.17], [0.045, 0.32], [0.039, 0.62], [0.031, 0.86], [0.022, 0.91]], shell);
    limbShell(part, name('ForeArm'), at[name('ForeArm')], at[name('Hand')], [[0.02, 0], [0.019, 1]], joint);
    const cuff = limbShell(part, name('ForeArm'), at[name('ForeArm')], at[name('Hand')], [[0.0405, 0.6], [0.0352, 0.75]], clapper.clone(), 2);
    cuff.material.map = clapper.map.clone();
    cuff.material.map.repeat.set(4, 1);

    // Hand: a palm plate, five jointed fingers
    part(name('Hand'), ball(0.024), joint);
    part(name('Hand'), new RoundedBoxGeometry(0.026, 0.082, 0.082, 4, 0.0125), shell, [0.001 * m, -0.05, 0.004]);
    part(name('Hand'), new RoundedBoxGeometry(0.02, 0.076, 0.07, 3, 0.009), joint, [-0.006 * m, -0.05, 0.004]);
    for (const [finger, [x, y, z]] of Object.entries(KNUCKLES)) {
      let fy = y;
      for (let i = 0; i < 4; i++) {
        const id = `${side}Hand${finger}${i + 1}`;
        bone(id, i ? `${side}Hand${finger}${i}` : name('Hand'), x * m, fy, z);
        if (i === 3) break;
        const length = PHALANGES[finger][i];
        const r = (finger === 'Pinky' ? 0.0078 : 0.0092) - i * 0.0008;
        phalanx(part, id, DOWN, length, r, shell, joint);
        fy -= length;
      }
    }
    THUMB.forEach(([x, y, z], i) => {
      const id = `${side}HandThumb${i + 1}`;
      bone(id, i ? `${side}HandThumb${i}` : name('Hand'), x * m, y, z);
      const next = THUMB[i + 1];
      if (!next) return;
      const way = new Vector3((next[0] - x) * m, next[1] - y, next[2] - z);
      phalanx(part, id, way.clone().normalize(), way.length(), 0.0125 - i * 0.0012, i ? shell : joint, joint);
    });

    // Leg
    part(name('UpLeg'), ball(0.062), joint, [0.004 * m, 0, 0]);
    limbShell(part, name('UpLeg'), at[name('UpLeg')], at[name('Leg')], [[0.04, 0.07], [0.073, 0.12], [0.081, 0.25], [0.074, 0.5], [0.058, 0.8], [0.047, 0.88], [0.03, 0.9]], shell);
    limbShell(part, name('UpLeg'), at[name('UpLeg')], at[name('Leg')], [[0.034, 0], [0.034, 1]], joint);
    part(name('Leg'), ball(0.05), joint);
    part(name('Leg'), new SphereGeometry(0.042, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.42), accent, [0, 0, 0.018], (o) => { o.rotation.x = Math.PI / 2; });
    limbShell(part, name('Leg'), at[name('Leg')], at[name('Foot')], [[0.03, 0.085], [0.05, 0.11], [0.058, 0.26], [0.053, 0.45], [0.039, 0.78], [0.034, 0.88], [0.024, 0.9]], shell);
    limbShell(part, name('Leg'), at[name('Leg')], at[name('Foot')], [[0.024, 0], [0.024, 1]], joint);
    part(name('Foot'), ball(0.034), joint);
    part(name('Foot'), new RoundedBoxGeometry(0.084, 0.062, 0.17, 5, 0.03), shell, [0.003 * m, -0.044, 0.03]);
    part(name('Foot'), new RoundedBoxGeometry(0.088, 0.02, 0.18, 3, 0.009), accent, [0.003 * m, -0.084, 0.03]);
    part(name('ToeBase'), new RoundedBoxGeometry(0.086, 0.045, 0.09, 5, 0.021), shell, [0, 0.005, 0.03]);
    part(name('ToeBase'), new RoundedBoxGeometry(0.09, 0.02, 0.092, 3, 0.009), accent, [0, -0.019, 0.03]);
  }

  model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
  return { model, face, name: 'Дубль', type: 'double' };
}

// A turned shell along a bone; heights are fractions of the bone's length.
function limbShell(part, name, from, to, points, material, steps) {
  const way = to.clone().sub(from);
  const length = way.length();
  const g = steps ? new LatheGeometry(points.map(([r, y]) => new Vector2(r, y * length)), 40) : turned(points.map(([r, y]) => [r, y * length]));
  return part(name, g, material, [0, 0, 0], (m) => m.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), way.normalize()));
}

function phalanx(part, name, way, length, r, plate, joint) {
  const along = new Quaternion().setFromUnitVectors(DOWN, way);
  part(name, new SphereGeometry(r * 0.98, 16, 12), joint);
  part(name, new CapsuleGeometry(r, Math.max(length - r * 1.1, 0.004), 6, 16), plate, way.clone().multiplyScalar(length * 0.54).toArray(), (m) => m.quaternion.copy(along));
}

// The part of a turned shape that faces forward, with texture coordinates laid
// out flat: u across, v up.
function frontOf(points, halfAngle, sx, sz) {
  const line = profile([...points].sort((a, b) => a[1] - b[1]), 24);
  const g = new LatheGeometry(line, 48, -halfAngle, halfAngle * 2);
  g.scale(sx, 1, sz);
  const p = g.attributes.position, uv = g.attributes.uv;
  const y0 = line[0].y, y1 = line.at(-1).y;
  for (let i = 0; i < p.count; i++) uv.setXY(i, uv.getX(i), (p.getY(i) - y0) / (y1 - y0));
  g.computeVertexNormals();
  return g;
}

// Eyes and mouth on the visor, redrawn from the expression of the person.
function createFace() {
  const width = 512, height = 384;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d');
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;

  const shape = document.createElement('canvas');
  shape.width = 1024; shape.height = 768;
  const s = shape.getContext('2d');
  s.fillStyle = '#000'; s.fillRect(0, 0, 1024, 768);
  s.fillStyle = '#fff'; s.beginPath(); s.roundRect(24, 40, 976, 688, 248); s.fill();
  const outline = new CanvasTexture(shape);
  outline.anisotropy = 4;

  let drawn = '';
  const draw = ({ closedLeft, closedRight, wide, smile, open, gx, gy, brow }) => {
    const key = [closedLeft, closedRight, wide, smile, open, gx, gy, brow].map((v) => v.toFixed(2)).join();
    if (key === drawn) return;
    drawn = key;
    g.clearRect(0, 0, width, height);
    g.fillStyle = g.strokeStyle = '#ffffff';
    g.lineCap = 'round';
    // The texture is seen from the front, so the left eye is on its right.
    for (const [cx, closed] of [[width * 0.655, closedLeft], [width * 0.345, closedRight]]) {
      const x = cx + gx * 26, y = height * 0.4 + gy * 20 - brow * 8;
      const h = Math.max(96 * (1 + wide * 0.18) * (1 - closed), 0);
      const w = 46;
      if (h < 14) {
        g.lineWidth = 11; g.beginPath(); g.moveTo(x - 27, y + 8); g.quadraticCurveTo(x, y + 8 + (smile > 0.25 ? -20 : 14), x + 27, y + 8); g.stroke();
      } else {
        g.beginPath(); g.roundRect(x - w / 2, y - h / 2, w, h, Math.min(w, h) / 2); g.fill();
      }
    }
    const mx = width / 2 + gx * 14, my = height * 0.73 + gy * 8, half = 44 + smile * 26 - open * 8;
    if (open > 0.12) {
      g.beginPath(); g.ellipse(mx, my + open * 6, half * 0.72, 8 + open * 34, 0, 0, Math.PI * 2); g.fill();
    } else {
      g.lineWidth = 11; g.beginPath(); g.moveTo(mx - half, my - smile * 14); g.quadraticCurveTo(mx, my + 10 + smile * 34, mx + half, my - smile * 14); g.stroke();
    }
    texture.needsUpdate = true;
  };
  // `own`: how far a blink of its own shuts the lids; `calm`: how much it is left to itself.
  const update = ({ shapes, jaw = 0, gaze, own = 0, calm = 1 }) => {
    const v = (name) => shapes?.[name] ?? 0;
    const lid = (x) => Math.min(Math.max((x - 0.1) / 0.33, 0), 1);
    draw({
      closedLeft: Math.max(lid(v('eyeBlinkLeft')), own), closedRight: Math.max(lid(v('eyeBlinkRight')), own),
      wide: (v('eyeWideLeft') + v('eyeWideRight')) / 2, smile: Math.max((v('mouthSmileLeft') + v('mouthSmileRight')) / 2, 0.25 * calm),
      open: jaw, gx: (gaze?.yaw ?? 0) / 0.42, gy: (gaze?.pitch ?? 0) / 0.3, brow: v('browInnerUp') - (v('browDownLeft') + v('browDownRight')) / 2,
    });
  };
  update({});
  return { texture, outline, update };
}
