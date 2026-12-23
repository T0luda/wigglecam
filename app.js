/* ============================================================================
 * Parallax — webapp v3.3: uživatelské rozhraní (engine.js = výpočty, camera.js = foťák, store.js = galerie, i18n.js = jazyky)
 * ========================================================================== */
const $ = (id) => document.getElementById(id);
const mainCanvas = $('mainCanvas');
const mainCtx = mainCanvas.getContext('2d');
const loupeContainer = $('loupeContainer');
const loupeCtx = $('loupeCanvas').getContext('2d');
const pivotMarker = $('pivotMarker');

const ui = {
  screen: 'studio', gallery: [], activeKey: null, saveFmt: 'gif', dirty: true, lastShownFrame: -1, dragging: false,
  toastTimer: null, simBusy: false, saveBusy: false, pulling: false, fw: null, fwSending: false, sfw: null, sfwVer: '', sfwSending: false, sfwCancelling: false, sfwMsg: '', calibTarget: null, rigPending: null, lensCalK1: 0, thumbCanvases: [], persistTimer: null,
  openToken: 0, pivotJob: 0, pivotBusy: false, pivotProg: 0
};
const GEAR_TEETH = 8;
const SFW_MODS = 3;                                       // firmware modulů (v3.6): moduly 0 až 2 = čočky 2 až 4
const SFW_AFTER_COMMIT = [5, 6, 7];                       // chyby, které mohou nastat až po příkazu k přepnutí na nový firmware (WO_COMMIT, WO_NO_BOOT, WO_OLD_VERSION v slave_ota.h)

// ==========================================================================
// 0. POMOCNÉ: toast, texty, ikony
// ==========================================================================
// sticky = oznámení o probíhající práci (zůstane, dokud ho nezavolá hideToast); ostatní po chvíli samy zmizí
function toast(msg, isErr, sticky) {
  const el = $('toast'); el.textContent = msg; el.classList.toggle('err', !!isErr); el.classList.remove('hidden');
  clearTimeout(ui.toastTimer); if (!sticky) ui.toastTimer = setTimeout(() => el.classList.add('hidden'), isErr ? 5200 : 3200);
}
function hideToast() { clearTimeout(ui.toastTimer); $('toast').classList.add('hidden'); }
// v3.5: vlastní potvrzovací okno místo confirm() (ve vložených prohlížečích / WebView některých aplikací confirm() vrací false, takže mazání nešlo).
// askConfirm(text, popisek tlačítka, nebezpečná akce?) -> Promise<boolean>; Esc, klepnutí vedle nebo "Zrušit" = false
function askConfirm(msg, okLabel, danger) {
  return new Promise((resolve) => {
    const box = $('confirmBox'); if (!box) { resolve(false); return; }
    const prevFocus = document.activeElement;
    $('confirmText').textContent = msg; $('confirmOk').textContent = okLabel || t('ok'); $('confirmCancel').textContent = t('cancel');
    $('confirmOk').classList.toggle('btn-danger', !!danger); $('confirmOk').classList.toggle('btn-primary', !danger);
    box.classList.remove('hidden');
    const done = (v) => {
      box.classList.add('hidden');
      $('confirmOk').removeEventListener('click', onOk); $('confirmCancel').removeEventListener('click', onNo); box.removeEventListener('click', onBg); document.removeEventListener('keydown', onKey, true);
      if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (e) { /* nic */ } }
      resolve(v);
    };
    const onOk = () => done(true), onNo = () => done(false), onBg = (e) => { if (e.target === box) done(false); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    $('confirmOk').addEventListener('click', onOk); $('confirmCancel').addEventListener('click', onNo); box.addEventListener('click', onBg); document.addEventListener('keydown', onKey, true);
    $('confirmCancel').focus();
  });
}
function setProg(id, frac) { const bar = $(id); if (!bar) return; bar.style.width = Math.round(100 * Math.max(0, Math.min(1, frac))) + '%'; bar.parentNode.classList.toggle('on', frac > 0 && frac < 1); }
function nextTick() { return new Promise((r) => setTimeout(r, 0)); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function fmtNum(v, d) { return (Math.round(v * Math.pow(10, d)) / Math.pow(10, d)).toFixed(d).replace('.', getLang() === 'cs' ? ',' : '.'); }
function fmtDate(ts) { const d = new Date(ts), p = (n) => String(n).padStart(2, '0'); return d.getDate() + '. ' + (d.getMonth() + 1) + '. ' + p(d.getHours()) + ':' + p(d.getMinutes()); }
function fmtBytes(b) { return b > 1048576 ? fmtNum(b / 1048576, 1) + ' MB' : Math.round(b / 1024) + ' kB'; }
function makeGearPath() {                                        // osmizubé kolečko jako jedna cesta (symbol ozubeného kola)
  const cx = 12, cy = 12, ro = 9.6, ri = 7.1, n = GEAR_TEETH, pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, w = Math.PI / n;
    [[a - w * 0.82, ri], [a - w * 0.5, ro], [a + w * 0.5, ro], [a + w * 0.82, ri]].forEach(([ang, r]) => pts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]));
  }
  return 'M' + pts.map((p) => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join('L') + 'Z';
}
$('gearPath').setAttribute('d', makeGearPath());
function setSlider(id, value, min, max) { const el = $(id); el.value = value; const lo = parseFloat(el.min !== undefined && el.min !== '' ? el.min : min), hi = parseFloat(el.max !== undefined && el.max !== '' ? el.max : max); el.style.setProperty('--p', (100 * (value - lo) / (hi - lo)) + '%'); }
function sliderFill(el) { const lo = parseFloat(el.min || 0), hi = parseFloat(el.max || 100); el.style.setProperty('--p', (100 * (parseFloat(el.value) - lo) / (hi - lo)) + '%'); }

// ==========================================================================
// 1. NASTAVENÍ (ukládá se do prohlížeče)
// ==========================================================================
function saveSettings() {
  saveSettingsObj({
    lang: getLang(), look: state.lookPreset, filmLook: state.filmLook, filmStrength: state.filmStrength, studioFmt: ui.studioFmt || 'gif',
    fps: state.fps, hold: state.holdMs, ktMode: state.ktMode, autoMult: state.autoMult,
    keystone: Math.round(state.keystoneStrength * 100), k1ui: Math.round(-state.k1User * 100), hfov: state.hfov,
    autoCrop: state.autoCrop, equalize: state.equalize, rigOn: state.rigOn, gifSize: state.gifSize, saveFmt: ui.saveFmt,
    vidLen: state.vidLen, vidAspect: state.vidAspect, ktShape: state.ktShape,
    autoPull: $('chkAutoPull').checked, espBase: (cam.base === DEFAULT_CAM || cam.base === '') ? '' : cam.base
  });
}
state.gifSize = 720;
state.vidLen = 3; state.vidAspect = '4:3';          // v3.7: video pro sociální sítě: délka (s; 0 = jedna smyčka) a poměr stran
const VID_ASPECTS = { '4:3': 4 / 3, '4:5': 4 / 5, '9:16': 9 / 16 };
function applySettings(sv) {
  if (LOOK_PRESETS[sv.look]) applyLookValues(sv.look);
  if (FILM_LOOKS[sv.filmLook]) state.filmLook = sv.filmLook;
  if (typeof sv.filmStrength === 'number') state.filmStrength = Math.max(0, Math.min(100, sv.filmStrength));
  if (sv.studioFmt === 'gif' || sv.studioFmt === 'mp4') ui.studioFmt = sv.studioFmt;
  if (typeof sv.fps === 'number') state.fps = Math.max(4, Math.min(30, sv.fps));
  if (typeof sv.hold === 'number') state.holdMs = Math.max(0, Math.min(600, sv.hold));
  if (sv.ktMode === 'auto' || sv.ktMode === 'manual') state.ktMode = sv.ktMode;
  if (typeof sv.autoMult === 'number') state.autoMult = Math.max(0, Math.min(5, sv.autoMult));
  if (typeof sv.keystone === 'number') state.keystoneStrength = Math.max(0, Math.min(1.8, sv.keystone / 100));
  if (typeof sv.k1ui === 'number') setK1FromUi(Math.max(-30, Math.min(30, sv.k1ui)));
  if (typeof sv.hfov === 'number') state.hfov = Math.max(40, Math.min(140, sv.hfov));
  if (typeof sv.autoCrop === 'boolean') state.autoCrop = sv.autoCrop;
  if (typeof sv.equalize === 'boolean') state.equalize = sv.equalize;
  if (typeof sv.rigOn === 'boolean') state.rigOn = sv.rigOn;
  if ([480, 720, 1080, 1440].indexOf(sv.gifSize) >= 0) state.gifSize = sv.gifSize;
  if ([0, 3, 5, 10].indexOf(sv.vidLen) >= 0) state.vidLen = sv.vidLen;
  if (VID_ASPECTS[sv.vidAspect]) state.vidAspect = sv.vidAspect;
  if (sv.ktShape === 'classic' || sv.ktShape === 'phys') state.ktShape = sv.ktShape;
  if (sv.saveFmt === 'gif' || sv.saveFmt === 'mp4' || sv.saveFmt === 'jpg') ui.saveFmt = sv.saveFmt;
  if (typeof sv.autoPull === 'boolean') $('chkAutoPull').checked = sv.autoPull;
  if (!_qs.has('esp') && !IS_ON_ESP && typeof sv.espBase === 'string' && sv.espBase) cam.base = sv.espBase;
  state.lookPreset = LOOK_PRESETS[sv.look] ? sv.look : (sv.look === 'custom' ? 'custom' : state.lookPreset);
}

