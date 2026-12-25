// Ties the window together: camera -> tracker -> solver -> character -> picture.
import { Tracker } from './tracking/tracker.js';
import { Solver, mirrorPose } from './avatar/solver.js';
import { Avatar } from './avatar/avatar.js';
import { Flow, fade } from './avatar/flow.js';
import { boneName } from './avatar/humanoid.js';
import { createDouble } from './avatar/double.js';
import { loadCharacter, droppedFiles } from './load/files.js';
import { View } from './scene/view.js';
import { Pace } from './scene/pace.js';
import { Camera } from './camera.js';
import { settings, save, keepCharacter, lastCharacter, forgetCharacter } from './store.js';

const $ = (id) => document.getElementById(id);
const { body } = document;
const view = new View($('view'));
const camera = new Camera($('camera'));
const tracker = new Tracker(new URL('..', import.meta.url).href);
const solver = new Solver();
const flow = new Flow();
const pace = new Pace();

let avatar = null;
let live = false;
let seenAt = -Infinity; // when a person was last in the picture, ms
let pose = null;
let modelsReady = null;
let shown = null; // the pose the character has taken up

/* Words */

const CAMERA_TROUBLE = {
  NotAllowedError: 'Доступ к камере закрыт. Откройте «Параметры Windows», раздел «Конфиденциальность и безопасность», затем «Камера», и разрешите доступ классическим приложениям.',
  NotFoundError: 'Камера не найдена. Подключите её и нажмите кнопку ещё раз.',
  NotReadableError: 'Камера занята другой программой. Закройте Zoom, Discord, OBS или вкладку с видеозвонком и нажмите кнопку ещё раз.',
};
const FILE_TROUBLE = {
  archive: (kind) => `Архив .${kind} приложение не откроет. Распакуйте его и перетащите сюда всю папку.`,
  format: (kind) => `Файл .${kind} не подойдёт. На Sketchfab при скачивании выберите вариант GLB или glTF.`,
  'no-model': () => 'Здесь нет модели персонажа. Нужен файл .glb, .gltf, .vrm или .fbx либо архив .zip с ним.',
  'broken-zip': () => 'Архив повреждён или скачался не до конца. Скачайте его ещё раз.',
  'too-big': () => 'Файл слишком большой: больше полутора гигабайт приложение не откроет.',
  draco: () => 'Модель сжата способом Draco, его приложение не читает. Скачайте вариант glTF или FBX.',
  broken: () => 'Файл не открылся: он повреждён или записан с ошибками. Попробуйте другой вариант загрузки, например GLB вместо FBX.',
  incomplete: (name) => `Не хватает файла ${name}. Перетащите весь архив или папку целиком.`,
  'no-skeleton': () => 'У этой модели нет скелета, поэтому двигаться она не сможет. На Sketchfab у подходящих моделей в описании указано «Rigged».',
  'not-human': () => 'У этой модели не получилось найти голову и руки.',
};

let toastTimer = 0;
function toast(text, seconds = 6) {
  $('toast').textContent = text;
  $('toast').hidden = !text;
  clearTimeout(toastTimer);
  if (text && seconds) toastTimer = setTimeout(() => { $('toast').hidden = true; }, seconds * 1000);
}

/* The character */

// The one that may come with the app, exactly as it was downloaded from Sketchfab. The
// published folder goes without it, because it belongs to the makers of a game.
const EVELYN = { file: 'character/evelyn-chevalier-zzz.zip', name: 'Evelyn Chevalier', credit: 'Alexandra (ansaldotoys2), CC\u00a0BY\u00a04.0', soft: ['Skn_L_Chest', 'Skn_R_Chest'] };
let hasEvelyn = false;
let origin = ''; // of the character on the stage: 'app', 'user' or 'robot'

