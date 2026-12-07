/* ============================================================================
 * Parallax — úložiště telefonu: nastavení (localStorage) a galerie sérií (IndexedDB, max. 8, JPEG)
 * Když prohlížeč IndexedDB nepustí (soukromé okno, zablokovaná data), galerie funguje jen v paměti stránky.
 * ========================================================================== */
const MAX_SERIES = 8;                        // stejně velká je kruhová paměť v RAM foťáku
const KEY_PREFIX = 'parallax.';              // v3.7: projekt se přejmenoval z WiggleCam na Parallax
const LEGACY_PREFIX = 'wigglecam.';          // klíče starších verzí: přejmenují se jednou při načtení (legacyMigrate níže), nic se neztratí
const SETTINGS_KEY = KEY_PREFIX + 'settings.v3';
const PIN_KEY = KEY_PREFIX + 'pin';
const NEXTNO_KEY = KEY_PREFIX + 'nextno';
const CALIB_KEY = KEY_PREFIX + 'calib.v1';   // kopie kalibrace z foťáku (zdroj pravdy je foťák)
const GALLERY_DB = 'parallax', LEGACY_GALLERY_DB = 'wigglecam';

function lsGet(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* úložiště může být zablokované */ } }
// v3.7: přejmenování klíčů parallax.* -> parallax.* (nastavení, PIN, číslování, kalibrace, "už stažené" série).
// Nový klíč má přednost (kdyby už existoval, starý se jen smaže). Úložiště může být zablokované => tiše nic.
function legacyMigrate() {
  try {
    const keys = ['settings.v3', 'pin', 'nextno', 'calib.v1'].map((k) => LEGACY_PREFIX + k);
    if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf(LEGACY_PREFIX) === 0 && keys.indexOf(k) < 0) keys.push(k); }
    }
    let moved = 0;
    keys.forEach((k) => {
      const v = localStorage.getItem(k);
      if (v === null) return;
      const nk = KEY_PREFIX + k.slice(LEGACY_PREFIX.length);
      if (localStorage.getItem(nk) === null) localStorage.setItem(nk, v);
      localStorage.removeItem(k); moved++;
    });
    return moved;
  } catch (e) { return 0; }
}
legacyMigrate();
function loadSettings() { try { return JSON.parse(lsGet(SETTINGS_KEY, '{}')) || {}; } catch (e) { return {}; } }
function saveSettingsObj(o) { lsSet(SETTINGS_KEY, JSON.stringify(o)); }
function nextSeriesNo() { const n = parseInt(lsGet(NEXTNO_KEY, '1'), 10) || 1; lsSet(NEXTNO_KEY, String(n + 1)); return n; }

const gdb = { db: null, mem: [], persistent: false };
// v3.5: do IndexedDB patří jen data série. Pole začínající "_" jsou pomocná za běhu (např. _url = adresa blob: náhledu, platná jen do zavření stránky);
// dřív se ukládala také a po novém otevření prohlížeče ukazovala na neexistující náhled (rozbité obrázky v galerii).
function seriesToRecord(item) { const r = {}; Object.keys(item).forEach((k) => { if (k.charAt(0) !== '_') r[k] = item[k]; }); return r; }
// načtený záznam: odstraní pomocná pole, která uložila starší verze (v3.3/v3.4) => galerie se po aktualizaci sama uzdraví
function seriesFromRecord(rec) { Object.keys(rec).forEach((k) => { if (k.charAt(0) === '_') delete rec[k]; }); return rec; }
function idbReq(req) { return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); }); }
// v3.7: galerie starší verze (databáze "parallax") se při prvním otevření nové databáze "parallax" do ní zkopíruje; stará se smaže,
// jen když se kopie povedla. Když stará neexistuje, nevytvoří se (vytváření se v onupgradeneeded zruší).
function gdbMigrateLegacy(db) {
  return new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(LEGACY_GALLERY_DB); } catch (e) { resolve(0); return; }
    req.onupgradeneeded = () => { try { req.transaction.abort(); } catch (e) { /* nic */ } };
    req.onerror = () => resolve(0);
    req.onblocked = () => resolve(0);
    req.onsuccess = async () => {
      const old = req.result; let n = 0, okCopy = false;
      try {
        if (old.objectStoreNames.contains('series')) {
          const all = await idbReq(old.transaction('series', 'readonly').objectStore('series').getAll());
          if (all.length) {
            const tx = db.transaction('series', 'readwrite'), st = tx.objectStore('series');
            all.forEach((r) => st.put(seriesToRecord(r)));
            okCopy = await new Promise((r2) => { tx.oncomplete = () => r2(true); tx.onerror = () => r2(false); tx.onabort = () => r2(false); });
            n = okCopy ? all.length : 0;
          } else okCopy = true;
        } else okCopy = true;
      } catch (e) { okCopy = false; }
      try { old.close(); } catch (e) { /* nic */ }
      if (okCopy) { try { indexedDB.deleteDatabase(LEGACY_GALLERY_DB); } catch (e) { /* nic */ } }
      resolve(n);
    };
  });
}
function gdbOpen() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) { resolve(false); return; }
    let req, fresh = false;
    try { req = indexedDB.open(GALLERY_DB, 1); } catch (e) { resolve(false); return; }
    req.onupgradeneeded = (ev) => { fresh = !ev || !ev.oldVersion; const db = req.result; if (!db.objectStoreNames.contains('series')) db.createObjectStore('series', { keyPath: 'key' }); };
    req.onsuccess = async () => { gdb.db = req.result; gdb.persistent = true; if (fresh) { try { gdb.migrated = await gdbMigrateLegacy(gdb.db); } catch (e) { /* nic */ } } resolve(true); };
    req.onerror = () => resolve(false);
    req.onblocked = () => resolve(false);
  });
}
async function gdbAll() {
  if (!gdb.db) return gdb.mem.slice();
  const all = await idbReq(gdb.db.transaction('series', 'readonly').objectStore('series').getAll());
  return all.map(seriesFromRecord);
}
async function gdbPut(item) {
  const rec = seriesToRecord(item);
  if (!gdb.db) { const i = gdb.mem.findIndex((x) => x.key === rec.key); if (i >= 0) gdb.mem[i] = rec; else gdb.mem.push(rec); return; }
  await idbReq(gdb.db.transaction('series', 'readwrite').objectStore('series').put(rec));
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