// ==========================================================================
// 2. VZHLEDOVÉ PRESETY (vždy boomerang) A NASTAVENÍ ⚙
// ==========================================================================
function applyLookValues(name) {
  const p = LOOK_PRESETS[name];
  state.lookPreset = name; state.fps = p.fps; state.holdMs = p.hold; state.autoMult = p.ks;
  state.keystoneStrength = p.ks * KS_MANUAL_PER_MULT / 100; setK1FromUi(p.k1);
}
function applyLook(name) {
  applyLookValues(name); syncControls(); rebuildWarpedCanvasesAndShifts(); requestRedraw(); saveSettings();
}
function markLookCustom() { state.lookPreset = 'custom'; renderLooks(); saveSettings(); requestRedraw(); }
function lookGlyph(p) {                                         // zigzag = jak dlouho se drží který snímek (plošinky na krajích = pauza)
  const base = 1000 / p.fps, seq = [0, 1, 2, 3, 2, 1], durs = seq.map((c) => base + ((c === 0 || c === 3) ? p.hold : 0));
  const total = durs.reduce((a, b) => a + b, 0), VW = 120, VH = 28, pad = 3, usable = VW - 2 * pad;
  const yOf = (c) => VH - 4 - c * ((VH - 8) / 3);
  let x = pad, d = '';
  seq.forEach((c, i) => {
    const w = usable * durs[i] / total * 0.82, y = yOf(c);
    d += (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1) + 'L' + (x + w).toFixed(1) + ' ' + y.toFixed(1);
    x += w + (usable - usable * 0.82) / seq.length;
  });
  return '<svg viewBox="0 0 ' + VW + ' ' + VH + '" preserveAspectRatio="none" aria-hidden="true"><path d="' + d + '"/></svg>';
}
function renderLooks() {
  const row = $('lookRow'); row.innerHTML = '';
  Object.keys(LOOK_PRESETS).forEach((name) => {
    const p = LOOK_PRESETS[name], b = document.createElement('button');
    b.type = 'button'; b.className = 'look' + (state.lookPreset === name ? ' on' : ''); b.id = 'look_' + name;
    b.setAttribute('role', 'option'); b.setAttribute('aria-selected', state.lookPreset === name ? 'true' : 'false');
    b.title = t('look_' + name + '_d');
    b.innerHTML = lookGlyph(p) + '<div class="nm">' + t('look_' + name) + '</div><div class="sub">' + t('lookSub', { fps: p.fps }) + (p.hold ? ', ' + t('lookHold', { ms: p.hold }) : '') + '</div>';
    b.addEventListener('click', () => applyLook(name));
    row.appendChild(b);
  });
}
function renderFilmLooks() {
  const row = $('filmRow'); if (!row) return;
  row.innerHTML = '';
  Object.keys(FILM_LOOKS).forEach((name) => {
    const f = FILM_LOOKS[name], b = document.createElement('button');
    b.type = 'button';
    b.className = 'film-pill' + (state.filmLook === name ? ' active' : '');
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', state.filmLook === name ? 'true' : 'false');
    b.textContent = f.label;
    b.addEventListener('click', () => {
      state.filmLook = name;
      if (name !== 'original' && state.filmStrength === 0) state.filmStrength = 65;
      invalidateWarpCache(); renderFilmLooks(); syncControls(); saveSettings(); requestRedraw();
    });
    row.appendChild(b);
  });
}
function syncControls() {                                       // stav -> posuvníky a popisky
  setSlider('fpsSlider', state.fps); $('fpsValText').textContent = state.fps + ' fps';
  if ($('filmStrengthSlider')) {
    const eff = state.filmLook === 'original' ? 0 : Math.round(state.filmStrength);
    setSlider('filmStrengthSlider', eff);
    if ($('filmStrengthVal')) $('filmStrengthVal').textContent = String(eff);
  }
  setSlider('holdSlider', state.holdMs); $('holdValText').textContent = state.holdMs + ' ms';
  setSlider('ktStrengthSlider', state.autoMult); $('ktStrengthVal').textContent = '× ' + fmtNum(state.autoMult, 1);
  const ks = Math.round(state.keystoneStrength * 100), k1 = Math.round(-state.k1User * 100);
  setSlider('keystoneSlider', ks); $('keystoneValText').textContent = ks + ' %';
  setSlider('lensK1Slider', k1); $('lensK1ValText').textContent = (k1 > 0 ? '+' : '') + k1 + ' %';
  setSlider('hfovSlider', state.hfov); $('hfovValText').textContent = Math.round(state.hfov) + '°';
  $('chkAutoCrop').checked = state.autoCrop; $('chkEqualize').checked = state.equalize; $('chkRig').checked = state.rigOn;
  $('gifSizeSelect').value = String(state.gifSize); $('vidLenSelect').value = String(state.vidLen); $('vidAspectSelect').value = state.vidAspect;
  $('ktShapeClassic').classList.toggle('active', state.ktShape === 'classic'); $('ktShapePhys').classList.toggle('active', state.ktShape === 'phys');
  $('ktAuto').classList.toggle('active', state.ktMode === 'auto'); $('ktManual').classList.toggle('active', state.ktMode === 'manual');
  $('ktAutoCtl').classList.toggle('hidden', state.ktMode !== 'auto'); $('ktManualCtl').classList.toggle('hidden', state.ktMode !== 'manual');
  $('ktHelp').textContent = t(state.ktMode === 'auto' ? 'ktAutoHelp' : 'ktManualHelp');
  $('btnLoopBoomerang').classList.toggle('active', state.loopMode === 'boomerang'); $('btnLoopForward').classList.toggle('active', state.loopMode === 'forward');
  if ($('btnLoopBoomerang2')) $('btnLoopBoomerang2').classList.toggle('active', state.loopMode === 'boomerang');
  if ($('btnLoopForward2')) $('btnLoopForward2').classList.toggle('active', state.loopMode === 'forward');
  if ($('exportFmtText')) $('exportFmtText').textContent = (ui.studioFmt || 'gif').toUpperCase();
  ['gif', 'mp4', 'jpg'].forEach((f) => $('saveFmt_' + f).classList.toggle('active', ui.saveFmt === f));
  renderLooks();
  renderFilmLooks();
}
if ($('filmStrengthSlider')) {
  $('filmStrengthSlider').addEventListener('input', (e) => {
    const v = parseInt(e.target.value, 10);
    state.filmStrength = v;
    if (state.filmLook === 'original' && v > 0) state.filmLook = 'classic400';
    sliderFill(e.target);
    if ($('filmStrengthVal')) $('filmStrengthVal').textContent = String(v);
    invalidateWarpCache(); renderFilmLooks(); saveSettings(); requestRedraw();
  });
}
$('fpsSlider').addEventListener('input', (e) => { state.fps = parseInt(e.target.value, 10); sliderFill(e.target); $('fpsValText').textContent = state.fps + ' fps'; markLookCustom(); });
$('holdSlider').addEventListener('input', (e) => { state.holdMs = parseInt(e.target.value, 10); sliderFill(e.target); $('holdValText').textContent = state.holdMs + ' ms'; markLookCustom(); });
$('ktAuto').addEventListener('click', () => { state.ktMode = 'auto'; syncControls(); rebuildWarpedCanvasesAndShifts(); markLookCustomKeep(); });
$('ktManual').addEventListener('click', () => { state.ktMode = 'manual'; syncControls(); rebuildWarpedCanvasesAndShifts(); markLookCustomKeep(); });
function markLookCustomKeep() { saveSettings(); requestRedraw(); }
$('ktStrengthSlider').addEventListener('input', (e) => { state.autoMult = parseFloat(e.target.value); sliderFill(e.target); $('ktStrengthVal').textContent = '× ' + fmtNum(state.autoMult, 1); scheduleRebuild(); markLookCustom(); });
$('keystoneSlider').addEventListener('input', (e) => { state.keystoneStrength = parseInt(e.target.value, 10) / 100; sliderFill(e.target); $('keystoneValText').textContent = e.target.value + ' %'; scheduleRebuild(); markLookCustom(); });
$('lensK1Slider').addEventListener('input', (e) => { const v = parseInt(e.target.value, 10); setK1FromUi(v); sliderFill(e.target); $('lensK1ValText').textContent = (v > 0 ? '+' : '') + v + ' %'; scheduleRebuild(); markLookCustom(); });
$('hfovSlider').addEventListener('input', (e) => { state.hfov = parseFloat(e.target.value); sliderFill(e.target); $('hfovValText').textContent = Math.round(state.hfov) + '°'; scheduleRebuild(); markLookCustomKeep(); updateViewerInfo(); });
$('chkAutoCrop').addEventListener('change', (e) => { state.autoCrop = e.target.checked; saveSettings(); requestRedraw(); });
$('chkEqualize').addEventListener('change', (e) => { state.equalize = e.target.checked; reapplyFrames(); saveSettings(); });
$('chkRig').addEventListener('change', (e) => { state.rigOn = e.target.checked; reapplyFrames(); saveSettings(); });
$('gifSizeSelect').addEventListener('change', (e) => { state.gifSize = parseInt(e.target.value, 10); saveSettings(); });
$('vidLenSelect').addEventListener('change', (e) => { state.vidLen = parseInt(e.target.value, 10) || 0; saveSettings(); });
$('vidAspectSelect').addEventListener('change', (e) => { if (VID_ASPECTS[e.target.value]) state.vidAspect = e.target.value; saveSettings(); });
$('ktShapeClassic').addEventListener('click', () => { state.ktShape = 'classic'; syncControls(); rebuildWarpedCanvasesAndShifts(); markLookCustomKeep(); });
$('ktShapePhys').addEventListener('click', () => { state.ktShape = 'phys'; syncControls(); rebuildWarpedCanvasesAndShifts(); markLookCustomKeep(); });
$('btnResetSettings').addEventListener('click', () => { applyLook('party'); state.ktMode = 'auto'; state.ktShape = 'classic'; state.hfov = cam.calib && cam.calib.hfov ? cam.calib.hfov : SIM_HFOV_DEG; state.autoCrop = true; state.equalize = true; state.rigOn = true; state.gifSize = 720; state.vidLen = 3; state.vidAspect = '4:3'; syncControls(); reapplyFrames(); saveSettings(); toast(t('toastReset')); });
document.querySelectorAll('.btn-nudge').forEach((btn) => {
  btn.addEventListener('click', () => {
    const camIdx = parseInt($('selectNudgeCam').value, 10);
    if (camIdx === REF_CAM || !state.rawFrames.length) return;
    state.rawMatchedPoints[camIdx].x -= parseInt(btn.dataset.dx, 10); state.rawMatchedPoints[camIdx].y -= parseInt(btn.dataset.dy, 10);
    rebuildWarpedCanvasesAndShifts();
  });
});
$('btnResetNudge').addEventListener('click', () => { if (state.rawFrames.length) findRedPointAcross4Frames(state.pivotPoint.x, state.pivotPoint.y); });
$('manualStepSlider').addEventListener('input', (e) => {
  const stepX = parseFloat(e.target.value); sliderFill(e.target); $('stepDxLabel').textContent = fmtNum(stepX, 1) + ' px';
  if (!state.rawFrames.length) return;
  for (let c = 0; c < 4; c++) if (c !== REF_CAM) state.rawMatchedPoints[c].x = state.pivotPoint.x + (c - REF_CAM) * stepX;
  rebuildWarpedCanvasesAndShifts();
});

// ==========================================================================
// 3. GALERIE SÉRIÍ (IndexedDB, JPEG) A OTEVŘENÍ SÉRIE V ENGINU
// ==========================================================================
function activeItem() { return ui.gallery.find((g) => g.key === ui.activeKey) || null; }
function sortGallery() { ui.gallery.sort((a, b) => b.no - a.no); }
function thumbUrl(item) { if (!item._url && item.thumb) item._url = URL.createObjectURL(item.thumb); return item._url || ''; }
function drawImageCover(ctx, img, w, h) {
  const iw = img.width, ih = img.height, imgRatio = iw / ih, winRatio = w / h;
  let sx = 0, sy = 0, sw = iw, sh = ih;
  if (imgRatio > winRatio) { sw = ih * winRatio; sx = (iw - sw) / 2; } else { sh = iw / winRatio; sy = (ih - sh) / 2; }
  ctx.imageSmoothingEnabled = true; if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
}
async function decodeBlob(blob) {                                // EXIF otočení se respektuje; staré prohlížeče bez parametru dostanou fallback
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { return await createImageBitmap(blob); }
}
async function blobsToCanvases(blobs) {
  const out = [];
  for (const b of blobs) { const bmp = await decodeBlob(b); const c = createFrameCanvas(); drawImageCover(c.getContext('2d'), bmp, W, H); if (bmp.close) bmp.close(); out.push(c); }
  return out;
}
async function ensureJpeg(blob) {                                // foťák posílá JPEG; simulátor BMP => převést, ať je galerie malá
  if (blob.type === 'image/jpeg') return blob;
  const bmp = await decodeBlob(blob), c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0); if (bmp.close) bmp.close();
  return canvasToJpegBlob(c, 0.92);
}
async function makeThumb(canvas) {
  const c = document.createElement('canvas'); c.width = 320; c.height = 240;
  c.getContext('2d').drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, 320, 240);
  return canvasToJpegBlob(c, 0.8);
}
async function storeSeries(item) {
  ui.gallery.push(item); sortGallery();
  const dropped = [];
  while (ui.gallery.length > MAX_SERIES) {                      // nejstarší vypadne (stejně jako v kruhové paměti foťáku)
    const old = ui.gallery.pop(); dropped.push(pad3(old.no)); if (old._url) URL.revokeObjectURL(old._url);
    try { await gdbDelete(old.key); } catch (e) { /* nic */ }
  }
  try { await gdbPut(item); } catch (e) { toast(t('toastStoreFull'), true); }
  if (dropped.length) toast(t('toastEvicted', { list: dropped.join(', '), max: MAX_SERIES }), true);       // v3.5: dřív se mlčky smazala nejstarší
  renderGallery();
}
// v3.5: ruční přidání (nahrání fotek, ukázka) do plné galerie: nejdřív se zeptá, protože se smaže nejstarší série (z foťáku jde stáhnout znovu, nahrané fotky ne)
async function confirmRoomInGallery() {
  if (ui.gallery.length < MAX_SERIES) return true;
  const oldest = ui.gallery[ui.gallery.length - 1];
  return askConfirm(t('confirmGalleryFull', { max: MAX_SERIES, n: pad3(oldest.no) }), t('addAnyway'), true);
}
async function addSeriesFromCanvases(canvases, meta) {          // demo, nahrané fotky: plátna -> JPEG -> galerie -> otevřít
  const frames = [];
  for (const c of canvases) frames.push(await canvasToJpegBlob(c, 0.9));
  const item = { key: meta.key || (meta.src[0] + ':' + Date.now()), no: nextSeriesNo(), ts: Date.now(), src: meta.src, handheld: !!meta.handheld, frames: frames, thumb: await makeThumb(canvases[REF_CAM]), pivot: null, pivotMode: 'auto', sim: meta.sim || null };
  await storeSeries(item);
  await openSeries(item, canvases);
  return item;
}
async function openSeries(item, preloaded) {
  if (!item) return;
  const token = ++ui.openToken;                                  // novější otevření zruší dobíhající hledání bodu té předchozí série
  ui.activeKey = item.key;
  const canvases = preloaded || await blobsToCanvases(item.frames);
  if (token !== ui.openToken) return;
  state.handheld = !!item.handheld; state.pinnedFrame = null; state.seqPos = 0; state.lastTick = 0;
  setRawFrames(canvases, { rig: item.src === 'camera' });
  state.mode = 'play';
  let needSearch = false;
  if (item.pivotMode === 'manual' && item.pivot) { state.pivotMode = 'manual'; findRedPointAcross4Frames(item.pivot.x, item.pivot.y); }
  else {
    state.pivotMode = 'auto';
    const c = autoPivotCached(item);                            // v3.5: bod z minula (uložený u série) => otevření bez čekání
    if (c) { findRedPointAcross4Frames(c.x, c.y); ui.autoInfo = c; }
    else { findRedPointAcross4Frames(W / 2, H / 2); needSearch = true; }     // zatím střed, ať je hned co vidět; správný bod se dopočítá na pozadí
  }
  renderStrip(); updateViewerName(); updatePivotButtons(); renderGallery(); relabelDepthButtons(); requestRedraw();
  $('emptyState').classList.add('hidden');
  if (needSearch) ui.pivotPromise = runAutoPivot(item, token);   // na pozadí; testy a volající, kteří potřebují hotový bod, počkají na ui.pivotPromise
}
// Podpis vstupů hledání bodu: stejné snímky + stejná kalibrace modulu + stejný způsob focení => stejný bod (vyrovnání jasu bod nemění, hledá se v šedi originálu)
function pivotSig(item) {
  let rg = '-';
  try { if (state.rigOn && state.rig && item && item.src === 'camera') rg = JSON.stringify((state.rig.cams || []).map((c) => [c.dy, c.roll, c.scale].map((v) => Math.round((v || 0) * 1e4)))); } catch (e) { /* nic */ }
  return (state.handheld ? 'h' : 'r') + '|' + rg + '|v3';
}
function autoPivotCached(item) { const a = item && item.autoPivot; return a && a.sig === pivotSig(item) && typeof a.x === 'number' ? a : null; }
function setPivotBusy(on, frac) {
  ui.pivotBusy = on; ui.pivotProg = frac || 0;
  const bar = $('pivotProgBar'); if (bar) setProg('pivotProgBar', on ? Math.max(0.03, Math.min(0.97, ui.pivotProg)) : 1);
  updatePivotButtons();
}
function applyAutoPivot(p, item) {
  findRedPointAcross4Frames(p.x, p.y); ui.autoInfo = p;
  if (item) { item.autoPivot = { x: p.x, y: p.y, step: p.step, sig: pivotSig(item) }; persistActiveSoon(); }
  updatePivotButtons(); updateViewerInfo(); requestRedraw();
}
// Hledání bodu po částech (stránka nezamrzne), s ukazatelem postupu; zruší se, když se otevře jiná série nebo si uživatel vybere bod ručně.
async function runAutoPivot(item, token) {
  item = item || activeItem();
  const job = ++ui.pivotJob, myToken = token === undefined ? ui.openToken : token;
  const cancelled = () => job !== ui.pivotJob || myToken !== ui.openToken || state.pivotMode !== 'auto';
  setPivotBusy(true, 0);
  try {
    const p = await findAutoPivotAsync(state.grayFrames, { cancelled: cancelled, onProgress: (k, n) => setPivotBusy(true, k / n) });
    if (p && !cancelled()) applyAutoPivot(p, item);
  } finally { if (job === ui.pivotJob) setPivotBusy(false); }
}
function useAutoPivot(item) {                                    // tlačítko Auto a změna kalibrace: z paměti, jinak hledání
  const c = autoPivotCached(item);
  if (c) { ui.pivotJob++; setPivotBusy(false); applyAutoPivot(c, item); } else runAutoPivot(item);
}
function reapplyFrames() {                                      // změna vyrovnání jasu / kalibrace => znovu připravit snímky (a bod, jen když se změnily podklady)
  const item = activeItem(); if (!item || !state.sourceFrames.length) return;
  setRawFrames(state.sourceFrames, { rig: item.src === 'camera' });
  if (state.pivotMode === 'manual') findRedPointAcross4Frames(state.pivotPoint.x, state.pivotPoint.y);
  else { findRedPointAcross4Frames(state.pivotPoint.x, state.pivotPoint.y); useAutoPivot(item); }
  renderStrip(); requestRedraw();
}
function persistActiveSoon() { clearTimeout(ui.persistTimer); ui.persistTimer = setTimeout(() => { const it = activeItem(); if (it) gdbPut(it).catch(() => {}); }, 400); }
engineHooks.onMatch = function (r) {
  const it = activeItem();
  if (it) { it.pivot = { x: state.pivotPoint.x, y: state.pivotPoint.y }; it.pivotMode = state.pivotMode; persistActiveSoon(); }
  $('manualStepSlider').value = r.step; sliderFill($('manualStepSlider')); $('stepDxLabel').textContent = fmtNum(r.step, 1) + ' px';
};
engineHooks.onRebuild = function () { updateAlignmentLog(); updatePivotMarker(); updateViewerInfo(); requestRedraw(); };
async function deleteSeries(key) {
  const i = ui.gallery.findIndex((g) => g.key === key); if (i < 0) return;
  const [it] = ui.gallery.splice(i, 1); if (it._url) URL.revokeObjectURL(it._url);
  try { await gdbDelete(key); } catch (e) { /* nic */ }
  if (ui.activeKey === key) { if (ui.gallery.length) await openSeries(ui.gallery[0]); else clearViewer(); }
  renderGallery(); renderCamera();
}
function clearViewer() {
  ui.activeKey = null; ui.openToken++; ui.pivotJob++; setPivotBusy(false); state.rawFrames = []; state.rectifiedFrames = []; state.rectifiedRgba = []; state.sourceFrames = []; state.grayFrames = []; state.eqSig = ''; invalidateWarpCache();
  mainCtx.fillStyle = '#0d0e0f'; mainCtx.fillRect(0, 0, W, H);
  $('emptyState').classList.remove('hidden'); updateViewerName(); renderStrip(); pivotMarker.classList.add('hidden');
}
function renderGallery() {
  const grid = $('galleryGrid'); grid.innerHTML = '';
  ui.gallery.forEach((item) => {
    const card = document.createElement('div'); card.className = 'g-card' + (item.key === ui.activeKey ? ' on' : '');
    const open = document.createElement('button'); open.type = 'button'; open.className = 'g-open';
    open.innerHTML = '<span class="g-img"><img alt="" src="' + thumbUrl(item) + '"></span><div class="g-cap">' + t('viewerNo', { n: pad3(item.no) }) + '</div><div class="g-sub">' + fmtDate(item.ts) + ', ' + t('src_' + item.src) + '</div>';
    open.addEventListener('click', async () => { await openSeries(item); showScreen('studio'); });
    const x = document.createElement('button'); x.type = 'button'; x.className = 'g-x'; x.setAttribute('aria-label', t('delete'));
    x.innerHTML = '<svg class="ic"><use href="#i-trash"/></svg>';
    x.addEventListener('click', async (ev) => { ev.stopPropagation(); if (await askConfirm(t('confirmDelete', { n: pad3(item.no) }), t('delete'), true)) deleteSeries(item.key); });
    card.appendChild(open); card.appendChild(x); grid.appendChild(card);
  });
  $('galleryEmpty').classList.toggle('hidden', ui.gallery.length > 0);
  $('galleryCount').textContent = ui.gallery.length + ' / ' + MAX_SERIES + (ui.gallery.length >= MAX_SERIES ? ', ' + t('galFull') : '') + (gdb.persistent ? '' : ', ' + t('galMemOnly'));
  $('btnSaveAll').disabled = !ui.gallery.length || ui.saveBusy; $('btnSaveLast').disabled = !ui.gallery.length || ui.saveBusy;
  $('btnPullLast') && renderCamera();
}
function pad3(n) { return String(n).padStart(3, '0'); }