function putOn(next, from) {
  avatar?.dispose();
  avatar = next;
  origin = from;
  view.scene.add(avatar.root);
  avatar.setSwinging(settings.swinging);
  avatar.setTouching(settings.touching);
  $('name').textContent = avatar.name;
  const other = from === 'app' || !hasEvelyn ? 'robot' : 'app';
  $('back').value = other;
  $('back').textContent = other === 'app' ? 'Вернуть Evelyn' : 'Сменить на робота';
  $('back').hidden = other === from;
  $('credit').textContent = avatar.source.credit ? `Автор модели: ${avatar.source.credit}` : '';
  $('credit').hidden = !avatar.source.credit;
  $('swinging-row').hidden = !avatar.canSwing;
  $('touching-row').hidden = !avatar.touch;
  $('toon-row').hidden = !avatar.looks;
  $('toon').checked = avatar.looks?.look === 'toon';
  avatar.aim(live && pose ? pose : avatar.idles(0));
  avatar.rig.move(1);
  view.dirty = true;
}

const putOnDouble = () => putOn(new Avatar(createDouble()), 'robot');

async function openEvelyn({ quietly = false } = {}) {
  let file;
  try {
    const answer = await fetch(EVELYN.file);
    if (!answer.ok) throw new Error(`${EVELYN.file}: ${answer.status}`);
    file = new File([await answer.blob()], 'evelyn.zip');
  } catch (e) {
    console.error(e);
    hasEvelyn = false;
    return false;
  }
  return openCharacter([file], { ...EVELYN, look: settings.look, from: 'app', quietly });
}

let opening = false;
const waitingFiles = []; // what was dropped while another character was still opening
// Resolves to whether the character is on the stage. `quietly`: nobody asked for it
// just now, so it says nothing and stands back for whatever was opened before it.
async function openCharacter(files, options = {}) {
  if (!files.length) return false;
  const video = files.length === 1 && files[0].type.startsWith('video/') ? files[0] : null;
  if (video) { startCamera({ file: video }); return false; }
  const { name, look, credit, soft, from = 'user', quietly = false } = options;
  if (quietly && avatar) return true;
  if (opening) { if (!quietly) waitingFiles.splice(0, 2, files, options); return false; }
  let { fixed } = options;
  opening = true;
  toast(from === 'app' ? 'Одеваю Evelyn…' : quietly ? 'Одеваю вашего персонажа…' : 'Открываю файл…', 0);
  await new Promise((r) => { setTimeout(r, 30); }); // let the message appear first
  let source = null;
  try {
    source = await loadCharacter(files, name);
    source.credit ||= credit;
    let next;
    try {
      next = new Avatar(source, { fixed, soft });
    } catch (e) {
      if (e.code !== 'not-human' || quietly) throw e;
      fixed = await askForBones(e.bones, fixed);
      if (!fixed) { toast(''); return false; }
      source = await loadCharacter(files, name); // a fresh copy: the first one was taken apart
      next = new Avatar(source, { fixed, soft });
    }
    if (look) next.looks?.set(look);
    putOn(next, from);
    if (from === 'user' && !quietly) keepCharacter({ files: [...files], name, fixed, look: next.looks?.look });
    const lost = source.missing.filter((n) => /\.(png|jpe?g|webp|tga|bmp|dds|psd|tif)$/i.test(n));
    if (lost.length && !quietly) toast(`Рядом с моделью не нашлось картинок: ${lost.slice(0, 3).join(', ')}${lost.length > 3 ? ` и ещё ${lost.length - 3}` : ''}. Перетащите весь архив или папку целиком.`, 12);
    else if (!quietly) toast(live ? `${next.name} уже повторяет за вами` : `${next.name} на сцене. Включите камеру`, 4);
    else toast('');
    return true;
  } catch (e) {
    console.error(e);
    source?.dispose?.();
    if (quietly) { toast(''); if (from === 'user') forgetCharacter(); } else toast((FILE_TROUBLE[e.code] ?? FILE_TROUBLE.broken)(e.detail), 14);
    return false;
  } finally {
    opening = false;
    if (waitingFiles.length) openCharacter(...waitingFiles.splice(0));
  }
}

const BONES = [['head', 'Голова'], ['hips', 'Таз'], ['leftHand', 'Левая кисть'], ['rightHand', 'Правая кисть'], ['leftLowerArm', 'Левый локоть'], ['rightLowerArm', 'Правый локоть'],
  ['leftUpperArm', 'Левое плечо'], ['rightUpperArm', 'Правое плечо'], ['leftFoot', 'Левая стопа'], ['rightFoot', 'Правая стопа'], ['leftLowerLeg', 'Левое колено'], ['rightLowerLeg', 'Правое колено'],
  ['leftUpperLeg', 'Левое бедро'], ['rightUpperLeg', 'Правое бедро']];

