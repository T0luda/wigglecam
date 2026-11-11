/* ============================================================================
 * WiggleCam 3D — klient foťáku (ESP32-S3 master, Wi-Fi AP 192.168.4.1; v dev serveru ho simuluje /api/*)
 * Foťák se ovládá jen fyzickou spouští; aplikace snímky stahuje, maže a ukládá do něj kalibraci.
 *   GET  /api/status      stav (baterie, paměť, číslo poslední série, verze)
 *   GET  /api/series      seznam sérií v foťáku (nejnovější první)
 *   GET  /api/frame?s=ID&i=0..3   jeden snímek (JPEG)
 *   POST /api/delete?s=ID|all     smazání (vyžaduje PIN)
 *   GET/POST /api/calib   kalibrace modulu a čočky (zápis vyžaduje PIN)
 *   POST /api/wifi        změna názvu a hesla Wi-Fi (PIN)          POST /update   firmware .bin (PIN)
 * PIN majitele se nikdy nevkládá do webapky; zadává ho člověk (z krabice / sériového výpisu) a pamatuje si ho jen tento telefon.
 * ========================================================================== */
const _qs = new URLSearchParams(location.search || '');
const IS_ON_ESP = location.hostname === '192.168.4.1';
const DEFAULT_CAM = 'http://192.168.4.1';
const cam = { base: _qs.has('esp') ? _qs.get('esp') : (IS_ON_ESP ? '' : DEFAULT_CAM), connected: false, status: null, series: [], pin: lsGet(PIN_KEY, ''), failures: 0, timer: null, calib: null };

async function camFetch(path, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 5000);
  try {
    const o = Object.assign({}, options || {}, { signal: ctrl.signal });
    o.headers = Object.assign({}, o.headers || {}, cam.pin ? { 'X-PIN': cam.pin } : {});
    return await fetch(cam.base + path, o);
  } finally { clearTimeout(timer); }
}
async function camJson(path, options, timeoutMs) {
  const r = await camFetch(path, options, timeoutMs);
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
async function camProbeSameOrigin() {                 // stránka z dev serveru nebo z foťáku: stejný původ umí /api/status
  if (!/^https?:$/.test(location.protocol) || cam.base !== DEFAULT_CAM || _qs.has('esp')) return false;
  try {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 1500);
    const r = await fetch('/api/status', { signal: ctrl.signal }); clearTimeout(t);
    if (!r.ok) return false;
    const s = await r.json();
    if (s && typeof s.seq === 'number') { cam.base = ''; return true; }
  } catch (e) { /* není tu foťák */ }
  return false;
}
async function camStatus() {
  try {
    const s = await camJson('/api/status', {}, 3000);
    cam.status = s; cam.connected = true; cam.failures = 0;
    if (s.simulated && s.dev_pin && !cam.pin) { cam.pin = s.dev_pin; lsSet(PIN_KEY, cam.pin); }   // jen dev server si PIN napoví sám
    return s;
  } catch (e) {
    cam.failures++; if (cam.failures >= 2) cam.connected = false;
    return null;
  }
}
async function camListSeries() { const j = await camJson('/api/series', {}, 5000); cam.series = (j && j.series) || []; return cam.series; }
async function camGetFrame(sid, i) {
  const r = await camFetch('/api/frame?s=' + encodeURIComponent(sid) + '&i=' + i, {}, 20000);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.blob();
}
async function camDelete(which) {
  const r = await camFetch('/api/delete?s=' + encodeURIComponent(which), { method: 'POST' }, 15000);
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
}
async function camGetCalib() { try { const c = await camJson('/api/calib', {}, 4000); cam.calib = c && c.v ? c : null; } catch (e) { cam.calib = null; } return cam.calib; }
async function camPostCalib(obj) {
  const r = await camFetch('/api/calib', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) }, 8000);
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  cam.calib = obj;
}
async function camPostWifi(ssid, pass) {
  const r = await camFetch('/api/wifi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ssid: ssid, pass: pass }) }, 8000);
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
}
function camOta(blob, name, onProgress) {            // vrací Promise<{ ok, status, text }>
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', cam.base + '/update');
    xhr.setRequestHeader('X-PIN', cam.pin || '');
    xhr.timeout = 180000;
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable && onProgress) onProgress(ev.loaded / ev.total); };
    xhr.onload = () => resolve({ ok: xhr.status === 200 && /OK/.test(xhr.responseText || ''), status: xhr.status, text: (xhr.responseText || '').slice(0, 80) });
    xhr.onerror = () => resolve({ ok: false, status: 0, text: 'network' });
    xhr.ontimeout = () => resolve({ ok: false, status: -1, text: 'timeout' });
    const fd = new FormData(); fd.append('firmware', blob, name || 'firmware.bin');
    xhr.send(fd);
  });
}
async function validateFirmwareFile(blob) {          // vrací kód chyby nebo null
  if (blob.size < 64 * 1024) return 'small';
  if (blob.size > 3 * 1024 * 1024) return 'big';
  const first = new Uint8Array(await blob.slice(0, 1).arrayBuffer())[0];
  if (first !== 0xE9) return 'magic';
  return null;
}