// ==========================================================================
// 4. HLEDÁČEK: vykreslení, lens-bar, proužek snímků, popisky
// ==========================================================================
function requestRedraw() { ui.dirty = true; }
function renderLoop(ts) {
  requestAnimationFrame(renderLoop);
  if (!state.rawFrames.length) return;
  if (state.mode === 'pivot') { mainCtx.clearRect(0, 0, W, H); mainCtx.drawImage(state.rawFrames[REF_CAM], 0, 0); return; }
  if (typeof document.hidden !== 'undefined' && document.hidden) return;
  const changed = advanceTimeline(ts);
  if (changed || ui.dirty) {
    ui.dirty = false;
    renderFrameCached(mainCtx, state.currentFrameIdx);          // v3.5: hotový snímek z předvykreslení (dřív 120 pásů při každé výměně snímku)
    updateLensBar();
  }
}
function updateLensBar() {
  const cur = state.currentFrameIdx; if (cur === ui.lastShownFrame) return;
  ui.lastShownFrame = cur;
  const dots = $('lensBar').children;
  for (let i = 0; i < 4; i++) { dots[i].classList.toggle('on', i === cur); dots[i].classList.toggle('end', i === 0 || i === 3); }
  for (let i = 0; i < ui.thumbCanvases.length; i++) ui.thumbCanvases[i].btn.classList.toggle('on', i === cur);
}
function buildStrip() {
  const strip = $('frameStrip'); strip.innerHTML = ''; ui.thumbCanvases = [];
  for (let i = 0; i < 4; i++) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'thumb'; b.setAttribute('aria-label', t('frameN', { n: i + 1 }));
    const c = document.createElement('canvas'); c.width = 128; c.height = 96; b.appendChild(c);
    b.addEventListener('click', () => { state.pinnedFrame = state.pinnedFrame === i ? null : i; ui.lastShownFrame = -1; updatePins(); requestRedraw(); });
    strip.appendChild(b); ui.thumbCanvases.push({ btn: b, canvas: c });
  }
}
function updatePins() {
  ui.thumbCanvases.forEach((th, i) => th.btn.classList.toggle('pin', state.pinnedFrame === i));
  $('stripMeta').textContent = state.sourceFrames.length ? (state.pinnedFrame === null ? t('stripPlay') : t('stripPinned', { n: state.pinnedFrame + 1 })) : '';
  if ($('btnFrameLeft')) $('btnFrameLeft').disabled = state.pinnedFrame === null || state.pinnedFrame <= 0 || state.sourceFrames.length < 4;
  if ($('btnFrameRight')) $('btnFrameRight').disabled = state.pinnedFrame === null || state.pinnedFrame >= 3 || state.sourceFrames.length < 4;
  if ($('btnFrameAuto')) $('btnFrameAuto').disabled = state.sourceFrames.length < 4;
  if ($('btnFrameFlip')) $('btnFrameFlip').disabled = state.sourceFrames.length < 4;
}
async function reorderActiveSeries(order) {
  const it = activeItem();
  if (!state.sourceFrames || state.sourceFrames.length !== 4) return;
  const newCanvases = order.map((i) => state.sourceFrames[i]);
  if (it && Array.isArray(it.frames) && it.frames.length === 4) {
    it.frames = order.map((i) => it.frames[i]);
    it.thumb = await makeThumb(newCanvases[REF_CAM]);
    if (it._url) { URL.revokeObjectURL(it._url); it._url = ''; }
    it.autoPivot = null;
    persistActiveSoon();
  }
  const prevPin = state.pinnedFrame;
  setRawFrames(newCanvases, { rig: it && it.src === 'camera' });
  state.pinnedFrame = prevPin === null ? null : order.indexOf(prevPin);
  if (state.pivotMode === 'manual') findRedPointAcross4Frames(state.pivotPoint.x, state.pivotPoint.y);
  else { findRedPointAcross4Frames(W / 2, H / 2); runAutoPivot(it); }
  renderStrip(); renderGallery(); requestRedraw();
}
if ($('btnFrameLeft')) $('btnFrameLeft').addEventListener('click', () => {
  const p = state.pinnedFrame; if (p === null || p <= 0) return;
  const ord = [0, 1, 2, 3]; [ord[p - 1], ord[p]] = [ord[p], ord[p - 1]]; reorderActiveSeries(ord);
});
if ($('btnFrameRight')) $('btnFrameRight').addEventListener('click', () => {
  const p = state.pinnedFrame; if (p === null || p >= 3) return;
  const ord = [0, 1, 2, 3]; [ord[p + 1], ord[p]] = [ord[p], ord[p + 1]]; reorderActiveSeries(ord);
});
if ($('btnFrameAuto')) $('btnFrameAuto').addEventListener('click', async () => {
  if (!state.sourceFrames || state.sourceFrames.length !== 4 || typeof autoOrderCanvases !== 'function') return;
  const r = autoOrderCanvases(state.sourceFrames);
  if (!r.ok) { toast(t('toastOrderUnsure'), true); return; }
  if (!r.reordered) { toast(t('toastOrderAlready')); return; }
  await reorderActiveSeries(r.order);
  toast(t('toastOrderFixed', { ord: r.order.map((i) => i + 1).join('→') }));
});
if ($('btnFrameFlip')) $('btnFrameFlip').addEventListener('click', () => reorderActiveSeries([3, 2, 1, 0]));
function renderStrip() {
  ui.thumbCanvases.forEach((th, i) => {
    const g = th.canvas.getContext('2d'); g.fillStyle = '#0d0e0f'; g.fillRect(0, 0, 128, 96);
    const src = state.sourceFrames[i]; if (src) g.drawImage(src, 0, 0, src.width, src.height, 0, 0, 128, 96);
  });
  updatePins(); ui.lastShownFrame = -1;
}
// v3.7: velký fázový rozptyl série (firmware ho ukládá k sérii): u pohybu mohou být duchové
const SPREAD_WARN_MS = 45;
function updateSpreadNote() {
  const it = activeItem(), ms = it && typeof it.spreadMs === 'number' ? it.spreadMs : null, el = $('spreadNote');
  const show = ms !== null && ms > SPREAD_WARN_MS;
  el.classList.toggle('hidden', !show); el.textContent = show ? t('spreadNote', { ms: fmtNum(ms, 0) }) : '';
}
function updateViewerName() { updateSpreadNote(); const it = activeItem(); $('viewerName').textContent = it ? t('viewerNo', { n: pad3(it.no) }) : ''; $('viewerName').classList.toggle('hidden', !it); }
function depthText() {                                           // odhad vzdálenosti bodu z kroku: Z = f * B / krok (jen pro pevný foťák s 20 mm roztečí)
  if (state.handheld) return '';
  const step = Math.abs(effectiveStep()) / S;
  if (!(step > 0.8)) return '';
  const f800 = 400 / Math.tan(state.hfov * Math.PI / 360), z = f800 * BASELINE_MM / step / 1000;
  return z > 6 ? '> 6 m' : '≈ ' + fmtNum(z, z < 1 ? 2 : 1) + ' m';
}
function updateViewerInfo() {
  if (!state.rawFrames.length) { $('viewerInfo').classList.add('hidden'); return; }
  const d = depthText(), el = $('viewerInfo'); el.classList.remove('hidden');
  el.textContent = t(state.pivotMode === 'auto' ? 'infoAuto' : 'infoManual') + (d ? ': ' + d : '');
}
function pivotNoteText() {
  if (state.matchNote === 'flat') return t('noteFlat'); if (state.matchNote === 'weak') return t('noteWeak'); if (state.matchNote === 'uneven') return t('noteUneven'); if (state.matchNote === 'ambiguous') return t('noteAmb');
  if (state.cropNote === 'small') return t('noteSmall');
  return '';
}
function updatePivotButtons() {
  $('btnPivotAuto').classList.toggle('active', state.pivotMode === 'auto'); $('btnPivotManual').classList.toggle('active', state.pivotMode === 'manual');
  const note = ui.pivotBusy ? '' : pivotNoteText();
  $('pivotHint').textContent = ui.pivotBusy ? t('pivotSearching') : (note || t(state.mode === 'pivot' ? 'hintDrag' : (state.pivotMode === 'auto' ? 'hintAuto' : 'hintManual')));
  $('pivotHint').style.color = note ? 'var(--warn)' : '';
}
function updateAlignmentLog() {
  const lines = state.rawMatchedPoints.map((rp, i) => {
    const wp = state.warpedMatchedPoints[i], sh = state.finalShifts[i];
    const sc = (i === REF_CAM) ? 'REF' : ('score ' + (rp.score >= 0 ? rp.score.toFixed(2) : 'n/a') + (rp.score < MIN_MATCH_SCORE ? ' !' : ''));
    return 'cam ' + (i + 1) + ': [' + rp.x.toFixed(2) + ',' + rp.y.toFixed(2) + '] -> W [' + wp.x.toFixed(2) + ',' + wp.y.toFixed(2) + '] -> shift [' + sh.dx.toFixed(2) + ', ' + sh.dy.toFixed(2) + '] | ' + sc;
  });
  lines.push('step ' + effectiveStep().toFixed(2) + ' px (HD) | theta3 ' + getCamTheta(3).toFixed(4) + ' | mode ' + state.ktMode + ' | hfov ' + state.hfov.toFixed(1) + ' | k1 ' + state.lensK1.toFixed(3) + ' (cal ' + state.k1Cal.toFixed(3) + ')');
  const n = pivotNoteText(); if (n) lines.push(n);
  $('alignmentMatrixLog').textContent = lines.join('\n');
  updatePivotButtons();
}
function updatePivotMarker() {
  if (!state.rawFrames.length) { pivotMarker.classList.add('hidden'); return; }
  let x, y;
  if (state.mode === 'pivot') { x = state.pivotPoint.x / W; y = state.pivotPoint.y / H; }
  else if (state.autoCrop) { const bb = state.safeBlueBox, a = state.warpedMatchedPoints[REF_CAM]; x = (a.x + 0.5 - bb.x) / bb.w; y = (a.y + 0.5 - bb.y) / bb.h; }
  else { const a = state.warpedMatchedPoints[REF_CAM]; x = (a.x + 0.5) / W; y = (a.y + 0.5) / H; }
  x = Math.max(0.02, Math.min(0.98, x)); y = Math.max(0.02, Math.min(0.98, y));
  pivotMarker.style.left = (x * 100) + '%'; pivotMarker.style.top = (y * 100) + '%';
  pivotMarker.classList.remove('hidden');
}