// The last resort for a skeleton that neither names nor shape explain.
function askForBones(bones, known = {}) {
  toast('');
  const depth = (b) => { let n = 0; for (let p = b.parent; p; p = p.parent) if (bones.includes(p)) n++; return n; };
  const list = $('bone-list');
  list.replaceChildren(...BONES.map(([key, title]) => {
    const label = document.createElement('label');
    const select = document.createElement('select');
    select.name = key;
    select.required = ['head', 'leftHand', 'rightHand'].includes(key);
    select.append(new Option('не выбрано', ''), ...bones.map((b) => new Option(`${'\u2003'.repeat(Math.min(depth(b), 8))}${boneName(b)}`, boneName(b))));
    select.value = known?.[key] ?? '';
    label.append(title, select);
    return label;
  }));
  const dialog = $('bones');
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const chosen = Object.fromEntries([...list.querySelectorAll('select')].filter((s) => s.value).map((s) => [s.name, s.value]));
      resolve(dialog.returnValue === 'ok' ? chosen : null);
    }, { once: true });
  });
}

/* The camera */

let prepared = 0;
function loadModels() {
  modelsReady ??= tracker.load((part) => { prepared = part; sayPreparing(); }).catch((e) => { modelsReady = null; throw e; });
  return modelsReady;
}

// The very first start prepares the graphics card, which takes some ten seconds.
let waiting = false;
function sayPreparing() {
  if (waiting) $('start').textContent = `Готовлю слежение, ${Math.round(prepared * 100)} %`;
}

async function startCamera({ id = settings.camera, file = null } = {}) {
  const button = $('start');
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  button.textContent = 'Включаю…';
  $('trouble').hidden = true;
  try {
    if (file) await camera.play(file); else await camera.start(id);
    waiting = true;
    if (prepared < 1) sayPreparing();
    await loadModels();
    solver.reset();
    flow.reset();
    pose = null;
    seenAt = -Infinity;
    view.backdrop.forget();
    tracker.follow($('camera'));
    setLive(true);
    if (!file) save({ camera: camera.id ?? '' });
    fillCameras();
  } catch (e) {
    console.error(e);
    camera.stop();
    setLive(false);
    const text = file ? 'Это видео не воспроизводится. Попробуйте файл .mp4 или .webm.'
      : CAMERA_TROUBLE[e.name] ?? `Камера не включилась. Перезапустите приложение, а если не поможет, компьютер. (${e.message})`;
    $('trouble').textContent = text;
    $('trouble').hidden = false;
  } finally {
    waiting = false;
    button.removeAttribute('aria-busy');
    button.textContent = 'Включить камеру';
  }
}

function stopCamera() {
  tracker.stop();
  camera.stop();
  setLive(false);
}

function setLive(on) {
  live = view.live = on;
  body.dataset.state = on ? 'live' : 'start';
  if (!on) togglePanel(true, false);
  setMode(on ? settings.mode : 'stage', false);
  $('fps').textContent = '';
}

camera.onlost = () => {
  stopCamera();
  $('trouble').textContent = 'Камера отключилась. Проверьте провод и нажмите кнопку ещё раз.';
  $('trouble').hidden = false;
};

async function fillCameras() {
  const list = await camera.list();
  $('cameras').replaceChildren(...list.map((c) => new Option(c.label, c.id)), ...(camera.id === 'file' ? [new Option('Видео из файла', 'file')] : []), new Option('Открыть видео…', 'open'));
  $('cameras').value = camera.id ?? '';
}

/* From the tracker to the character */

