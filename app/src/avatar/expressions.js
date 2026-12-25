// Carries the person's expression over to whatever the character's face can do:
// VRM expressions, the 52 ARKit shapes, or the morphs of MikuMikuDance models and
// of Zenless Zone Zero.
const clamp = (v) => Math.min(Math.max(v, 0), 1);
const both = (s, name) => ((s[`${name}Left`] ?? 0) + (s[`${name}Right`] ?? 0)) / 2;
const lid = (v) => clamp((v - 0.1) / 0.36);
// Beyond a small dead zone, so that a calm face stays calm.
const over = (v, from, full) => clamp(((v ?? 0) - from) / (full - from));
const soft = (v, from, full) => { const t = over(v, from, full); return t * t * (3 - 2 * t); };

// The expression in a few words, 0 to 1 each. `own`: how far a blink that nobody
// copied shuts the lids; `pitch`: how far down the eyes look, radians.
function simple(s, { own = 0, pitch = 0 }) {
  const jaw = s.jawOpen ?? 0, pucker = s.mouthPucker ?? 0, funnel = s.mouthFunnel ?? 0;
  const smile = clamp(both(s, 'mouthSmile') * 1.25 - 0.1);
  const ou = clamp(pucker * 1.4 - 0.35), oh = clamp(funnel * 1.8 - 0.2) * clamp(jaw * 3);
  const e = {
    aa: clamp(jaw * 1.5 - 0.05) * (1 - 0.7 * Math.max(ou, oh)), oh: oh * (1 - ou), ou,
    ih: clamp(both(s, 'mouthStretch') * 1.4 - 0.1) * 0.6, ee: smile * clamp(jaw * 3) * 0.4,
    blinkLeft: Math.max(lid(s.eyeBlinkLeft ?? 0), own), blinkRight: Math.max(lid(s.eyeBlinkRight ?? 0), own),
    smile, angry: clamp(both(s, 'browDown') * 1.4 - 0.15), up: clamp((s.browInnerUp ?? 0) * 1.4 - 0.05),
    sad: clamp(both(s, 'mouthFrown') * 1.5 - 0.2), wide: clamp(both(s, 'eyeWide') * 1.7), pitch,
  };
  // How the lips are held: how far open, how rounded, how much of the teeth shows.
  const open = clamp(jaw * 1.75 - 0.05), round = Math.max(clamp(pucker * 1.3 - 0.3), clamp(funnel * 2.2 - 0.2));
  const teeth = Math.max(clamp((both(s, 'mouthUpperUp') + both(s, 'mouthLowerDown')) * 0.9 - 0.12), over(both(s, 'mouthStretch'), 0.2, 0.7));
  const laugh = smile * soft(Math.max(open, teeth * 0.7), 0.06, 0.34), bare = soft(teeth, 0.15, 0.65) * (1 - soft(open, 0.25, 0.6));
  const plain = (1 - round) * (1 - laugh) * (1 - bare), far = over(open, 0.45, 1);
  e.lips = {
    laugh: (1 - round) * laugh * (1 - 0.45 * open), bare: (1 - round) * (1 - laugh) * bare,
    talk: plain * (open < 0.45 ? open / 0.45 : 1 - far), wide: plain * far + (1 - round) * laugh * 0.5 * open,
    purse: round * (1 - soft(open, 0.04, 0.26)), small: round * soft(open, 0.04, 0.26) * (1 - soft(open, 0.3, 0.7)), oval: round * soft(open, 0.3, 0.7),
    corners: 1 - 0.75 * Math.max(round, laugh * (1 - round)), open,
  };
  return e;
}

const MMD = {
  まばたき: (e) => Math.min(e.blinkLeft, e.blinkRight), ウィンク: (e) => Math.max(e.blinkLeft - e.blinkRight, 0), ウィンク右: (e) => Math.max(e.blinkRight - e.blinkLeft, 0),
  あ: (e) => e.aa, い: (e) => e.ih, う: (e) => e.ou, え: (e) => e.ee, お: (e) => e.oh,
  にこり: (e) => e.smile, 口角上げ: (e) => e.smile, 怒り: (e) => e.angry, 上: (e) => e.up, 困る: (e) => e.sad, びっくり: (e) => e.wide,
};