// ==========================================================================
// 5. VÝBĚR BODU: klepnutí/tažení v obraze + 4× lupa (výběr se dělá na referenční Fotce 2)
// ==========================================================================
function clampPivotCoords(x, y) {
  const m = Math.round(20 * S) + 2;                              // vzorek musí být celý ve snímku
  return { x: Math.max(m, Math.min(W - 1 - m, x)), y: Math.max(m, Math.min(H - 1 - m, y)) };
}
function getCanvasCoords(clientX, clientY) {
  const rect = mainCanvas.getBoundingClientRect();
  const x = ((clientX - rect.left) / rect.width) * W, y = ((clientY - rect.top) / rect.height) * H;
  return clampPivotCoords(x, y);
}
// Přepočet kliku v oříznutém/posunutém náhledu zpět na skutečný pixel referenční Fotky 2
function getDisplayedClickRefCoords(clientX, clientY) {
  const rect = mainCanvas.getBoundingClientRect();
  const fx = (clientX - rect.left) / rect.width, fy = (clientY - rect.top) / rect.height;
  let u, v;
  if (state.autoCrop && state.safeBlueBox && state.safeBlueBox.w > 1) {
    const bb = state.safeBlueBox;
    u = bb.x + fx * bb.w; v = bb.y + fy * bb.h;
  } else {
    u = fx * W; v = fy * H;
  }
  const shRef = state.finalShifts[REF_CAM] || { dx: 0, dy: 0 };
  const inv = inverseWarpPoint(u - shRef.dx, v - shRef.dy, REF_CAM);
  return clampPivotCoords(inv.x - 0.5, inv.y - 0.5);
}
function showLoupeAt(clientX, clientY) {
  if (!state.rawFrames[REF_CAM]) return;
  const pos = getCanvasCoords(clientX, clientY), stageRect = $('canvasStage').getBoundingClientRect();
  loupeContainer.classList.remove('hidden');
  loupeContainer.style.left = Math.max(8, Math.min(stageRect.width - 152, clientX - stageRect.left - 72)) + 'px';
  loupeContainer.style.top = Math.max(8, clientY - stageRect.top - 164) + 'px';
  const src = 36;                                                // 36 HD pixelů -> 144 px = přesně 4x
  loupeCtx.clearRect(0, 0, 144, 144); loupeCtx.imageSmoothingEnabled = false;
  loupeCtx.drawImage(state.rawFrames[REF_CAM], pos.x - src / 2, pos.y - src / 2, src, src, 0, 0, 144, 144);
  state.pivotPoint = { x: pos.x, y: pos.y }; updatePivotMarker();
}
function endDrag() { ui.dragging = false; ui.dragMoved = false; loupeContainer.classList.add('hidden'); }
mainCanvas.addEventListener('pointerdown', (e) => {
  if (!state.rawFrames.length) return;
  ui.dragging = true; ui.dragMoved = false; ui.downX = e.clientX; ui.downY = e.clientY;
  ui.clickRefPos = getDisplayedClickRefCoords(e.clientX, e.clientY);
  try { mainCanvas.setPointerCapture(e.pointerId); } catch (err) { /* nic */ }
});
mainCanvas.addEventListener('pointermove', (e) => {
  if (!ui.dragging) return;
  if (!ui.dragMoved && Math.hypot(e.clientX - ui.downX, e.clientY - ui.downY) >= 6) {
    ui.dragMoved = true;
    state.mode = 'pivot';
    updatePivotButtons();
  }
  if (ui.dragMoved) showLoupeAt(e.clientX, e.clientY);
});
mainCanvas.addEventListener('pointerup', (e) => {
  if (!ui.dragging) return;
  const moved = ui.dragMoved;
  const pos = moved ? getCanvasCoords(e.clientX, e.clientY) : ui.clickRefPos;
  endDrag();
  state.mode = 'play'; state.pivotMode = 'manual'; ui.lastShownFrame = -1;
  findRedPointAcross4Frames(pos.x, pos.y);
  pivotMarker.classList.remove('pulse'); void pivotMarker.offsetWidth; pivotMarker.classList.add('pulse');
  updatePivotButtons(); requestRedraw();
});
mainCanvas.addEventListener('pointercancel', () => { if (ui.dragging) { endDrag(); state.mode = 'play'; updatePivotMarker(); updatePivotButtons(); requestRedraw(); } });
$('btnPivotAuto').addEventListener('click', () => { if (!state.rawFrames.length) return; state.pivotMode = 'auto'; useAutoPivot(activeItem()); updatePivotButtons(); requestRedraw(); });
$('btnPivotManual').addEventListener('click', () => { state.pivotMode = 'manual'; const it = activeItem(); if (it) { it.pivotMode = 'manual'; persistActiveSoon(); } updatePivotButtons(); updateViewerInfo(); toast(t('toastTapToPick')); });