const swatch = Object.assign(document.createElement('canvas'), { width: 8, height: 8 }).getContext('2d', { willReadFrequently: true });
let lightAt = 0;
let lastRoom = null;
// Looks at a tiny copy of the picture now and then: for the light on the
// character, and to notice that the camera has been moved.
function readRoom(frame, time) {
  if (time - lightAt < 900) return;
  lightAt = time;
  swatch.drawImage(frame, 0, 0, 8, 8);
  const { data } = swatch.getImageData(0, 0, 8, 8);
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += data[i + k];
  view.light(sum.map((v) => v / 64 / 255));
  let changed = 0;
  for (let i = 0; lastRoom && i < data.length; i += 4) if (Math.abs(data[i] - lastRoom[i]) + Math.abs(data[i + 1] - lastRoom[i + 1]) + Math.abs(data[i + 2] - lastRoom[i + 2]) > 45) changed++;
  if (changed > 32) view.backdrop.forget();
  lastRoom = data;
}

tracker.onframe = ({ frame, mask, time }) => {
  const seconds = time / 1000;
  const found = solver.update(tracker, seconds);
  if (found) {
    seenAt = performance.now();
    pose = settings.mirror ? mirrorPose(found) : found;
    flow.push(pose, seconds, seenAt / 1000);
  }
  if (view.wantsPicture) { readRoom(frame, time); view.setFrame(frame, mask); } else frame.close();
};
tracker.onerror = (e) => { console.error(e); toast('Слежение остановилось. Выключите камеру и включите её снова.', 12); };

const COMING = 0.7, GOING = 1.1; // seconds in which the character takes over from idling, and goes back to it
let before = performance.now();
let along = 0; // how far the character has gone over from idling to what the person does
function draw(now) {
  requestAnimationFrame(draw);
  const due = pace.due(now);
  const passed = now - before;
  const over = view.mode === 'over';
  const present = live && performance.now() - seenAt < 600;
  // Next to the person themselves the character moves in step with the camera; where
  // they are painted out it moves as smoothly as the display allows.
  const inStep = over && !view.backdrop.erasing;
  if (inStep ? !view.dirty : !due) {
    // Nothing new yet. Drawn again all the same, or a laptop's graphics chip has so little
    // to do that it slows down and up again, and stops every picture for half a second.
    if (due && live) view.render(0);
    return;
  }
  before = now;
  const dt = Math.min(passed / 1000, 0.1);
  if (avatar) {
    if (over) {
      shown = inStep ? pose : flow.at(now / 1000);
      avatar.root.visible = present && !!shown?.shoulders;
      along = present ? 1 : 0;
      if (avatar.root.visible) { avatar.aim(shown); avatar.rig.move(1); avatar.placeOver(shown, settings.size, dt); }
      view.backdrop.covered = avatar.root.visible; // nobody is painted out unless the character stands in for them
    } else {
      avatar.root.visible = true;
      view.backdrop.covered = present; // the character is there instead of them
      along = Math.min(Math.max(along + (present ? dt / COMING : -dt / GOING), 0), 1);
      const theirs = along > 0 ? flow.at(now / 1000) : null, share = along * along * (3 - 2 * along);
      const own = share < 1 || !theirs ? avatar.idles(dt) : null;
      if (!own) avatar.idle.reset();
      shown = !theirs ? own : own ? fade(theirs, share) : theirs;
      avatar.aim(shown, { alone: true, other: theirs && own, share: 1 - share });
      avatar.rig.move(1);
      avatar.placeOnStage(shown, dt);
    }
    if (avatar.root.visible) avatar.swing(dt);
  }
  view.render(dt);
}

// Most webcams take fewer pictures a second when there is little light.
let measured = null, saidDark = false;
function mindTheLight(at, came) {
  if (saidDark || camera.id === 'file' || document.hidden) { measured = null; return; }
  measured ??= { at: at + 2500, came: null };
  if (at < measured.at) return;
  measured.came ??= came;
  const seconds = (at - measured.at) / 1000;
  if (seconds < 5) return;
  const rate = Math.round((came - measured.came) / seconds);
  measured = null;
  if (rate >= 18 || !tracker.body) return;
  saidDark = true;
  toast(`Камера снимает медленно: ${rate} кадр/с. Включите свет поярче, и движения станут точнее`, 9);
}

