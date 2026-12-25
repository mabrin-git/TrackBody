// Remembers settings and the last character on this computer.
const KEY = 'dvoynik';
const DEFAULTS = {
  mode: 'over', mirror: true, erase: true, blur: 0.45, size: 1, steadiness: 0.5, colour: 'blue', framing: 'full', swinging: true, touching: true, camera: '', panel: true,
  robot: false, look: 'toon', // what the character that comes with the app looks like, and whether the robot is on instead
};

export const settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY) ?? '{}')); } catch { /* start afresh */ }

export function save(changes) {
  Object.assign(settings, changes);
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private window: works without */ }
}

function database() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(KEY, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('character');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function use(mode, work) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const request = work(db.transaction('character', mode).objectStore('character'));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

// `character`: { files: File[], fixed?, look? }
export const keepCharacter = (character) => use('readwrite', (s) => s.put(character, 'last')).catch((e) => console.warn('the character was not saved', e));
export const lastCharacter = () => use('readonly', (s) => s.get('last')).catch(() => null);
export const forgetCharacter = () => use('readwrite', (s) => s.delete('last')).catch(() => {});