// ==========================================================================
// 6. NAHRÁNÍ 4 FOTEK Z MOBILU A DEMO SCÉNA
// ==========================================================================
$('inputCustomPhotos').addEventListener('change', async (e) => {
  const all = Array.from(e.target.files || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  e.target.value = '';
  if (all.length < 4) { toast(t('errNeed4'), true); return; }
  if (!(await confirmRoomInGallery())) return;
  try {
    const rawCanvases = await blobsToCanvases(all.slice(0, 4));
    const ordered = typeof autoOrderCanvases === 'function' ? autoOrderCanvases(rawCanvases) : { canvases: rawCanvases, reordered: false };
    if (all.length > 4) toast(t('toastUsedFirst4', { n: all.length }));
    await addSeriesFromCanvases(ordered.canvases, { src: 'upload', handheld: true });
    showScreen('studio');
    toast(ordered.reordered ? t('toastReordered') : t('toastPickPivot'));
  } catch (err) { toast(t('errDecode', { msg: err.message }), true); }
});
// Testovací série v Dev panelu: scéna ze selectu (studio / pokoj / ulice = scenes.js, "classic" = stará neonová ukázka), volitelně simulace levných
// senzorů a chyba sestavení. Realistická scéna se počítá pár sekund (4 Workery), po tu dobu jsou tlačítka zamčená a toast ukazuje postup.
function simButtons(disabled) { ['btnSimShutter', 'btnSimFlat', 'btnEmptyDemo', 'btnMockShot'].forEach((id) => { const b = $(id); if (b) b.disabled = disabled; }); }
async function addDemoSeries(opts) {
  opts = opts || {};
  if (ui.simBusy) return;
  if (!(await confirmRoomInGallery())) return;
  const seed = (parseInt(lsGet(NEXTNO_KEY, '1'), 10) || 1), scene = opts.flat ? 'flat' : (opts.scene || $('selSimScene').value || 'studio');
  let canvases, sim = null;
  if (scene === 'flat') canvases = generateFlatTargetFrames((opts.dist || 500), seed, { rigError: opts.rigError });
  else if (scene === 'classic') { canvases = generateTrue3DSceneFrames(seed, { rigError: opts.rigError }); sim = { scene: 'classic', seed: seed }; }
  else {
    ui.simBusy = true; simButtons(true); toast(t('devRendering', { n: 0 }), false, true);
    try {
      canvases = await generateSceneFrames(scene, seed, { sensor: opts.sensor !== undefined ? opts.sensor : $('chkSimSensor').checked, rigError: opts.rigError, onProgress: (n) => toast(t('devRendering', { n: n }), false, true) });
      sim = { scene: scene, seed: seed };
      hideToast();
    } catch (err) { toast(t('errScene', { msg: err.message }), true); return; }
    finally { ui.simBusy = false; simButtons(false); }
  }
  await addSeriesFromCanvases(canvases, { src: scene === 'flat' ? 'flat' : 'demo', handheld: false, sim: sim });
  showScreen('studio');
}
const SIM_RIG_ERROR = [{ dy: 3.5, roll: 0.006, scale: 1.004 }, null, { dy: -2.2, roll: -0.004, scale: 0.997 }, { dy: 4.1, roll: 0.003, scale: 1.002 }];
const simRig = () => ($('chkSimRigError').checked ? SIM_RIG_ERROR : undefined);
$('btnEmptyDemo').addEventListener('click', () => { addDemoSeries(); });
$('btnSimShutter').addEventListener('click', () => { addDemoSeries({ rigError: simRig() }); });
$('btnSimFlat').addEventListener('click', () => { addDemoSeries({ flat: true, dist: 500, rigError: simRig() }); });
$('selSimScene').addEventListener('change', () => { const it = activeItem(); if (!it || !it.sim) relabelDepthButtons(); });
// tři tlačítka hloubky: u realistické scény jsou popisky i cíle z scenes.js (podle série, která je otevřená), u staré neonové ukázky Hrnek / Obličej / Neon
function simOf(item) { return item && item.sim && item.sim.scene !== 'classic' ? item.sim : null; }
function relabelDepthButtons() {
  const sm = simOf(activeItem()), keys = sm ? [0, 1, 2].map((n) => 'dp_' + sm.scene + '_' + n) : ['devDepthCup', 'devDepthFace', 'devDepthSign'];
  ['btnDepthCup', 'btnDepthFace', 'btnDepthSign'].forEach((id, k) => { $(id).textContent = t(keys[k]); });
}
['cup', 'face', 'sign'].forEach((n, k) => $('btnDepth' + n[0].toUpperCase() + n.slice(1)).addEventListener('click', () => {
  if (!state.rawFrames.length) return;
  const sm = simOf(activeItem()), xy = sm ? sceneDepthPx(sm.scene, sm.seed, k) : depthTargetPx(n);
  if (!xy) return;
  state.pivotMode = 'manual'; state.mode = 'play'; findRedPointAcross4Frames(xy[0], xy[1]); updatePivotButtons(); requestRedraw();
}));

// ==========================================================================
// 7. FOŤÁK: stav, stahování sérií, mazání, správa
// ==========================================================================
function camId() { return (cam.status && cam.status.id) || 'cam'; }
// PIN: 403 = špatný nebo chybějící PIN, 429 = foťák ho po sérii chyb na minutu zamkl; jinak vrací null
function pinErr(status) { return status === 403 ? t('toastPinBad') : (status === 429 ? t('toastPinLocked') : null); }
const CAM_LIST_MAX = 24;                           // tolik nejnovějších sérií z foťáku se vypíše (SD karta jich může držet 64)
function seenKey() { return KEY_PREFIX + 'seen.' + camId(); }
// Baterie: skutečná z foťáku. Bez připojeného foťáku se ukáže pomlčka; simulovanou hodnotu z Dev panelu jen tehdy, když ji vývojář sám nastavil.
function updateBatteryUI() {
  const s = cam.status, has = !!(cam.connected && s), sim = !has && state.simBatOn;
  const pct = has ? s.battery_pct : (sim ? state.simBatPct : undefined), v = has ? s.battery_v : (sim ? state.simBatV : undefined), chg = has ? !!s.charging : (sim && state.simCharging);
  const pill = $('batPill');
  $('batPercentText').textContent = pct === undefined ? '–' : pct + ' %';
  $('batFill').setAttribute('width', String(Math.max(0.5, 12 * (pct || 0) / 100)));
  pill.className = 'chip ' + (pct === undefined ? 'bat-off' : (pct <= 10 ? 'bat-crit' : (pct <= 20 ? 'bat-warn' : 'bat-ok')));
  pill.title = (v ? v.toFixed(2) + ' V' : '') + (chg ? ' ' + t('charging') : '');
}
state.simBatV = 3.98; state.simBatPct = 84; state.simCharging = false; state.simBatOn = false;
function setConnChip() {
  const dot = $('connDot'), txt = $('connText');
  if (cam.connected) { dot.className = 'dot on'; txt.textContent = (cam.status && cam.status.simulated) ? t('connSim') : t('connOn'); }
  else { dot.className = 'dot off'; txt.textContent = t('connOff'); }
  $('chipConn').title = txt.textContent; $('chipConn').setAttribute('aria-label', txt.textContent);      // na úzkém displeji je vidět jen tečka
}
// Přehled čtyř čoček: stav každého modulu (z posledního focení a prověrky), baterie jako pruh a rozdíl začátků snímků v poslední sérii
// (pole phase_us z firmwaru: o kolik µs po spoušti začal příjem snímku té které čočky). Bez připojení jsou čočky zhasnuté a pruhy schované.
function renderRig(s, on) {
  const rig = $('camRig'), bar = $('rigBar');
  rig.classList.toggle('offline', !on);
  bar.setAttribute('aria-label', t('rigTitle')); bar.innerHTML = '';
  const sl = (on && s.slaves) || [], er = (on && s.slave_err) || [];
  for (let i = 0; i < 4; i++) {
    let cls = 'off', st = t('lensUnknown');
    if (on) {
      const ok = i === 0 ? s.camera_ok !== false : (sl[i - 1] === undefined ? null : !!sl[i - 1]);
      if (ok === null) { cls = 'off'; st = t('lensUnknown'); }
      else if (ok) { cls = 'ok'; st = t('lensOk'); }
      else { const e = i === 0 ? 0 : (er[i - 1] | 0); cls = 'bad'; st = i === 0 ? t('lensNoStart') : (e >= 1 && e <= 7 ? t('lensErr' + e) : t('lensNone')); }
    }
    const d = document.createElement('div');
    d.className = 'lens ' + cls; d.setAttribute('role', 'listitem'); d.setAttribute('aria-label', t('lensN', { n: i + 1 }) + (i === 0 ? ' (' + t('lensMaster') + ')' : '') + ', ' + st);
    d.innerHTML = '<div class="lr"></div><div class="nm"></div><div class="st"></div>';
    d.querySelector('.nm').textContent = String(i + 1);
    if (i === 0) { const tag = document.createElement('small'); tag.textContent = t('lensMaster'); d.querySelector('.nm').appendChild(tag); }
    d.querySelector('.st').textContent = st;
    bar.appendChild(d);
  }
  const pct = on && typeof s.battery_pct === 'number' ? Math.max(0, Math.min(100, s.battery_pct)) : null, g = $('gauge');
  $('gaugeFill').style.width = (pct === null ? 0 : pct) + '%';
  g.classList.toggle('crit', pct !== null && pct <= 10); g.classList.toggle('warn', pct !== null && pct > 10 && pct <= 20);
  const bt = pct === null ? '–' : pct + ' % · ' + fmtNum(s.battery_v, 2) + ' V' + (s.charging ? ' · ' + t('charging') : '');
  $('gaugeTxt').textContent = bt; g.setAttribute('aria-label', t('metaBattery') + ' ' + bt);
  const track = $('syncTrack'); track.innerHTML = ''; $('rigSync').classList.remove('sync-none');
  const known = (on && Array.isArray(s.phase_us) ? s.phase_us : []).map((v, i) => ({ n: i + 1, ms: typeof v === 'number' ? Math.max(0, v / 1000) : null })).filter((x) => x.ms !== null);
  if (known.length >= 2) {
    const lo = Math.min.apply(null, known.map((x) => x.ms)), hi = Math.max.apply(null, known.map((x) => x.ms)), scale = Math.max(66, hi * 1.05);
    known.forEach((x) => { const e = document.createElement('i'); e.style.left = (100 * x.ms / scale).toFixed(1) + '%'; e.textContent = String(x.n); track.appendChild(e); });
    $('syncVal').textContent = t('syncSpread', { ms: fmtNum(hi - lo, hi - lo < 10 ? 1 : 0) }); $('syncMax').textContent = Math.round(scale) + ' ms';
  } else { $('syncVal').textContent = t('syncNone'); $('syncMax').textContent = ''; $('rigSync').classList.add('sync-none'); }
}
function renderCamera() {
  const s = cam.status, on = cam.connected && s;
  setConnChip(); updateBatteryUI(); renderRig(s, on);
  $('camStateTitle').textContent = on ? t('camOnTitle') : t('camOffTitle');
  $('camStateSub').textContent = on ? (s.simulated ? t('camSimSub') : t('camOnSub')) : t('camOffSub');
  const meta = $('camMeta'); meta.innerHTML = '';
  const row = (k, v) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = t(k); dd.textContent = v; meta.appendChild(dt); meta.appendChild(dd); };
  if (on) {
    row('metaUnit', s.id || '–'); row('metaWifi', s.ssid || '–'); row('metaFw', (s.fw || '–') + (s.sensor ? ', ' + s.sensor + (s.mode ? ' ' + s.mode : '') : ''));
    if (s.power_mode !== undefined) row('metaPower', t(s.power_mode ? 'powerEco' : 'powerDev'));
    if (s.cams_on !== undefined) row('metaCams', s.cams_on ? t('camsOn') : t('camsOffEco'));
    row('metaMemory', s.sd && s.sd.ok ? t('memSd', { free: fmtNum(s.sd.free_mb / 1024, 1), total: fmtNum(s.sd.total_mb / 1024, 1) }) : t('memRam', { n: s.count, cap: s.cap }));
    row('metaSeries', String(s.count));
  }
  const list = $('camSeriesList'); list.innerHTML = '';
  cam.series.slice(0, CAM_LIST_MAX).forEach((sr) => {
    const have = ui.gallery.some((g) => g.key === 'c:' + camId() + ':' + sr.id);
    const li = document.createElement('li');
    li.innerHTML = '<span><span class="nm">' + t('viewerNo', { n: pad3(sr.id) }) + '</span> <span class="sz">' + fmtBytes(sr.bytes || 0) + '</span></span>';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-glass btn-sm'; b.textContent = have ? t('inPhone') : t('pull'); b.disabled = have || ui.pulling;
    b.addEventListener('click', () => pullSeries(sr.id, true)); li.appendChild(b); list.appendChild(li);
  });
  if (cam.series.length > CAM_LIST_MAX) { const li = document.createElement('li'); li.className = 'more'; li.textContent = t('camMore', { n: cam.series.length - CAM_LIST_MAX }); list.appendChild(li); }
  $('btnPullLast').disabled = !on || !cam.series.length || ui.pulling; $('btnPullAll').disabled = !on || !cam.series.length || ui.pulling;
  $('btnDeleteCam').disabled = !on || !cam.series.length;
  const c = cam.calib;
  $('calibState').textContent = c ? t('calibStored', { date: fmtDate(c.ts || Date.now()), parts: [c.rig ? t('calibPartRig') : '', c.k1 ? t('calibPartLens') : '', c.hfov ? Math.round(c.hfov) + '°' : ''].filter(Boolean).join(', ') }) : t('calibNone');
  $('wifiSsidInput').placeholder = (s && s.ssid) || '';
  renderCamWarn(s, on); renderControls();
  renderSlaveFw();
}
async function pullSeries(sid, openIt) {
  const key = 'c:' + camId() + ':' + sid;
  if (ui.gallery.some((g) => g.key === key)) { if (openIt) { await openSeries(ui.gallery.find((g) => g.key === key)); } return; }
  const sr = cam.series.find((x) => x.id === sid);
  if (sr && sr.frames && sr.frames.some((n) => !(n > 0))) { toast(t('camMissing', { list: sr.frames.map((n, i) => (n > 0 ? '' : i + 1)).filter(Boolean).join(', ') }), true); return; }
  ui.pulling = true; renderCamera();
  try {
    const blobs = [];
    for (let i = 0; i < 4; i++) blobs.push(await ensureJpeg(await camGetFrame(sid, i)));
    const canvases = await blobsToCanvases(blobs);
    const item = { key: key, no: nextSeriesNo(), ts: Date.now(), src: 'camera', handheld: false, frames: blobs, thumb: await makeThumb(canvases[REF_CAM]), pivot: null, pivotMode: 'auto', camSeries: sid,
      spreadMs: sr && typeof sr.spread_ms === 'number' ? sr.spread_ms : null };                // v3.7: fázový rozptyl ze foťáku
    await storeSeries(item);
    if (openIt) { await openSeries(item, canvases); }
    lsSet(seenKey(), String(Math.max(parseInt(lsGet(seenKey(), '0'), 10) || 0, sid)));
    return item;
  } catch (err) { toast(t('errPull', { msg: err.message }), true); }
  finally { ui.pulling = false; renderCamera(); }
}
async function camPoll() {
  const s = await camStatus();
  setConnChip();                                    // chip se přepne hned po odpovědi foťáku, ne až po případném stahování série
  cam.wifiLeft = s && typeof s.wifi_left_s === 'number' && s.wifi_left_s >= 0 ? { s: s.wifi_left_s, at: Date.now() } : null; renderWifiLeft();
  if (s) {
    if (!cam.calibLoaded) { cam.calibLoaded = true; applyCamCalib(await camGetCalib()); }
    let reload = false;
    if (!cam.lastCount || cam.lastCount !== s.count || cam.lastSeq !== s.seq) { reload = true; }
    cam.lastCount = s.count;
    if (reload || !cam.series.length) { try { await camListSeries(); } catch (e) { /* nic */ } }
    const seen = parseInt(lsGet(seenKey(), '-1'), 10);
    if ($('chkAutoPull').checked && s.seq > 0 && !ui.pulling) {
      if (seen < 0) { lsSet(seenKey(), '0'); await pullSeries(s.seq, true); if (ui.gallery.length) showScreenIfEmpty(); }
      else if (s.seq > seen) {
        const fresh = cam.series.filter((x) => x.id > seen).sort((a, b) => a.id - b.id).slice(-MAX_SERIES);      // víc než MAX_SERIES by galerie hned zahodila
        let last = null; for (const sr of fresh) { last = await pullSeries(sr.id, false); }
        if (last) { await openSeries(last); toast(t('toastNewSeries')); }
      }
    }
    cam.lastSeq = s.seq;
  }
  renderCamera();
}
function showScreenIfEmpty() { /* první série otevřena ve Studiu; nic dalšího */ }
// v3.5: bez foťáku (telefon na jiné Wi-Fi) se dotazy zpomalují: 2,5 s -> 5 s -> 15 s -> 30 s; šetří baterii telefonu a nezdržuje prohlížeč "načítáním".
// Ruční "Znovu", návrat na stránku a úspěšná odpověď zpomalení zruší.
// v3.6: během aktualizace modulů (nebo nahrávání jejich firmwaru) se průběh čte častěji, ať pruh neskáče po vteřinách.
function camPollDelay() { if (sfwRunning() || ui.sfwSending || ui.countdown) return 800; const f = cam.failures || 0; return f < 3 ? 2500 : (f < 6 ? 5000 : (f < 12 ? 15000 : 30000)); }
async function camPollLoop() {
  try { if (!document.hidden) await camPoll(); } catch (e) { /* další pokus za chvíli */ }
  cam.timer = setTimeout(camPollLoop, camPollDelay());
}
function startCamPolling() { if (cam.timer) return; cam.timer = 1; camPollLoop(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden && cam.timer) { clearTimeout(cam.timer); cam.failures = Math.min(cam.failures || 0, 2); camPollLoop(); } });
// Odpočet vypnutí Wi-Fi foťáku (firmware posílá wifi_left_s; -1 = nezhasne): pod minutu a půl se ukáže lišta s tlačítkem Prodloužit
const WIFI_WARN_S = 90;
function renderWifiLeft() {
  const w = cam.wifiLeft, bar = $('wifiLeftBar'); if (!bar) return;
  if (!w || !cam.connected) { bar.classList.add('hidden'); return; }
  const left = Math.max(0, w.s - Math.floor((Date.now() - w.at) / 1000));
  bar.classList.toggle('hidden', left > WIFI_WARN_S);
  if (left <= WIFI_WARN_S) $('wifiLeftText').textContent = t('wifiLeftText', { s: left });
}
setInterval(renderWifiLeft, 1000);
$('btnWifiKeep').addEventListener('click', async () => {
  try { await camKeepAlive(); cam.failures = 0; await camPoll(); toast(t('toastWifiExtended')); } catch (e) { toast(t('errGeneric', { msg: e.message }), true); }
});
function applyCamCalib(c) {
  if (!c) return;
  try { lsSet(CALIB_KEY, JSON.stringify(c)); } catch (e) { /* nic */ }
  state.rig = c.rig && c.rig.cams ? c.rig : null; state.k1Cal = typeof c.k1 === 'number' ? c.k1 : 0; updateEffectiveK1();
  if (typeof c.hfov === 'number' && c.hfov > 30 && c.hfov < 150) state.hfov = c.hfov;
  syncControls();
}
$('btnCamRetry').addEventListener('click', async () => { cam.failures = 0; await camPoll(); if (!cam.connected) toast(t('toastNoCam'), true); });
$('btnPullLast').addEventListener('click', async () => { if (!cam.series.length) return; const it = await pullSeries(cam.series[0].id, true); if (it) { toast(t('toastPulled', { n: 1 })); showScreen('studio'); } else if (ui.gallery.length) showScreen('studio'); });
$('btnPullAll').addEventListener('click', async () => {
  const todo = cam.series.filter((sr) => !ui.gallery.some((g) => g.key === 'c:' + camId() + ':' + sr.id)).slice(0, MAX_SERIES).reverse(); let n = 0;   // nejnovějších MAX_SERIES (galerie jich víc neudrží), od nejstarší
  for (const sr of todo) { const it = await pullSeries(sr.id, false); if (it) n++; }
  if (n) { await openSeries(ui.gallery[0]); toast(t('toastPulled', { n: n })); showScreen('gallery'); } else toast(t('toastNothingNew'));
});
$('chkAutoPull').addEventListener('change', saveSettings);
$('btnDeleteCam').addEventListener('click', async () => {
  if (!(await askConfirm(t('confirmDeleteCam'), t('delete'), true))) return;
  try { await camDelete('all'); cam.series = []; await camPoll(); toast(t('toastCamDeleted')); } catch (e) { toast(pinErr(e.status) || t('errGeneric', { msg: e.message }), true); }
});
$('pinInput').value = cam.pin;
$('pinInput').addEventListener('change', (e) => { cam.pin = e.target.value.trim(); lsSet(PIN_KEY, cam.pin); toast(t('toastPinSaved')); });
$('btnWifiSave').addEventListener('click', async () => {
  const ssid = $('wifiSsidInput').value.trim(), pass = $('wifiPassInput').value;
  if (!ssid || ssid.length > 32 || pass.length < 8 || pass.length > 63) { $('wifiMsg').textContent = t('wifiBad'); return; }
  if (!cam.pin) { $('wifiMsg').textContent = t('toastPinNeeded'); return; }
  try { await camPostWifi(ssid, pass); $('wifiMsg').textContent = t('wifiSaved', { ssid: ssid }); } catch (e) { $('wifiMsg').textContent = pinErr(e.status) || t('errGeneric', { msg: e.message }); }
});
// v3.7: varování na kartě stavu: moduly v jiném režimu napájení, slabá nebo kriticky vybitá baterie
function modeMismatchText(s) {
  if (!s || !s.mode_mismatch || !Array.isArray(s.slave_mode)) return '';
  const list = []; s.slave_mode.forEach((m, i) => { if ((m === 0 || m === 1) && m !== s.power_mode) list.push(i + 2); });
  return list.length ? t('modeMismatch', { list: list.join(', '), mode: s.power_mode }) : '';
}
function renderCamWarn(s, on) {
  const lines = [];
  if (on) {
    if (s.battery_low === 2) lines.push(t('batLowCrit', { v: fmtNum(s.battery_v, 2) }));
    else if (s.battery_low === 1) lines.push(t('batLowWarn', { v: fmtNum(s.battery_v, 2) }));
    const mm = modeMismatchText(s); if (mm) lines.push(mm);
  }
  const el = $('camWarn'); el.textContent = lines.join(' '); el.classList.toggle('hidden', !lines.length);
}