let told = { at: 0, came: 0, done: 0 };
setInterval(() => {
  if (!live) { pace.rest(); measured = null; return; }
  const at = performance.now(), { left, right, face, frame: came, answers: done } = tracker;
  mindTheLight(at, came);
  if (at - told.at < 2000) pace.adapt(came - told.came, done - told.done, (at - told.at) / 1000, at);
  told = { at, came, done };
  $('sees-body').classList.toggle('yes', !!tracker.body);
  $('sees-face').classList.toggle('yes', !!face);
  $('sees-hands').classList.toggle('yes', !!(left || right));
  const fps = Math.round(tracker.fps);
  $('fps').textContent = fps ? `${fps} кадр/с` : '';
}, 400);

/* Controls */

// Painting someone out, and leaving them in focus, takes knowing where they are.
function watchRoom() {
  const over = view.mode === 'over', room = view.colour === 'room';
  view.backdrop.erasing = over ? settings.erase : room;
  view.backdrop.blurring = settings.blur;
  tracker.wantMask = view.wantsPicture && (view.backdrop.erasing || settings.blur > 0);
  $('blur-row').hidden = !over && !room;
  view.dirty = true;
}

function setMode(mode, remember = true) {
  if (remember) { save({ mode }); toast(''); }
  view.setMode(mode);
  body.dataset.view = mode;
  for (const radio of document.querySelectorAll('[name="mode"]')) radio.checked = radio.value === mode;
  watchRoom();
  if (!avatar) return;
  avatar.stance.reset();
  if (pose && live && mode === 'over') { avatar.aim(pose); avatar.rig.move(1); avatar.placeOver(pose, settings.size); }
  avatar.settle();
}

function togglePanel(on, remember = true) {
  if (remember) save({ panel: on });
  body.classList.toggle('bare', !on);
  $('show').hidden = on;
  const box = $('slate').getBoundingClientRect();
  view.inset = on && innerWidth > 720 ? box.right : 0;
  document.documentElement.style.setProperty('--inset', `${view.inset}px`);
}

const onRadio = (name, use) => document.querySelectorAll(`[name="${name}"]`).forEach((r) => r.addEventListener('change', () => r.checked && use(r.value)));
const check = (name, value) => document.querySelectorAll(`[name="${name}"]`).forEach((r) => { r.checked = r.value === value; });

$('start').addEventListener('click', () => startCamera());
$('stop').addEventListener('click', stopCamera);
document.querySelectorAll('[data-act="open"]').forEach((b) => b.addEventListener('click', () => $('file').click()));
$('file').addEventListener('change', () => { openCharacter([...$('file').files]); $('file').value = ''; });
$('video-file').addEventListener('change', () => { const [file] = $('video-file').files; $('video-file').value = ''; if (file) startCamera({ file }); });
$('back').addEventListener('click', async () => {
  forgetCharacter();
  save({ robot: $('back').value === 'robot' });
  toast('');
  if (settings.robot || !await openEvelyn()) putOnDouble();
});
$('hide').addEventListener('click', () => { togglePanel(false); toast('Вернуть панель: клавиша H. На весь экран: F11', 4); });
$('show').addEventListener('click', () => togglePanel(true));
$('cameras').addEventListener('change', () => {
  const id = $('cameras').value;
  if (id === 'open') { $('cameras').value = camera.id ?? ''; $('video-file').click(); } else if (id !== 'file') startCamera({ id });
});
$('straighten').addEventListener('click', () => { solver.straighten(); toast('Готово: ваша осанка сейчас считается прямой', 3); });

onRadio('mode', (v) => setMode(v));
onRadio('framing', (v) => { save({ framing: v }); view.frameUp(v); });
onRadio('colour', (v) => {
  save({ colour: v });
  view.setColour(v);
  watchRoom();
  if (v === 'room') { view.backdrop.forget(); toast('Отойдите из кадра на пару секунд, чтобы приложение запомнило комнату', 7); }
});
check('framing', settings.framing);
check('colour', settings.colour);
view.setColour(settings.colour);
view.frameUp(settings.framing, true);

