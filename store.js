/* ============================================================================
 * WiggleCam 3D — úložiště telefonu: nastavení (localStorage) a galerie sérií (IndexedDB, max. 8, JPEG)
 * Když prohlížeč IndexedDB nepustí (soukromé okno, zablokovaná data), galerie funguje jen v paměti stránky.
 * ========================================================================== */
const MAX_SERIES = 8;                        // stejně velká je kruhová paměť v RAM foťáku
const SETTINGS_KEY = 'wigglecam.settings.v3';
const PIN_KEY = 'wigglecam.pin';
const NEXTNO_KEY = 'wigglecam.nextno';
const CALIB_KEY = 'wigglecam.calib.v1';      // kopie kalibrace z foťáku (zdroj pravdy je foťák)

function lsGet(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* úložiště může být zablokované */ } }
function loadSettings() { try { return JSON.parse(lsGet(SETTINGS_KEY, '{}')) || {}; } catch (e) { return {}; } }
function saveSettingsObj(o) { lsSet(SETTINGS_KEY, JSON.stringify(o)); }
function nextSeriesNo() { const n = parseInt(lsGet(NEXTNO_KEY, '1'), 10) || 1; lsSet(NEXTNO_KEY, String(n + 1)); return n; }

const gdb = { db: null, mem: [], persistent: false };
function idbReq(req) { return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); }); }
function gdbOpen() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) { resolve(false); return; }
    let req;
    try { req = indexedDB.open('wigglecam', 1); } catch (e) { resolve(false); return; }
    req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains('series')) db.createObjectStore('series', { keyPath: 'key' }); };
    req.onsuccess = () => { gdb.db = req.result; gdb.persistent = true; resolve(true); };
    req.onerror = () => resolve(false);
    req.onblocked = () => resolve(false);
  });
}
async function gdbAll() {
  if (!gdb.db) return gdb.mem.slice();
  return idbReq(gdb.db.transaction('series', 'readonly').objectStore('series').getAll());
}
async function gdbPut(item) {
  if (!gdb.db) { const i = gdb.mem.findIndex((x) => x.key === item.key); if (i >= 0) gdb.mem[i] = item; else gdb.mem.push(item); return; }
  await idbReq(gdb.db.transaction('series', 'readwrite').objectStore('series').put(item));
}
async function gdbDelete(key) {
  if (!gdb.db) { gdb.mem = gdb.mem.filter((x) => x.key !== key); return; }
  await idbReq(gdb.db.transaction('series', 'readwrite').objectStore('series').delete(key));
}

// JPEG z plátna napříč prohlížeči (toBlob; OffscreenCanvas.convertToBlob; v Node testech toBuffer)
function canvasToJpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) { canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', quality); return; }
    if (canvas.convertToBlob) { canvas.convertToBlob({ type: 'image/jpeg', quality: quality }).then(resolve, reject); return; }
    if (canvas.toBuffer) { resolve(new Blob([canvas.toBuffer('image/jpeg', Math.round(quality * 100))], { type: 'image/jpeg' })); return; }
    reject(new Error('no jpeg encoder'));
  });
}