// ==========================================================================
// 7a. OVLÁDÁNÍ Z TELEFONU (v3.7): blesk za běhu, vzdálená spoušť a samospoušť, jednorázový náhled z čočky 1
// ==========================================================================
function countdownLeft() { const c = ui.countdown; return c ? Math.max(0, c.s - Math.floor((Date.now() - c.at) / 1000)) : 0; }
function renderControls() {
  const s = cam.status, on = !!(cam.connected && s), fl = on && s.flash ? s.flash : null;
  if (on && typeof s.countdown_s === 'number' && !ui.shootBusy) ui.countdown = s.countdown_s > 0 ? (ui.countdown && Math.abs(countdownLeft() - s.countdown_s) <= 1 ? ui.countdown : { s: s.countdown_s, at: Date.now() }) : null;
  const left = countdownLeft(), busy = !on || ui.shootBusy || left > 0 || fwBusyNow();
  const fc = $('chkFlash'); fc.checked = !!(fl && fl.on); fc.disabled = !fl || !fl.hw || !!ui.flashBusy;
  $('flashHelp').textContent = fl && !fl.hw ? t('flashNoHw') : t('flashHelp');
  $('btnShoot3').textContent = t('shootIn', { s: 3 }); $('btnShoot10').textContent = t('shootIn', { s: 10 });
  ['btnShootNow', 'btnShoot3', 'btnShoot10'].forEach((id) => { $(id).disabled = busy; });
  $('btnShootCancel').classList.toggle('hidden', !(on && left > 0));
  $('shootState').textContent = left > 0 ? t('shootCounting', { s: left }) : (ui.shootMsg || '');
  $('btnPreview').disabled = !on || !!ui.previewBusy;
  $('previewBtnText').textContent = t(ui.previewUrl ? 'previewAgain' : 'previewBtn');
}
setInterval(() => { if (ui.countdown) { if (!countdownLeft()) { ui.countdown = null; kickPoll(); } renderControls(); } }, 250);
$('chkFlash').addEventListener('change', async (e) => {
  const want = e.target.checked;
  if (!cam.pin) { e.target.checked = !want; toast(t('toastPinNeeded'), true); return; }
  ui.flashBusy = true; renderControls();
  try {
    const j = await camFlash(want);
    if (cam.status) cam.status.flash = { on: !!j.on, hw: !!j.hw };
    toast(t(j.on ? 'toastFlashOn' : 'toastFlashOff'));
  } catch (err) { toast(pinErr(err.status) || t('errGeneric', { msg: err.message }), true); }
  finally { ui.flashBusy = false; renderControls(); }
});
async function shootFlow(delayS) {
  if (!cam.pin) { toast(t('toastPinNeeded'), true); return; }
  ui.shootBusy = true; ui.shootMsg = ''; renderControls();
  try {
    await camShoot(delayS);
    ui.countdown = delayS ? { s: delayS, at: Date.now() } : null;
    ui.shootMsg = delayS ? '' : t('shootSent');
  } catch (err) { ui.shootMsg = err.status === 409 ? t('camBusy') : (pinErr(err.status) || t('errGeneric', { msg: err.message })); }
  finally { ui.shootBusy = false; renderControls(); kickPoll(); }
}
$('btnShootNow').addEventListener('click', () => shootFlow(0));
$('btnShoot3').addEventListener('click', () => shootFlow(3));
$('btnShoot10').addEventListener('click', () => shootFlow(10));
$('btnShootCancel').addEventListener('click', async () => {
  try { await camShootCancel(); ui.countdown = null; ui.shootMsg = ''; } catch (err) { toast(pinErr(err.status) || t('errGeneric', { msg: err.message }), true); }
  renderControls(); kickPoll();
});
$('btnPreview').addEventListener('click', async () => {
  ui.previewBusy = true; $('previewMsg').textContent = ''; renderControls();
  try {
    const blob = await camPreview();
    if (ui.previewUrl) URL.revokeObjectURL(ui.previewUrl);
    ui.previewUrl = URL.createObjectURL(blob); $('previewImg').src = ui.previewUrl; $('previewBox').classList.remove('hidden');
  } catch (err) { $('previewMsg').textContent = err.status === 409 ? t('camBusy') : t('previewFail', { msg: err.status ? 'HTTP ' + err.status : err.message }); }
  finally { ui.previewBusy = false; renderControls(); }
});

// ==========================================================================
// 7b. FIRMWARE: foťák (čočka 1) a moduly čoček 2 až 4  (v3.6)
// ==========================================================================
// Foťák má dvě části s vlastním firmwarem, každá má svůj soubor .bin (značka M = foťák, S = moduly): hlavní modul s Wi-Fi (čočka 1) a moduly čoček 2 až 4.
// Telefon soubor před odesláním zkontroluje (fwcheck.js, stejná pravidla jako ve firmwaru), aby se nedal nahrát omylem ten druhý nebo cizí.
//   foťák:  POST /update          foťák soubor přijme, ověří, přepne zaváděcí oddíl a sám se restartuje
//   moduly: POST /update_slave    foťák soubor uloží do paměti, ověří a pak ho sám po SPI rozdá vybraným modulům; průběh telefon čte z /api/status (slave_ota)
//           POST /api/slave_ota_cancel   zruší aktualizaci (platí, dokud moduly nedostaly příkaz přepnout na nový firmware)
function sfwMask() { let m = 0; for (let i = 0; i < SFW_MODS; i++) { const c = $('chkSlaveFw' + i); if (c && c.checked) m |= 1 << i; } return m; }
function sfwOta() { return (cam.status && cam.status.slave_ota) || { state: 'idle' }; }          // poslední známý stav (i když spojení právě vypadlo)
function sfwRunning() { return sfwOta().state === 'run'; }
function fwBusyNow() { return !!(ui.fwSending || ui.sfwSending || sfwRunning()); }
// v3.7: režim napájení, který má mít nahrávaný firmware (255 = nekontrolovat): moduly = režim foťáku; foťák = režim, ve kterém běží moduly
// (když se shodují; bez jejich odpovědi režim foťáku). Zaškrtnuté „Přepínám režim napájení“ kontrolu vypne (i ve foťáku: ?mode=any).
function fwWantMode(kind) {
  const s = cam.status;
  if ($('chkFwModeAny').checked || !cam.connected || !s || (s.power_mode !== 0 && s.power_mode !== 1)) return 255;
  if (kind === 'S') return s.power_mode;
  const sm = Array.isArray(s.slave_mode) ? s.slave_mode.filter((m) => m === 0 || m === 1) : [];
  if (!sm.length) return s.power_mode;
  return sm.every((m) => m === sm[0]) ? sm[0] : 255;
}
// Text k výsledku kontroly souboru (z telefonu i z odpovědi foťáku). info = { err, kind, proto }; wantKind: 'M' nebo 'S'
function fwVerdictText(info, wantKind) {
  const e = info.err;
  if (e === 'mode') { const v = { got: info.mode === 0 || info.mode === 1 ? info.mode : '?', want: info.want === 0 || info.want === 1 ? info.want : '?' }; return wantKind === 'S' ? t('fw_modeS', v) : t('fw_modeM', v); }
  if (e === 'kind') { const k = (info.kind === 'M' || info.kind === 'S') && info.kind !== wantKind ? info.kind + wantKind : 'X'; return t('fw_kind' + k); }
  if (e === 'proto') return t('fw_proto', { got: info.proto || '?', want: WcFwCheck.PROTO });
  return hasT('fw_' + e) ? t('fw_' + e) : t('fwFail', { msg: e });
}
// Text k odpovědi foťáku na nahrání firmwaru (r z camOta nebo camOtaSlaves)
function fwReplyText(r, wantKind) {
  const pe = pinErr(r.status); if (pe) return pe;
  if (r.status === 409 || r.err === 'busy') return t('fwBusy');
  if (r.err === 'network') return t('fwNoNet');
  if (r.err === 'timeout') return t('fwTimeout');
  if (r.err) return fwVerdictText(Object.assign({ kind: '', proto: 0 }, (wantKind === 'S' ? ui.sfwInfo : ui.fwInfo) || {}, { err: r.err }), wantKind);
  return t('fwFail', { msg: r.status + ' ' + r.text });
}
function sfwErrText(o) {                                   // chyba z poslední aktualizace modulů (slave_ota: err, who, serr)
  let m = hasT('sfwErr' + o.err) ? t('sfwErr' + o.err) : t('sfwErrX', { n: o.err });
  if (o.who >= 0 && o.who < SFW_MODS) m = t('lensN', { n: o.who + 2 }) + ': ' + m;
  if (o.serr > 0 && hasT('sfwSerr' + o.serr)) m += ' (' + t('sfwSerr' + o.serr) + ')';
  return m;
}
function sfwFailText(o) {
  if (o.err === 9) return t('sfwCancelled');               // WO_CANCELLED: zrušit jde jen před příkazem k přepnutí, moduly tedy zůstaly na starém
  return t('sfwFail', { msg: sfwErrText(o) }) + ' ' + (SFW_AFTER_COMMIT.indexOf(o.err) >= 0 ? t('sfwFailCheck') : t('sfwFailKept'));
}
// Verze: foťák (z /api/status fw) a moduly (slave_fw). Hlavní verze modulu jiná než foťáku = foťák s ním nefotí (série je neúplná), jiná podverze jen upozornění.
function renderFwVersions(s, on) {
  const vers = on && Array.isArray(s.slave_fw) ? s.slave_fw : [], parts = [];
  for (let i = 0; i < SFW_MODS; i++) parts.push(t('lensN', { n: i + 2 }) + ': ' + (vers[i] || t('sfwNoAnswer')));
  $('fwVersions').textContent = on ? t('fwVersions', { fw: s.fw || '–', mods: parts.join(', ') }) : '';
  const hint = $('fwVersionHint'), mm = /^(\d+)\.(\d+)/.exec(on ? String(s.fw || '') : ''), major = [], minor = [];
  if (mm) vers.forEach((v, i) => {
    const m2 = /^(\d+)\.(\d+)/.exec(String(v || '')); if (!m2) return;
    if (m2[1] !== mm[1]) major.push(i + 2); else if (m2[2] !== mm[2]) minor.push(i + 2);
  });
  const modeTxt = on ? modeMismatchText(s) : '';
  const show = !fwBusyNow() && (major.length || minor.length || modeTxt);
  hint.classList.toggle('hidden', !show);
  hint.textContent = !show ? '' : [major.length ? t('fwHintMajor', { list: major.join(', '), fw: s.fw }) : (minor.length ? t('fwHintMinor', { list: minor.join(', ') }) : ''), modeTxt].filter(Boolean).join(' ');
}
function renderFwButtons() {
  const busy = fwBusyNow(), run = sfwRunning();
  $('btnPushOtaToEsp').disabled = !ui.fw || busy;
  $('btnPushSlaveOta').disabled = !ui.sfw || busy || sfwMask() === 0;
  const cb = $('btnSlaveOtaCancel'); cb.classList.toggle('hidden', !run); cb.disabled = !!ui.sfwCancelling;
  for (let i = 0; i < SFW_MODS; i++) { const c = $('chkSlaveFw' + i); if (c) c.disabled = busy; }
}
function renderSlaveFw() {
  const s = cam.status, on = !!(cam.connected && s), o = sfwOta(), run = o.state === 'run';
  if (cam.sfwPrev === 'run' && !run) {                      // právě skončilo: výsledek i v oznámení (pruh a text zůstanou v kartě)
    ui.sfwCancelling = false;
    if (o.state === 'done') toast(t('sfwDone', { ver: o.ver || '?' }));
    else if (o.state === 'fail') toast(sfwFailText(o), o.err !== 9);
  }
  cam.sfwPrev = o.state;
  renderFwVersions(s, on); renderFwButtons();
  const stage = $('slaveOtaStage'), per = $('slaveOtaPer'), log = $('slaveOtaLog');
  if (ui.sfwSending) return;                               // text a pruh řídí odesílání souboru do foťáku
  if (run) {
    ui.sfwMsg = '';
    setProg('slaveOtaProgressBar', Math.max(0.02, Math.min(0.99, (o.pct | 0) / 100)));
    stage.textContent = !cam.connected ? t('sfwLost') : (ui.sfwCancelling ? t('sfwCancelling') : t('sfwStage' + o.stage, { pct: o.pct | 0 }));
    const bits = []; for (let i = 0; i < SFW_MODS; i++) if ((o.mask | 0) & (1 << i)) bits.push(t('lensN', { n: i + 2 }) + ' ' + (((o.pcts && o.pcts[i]) | 0)) + ' %');
    per.textContent = bits.join(' · '); log.textContent = '';
    return;
  }
  setProg('slaveOtaProgressBar', 0); stage.textContent = ''; per.textContent = '';
  if (ui.sfwMsg) log.textContent = ui.sfwMsg;
  else if (o.state === 'done') log.textContent = t('sfwDone', { ver: o.ver || '?' });
  else if (o.state === 'fail') log.textContent = sfwFailText(o);
  else log.textContent = '';
}
function kickPoll() { cam.failures = 0; camPoll().catch(() => { /* další pokus za chvíli */ }); }

$('inputOtaBin').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  const info = await inspectFirmwareFile(file, 'M', fwWantMode('M')); ui.fwInfo = info;
  $('otaStatusLog').textContent = '';
  if (info.err) { $('cachedFwStatus').textContent = fwVerdictText(info, 'M'); ui.fw = null; renderFwButtons(); return; }
  ui.fw = file; $('cachedFwStatus').textContent = t('fwPicked', { name: file.name, kb: Math.round(file.size / 1024), ver: info.version }); renderFwButtons();
});
$('btnPushOtaToEsp').addEventListener('click', async () => {
  if (!ui.fw || fwBusyNow()) return;
  if (!cam.pin) { $('otaStatusLog').textContent = t('toastPinNeeded'); return; }
  ui.fwSending = true; renderFwButtons(); setProg('otaProgressBar', 0.01); $('otaStatusLog').textContent = t('fwSending');
  const r = await camOta(ui.fw, ui.fw.name, (f) => setProg('otaProgressBar', Math.min(0.99, f)), $('chkFwModeAny').checked);
  ui.fwSending = false;
  if (r.ok) {
    setProg('otaProgressBar', 1); $('otaStatusLog').textContent = t('fwOk');
    ui.fw = null; $('cachedFwStatus').textContent = ''; try { $('inputOtaBin').value = ''; } catch (e) { /* nic */ }      // foťák se restartuje; další nahrání chce znovu vybrat soubor
  } else { setProg('otaProgressBar', 0); $('otaStatusLog').textContent = fwReplyText(r, 'M'); }
  renderFwButtons();
});