const tie = (id, key, use) => {
  const input = $(id);
  const box = input.type === 'checkbox';
  if (box) input.checked = settings[key]; else input.value = settings[key];
  input.addEventListener(box ? 'change' : 'input', () => { save({ [key]: box ? input.checked : +input.value }); use?.(settings[key]); });
  use?.(settings[key], true);
};
tie('erase', 'erase', (on, first) => {
  watchRoom();
  if (on && !first) { view.backdrop.forget(); toast('Отойдите из кадра на пару секунд, чтобы приложение запомнило комнату', 7); }
});
tie('blur', 'blur', watchRoom);
tie('mirror', 'mirror', (on) => { view.mirror = on; view.dirty = true; flow.reset(); });
tie('swinging', 'swinging', (on) => avatar?.setSwinging(on));
tie('touching', 'touching', (on) => avatar?.setTouching(on));
tie('size', 'size');
tie('steadiness', 'steadiness', (v) => { solver.setSteadiness(v); flow.setHaste(1 - v); });
$('toon').addEventListener('change', async () => {
  const look = $('toon').checked ? 'toon' : 'real';
  avatar.looks?.set(look);
  view.dirty = true;
  if (origin === 'app') { save({ look }); return; }
  const last = await lastCharacter();
  if (last) keepCharacter({ ...last, look });
});

addEventListener('keydown', (e) => {
  if (e.code === 'F11') {
    e.preventDefault();
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen();
  }
  if (e.code !== 'KeyH' || e.ctrlKey || e.altKey || e.metaKey || !live || $('bones').open || /^(SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  togglePanel(body.classList.contains('bare'));
});
let stirTimer = 0;
addEventListener('pointermove', () => {
  body.classList.add('stir');
  clearTimeout(stirTimer);
  stirTimer = setTimeout(() => body.classList.remove('stir'), 1800);
});
addEventListener('resize', () => togglePanel(!body.classList.contains('bare'), false));
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (live) fillCameras(); });

let over = 0;
const carriesFiles = (e) => [...e.dataTransfer?.types ?? []].includes('Files');
addEventListener('dragenter', (e) => { if (carriesFiles(e)) { e.preventDefault(); over++; $('drop').hidden = false; } });
addEventListener('dragover', (e) => { if (carriesFiles(e)) e.preventDefault(); });
addEventListener('dragleave', (e) => { if (carriesFiles(e) && --over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('drop', async (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  over = 0;
  $('drop').hidden = true;
  const { files, name } = await droppedFiles(e.dataTransfer);
  openCharacter(files, { name });
});

/* Curtain up */

setLive(false);
requestAnimationFrame(draw);

// The character worn last time, else the one that comes with the app, else the robot.
const dressed = (async () => {
  hasEvelyn = await fetch(EVELYN.file).then((r) => { r.body?.cancel(); return r.ok; }, () => false);
  const last = await lastCharacter();
  if (last?.files?.length && await openCharacter(last.files, { ...last, quietly: true })) return;
  if (!settings.robot && hasEvelyn && await openEvelyn({ quietly: true })) return;
  if (!avatar) putOnDouble();
})();
// Tracking gets ready afterwards: on a new computer that keeps the graphics card
// busy for ten seconds, and the stage would stay empty for as long.
const ready = dressed.then(loadModels);
ready.catch((e) => console.error(e));

// "Двойник.exe --check <folder>": tells the window whether everything works here.
if (location.search === '?check') {
  const from = performance.now();
  const gl = view.renderer.getContext();
  ready.then(async () => {
    const milliseconds = Math.round(performance.now() - from);
    await new Promise((r) => { setTimeout(r, 500); });
    window.chrome.webview.postMessage({
      graphics: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
      models: Object.fromEntries(Object.entries(tracker.lanes).map(([n, l]) => [n, l.delegate])),
      depth: tracker.nets ? 'corrected' : 'as the models see it',
      milliseconds, character: avatar.name,
      cameras: (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length,
      secure: isSecureContext,
      outside: await fetch('https://example.com/').then((r) => `answered ${r.status}`, () => 'blocked'),
    });
  }).catch((e) => window.chrome.webview.postMessage({ failed: String(e) }));
}

// For the tests in tests/app.html.
window.dvoynik = { view, tracker, solver, flow, pace, camera, settings, get avatar() { return avatar; }, get pose() { return pose; }, get shown() { return shown; }, openCharacter, startCamera, stopCamera, setMode };
