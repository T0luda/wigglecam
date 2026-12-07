/* ============================================================================
 * Parallax — klient foťáku (ESP32-S3 master, Wi-Fi AP 192.168.4.1; v dev serveru ho simuluje /api/*)
 * Foťák se ovládá jen fyzickou spouští; aplikace snímky stahuje, maže a ukládá do něj kalibraci.
 *   GET  /api/status      stav (baterie, paměť, číslo poslední série, verze, wifi_left_s = za kolik s Wi-Fi sama zhasne)
 *   GET  /api/keepalive   prodlouží dobu do vypnutí Wi-Fi (tlačítko Prodloužit)
 *   GET  /api/series      seznam sérií v foťáku (nejnovější první)
 *   GET  /api/frame?s=ID&i=0..3   jeden snímek (JPEG)
 *   POST /api/delete?s=ID|all     smazání (vyžaduje PIN)
 *   GET/POST /api/calib   kalibrace modulu a čočky (zápis vyžaduje PIN)
 *   POST /api/wifi        změna názvu a hesla Wi-Fi (PIN)
 *   POST /update          firmware foťáku (hlavní modul, čočka 1) .bin (PIN); foťák se restartuje
 *   POST /update_slave?m=<maska 1-7>   firmware modulů čoček 2 až 4 .bin (PIN); foťák ho rozdá modulům po SPI, průběh v /api/status -> slave_ota, verze v slave_fw
 *   POST /api/slave_ota_cancel         zrušení aktualizace modulů (PIN)
 *   v3.7: POST /api/flash?on=0|1       blesk za běhu (PIN; volba se uloží ve foťáku), stav v /api/status -> flash { on, hw }
 *         POST /api/shoot?delay_s=0|3|10   vzdálená spoušť / samospoušť (PIN), POST /api/shoot?cancel=1 zruší odpočet; zbývá v /api/status -> countdown_s
 *         GET  /api/preview          jeden JPEG z čočky 1 (neukládá se, moduly se nebudí)
 *         /update a /update_slave kontrolují i režim napájení (POWER_MODE) proti druhé straně; ?mode=any = vědomé přepnutí režimu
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
// v3.5: prodloužení doby, po které foťák vypne Wi-Fi (dotaz na stav ji neprodlužuje, aby s otevřenou aplikací foťák vůbec usnul)
async function camKeepAlive() { return camJson('/api/keepalive', {}, 3000); }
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
// v3.7: blesk za běhu; vrací { ok, on, hw }
async function camFlash(on) { return camJson('/api/flash?on=' + (on ? 1 : 0), { method: 'POST' }, 6000); }
// v3.7: vzdálená spoušť: delayS 0 = hned, 3 nebo 10 = samospoušť (foťák pípá a bliká). 409 = foťák je zaneprázdněný.
async function camShoot(delayS) { return camJson('/api/shoot?delay_s=' + (delayS | 0), { method: 'POST' }, 6000); }
async function camShootCancel() { return camJson('/api/shoot?cancel=1', { method: 'POST' }, 6000); }
// v3.7: náhled z čočky 1 (Blob JPEG); 409 = foťák fotí nebo se aktualizuje, 503 = kamera nenaběhla
async function camPreview() {
  const r = await camFetch('/api/preview?t=' + Date.now(), {}, 10000);
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r.blob();
}
async function camPostWifi(ssid, pass) {
  const r = await camFetch('/api/wifi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ssid: ssid, pass: pass }) }, 8000);
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
}
// Firmware foťáku (hlavní modul, čočka 1): POST /update, foťák se po nahrání sám restartuje. Odpověď: 200 "OK"; 422 "BAD:<důvod>" (soubor není firmware foťáku:
// small | big | magic | not_app | chip | no_tag | mixed | kind | proto | mode); 403 špatný PIN, 429 zámek po sérii chyb, 409 foťák právě fotí nebo aktualizuje moduly.
// modeAny (v3.7) = režim napájení nekontrolovat (uživatel ho vědomě přepíná).
function camOta(blob, name, onProgress, modeAny) {            // vrací Promise<{ ok, status, text, err }>
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', cam.base + '/update' + (modeAny ? '?mode=any' : ''));
    xhr.setRequestHeader('X-PIN', cam.pin || '');
    xhr.timeout = 180000;
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable && onProgress) onProgress(ev.loaded / ev.total); };
    xhr.onload = () => { const text = (xhr.responseText || '').slice(0, 80), bad = /^BAD:([a-z_]+)/.exec(text); resolve({ ok: xhr.status === 200 && /OK/.test(text), status: xhr.status, text: text, err: bad ? bad[1] : null }); };
    xhr.onerror = () => resolve({ ok: false, status: 0, text: 'network', err: 'network' });
    xhr.ontimeout = () => resolve({ ok: false, status: -1, text: 'timeout', err: 'timeout' });
    const fd = new FormData(); fd.append('firmware', blob, name || 'firmware.bin');
    xhr.send(fd);
  });
}
// v3.6: firmware modulů čoček 2 až 4: POST /update_slave?m=<maska> (bit 0 = čočka 2, bit 1 = čočka 3, bit 2 = čočka 4). Foťák soubor nejdřív celý uloží do paměti
// a zkontroluje, teprve pak spustí aktualizaci modulů po SPI; odpověď přijde hned a průběh se čte z /api/status (slave_ota).
// Odpověď: 200 { ok:true, bytes, version, mask }; chyba { ok:false, err } (length | big | memory | mask | start | small | magic | not_app | chip | no_tag | mixed | kind | proto);
// 403 špatný PIN, 429 zámek (prostý text), 409 foťák je zaneprázdněný.
function camOtaSlaves(blob, name, mask, onProgress, modeAny) {      // vrací Promise<{ ok, status, err, version, bytes, text }>
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', cam.base + '/update_slave?m=' + (mask | 0) + (modeAny ? '&mode=any' : ''));
    xhr.setRequestHeader('X-PIN', cam.pin || '');
    xhr.timeout = 120000;
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable && onProgress) onProgress(ev.loaded / ev.total); };
    xhr.onload = () => {
      const text = (xhr.responseText || '').slice(0, 200); let j = null;
      try { j = JSON.parse(text); } catch (e) { /* prostý text: FORBIDDEN, LOCKED, BUSY */ }
      resolve({ ok: xhr.status === 200 && !!(j && j.ok), status: xhr.status, err: j && j.err ? String(j.err) : (xhr.status === 409 ? 'busy' : null), version: j && j.version ? String(j.version) : '', bytes: j && j.bytes ? j.bytes : 0, text: text });
    };
    xhr.onerror = () => resolve({ ok: false, status: 0, err: 'network', version: '', bytes: 0, text: 'network' });
    xhr.ontimeout = () => resolve({ ok: false, status: -1, err: 'timeout', version: '', bytes: 0, text: 'timeout' });
    const fd = new FormData(); fd.append('firmware', blob, name || 'firmware_slave.bin');
    xhr.send(fd);
  });
}
// Zrušení aktualizace modulů (PIN). Platí, dokud moduly nedostaly příkaz přepnout na nový firmware; pak se nic nestane.
async function camSlaveOtaCancel() {
  const r = await camFetch('/api/slave_ota_cancel', { method: 'POST' }, 6000);
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
}
// Kontrola souboru v telefonu, než se pošle (fwcheck.js zrcadlí kontrolu ve firmwaru). wantKind: 'M' = firmware foťáku, 'S' = firmware modulů čoček 2 až 4.
// wantMode (v3.7): režim napájení, který má soubor mít (0 / 1; 255 nebo nic = nekontrolovat).
// Vrací { err: null | 'small' | 'big' | 'magic' | 'not_app' | 'chip' | 'no_tag' | 'mixed' | 'kind' | 'proto' | 'mode' | 'read', kind, version, proto, mode, want, bytes }
// Příliš velký soubor se zkusí ještě přečíst (do 8 MB): firmware foťáku (1,3 MB) vybraný pro moduly (nejvýš 1280 kB) je nejčastější omyl a "soubor je příliš velký"
// by nevysvětlilo, že je to jen soubor pro druhou část. Přijetí souboru to neovlivňuje: nad mez se nikdy nic nepřijme.
async function inspectFirmwareFile(blob, wantKind, wantMode) {
  const wm = wantMode === undefined || wantMode === null ? 255 : wantMode;
  const max = wantKind === 'S' ? WcFwCheck.MAX_SLAVE : WcFwCheck.MAX_MASTER, res = (err, r) => ({ err: err, kind: r ? r.kind : '', version: r ? r.version : '?', proto: r ? r.proto : 0, mode: r ? r.mode : 255, want: wm, bytes: blob.size });
  if (blob.size < WcFwCheck.MIN_BYTES) return res('small');
  if (blob.size > 8 * 1024 * 1024) return res('big');
  let buf;
  try { buf = new Uint8Array(await blob.arrayBuffer()); } catch (e) { return res('read'); }
  const r = WcFwCheck.inspect(buf, wantKind, max, WcFwCheck.PROTO, wm);
  if (r.err === 'big') {
    const other = WcFwCheck.inspect(buf, wantKind, 0x7FFFFFFF, WcFwCheck.PROTO, wm);          // bez mezi velikosti: je to jen soubor druhého druhu?
    if (other.err === 'kind') return res('kind', other);
    return res('big', r);
  }
  return res(r.err === 'ok' ? null : r.err, r);
}