$('inputSlaveBin').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  const info = await inspectFirmwareFile(file, 'S', fwWantMode('S')); ui.sfwInfo = info;
  ui.sfwMsg = '';
  if (info.err) { $('cachedSlaveFwStatus').textContent = fwVerdictText(info, 'S'); ui.sfw = null; ui.sfwVer = ''; renderSlaveFw(); return; }
  ui.sfw = file; ui.sfwVer = info.version; $('cachedSlaveFwStatus').textContent = t('fwPicked', { name: file.name, kb: Math.round(file.size / 1024), ver: info.version }); renderSlaveFw();
});
for (let i = 0; i < SFW_MODS; i++) $('chkSlaveFw' + i).addEventListener('change', renderFwButtons);
// v3.7: změna „Přepínám režim napájení“ => vybrané soubory zkontrolovat znovu (s kontrolou režimu, nebo bez ní)
$('chkFwModeAny').addEventListener('change', () => {
  ['inputOtaBin', 'inputSlaveBin'].forEach((id) => { const el = $(id); if (el.files && el.files[0]) el.dispatchEvent(new Event('change')); });
});
$('btnPushSlaveOta').addEventListener('click', async () => {
  if (!ui.sfw || fwBusyNow()) return;
  const mask = sfwMask(); if (!mask) return;
  if (!cam.pin) { ui.sfwMsg = t('toastPinNeeded'); renderSlaveFw(); return; }
  const lens = []; for (let i = 0; i < SFW_MODS; i++) if (mask & (1 << i)) lens.push(i + 2);
  if (!(await askConfirm(t('sfwConfirm', { ver: ui.sfwVer, lens: lens.join(', ') }), t('sfwSend')))) return;
  ui.sfwSending = true; ui.sfwMsg = ''; renderFwButtons();
  $('slaveOtaLog').textContent = ''; $('slaveOtaPer').textContent = ''; $('slaveOtaStage').textContent = t('sfwUploading', { pct: 0 }); setProg('slaveOtaProgressBar', 0.01);
  const r = await camOtaSlaves(ui.sfw, ui.sfw.name, mask, (f) => { $('slaveOtaStage').textContent = t('sfwUploading', { pct: Math.round(100 * f) }); setProg('slaveOtaProgressBar', Math.min(0.99, f)); }, $('chkFwModeAny').checked);
  ui.sfwSending = false;
  if (r.ok) { $('slaveOtaStage').textContent = t('sfwStarted'); setProg('slaveOtaProgressBar', 0.02); }
  else { ui.sfwMsg = fwReplyText(r, 'S'); $('slaveOtaStage').textContent = ''; setProg('slaveOtaProgressBar', 0); }
  renderSlaveFw(); kickPoll();
});
$('btnSlaveOtaCancel').addEventListener('click', async () => {
  if (!cam.pin) { toast(t('toastPinNeeded'), true); return; }
  ui.sfwCancelling = true; renderSlaveFw();
  try { await camSlaveOtaCancel(); } catch (e) { ui.sfwCancelling = false; toast(pinErr(e.status) || t('errGeneric', { msg: e.message }), true); renderSlaveFw(); }
  kickPoll();
});
$('btnEspApply').addEventListener('click', () => { cam.base = $('espAddrInput').value.trim().replace(/\/+$/, ''); cam.failures = 0; cam.calibLoaded = false; saveSettings(); camPoll(); });
$('btnEspMock').addEventListener('click', () => { cam.base = ''; $('espAddrInput').value = ''; cam.failures = 0; cam.calibLoaded = false; saveSettings(); camPoll(); });
$('btnMockShot').addEventListener('click', async () => {
  const scene = $('selSimScene').value, real = scene === 'studio' || scene === 'room' || scene === 'street';
  const q = '/api/dev/shot?rig=' + ($('chkSimRigError').checked ? 1 : 0) + (real ? '&scene=' + scene + '&sensor=' + ($('chkSimSensor').checked ? 1 : 0) : '');
  if (ui.simBusy) return;
  ui.simBusy = true; simButtons(true); if (real) toast(t('devRendering', { n: 0 }), false, true);
  try { const r = await camFetch(q, { method: 'POST' }, real ? 120000 : 20000); if (!r.ok) throw new Error('HTTP ' + r.status); if (real) hideToast(); await camPoll(); } catch (e) { toast(t('errGeneric', { msg: e.message }), true); }
  finally { ui.simBusy = false; simButtons(false); }
});
$('simBatVoltSlider').addEventListener('input', (e) => { state.simBatOn = true; state.simBatV = parseFloat(e.target.value); state.simBatPct = voltageToPercentLUT(state.simBatV); $('simVoltLabel').textContent = state.simBatV.toFixed(2) + ' V'; sliderFill(e.target); if (!cam.connected) updateBatteryUI(); });
$('chkSimCharging').addEventListener('change', (e) => { state.simBatOn = true; state.simCharging = e.target.checked; if (!cam.connected) updateBatteryUI(); });

