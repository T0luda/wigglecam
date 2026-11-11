/* ============================================================================
 * WiggleCam 3D — webapp v3.3: uživatelské rozhraní (engine.js = výpočty, camera.js = foťák, store.js = galerie, i18n.js = jazyky)
 * ========================================================================== */
const $ = (id) => document.getElementById(id);
const mainCanvas = $('mainCanvas');
const mainCtx = mainCanvas.getContext('2d');
const loupeContainer = $('loupeContainer');
const loupeCtx = $('loupeCanvas').getContext('2d');
const pivotMarker = $('pivotMarker');

const ui = {
  screen: 'studio', gallery: [], activeKey: null, saveFmt: 'gif', dirty: true, lastShownFrame: -1, dragging: false,
  toastTimer: null, simBusy: false, saveBusy: false, pulling: false, fw: null, calibTarget: null, rigPending: null, lensCalK1: 0, thumbCanvases: [], persistTimer: null
};
const GEAR_TEETH = 8;

// ==========================================================================
// 0. POMOCNÉ: toast, texty, ikony
// ==========================================================================
// sticky = oznámení o probíhající práci (zůstane, dokud ho nezavolá hideToast); ostatní po chvíli samy zmizí
function toast(msg, isErr, sticky) {
  const el = $('toast'); el.textContent = msg; el.classList.toggle('err', !!isErr); el.classList.remove('hidden');
  clearTimeout(ui.toastTimer); if (!sticky) ui.toastTimer = setTimeout(() => el.classList.add('hidden'), isErr ? 5200 : 3200);
}
function hideToast() { clearTimeout(ui.toastTimer); $('toast').classList.add('hidden'); }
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
    lang: getLang(), look: state.lookPreset, fps: state.fps, hold: state.holdMs, ktMode: state.ktMode, autoMult: state.autoMult,
    keystone: Math.round(state.keystoneStrength * 100), k1ui: Math.round(-state.k1User * 100), hfov: state.hfov,
    autoCrop: state.autoCrop, equalize: state.equalize, rigOn: state.rigOn, gifSize: state.gifSize, saveFmt: ui.saveFmt,
    autoPull: $('chkAutoPull').checked, espBase: (cam.base === DEFAULT_CAM || cam.base === '') ? '' : cam.base
  });
}
state.gifSize = 720;
function applySettings(sv) {
  if (LOOK_PRESETS[sv.look]) applyLookValues(sv.look);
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
function syncControls() {                                       // stav -> posuvníky a popisky
  setSlider('fpsSlider', state.fps); $('fpsValText').textContent = state.fps + ' fps';
  setSlider('holdSlider', state.holdMs); $('holdValText').textContent = state.holdMs + ' ms';
  setSlider('ktStrengthSlider', state.autoMult); $('ktStrengthVal').textContent = '× ' + fmtNum(state.autoMult, 1);
  const ks = Math.round(state.keystoneStrength * 100), k1 = Math.round(-state.k1User * 100);
  setSlider('keystoneSlider', ks); $('keystoneValText').textContent = ks + ' %';
  setSlider('lensK1Slider', k1); $('lensK1ValText').textContent = (k1 > 0 ? '+' : '') + k1 + ' %';
  setSlider('hfovSlider', state.hfov); $('hfovValText').textContent = Math.round(state.hfov) + '°';
  $('chkAutoCrop').checked = state.autoCrop; $('chkEqualize').checked = state.equalize; $('chkRig').checked = state.rigOn;
  $('gifSizeSelect').value = String(state.gifSize);
  $('ktAuto').classList.toggle('active', state.ktMode === 'auto'); $('ktManual').classList.toggle('active', state.ktMode === 'manual');
  $('ktAutoCtl').classList.toggle('hidden', state.ktMode !== 'auto'); $('ktManualCtl').classList.toggle('hidden', state.ktMode !== 'manual');
  $('ktHelp').textContent = t(state.ktMode === 'auto' ? 'ktAutoHelp' : 'ktManualHelp');
  $('btnLoopBoomerang').classList.toggle('active', state.loopMode === 'boomerang'); $('btnLoopForward').classList.toggle('active', state.loopMode === 'forward');
  ['gif', 'mp4', 'jpg'].forEach((f) => $('saveFmt_' + f).classList.toggle('active', ui.saveFmt === f));
  renderLooks();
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
$('btnResetSettings').addEventListener('click', () => { applyLook('party'); state.ktMode = 'auto'; state.hfov = cam.calib && cam.calib.hfov ? cam.calib.hfov : SIM_HFOV_DEG; state.autoCrop = true; state.equalize = true; state.rigOn = true; state.gifSize = 720; syncControls(); reapplyFrames(); saveSettings(); toast(t('toastReset')); });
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
  while (ui.gallery.length > MAX_SERIES) {                      // nejstarší vypadne (stejně jako v kruhové paměti foťáku)
    const old = ui.gallery.pop(); if (old._url) URL.revokeObjectURL(old._url);
    try { await gdbDelete(old.key); } catch (e) { /* nic */ }
  }
  try { await gdbPut(item); } catch (e) { toast(t('toastStoreFull'), true); }
  renderGallery();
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
  ui.activeKey = item.key;
  const canvases = preloaded || await blobsToCanvases(item.frames);
  state.handheld = !!item.handheld; state.pinnedFrame = null; state.seqPos = 0; state.lastTick = 0;
  setRawFrames(canvases, { rig: item.src === 'camera' });
  if (item.pivotMode === 'manual' && item.pivot) { state.pivotMode = 'manual'; findRedPointAcross4Frames(item.pivot.x, item.pivot.y); }
  else { state.pivotMode = 'auto'; runAutoPivot(); }
  state.mode = 'play';
  renderStrip(); updateViewerName(); updatePivotButtons(); renderGallery(); relabelDepthButtons(); requestRedraw();
  $('emptyState').classList.add('hidden');
}
function runAutoPivot() {
  const p = findAutoPivot();
  findRedPointAcross4Frames(p.x, p.y);
  ui.autoInfo = p;
}
function reapplyFrames() {                                      // změna vyrovnání jasu / kalibrace => znovu připravit snímky a bod
  const item = activeItem(); if (!item || !state.sourceFrames.length) return;
  setRawFrames(state.sourceFrames, { rig: item.src === 'camera' });
  if (state.pivotMode === 'manual') findRedPointAcross4Frames(state.pivotPoint.x, state.pivotPoint.y); else runAutoPivot();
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
  ui.activeKey = null; state.rawFrames = []; state.sourceFrames = []; state.grayFrames = [];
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
    x.addEventListener('click', (ev) => { ev.stopPropagation(); if (confirm(t('confirmDelete', { n: pad3(item.no) }))) deleteSeries(item.key); });
    card.appendChild(open); card.appendChild(x); grid.appendChild(card);
  });
  $('galleryEmpty').classList.toggle('hidden', ui.gallery.length > 0);
  $('galleryCount').textContent = ui.gallery.length + ' / ' + MAX_SERIES + (gdb.persistent ? '' : ', ' + t('galMemOnly'));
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
    renderFrame(mainCtx, state.currentFrameIdx, W, H);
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
function updatePins() { ui.thumbCanvases.forEach((th, i) => th.btn.classList.toggle('pin', state.pinnedFrame === i)); $('stripMeta').textContent = state.sourceFrames.length ? (state.pinnedFrame === null ? t('stripPlay') : t('stripPinned', { n: state.pinnedFrame + 1 })) : ''; }
function renderStrip() {
  ui.thumbCanvases.forEach((th, i) => {
    const g = th.canvas.getContext('2d'); g.fillStyle = '#0d0e0f'; g.fillRect(0, 0, 128, 96);
    const src = state.sourceFrames[i]; if (src) g.drawImage(src, 0, 0, src.width, src.height, 0, 0, 128, 96);
  });
  updatePins(); ui.lastShownFrame = -1;
}
function updateViewerName() { const it = activeItem(); $('viewerName').textContent = it ? t('viewerNo', { n: pad3(it.no) }) : ''; $('viewerName').classList.toggle('hidden', !it); }
function depthText() {                                           // odhad vzdálenosti bodu z kroku: Z = f * B / krok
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
  if (state.matchNote === 'flat') return t('noteFlat'); if (state.matchNote === 'weak') return t('noteWeak'); if (state.matchNote === 'ambiguous') return t('noteAmb');
  if (state.cropNote === 'small') return t('noteSmall');
  return '';
}
function updatePivotButtons() {
  $('btnPivotAuto').classList.toggle('active', state.pivotMode === 'auto'); $('btnPivotManual').classList.toggle('active', state.pivotMode === 'manual');
  const note = pivotNoteText();
  $('pivotHint').textContent = note || t(state.mode === 'pivot' ? 'hintDrag' : (state.pivotMode === 'auto' ? 'hintAuto' : 'hintManual'));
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
function getCanvasCoords(clientX, clientY) {
  const rect = mainCanvas.getBoundingClientRect();
  const x = ((clientX - rect.left) / rect.width) * W, y = ((clientY - rect.top) / rect.height) * H;
  const m = Math.round(20 * S) + 2;                              // vzorek musí být celý ve snímku
  return { x: Math.max(m, Math.min(W - 1 - m, x)), y: Math.max(m, Math.min(H - 1 - m, y)) };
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
function endDrag() { ui.dragging = false; loupeContainer.classList.add('hidden'); }
mainCanvas.addEventListener('pointerdown', (e) => {
  if (!state.rawFrames.length) return;
  state.mode = 'pivot'; ui.dragging = true; updatePivotButtons();
  try { mainCanvas.setPointerCapture(e.pointerId); } catch (err) { /* nic */ }
  showLoupeAt(e.clientX, e.clientY);
});
mainCanvas.addEventListener('pointermove', (e) => { if (ui.dragging) showLoupeAt(e.clientX, e.clientY); });
mainCanvas.addEventListener('pointerup', (e) => {
  if (!ui.dragging) return;
  endDrag();
  const pos = getCanvasCoords(e.clientX, e.clientY);
  state.mode = 'play'; state.pivotMode = 'manual'; ui.lastShownFrame = -1;
  findRedPointAcross4Frames(pos.x, pos.y);
  pivotMarker.classList.remove('pulse'); void pivotMarker.offsetWidth; pivotMarker.classList.add('pulse');
  updatePivotButtons(); requestRedraw();
});
mainCanvas.addEventListener('pointercancel', () => { if (ui.dragging) { endDrag(); state.mode = 'play'; updatePivotMarker(); updatePivotButtons(); requestRedraw(); } });
$('btnPivotAuto').addEventListener('click', () => { if (!state.rawFrames.length) return; state.pivotMode = 'auto'; runAutoPivot(); updatePivotButtons(); requestRedraw(); });
$('btnPivotManual').addEventListener('click', () => { state.pivotMode = 'manual'; const it = activeItem(); if (it) { it.pivotMode = 'manual'; persistActiveSoon(); } updatePivotButtons(); updateViewerInfo(); toast(t('toastTapToPick')); });

// ==========================================================================
// 6. NAHRÁNÍ 4 FOTEK Z MOBILU A DEMO SCÉNA
// ==========================================================================
$('inputCustomPhotos').addEventListener('change', async (e) => {
  const all = Array.from(e.target.files || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  e.target.value = '';
  if (all.length < 4) { toast(t('errNeed4'), true); return; }
  try {
    const canvases = await blobsToCanvases(all.slice(0, 4));
    if (all.length > 4) toast(t('toastUsedFirst4', { n: all.length }));
    await addSeriesFromCanvases(canvases, { src: 'upload', handheld: true });
    showScreen('studio');
    toast(t('toastPickPivot'));
  } catch (err) { toast(t('errDecode', { msg: err.message }), true); }
});
// Testovací série v Dev panelu: scéna ze selectu (studio / pokoj / ulice = scenes.js, "classic" = stará neonová ukázka), volitelně simulace levných
// senzorů a chyba sestavení. Realistická scéna se počítá pár sekund (4 Workery), po tu dobu jsou tlačítka zamčená a toast ukazuje postup.
function simButtons(disabled) { ['btnSimShutter', 'btnSimFlat', 'btnEmptyDemo', 'btnMockShot'].forEach((id) => { const b = $(id); if (b) b.disabled = disabled; }); }
async function addDemoSeries(opts) {
  opts = opts || {};
  if (ui.simBusy) return;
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
function seenKey() { return 'wigglecam.seen.' + camId(); }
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
    const item = { key: key, no: nextSeriesNo(), ts: Date.now(), src: 'camera', handheld: false, frames: blobs, thumb: await makeThumb(canvases[REF_CAM]), pivot: null, pivotMode: 'auto', camSeries: sid };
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
function startCamPolling() { if (cam.timer) return; cam.timer = setInterval(() => { if (!document.hidden) camPoll(); }, 2500); camPoll(); }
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
  if (!confirm(t('confirmDeleteCam'))) return;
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
$('inputOtaBin').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  const err = await validateFirmwareFile(file);
  if (err) { $('cachedFwStatus').textContent = t('fw_' + err, { size: file.size }); ui.fw = null; $('btnPushOtaToEsp').disabled = true; return; }
  ui.fw = file; $('cachedFwStatus').textContent = t('fwPicked', { name: file.name, kb: Math.round(file.size / 1024) }); $('btnPushOtaToEsp').disabled = false;
});
$('btnPushOtaToEsp').addEventListener('click', async () => {
  if (!ui.fw) return;
  if (!cam.pin) { $('otaStatusLog').textContent = t('toastPinNeeded'); return; }
  const btn = $('btnPushOtaToEsp'); btn.disabled = true; setProg('otaProgressBar', 0.01); $('otaStatusLog').textContent = t('fwSending');
  const r = await camOta(ui.fw, ui.fw.name, (f) => setProg('otaProgressBar', Math.min(0.99, f)));
  if (r.ok) { setProg('otaProgressBar', 1); $('otaStatusLog').textContent = t('fwOk'); }
  else { setProg('otaProgressBar', 0); $('otaStatusLog').textContent = pinErr(r.status) || t('fwFail', { msg: r.status + ' ' + r.text }); btn.disabled = false; }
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
function recordVideoBlob() {                                     // vrací Promise<Blob>; nahrává se z hledáčku, celé cykly smyčky
  return new Promise((resolve, reject) => {
    if (typeof MediaRecorder === 'undefined' || !mainCanvas.captureStream) { reject(new Error('norec')); return; }
    const mime = pickRecorderMime(), opts = mime ? { mimeType: mime, videoBitsPerSecond: 25000000 } : { videoBitsPerSecond: 25000000 };
    let recorder; try { recorder = new MediaRecorder(mainCanvas.captureStream(60), opts); } catch (err) { reject(err); return; }
    state.mode = 'play'; state.pinnedFrame = null;
    const cycleMs = timelineTotalMs(), cycles = Math.max(1, Math.round(3000 / cycleMs)), durationMs = Math.round(cycles * cycleMs), tl = buildTimeline();
    state.recording = true; state.seqPos = tl.length - 1; state.lastTick = 0; requestRedraw();
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    recorder.onstop = () => {
      const type = recorder.mimeType || mime || 'video/webm';
      try { recorder.stream.getTracks().forEach((tr) => tr.stop()); } catch (e) { /* nic */ }
      state.recording = false; requestRedraw(); resolve(new Blob(chunks, { type: type }));
    };
    recorder.start();
    setTimeout(() => { if (recorder.state !== 'inactive') recorder.stop(); }, durationMs + 80);
  });
}
function exportBusy() { return state.recording || state.encodingGif || ui.saveBusy; }
async function exportGifFlow() {
  const st = $('exportStatusText');
  if (exportBusy()) return;
  if (state.rawFrames.length < 4) { st.textContent = t('exportNeedSeries'); return; }
  state.encodingGif = true; $('btnExportGif').disabled = true;
  try {
    const blob = await buildGifBlob((phase, c) => { st.textContent = phase === 'render' ? t('gifRender', { i: c + 1 }) : t('gifEncode', { w: state.gifSize, h: Math.round(state.gifSize * 3 / 4) }); setProg('exportProg', phase === 'render' ? (c + 1) / 6 : 0.8); });
    downloadBlob(blob, fileBase() + '.gif'); setProg('exportProg', 1);
    st.textContent = t('gifDone', { size: fmtBytes(blob.size), w: state.gifSize, h: Math.round(state.gifSize * 3 / 4) });
  } catch (err) { st.textContent = t('exportFail', { msg: err && err.message ? err.message : err }); setProg('exportProg', 0); }
  finally { state.encodingGif = false; $('btnExportGif').disabled = false; }
}
async function exportVideoFlow() {
  const st = $('exportStatusText');
  if (exportBusy()) return;
  if (state.rawFrames.length < 4) { st.textContent = t('exportNeedSeries'); return; }
  $('btnExportVideo').disabled = true; st.textContent = t('videoRec', { s: fmtNum(timelineTotalMs() * Math.max(1, Math.round(3000 / timelineTotalMs())) / 1000, 1) }); setProg('exportProg', 0.4);
  try {
    const blob = await recordVideoBlob(), ext = blob.type.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
    downloadBlob(blob, fileBase() + '.' + ext); setProg('exportProg', 1);
    st.textContent = t('videoDone', { ext: ext.toUpperCase(), size: fmtBytes(blob.size) }) + (ext === 'webm' ? ' ' + t('videoWebm') : '');
  } catch (err) { st.textContent = err.message === 'norec' ? t('errNoRec') : t('exportFail', { msg: err.message }); setProg('exportProg', 0); }
  finally { $('btnExportVideo').disabled = false; }
}
async function shareFlow() {
  if (exportBusy() || state.rawFrames.length < 4) return;
  state.encodingGif = true;
  try { const blob = await buildGifBlob(); const f = new File([blob], fileBase() + '.gif', { type: 'image/gif' }); await navigator.share({ files: [f], title: 'Wigglegram' }); }
  catch (err) { if (err && err.name !== 'AbortError') toast(t('errGeneric', { msg: err.message }), true); }
  finally { state.encodingGif = false; }
}
$('btnExportGif').addEventListener('click', exportGifFlow);
$('btnExportVideo').addEventListener('click', exportVideoFlow);
$('btnShare').addEventListener('click', shareFlow);
(function () {                                                    // navigator.share se souborem umí jen HTTPS; na http://192.168.4.1 tlačítko není
  try { const f = new File([new Blob(['x'], { type: 'image/gif' })], 'x.gif', { type: 'image/gif' }); if (navigator.canShare && navigator.canShare({ files: [f] })) $('btnShare').classList.remove('hidden'); } catch (e) { /* bez sdílení */ }
})();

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
function showScreen(name) {
  ui.screen = name;
  ['studio', 'camera', 'gallery'].forEach((n) => { $('screen' + n[0].toUpperCase() + n.slice(1)).classList.toggle('hidden', n !== name); $('tab' + n[0].toUpperCase() + n.slice(1)).classList.toggle('active', n === name); });
  if (name === 'camera') { renderCamera(); camPoll(); }
  if (name === 'gallery') renderGallery();
  if (name === 'studio') { ui.lastShownFrame = -1; requestRedraw(); updatePivotMarker(); }
  try { window.scrollTo(0, 0); } catch (e) { /* nic */ }
}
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
  renderLooks(); renderGallery(); renderCamera(); updateViewerName(); updateViewerInfo(); updatePivotButtons(); updatePins(); updateBatteryUI(); syncControls(); relabelDepthButtons();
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
