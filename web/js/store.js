// Persistent settings, recent files, signatures, bookmarks (localStorage, always wrapped).
const K = { settings: 'folio.settings', recents: 'folio.recents', sigs: 'folio.sigs', draft: 'folio.draft.' };

function read(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}
function write(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; }
}

const DEFAULTS = {
  theme: 'system',        // system | light | dark
  pageTheme: 'normal',    // normal | night | sepia
  scrollMode: 'vertical', // vertical | horizontal | page
  keepAwake: true,
  rememberPage: true,
  hlColor: '#FFD60A',
  penColor: '#E5484D',
  penWidth: 3,
  textColor: '#111111',
  textSize: 16,
  shapeColor: '#E5484D',
  shapeWidth: 3,
};
export const settings = Object.assign({}, DEFAULTS, read(K.settings, {}));
export function saveSettings() { write(K.settings, settings); }

let recents = read(K.recents, []);
export const getRecents = () => recents.slice().sort((a, b) => b.opened - a.opened);
export function findRecent(id) { return recents.find((r) => r.id === id); }
export function upsertRecent(entry) {
  const i = recents.findIndex((r) => r.id === entry.id);
  if (i >= 0) recents[i] = Object.assign(recents[i], entry); else recents.push(entry);
  const dropped = [];
  if (recents.length > 40) {
    const sorted = getRecents();
    sorted.slice(40).forEach((r) => dropped.push(r));
    recents = sorted.slice(0, 40);
  }
  if (!write(K.recents, recents)) {
    // storage full: drop thumbnails and retry
    recents.forEach((r) => { delete r.thumb; });
    write(K.recents, recents);
  }
  return dropped;
}
export function removeRecent(id) {
  recents = recents.filter((r) => r.id !== id);
  write(K.recents, recents);
  try { localStorage.removeItem(K.draft + id); } catch (e) { /* ignore */ }
}
export const recentIds = () => recents.map((r) => r.id);

export const getSigs = () => read(K.sigs, []);
export function saveSigs(list) { return write(K.sigs, list.slice(0, 6)); }

export function saveDraft(id, data) { if (data == null) { try { localStorage.removeItem(K.draft + id); } catch (e) { /* */ } return true; } return write(K.draft + id, data); }
export function loadDraft(id) { return read(K.draft + id, null); }