const shut = (e) => Math.min(e.blinkLeft, e.blinkRight);
const awake = (e) => 1 - Math.max(e.blinkLeft, e.blinkRight);
const ZENLESS = {
  // Lids go by way of half closed.
  Fac_Eye_Close: (e) => clamp(2 * shut(e) - 1), Fac_Eye_HalfClose: (e) => 1 - Math.abs(2 * shut(e) - 1),
  Fac_Eye_L_Wink: (e) => e.blinkLeft - shut(e), Fac_Eye_R_Wink: (e) => e.blinkRight - shut(e),
  Fac_Eye_L_Open: (e, s) => over(s.eyeWideLeft, 0.03, 0.55) * (1 - e.blinkLeft), Fac_Eye_R_Open: (e, s) => over(s.eyeWideRight, 0.03, 0.55) * (1 - e.blinkRight),
  Fac_Eye_LowlidUp: (e, s) => Math.max(over(both(s, 'eyeSquint'), 0.15, 0.6), e.smile * 0.55) * awake(e),
  // The upper lids go along with the eyes.
  Fac_Eye_MidDown: (e) => over(e.pitch, 0.02, 0.26) * awake(e), Fac_Eye_MidUp: (e) => over(-e.pitch, 0.02, 0.22) * awake(e),
  Fac_Eye_Angry: (e) => e.angry, Fac_Eye_Sad: (e) => Math.max(e.sad, e.up * 0.6),
  Fac_Mth_AaTalk: (e) => e.lips.talk, Fac_Mth_Aa1: (e) => e.lips.wide, Fac_Mth_Laugh2: (e) => e.lips.laugh, Fac_Mth_Ii: (e) => e.lips.bare,
  Fac_Mth_Uu: (e) => e.lips.purse, Fac_Mth_UuOo: (e) => e.lips.small, Fac_Mth_Oo: (e) => e.lips.oval,
  Fac_Mth_L_Up: (e, s) => over(s.mouthSmileLeft, 0.06, 0.7) * e.lips.corners, Fac_Mth_R_Up: (e, s) => over(s.mouthSmileRight, 0.06, 0.7) * e.lips.corners,
  Fac_Mth_L_Out: (e, s) => over(s.mouthSmileLeft, 0.2, 0.9) * e.lips.corners, Fac_Mth_R_Out: (e, s) => over(s.mouthSmileRight, 0.2, 0.9) * e.lips.corners,
  Fac_Mth_L_Down: (e, s) => over(s.mouthFrownLeft, 0.06, 0.5), Fac_Mth_R_Down: (e, s) => over(s.mouthFrownRight, 0.06, 0.5),
  Fac_Mth_L_In: (e, s) => over(s.mouthPressLeft, 0.2, 0.8) * 0.7 * (1 - e.lips.open), Fac_Mth_R_In: (e, s) => over(s.mouthPressRight, 0.2, 0.8) * 0.7 * (1 - e.lips.open),
  Fac_Mth_Left: (e, s) => over(Math.max(s.mouthLeft ?? 0, s.jawLeft ?? 0), 0.08, 0.5), Fac_Mth_Right: (e, s) => over(Math.max(s.mouthRight ?? 0, s.jawRight ?? 0), 0.08, 0.5),
  Fac_Mth_Up: (e, s) => over(Math.max(s.mouthShrugUpper ?? 0, s.mouthShrugLower ?? 0), 0.15, 0.7) * 0.6, Fac_Mth_Down: (e) => e.lips.open * 0.3,
};

const plain = (name) => name.replace(/^.*[.:]/, '').replace(/[_\s-](l|left)$/i, 'Left').replace(/[_\s-](r|right)$/i, 'Right').replace(/[^a-z\u3040-\u9fff]/gi, '').toLowerCase();

// Returns what sets the face, `set(shapes, { yaw, pitch, own })`, or null when it is rigid.
export function createExpressions({ model, vrm }) {
  const manager = vrm?.expressionManager;
  if (manager) {
    const has = (n) => !!manager.getExpression(n);
    const exact = new Map(manager.expressions.map((x) => [plain(x.expressionName), x.expressionName]));
    const bones = !!vrm.humanoid?.getRawBoneNode('leftEye'); // eyes that turn need no expression to look aside
    return {
      count: manager.expressions.length,
      set(s, how = {}) {
        const e = simple(s, how);
        const put = (n, v) => has(n) && manager.setValue(n, v);
        if (!bones) {
          put('lookLeft', clamp((how.yaw ?? 0) / 0.42)); put('lookRight', clamp(-(how.yaw ?? 0) / 0.42));
          put('lookDown', clamp((how.pitch ?? 0) / 0.3)); put('lookUp', clamp(-(how.pitch ?? 0) / 0.3));
        }
        if (exact.has('jawopen')) {
          for (const [key, value] of Object.entries(s)) { const n = exact.get(plain(key)); if (n) manager.setValue(n, /^eyeBlink/.test(key) ? Math.max(value, how.own ?? 0) : value); }
          return;
        }
        for (const n of ['aa', 'ih', 'ou', 'ee', 'oh']) put(n, e[n]);
        if (has('blinkLeft') && has('blinkRight')) { put('blinkLeft', e.blinkLeft); put('blinkRight', e.blinkRight); } else put('blink', shut(e));
        put('happy', e.smile * 0.6); put('angry', e.angry * 0.7); put('sad', e.sad * 0.6); put('surprised', e.wide * 0.6);
      },
    };
  }
  const targets = []; // { mesh, index, key }
  model.traverse((mesh) => {
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary ?? {})) targets.push({ mesh, index, key: plain(name) });
  });
  if (!targets.length) return null;
  const known = Object.fromEntries(Object.entries({ ...MMD, ...ZENLESS }).map(([k, f]) => [plain(k), f]));
  const presets = { aa: (e) => e.aa, a: (e) => e.aa, ih: (e) => e.ih, i: (e) => e.ih, ou: (e) => e.ou, u: (e) => e.ou, ee: (e) => e.ee, e: (e) => e.ee, oh: (e) => e.oh, o: (e) => e.oh,
    blink: shut, blinkleft: (e) => e.blinkLeft, blinkright: (e) => e.blinkRight, mouthopen: (e) => e.aa, smile: (e) => e.smile };
  return {
    count: targets.length,
    set(s, how = {}) {
      const byKey = Object.fromEntries(Object.entries(s).map(([k, v]) => [k.toLowerCase(), /^eyeBlink/.test(k) ? Math.max(v, how.own ?? 0) : v]));
      const e = simple(s, how);
      for (const { mesh, index, key } of targets) {
        const value = byKey[key] ?? known[key]?.(e, s) ?? presets[key]?.(e);
        if (value !== undefined) mesh.morphTargetInfluences[index] = value;
      }
    },
  };
}