// ==========================================================================
// 8. EXPORT: GIF (offline), video (MP4/WebM), sdílení, ukládání do telefonu
// ==========================================================================
function downloadBlob(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) { /* nic */ } }, 20000);
}
function fileBase() { const it = activeItem(); return 'wigglegram-' + (it ? pad3(it.no) : Date.now()); }
async function buildGifBlob(onStep) {
  const gw = state.gifSize, gh = Math.round(gw * 3 / 4), off = document.createElement('canvas'); off.width = gw; off.height = gh;
  const octx = off.getContext('2d', { willReadFrequently: true }), rgba = [];
  for (let c = 0; c < 4; c++) { if (onStep) onStep('render', c); renderCropTo(octx, c, gw, gh); rgba.push(octx.getImageData(0, 0, gw, gh).data); await nextTick(); }
  if (onStep) onStep('encode', 0); await nextTick();
  const tl = buildTimeline();
  const bytes = encodeGif(tl.map((s) => rgba[s.cam]), gw, gh, tl.map((s) => Math.max(2, Math.round(s.ms / 10))));
  return new Blob([bytes], { type: 'image/gif' });
}
function pickRecorderMime() {
  const cands = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  for (const m of cands) { if (MediaRecorder.isTypeSupported(m)) return m; }
  return '';
}
// v3.7: VIDEO PRO SOCIÁLNÍ SÍTĚ. Jedna smyčka (1-2-3-4-3-2) trvá kolem 0,6 s a Instagram / TikTok tak krátké video odmítnou, proto se
// opakuje celými smyčkami aspoň na zvolenou délku (state.vidLen; 0 = jedna smyčka). Poměr stran 4:5 nebo 9:16 je výřez z hledáčku
// (4:3) v plné výšce, vodorovně vystředěný na bod, který zůstává na místě (kolem něj se scéna kývá).
function videoPlan() {
  const cycleMs = Math.max(1, timelineTotalMs()), want = state.vidLen > 0 ? state.vidLen * 1000 : cycleMs;
  const cycles = Math.max(1, Math.ceil(want / cycleMs - 1e-6));
  return { cycleMs: cycleMs, cycles: cycles, durationMs: Math.round(cycles * cycleMs) };
}
function videoCrop() {                                           // null = celý hledáček (4:3)
  const a = VID_ASPECTS[state.vidAspect] || 4 / 3, cw = mainCanvas.width, ch = mainCanvas.height;
  if (a >= cw / ch - 1e-3) return null;
  const sw = Math.round(ch * a), bb = state.safeBlueBox, an = state.warpedMatchedPoints && state.warpedMatchedPoints[REF_CAM];
  let px = cw / 2;
  if (an && typeof an.x === 'number' && isFinite(an.x)) px = state.autoCrop && bb && bb.w > 0 ? (an.x + 0.5 - bb.x) * cw / bb.w : (an.x + 0.5) * cw / W;
  const sx = Math.max(0, Math.min(cw - sw, Math.round(px - sw / 2)));
  return { sx: sx, sw: sw, ch: ch, w: sw & ~1, h: ch & ~1 };       // sudé rozměry (kodéry H.264 liché nesnesou)
}
function recordVideoBlob() {                                     // vrací Promise<Blob>; nahrává se z hledáčku, celé cykly smyčky
  return new Promise((resolve, reject) => {
    if (typeof MediaRecorder === 'undefined' || !mainCanvas.captureStream) { reject(new Error('norec')); return; }
    const crop = videoCrop(), src = crop ? document.createElement('canvas') : mainCanvas;
    if (crop) { src.width = crop.w; src.height = crop.h; }
    const sctx = crop ? src.getContext('2d') : null;
    const copy = () => { if (crop) sctx.drawImage(mainCanvas, crop.sx, 0, crop.sw, crop.ch, 0, 0, crop.w, crop.h); };
    const mime = pickRecorderMime(), opts = mime ? { mimeType: mime, videoBitsPerSecond: 25000000 } : { videoBitsPerSecond: 25000000 };
    let recorder; try { recorder = new MediaRecorder(src.captureStream(60), opts); } catch (err) { reject(err); return; }
    state.mode = 'play'; state.pinnedFrame = null;
    const plan = videoPlan(), tl = buildTimeline();
    state.recording = true; state.seqPos = tl.length - 1; state.lastTick = 0; requestRedraw();
    const chunks = [];
    let raf = 0;
    const pump = () => { copy(); if (state.recording) raf = requestAnimationFrame(pump); };        // výřez se kopíruje z hledáčku každý snímek obrazovky
    if (crop) { copy(); raf = requestAnimationFrame(pump); }
    recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    recorder.onstop = () => {
      const type = recorder.mimeType || mime || 'video/webm';
      try { recorder.stream.getTracks().forEach((tr) => tr.stop()); } catch (e) { /* nic */ }
      if (raf) cancelAnimationFrame(raf);
      state.recording = false; requestRedraw(); resolve(new Blob(chunks, { type: type }));
    };
    recorder.start();
    setTimeout(() => { if (recorder.state !== 'inactive') recorder.stop(); }, plan.durationMs + 80);
  });
}
function exportBusy() { return state.recording || state.encodingGif || ui.saveBusy; }
async function exportGifFlow() {
  const st = $('exportStatusText');
  if (exportBusy()) return;
  if (state.rawFrames.length < 4) { st.textContent = t('exportNeedSeries'); return; }
  state.encodingGif = true; if ($('btnExportGif')) $('btnExportGif').disabled = true; if ($('btnStudioSave')) $('btnStudioSave').disabled = true;
  try {
    const blob = await buildGifBlob((phase, c) => { st.textContent = phase === 'render' ? t('gifRender', { i: c + 1 }) : t('gifEncode', { w: state.gifSize, h: Math.round(state.gifSize * 3 / 4) }); setProg('exportProg', phase === 'render' ? (c + 1) / 6 : 0.8); });
    downloadBlob(blob, fileBase() + '.gif'); setProg('exportProg', 1);
    st.textContent = t('gifDone', { size: fmtBytes(blob.size), w: state.gifSize, h: Math.round(state.gifSize * 3 / 4) });
  } catch (err) { st.textContent = t('exportFail', { msg: err && err.message ? err.message : err }); setProg('exportProg', 0); }
  finally { state.encodingGif = false; if ($('btnExportGif')) $('btnExportGif').disabled = false; if ($('btnStudioSave')) $('btnStudioSave').disabled = false; }
}
async function exportVideoFlow() {
  const st = $('exportStatusText');
  if (exportBusy()) return;
  if (state.rawFrames.length < 4) { st.textContent = t('exportNeedSeries'); return; }
  if ($('btnExportVideo')) $('btnExportVideo').disabled = true; if ($('btnStudioSave')) $('btnStudioSave').disabled = true;
  st.textContent = t('videoRec', { s: fmtNum(videoPlan().durationMs / 1000, 1) }); setProg('exportProg', 0.4);
  try {
    const blob = await recordVideoBlob(), ext = blob.type.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
    downloadBlob(blob, fileBase() + '.' + ext); setProg('exportProg', 1);
    st.textContent = t('videoDone', { ext: ext.toUpperCase(), size: fmtBytes(blob.size) }) + (ext === 'webm' ? ' ' + t('videoWebm') : '');
  } catch (err) { st.textContent = err.message === 'norec' ? t('errNoRec') : t('exportFail', { msg: err.message }); setProg('exportProg', 0); }
  finally { if ($('btnExportVideo')) $('btnExportVideo').disabled = false; if ($('btnStudioSave')) $('btnStudioSave').disabled = false; }
}
async function shareFlow() {
  if (exportBusy() || state.rawFrames.length < 4) { if (state.rawFrames.length < 4) $('exportStatusText').textContent = t('exportNeedSeries'); return; }
  const isMp4 = (ui.studioFmt || 'gif') === 'mp4';
  state.encodingGif = true;
  try {
    const blob = isMp4 ? await recordVideoBlob() : await buildGifBlob();
    const ext = isMp4 ? (blob.type.indexOf('mp4') >= 0 ? 'mp4' : 'webm') : 'gif';
    const f = new File([blob], fileBase() + '.' + ext, { type: blob.type || 'image/gif' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      await navigator.share({ files: [f], title: 'Parallax 3D' });
    } else {
      downloadBlob(blob, fileBase() + '.' + ext);
      toast(t('gifDone', { size: fmtBytes(blob.size), w: state.gifSize, h: Math.round(state.gifSize * 3 / 4) }));
    }
  }
  catch (err) { if (err && err.name !== 'AbortError') toast(t('errGeneric', { msg: err.message }), true); }
  finally { state.encodingGif = false; }
}
if ($('btnExportGif')) $('btnExportGif').addEventListener('click', exportGifFlow);
if ($('btnExportVideo')) $('btnExportVideo').addEventListener('click', exportVideoFlow);
if ($('btnStudioSave')) $('btnStudioSave').addEventListener('click', () => { if ((ui.studioFmt || 'gif') === 'mp4') exportVideoFlow(); else exportGifFlow(); });
if ($('btnExportFmt')) $('btnExportFmt').addEventListener('click', () => {
  ui.studioFmt = (ui.studioFmt || 'gif') === 'gif' ? 'mp4' : 'gif';
  if ($('exportFmtText')) $('exportFmtText').textContent = ui.studioFmt.toUpperCase();
  saveSettings();
});
$('btnShare').addEventListener('click', shareFlow);

// "Uložit" v galerii: hotové wigglegramy (GIF / MP4) nebo originální snímky (JPEG) do souborů telefonu; bez ZIPu
async function saveSeriesFile(item, fmt, st) {
  await openSeries(item); await sleep(60);
  if (fmt === 'jpg') { for (let i = 0; i < 4; i++) { downloadBlob(item.frames[i], 'wigglegram-' + pad3(item.no) + '-' + (i + 1) + '.jpg'); await sleep(350); } return; }
  if (fmt === 'mp4') { const b = await recordVideoBlob(); downloadBlob(b, 'wigglegram-' + pad3(item.no) + '.' + (b.type.indexOf('mp4') >= 0 ? 'mp4' : 'webm')); return; }
  const b = await buildGifBlob(); downloadBlob(b, 'wigglegram-' + pad3(item.no) + '.gif');
}
async function saveSeriesList(list) {
  if (exportBusy() || !list.length) return;
  ui.saveBusy = true; $('btnSaveAll').disabled = true; $('btnSaveLast').disabled = true;
  const st = $('saveStatusText'), prev = ui.activeKey;
  try {
    for (let i = 0; i < list.length; i++) {
      st.textContent = t('saveWorking', { i: i + 1, n: list.length, no: pad3(list[i].no) }); setProg('saveProg', i / list.length + 0.02);
      await saveSeriesFile(list[i], ui.saveFmt, st); await sleep(250);
    }
    setProg('saveProg', 1); st.textContent = t('saveDone', { n: list.length });
    const back = ui.gallery.find((g) => g.key === prev); if (back) await openSeries(back);
  } catch (err) { st.textContent = err.message === 'norec' ? t('errNoRec') : t('exportFail', { msg: err.message }); setProg('saveProg', 0); }
  finally { ui.saveBusy = false; renderGallery(); }
}
$('btnSaveLast').addEventListener('click', () => saveSeriesList(ui.gallery.slice(0, 1)));
$('btnSaveAll').addEventListener('click', () => saveSeriesList(ui.gallery.slice().reverse()));
[['gif', 'saveFmt_gif'], ['mp4', 'saveFmt_mp4'], ['jpg', 'saveFmt_jpg']].forEach(([f, id]) => $(id).addEventListener('click', () => { ui.saveFmt = f; syncControls(); saveSettings(); }));

// ==========================================================================
// 9. KALIBRACE: čočka (k1 + čáry) a modul (svislý posun, náklon, měřítko; ohnisko ze vzdálenosti)
// ==========================================================================
function calibSourceSeries() { return activeItem() || ui.gallery[0] || null; }
async function ensureCalibSeries() {
  const it = calibSourceSeries(); if (!it) return false;
  if (ui.activeKey !== it.key || !state.sourceFrames.length) await openSeries(it);
  return true;
}
function drawLensCal() {
  const cv = $('lensCalCanvas'), g = cv.getContext('2d'); g.fillStyle = '#0d0e0f'; g.fillRect(0, 0, cv.width, cv.height);
  if (!state.sourceFrames[REF_CAM]) return;
  const saveK = [state.k1Cal, state.k1User, state.ktMode, state.keystoneStrength, state.autoMult];
  state.k1Cal = ui.lensCalK1; state.k1User = 0; state.ktMode = 'manual'; state.keystoneStrength = 0; updateEffectiveK1();
  const tmp = state.rawFrames; state.rawFrames = state.rawFrames.slice(); state.rawFrames[REF_CAM] = state.sourceFrames[REF_CAM];
  const sh = state.finalShifts[REF_CAM]; state.finalShifts[REF_CAM] = { dx: 0, dy: 0 };
  drawWarpedStrips(g, REF_CAM, { k: cv.width / W, tx: 0, ty: 0, x0: 0, x1: cv.width });
  state.finalShifts[REF_CAM] = sh; state.rawFrames = tmp;
  state.k1Cal = saveK[0]; state.k1User = saveK[1]; state.ktMode = saveK[2]; state.keystoneStrength = saveK[3]; state.autoMult = saveK[4]; updateEffectiveK1();
  g.strokeStyle = 'rgba(255,107,31,.85)'; g.lineWidth = 1;
  for (let i = 1; i < 6; i++) { g.beginPath(); g.moveTo(0, cv.height * i / 6); g.lineTo(cv.width, cv.height * i / 6); g.stroke(); g.beginPath(); g.moveTo(cv.width * i / 6, 0); g.lineTo(cv.width * i / 6, cv.height); g.stroke(); }
}
async function openLensCal() {
  if (!(await ensureCalibSeries())) { toast(t('calNeedSeries'), true); return; }
  ui.lensCalK1 = state.k1Cal; setSlider('lensCalSlider', Math.round(ui.lensCalK1 * 1000) / 10); $('lensCalVal').textContent = fmtNum(ui.lensCalK1 * 100, 1) + ' %';
  $('lensCalMsg').textContent = ''; openSheet('sheetLens'); drawLensCal();
}
$('lensCalSlider').addEventListener('input', (e) => { ui.lensCalK1 = parseFloat(e.target.value) / 100; sliderFill(e.target); $('lensCalVal').textContent = fmtNum(parseFloat(e.target.value), 1) + ' %'; drawLensCal(); });
$('btnLensCalPick').addEventListener('click', async () => { closeSheet('sheetLens'); closeSheet('sheetSettings'); showScreen('gallery'); toast(t('calPickHint')); });
$('btnLensCalSave').addEventListener('click', async () => {
  state.k1Cal = ui.lensCalK1; updateEffectiveK1(); scheduleRebuild(); requestRedraw();
  const c = Object.assign({ v: 1, ts: Date.now() }, cam.calib || {}, { k1: ui.lensCalK1 });
  await saveCalibToCamera(c, $('lensCalMsg'));
});
async function saveCalibToCamera(c, msgEl) {
  applyCamCalib(c);
  if (!cam.connected) { msgEl.textContent = t('calSavedLocal'); return; }
  if (!cam.pin) { msgEl.textContent = t('calSavedLocal') + ' ' + t('toastPinNeeded'); return; }
  try { await camPostCalib(c); msgEl.textContent = t('calSavedCam'); renderCamera(); }
  catch (e) { msgEl.textContent = pinErr(e.status) || t('errGeneric', { msg: e.message }); }
}
async function openRigCal() {
  if (!(await ensureCalibSeries())) { toast(t('calNeedSeries'), true); return; }
  ui.rigPending = null; $('rigResult').innerHTML = ''; $('rigMsg').textContent = ''; $('btnRigSave').disabled = true; openSheet('sheetRig');
}
$('btnRigPick').addEventListener('click', () => { closeSheet('sheetRig'); closeSheet('sheetSettings'); showScreen('gallery'); toast(t('calPickHint')); });
$('btnRigRun').addEventListener('click', async () => {
  if (!state.sourceFrames.length) return;
  $('rigMsg').textContent = t('rigWorking'); $('btnRigRun').disabled = true; await nextTick(); await nextTick();
  try {
    const gray = state.sourceFrames.map((c) => rgbaToGray(c.getContext('2d').getImageData(0, 0, W, H).data));
    const dist = parseFloat($('rigDist').value), it = activeItem();
    const res = estimateRig(gray, { distMm: dist > 0 ? dist * 10 : 0, handheld: !!(it && it.handheld) });
    ui.rigPending = res; renderRigResult(res);
    $('rigMsg').textContent = res.note === 'few' ? t('rigFew') : (res.ok ? t('rigOk', { n: res.nPoints }) : t('rigWeak'));
    $('btnRigSave').disabled = !(res.ok);
  } catch (err) { $('rigMsg').textContent = t('errGeneric', { msg: err.message }); }
  finally { $('btnRigRun').disabled = false; }
});
function renderRigResult(res) {
  const box = $('rigResult'); box.innerHTML = '';
  res.cams.forEach((c, i) => {
    const r = document.createElement('div'); r.className = 'r';
    r.innerHTML = '<b>' + (i + 1) + '</b><span>' + t('rigDy') + ' ' + fmtNum(c.dy, 2) + ' px</span><span>' + t('rigRoll') + ' ' + fmtNum(c.roll * 180 / Math.PI, 2) + '°</span><span>' + t('rigScale') + ' ' + fmtNum((c.scale - 1) * 100, 2) + ' %</span>';
    box.appendChild(r);
  });
  if (res.hfov) { const r = document.createElement('div'); r.className = 'r'; r.innerHTML = '<b>f</b><span style="grid-column:2/5">' + t('rigHfov', { deg: fmtNum(res.hfov, 1) }) + '</span>'; box.appendChild(r); }
}
$('btnRigSave').addEventListener('click', async () => {
  const res = ui.rigPending; if (!res || !res.ok) return;
  const c = Object.assign({ v: 1, ts: Date.now() }, cam.calib || {}, { rig: { cams: res.cams.map((x) => ({ dy: x.dy, roll: x.roll, scale: x.scale })) } });
  if (res.hfov) c.hfov = res.hfov;
  await saveCalibToCamera(c, $('rigMsg')); reapplyFrames();
});
$('btnRigClear').addEventListener('click', async () => {
  const c = Object.assign({ v: 1, ts: Date.now() }, cam.calib || {}); delete c.rig; c.rig = null; state.rig = null;
  await saveCalibToCamera(c, $('rigMsg')); reapplyFrames(); $('rigResult').innerHTML = '';
});
$('btnOpenRigCal').addEventListener('click', openRigCal); $('btnSetRigCal').addEventListener('click', () => { closeSheet('sheetSettings'); openRigCal(); });
$('btnOpenLensCal').addEventListener('click', openLensCal); $('btnSetLensCal').addEventListener('click', () => { closeSheet('sheetSettings'); openLensCal(); });

// ==========================================================================
// 10. NAVIGACE, PANELY, JAZYK, DEV
// ==========================================================================
function updateTopTitle() {
  const el = $('topTitle'); if (!el) return;
  const map = { studio: 'tabStudio', camera: 'tabCamera', gallery: 'tabGallery' };
  el.textContent = t(map[ui.screen || 'studio'] || 'tabStudio');
}
function showScreen(name) {
  ui.screen = name;
  ['studio', 'camera', 'gallery'].forEach((n) => { $('screen' + n[0].toUpperCase() + n.slice(1)).classList.toggle('hidden', n !== name); $('tab' + n[0].toUpperCase() + n.slice(1)).classList.toggle('active', n === name); });
  updateTopTitle();
  if (name === 'camera') { renderCamera(); camPoll(); }
  if (name === 'gallery') renderGallery();
  if (name === 'studio') { ui.lastShownFrame = -1; requestRedraw(); updatePivotMarker(); }
  try { window.scrollTo(0, 0); } catch (e) { /* nic */ }
}
if ($('btnTopBack')) $('btnTopBack').addEventListener('click', () => {
  showScreen(ui.screen === 'studio' ? 'gallery' : 'studio');
});
function setStudioTool(tool) {
  document.querySelectorAll('[data-tool]').forEach((b) => {
    const on = b.getAttribute('data-tool') === tool;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  document.querySelectorAll('.tool-pane').forEach((p) => {
    p.classList.toggle('hidden', p.getAttribute('data-pane') !== tool);
  });
}
document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setStudioTool(b.getAttribute('data-tool'))));
if ($('btnLoopBoomerang2')) $('btnLoopBoomerang2').addEventListener('click', () => { state.loopMode = 'boomerang'; state.seqPos = 0; syncControls(); requestRedraw(); });
if ($('btnLoopForward2')) $('btnLoopForward2').addEventListener('click', () => { state.loopMode = 'forward'; state.seqPos = 0; syncControls(); requestRedraw(); });
if ($('btnOpenMoreSettings')) $('btnOpenMoreSettings').addEventListener('click', () => { $('btnGear').click(); });
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => showScreen(b.getAttribute('data-go'))));
const OPEN_SHEETS = [];
function openSheet(id) {
  const el = $(id); el.classList.remove('hidden'); $('scrim').classList.remove('hidden');
  requestAnimationFrame(() => el.classList.add('open'));
  if (OPEN_SHEETS.indexOf(id) < 0) OPEN_SHEETS.push(id);
  if (id === 'sheetSettings') $('btnGear').setAttribute('aria-expanded', 'true');
}
function closeSheet(id) {
  const el = $(id); el.classList.remove('open'); const i = OPEN_SHEETS.indexOf(id); if (i >= 0) OPEN_SHEETS.splice(i, 1);
  setTimeout(() => { if (OPEN_SHEETS.indexOf(id) < 0) el.classList.add('hidden'); if (!OPEN_SHEETS.length) $('scrim').classList.add('hidden'); }, 260);
  if (id === 'sheetSettings') $('btnGear').setAttribute('aria-expanded', 'false');
}
function closeAllSheets() { OPEN_SHEETS.slice().forEach(closeSheet); }
$('btnGear').addEventListener('click', () => { syncControls(); const nc = $('selectNudgeCam'); [0, 2, 3].forEach((c, i) => { nc.options[i].textContent = t('adjustFrame', { n: c + 1 }); }); openSheet('sheetSettings'); });
$('btnCloseSettings').addEventListener('click', () => closeSheet('sheetSettings'));
$('btnCloseLens').addEventListener('click', () => closeSheet('sheetLens'));
$('btnCloseRig').addEventListener('click', () => closeSheet('sheetRig'));
$('btnCloseDev').addEventListener('click', () => closeSheet('devPanel'));
$('btnDevOpen').addEventListener('click', () => openSheet('devPanel'));
$('scrim').addEventListener('click', closeAllSheets);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAllSheets(); });
$('chkShowBlueprint').addEventListener('change', (e) => { state.showBlueprint = e.target.checked; requestRedraw(); });
$('zoomSlider').addEventListener('input', (e) => { const z = parseFloat(e.target.value); sliderFill(e.target); $('zoomValText').textContent = fmtNum(z, 1) + '×'; mainCanvas.style.transform = 'scale(' + z + ')'; });
$('btnLoopBoomerang').addEventListener('click', () => { state.loopMode = 'boomerang'; state.seqPos = 0; syncControls(); requestRedraw(); });
$('btnLoopForward').addEventListener('click', () => { state.loopMode = 'forward'; state.seqPos = 0; syncControls(); requestRedraw(); });
$('selectRawCam').addEventListener('change', (e) => { state.pinnedFrame = e.target.value === '' ? null : parseInt(e.target.value, 10); updatePins(); requestRedraw(); });

function renderAllDynamic() {
  renderLooks(); renderFilmLooks(); renderGallery(); renderCamera(); updateViewerName(); updateViewerInfo(); updatePivotButtons(); updatePins(); updateBatteryUI(); syncControls(); relabelDepthButtons(); updateTopTitle();
  $('langText').textContent = getLang() === 'cs' ? 'CZ' : 'EN'; document.documentElement.setAttribute('lang', getLang());
  const nc = $('selectNudgeCam'); [0, 2, 3].forEach((c, i) => { nc.options[i].textContent = t('adjustFrame', { n: c + 1 }); });
  ['frameStrip'].forEach((id) => $(id).setAttribute('aria-label', t('framesAria')));
}
$('btnLang').addEventListener('click', () => { setLang(getLang() === 'cs' ? 'en' : 'cs'); renderAllDynamic(); saveSettings(); });
window.addEventListener('resize', updatePivotMarker);

// ---- start ----
(async function start() {
  const sv = loadSettings();
  setLang(sv.lang === 'cs' || sv.lang === 'en' ? sv.lang : (/^(cs|sk)/i.test((navigator.language || '')) ? 'cs' : 'en'));
  applySettings(sv); buildStrip(); applyI18n(document); syncControls(); document.querySelectorAll('input[type=range]').forEach(sliderFill);
  $('espAddrInput').value = cam.base;
  mainCtx.fillStyle = '#0d0e0f'; mainCtx.fillRect(0, 0, W, H);
  await gdbOpen(); ui.gallery = await gdbAll(); sortGallery();
  try { const cc = JSON.parse(lsGet(CALIB_KEY, 'null')); if (cc) applyCamCalib(cc); } catch (e) { /* nic */ }
  renderAllDynamic(); renderGallery();
  requestAnimationFrame(renderLoop);
  if (ui.gallery.length) await openSeries(ui.gallery[0]);
  await camProbeSameOrigin(); $('espAddrInput').value = cam.base; startCamPolling();
  if (_qs.has('dev')) openSheet('devPanel');
})();
