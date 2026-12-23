/* ============================================================================
 * Parallax — engine v3.3  (bez DOM: jen vytváří <canvas>; UI je v app.js)
 * Geometrie (W_i, W_i^-1, 120 pásů), hledání bodu (ZNCC), Auto-pivot, Auto/Manual lichoběžník, kalibrace, GIF89a
 * ========================================================================== */
const W = 1440, H = 1080;                    // HD pracovní rozlišení (4:3). Fotky z foťáku (800x600) se zvětší, mobilní se zmenší.
const S = W / 800;                           // měřítko vůči návrhu 800x600 (demo scéna, konstanty hledání, jednotky kalibrace)
const REF_CAM = 1;                           // referenční je Fotka 2 (index 1): hledání i ořez jdou symetricky doleva i doprava
const WARP_STRIPS = 120;                     // na kolik svislých pásů se každá fotka rozřeže při lichoběžníkové deformaci
const BASELINE_MM = 20;                      // rozteč sousedních čoček na desce (dokumentace projektu)
const SIM_HFOV_DEG = 66;                     // vodorovný zorný úhel simulované kamery (= výchozí předpoklad pro skutečnou čočku)
const SIM_F = 400 / Math.tan(SIM_HFOV_DEG * Math.PI / 360);          // ohnisková vzdálenost simulátoru v px při šířce 800
const SIM_CAM_X = [-30, -10, 10, 30];        // polohy čoček v simulátoru (mm), rozteč BASELINE_MM
const MIN_MATCH_SCORE = 0.6;                 // pod touto korelací hlásíme slabou shodu
const FLAT_VAR = 9;                          // rozptyl na pixel, pod kterým je vzorek "bez textury" (~ sigma 3)
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const HANDHELD_OPTS = { independent: true, maxStep: 130 * S, searchX: 40 * S, searchY: 70 * S, maxX: 420, maxY: 220, vy: 18 };  // fotky z ruky: nezávislé 2D hledání (nerovnoměrné kroky i svislé ujetí)
const AUTO_PIVOT_MIN_SAMPLES = 3;            // Auto-pivot: nejbližší skupina vzorků o stejné hloubce, která má aspoň tolik členů, je hlavní objekt
const AUTO_KT_IDENTITY = 0.0015;             // pod touto hodnotou theta považujeme deformaci za nulovou (< 1 px na okraji)

// Vzhledové presety (vždy boomerang 1-2-3-4-3-2). fps = snímků za sekundu, hold = pauza na krajních snímcích (ms),
// ks = násobek lichoběžníku (0 = čistý 2D posun bez zkreslení svislic jako Nishika/Nimslo; >0 jen pro volitelný efekt Hloubka/Portrét), k1 = posuvník (+ válec, - narovnání)
const LOOK_PRESETS = {
  party:    { fps: 10, hold: 0,   ks: 0,   k1: 0 },
  smooth:   { fps: 7,  hold: 160, ks: 0,   k1: 0 },
  snap:     { fps: 16, hold: 0,   ks: 0,   k1: 0 },
  portrait: { fps: 8,  hold: 200, ks: 0.6, k1: 4 },
  deep:     { fps: 9,  hold: 120, ks: 1.5, k1: 0 }
};
const FILM_LOOKS = {
  original:   { label: 'Original',    con: 1.00, sat: 1.00, r: 1.00, g: 1.00, b: 1.00, lift: 0,  warm: 0,  mono: false, vig: 0.00 },
  classic400: { label: 'Classic 400', con: 1.12, sat: 1.10, r: 1.06, g: 1.01, b: 0.91, lift: 7,  warm: 10, mono: false, vig: 0.16 },
  flash800:   { label: 'Flash 800',   con: 1.24, sat: 1.16, r: 1.03, g: 1.00, b: 1.06, lift: -4, warm: -4, mono: false, vig: 0.28 },
  sunfade:    { label: 'Sunfade',     con: 0.92, sat: 0.84, r: 1.09, g: 1.02, b: 0.86, lift: 18, warm: 14, mono: false, vig: 0.12 },
  mono400:    { label: 'Mono 400',    con: 1.26, sat: 0.00, r: 1.00, g: 1.00, b: 1.00, lift: 4,  warm: 0,  mono: true,  vig: 0.22 }
};
const KS_MANUAL_PER_MULT = 12;               // v režimu Ručně odpovídá násobek 1 asi 12 % (typická scéna ve vzdálenosti ~2 m)

const state = {
  sourceFrames: [],    // 4 snímky tak, jak byly nahrány/vyfoceny (HD canvas)
  rectifiedFrames: [], // 4 snímky po kalibraci modulu (před vyrovnáním jasu na společném překryvu)
  rectifiedRgba: [],   // RGBA buffer rectifiedFrames pro rychlé vyrovnání jasu na safeBlueBox
  rawFrames: [],       // snímky pro vykreslení (po kalibraci modulu a vyrovnání jasu na společném překryvu)
  grayFrames: [],      // šedotónové kopie (Uint8Array) pro hledání shody
  handheld: false,     // série z fotek z ruky => širší svislé hledání
  equalize: true,      // vyrovnat jas/barvy mezi kamerami na společném překryvu (každý senzor má vlastní auto-expozici)
  eqApplied: false,
  eqSig: '',           // podpis naposledy vyrovnaného překryvu (aby se při tahu posuvníku nepřepočítávalo zbytečně)
  framesVer: 0,        // v3.5: číslo sady snímků (roste při každém setRawFrames); předvykreslené snímky se podle něj zahazují
  rigOn: true,         // použít kalibraci modulu (svislý posun, náklon a měřítko čoček)
  rig: null,           // { cams:[{dy,roll,scale}x4] } dy v px při šířce 800, roll v rad
  mode: 'play',
  pivotPoint: { x: Math.round(W / 2), y: Math.round(H / 2) },
  pivotMode: 'auto',   // 'auto' = bod vybere aplikace, 'manual' = bod vybral uživatel klepnutím
  rawMatchedPoints: [0, 1, 2, 3].map(() => ({ x: 0, y: 0, score: 1 })),
  warpedMatchedPoints: [0, 1, 2, 3].map(() => ({ x: 0, y: 0 })),
  finalShifts: [0, 1, 2, 3].map(() => ({ dx: 0, dy: 0 })),
  matchNote: '',       // kód: '' | 'flat' | 'weak' | 'uneven' | 'ambiguous'   (text přidává UI podle jazyka)
  cropNote: '',        // kód: '' | 'small'
  stepDxEstimate: 0,
  ktMode: 'auto',      // 'auto' = fyzikální natočení podle změřeného kroku a čočky, 'manual' = pevná síla v %
  ktShape: 'classic',  // v3.7: tvar lichoběžníku: 'classic' = původní rovnice (vodorovně 1 + 0,30·θ·x, výchozí: na rovnoběžné soustavě vychází lépe, viz test/keystone_compare.js), 'phys' = fyzikální homografie natočené kamery (1 − θ·x)
  autoMult: 0.0,       // Auto: výchozí 0 = čistý 2D posun bez umělého lichoběžníku (Nishika/Nimslo); >0 v presetu Portrét/Hloubka
  keystoneStrength: 0.0,    // Ručně: pevná síla (1.0 = 100 %)
  k1User: 0.0,         // k1 podle presetu / posuvníku (v rovnici; posuvník ukazuje -k1)
  k1Cal: 0.0,          // k1 z kalibrace čočky (kladné = narovnává soudek)
  lensK1: 0.0,         // k1 skutečně použité = k1Cal + k1User
  hfov: SIM_HFOV_DEG,  // vodorovný zorný úhel čočky (°)
  lookPreset: 'party',
  filmLook: 'classic400',
  filmStrength: 65,
  showBlueprint: false,
  autoCrop: true,
  safeBlueBox: { x: 0, y: 0, w: W, h: H },
  loopMode: 'boomerang',
  fps: 10,
  holdMs: 0,
  pinnedFrame: null,   // null = animace, 0..3 = držet tento snímek
  currentFrameIdx: 0,
  seqPos: 0,
  lastTick: 0,
  recording: false,
  encodingGif: false
};
state.rawMatchedPoints.forEach((p) => { p.x = state.pivotPoint.x; p.y = state.pivotPoint.y; });
const engineHooks = { onRebuild: null, onMatch: null };      // UI se přihlásí: překreslení popisků po přepočtu / po nalezení bodu

function updateEffectiveK1() { state.lensK1 = state.k1Cal + state.k1User; }
function setK1FromUi(pct) { state.k1User = -(pct / 100); updateEffectiveK1(); }   // posuvník +12 % = válec (okraje menší); v rovnici k1 = -0.12
function focalHD() { return (W / 2) / Math.tan(state.hfov * Math.PI / 360); }       // ohnisková vzdálenost v HD px
function hfovFromFocalHD(f) { return 2 * Math.atan((W / 2) / f) * 180 / Math.PI; }
function voltageToPercentLUT(v) {
  const lut = [[4.20, 100], [4.06, 90], [3.98, 80], [3.92, 70], [3.85, 60], [3.80, 50], [3.74, 40], [3.68, 30], [3.62, 20], [3.55, 10], [3.35, 0]];
  if (v >= lut[0][0]) return 100; if (v <= lut[lut.length - 1][0]) return 0;
  for (let i = 0; i < lut.length - 1; i++) {
    const [vH, pH] = lut[i], [vL, pL] = lut[i + 1];
    if (v <= vH && v >= vL) return Math.round(pL + ((v - vL) / (vH - vL)) * (pH - pL));
  }
  return 0;
}

// ==========================================================================
// 1. ČASOVÁ OSA: boomerang 1-2-3-4-3-2 (smyčka 1-2-3-4 jen v Dev panelu) + pauza na krajních snímcích
// ==========================================================================
function buildTimeline() {
  const seq = state.loopMode === 'boomerang' ? [0, 1, 2, 3, 2, 1] : [0, 1, 2, 3];
  const base = 1000 / state.fps;
  return seq.map((c) => ({ cam: c, ms: base + ((c === 0 || c === 3) ? state.holdMs : 0) }));
}
function timelineTotalMs() { return buildTimeline().reduce((a, b) => a + b.ms, 0); }
function advanceTimeline(timestamp) {               // vrací true, když se změnil zobrazený snímek
  if (state.pinnedFrame !== null) { const ch = state.currentFrameIdx !== state.pinnedFrame; state.currentFrameIdx = state.pinnedFrame; return ch; }
  const tl = buildTimeline();
  if (state.seqPos >= tl.length) state.seqPos = 0;
  const cur = tl[state.seqPos], dt = timestamp - state.lastTick;
  if (dt < cur.ms) return false;
  state.lastTick = dt > 2 * cur.ms ? timestamp : state.lastTick + cur.ms;
  state.seqPos = (state.seqPos + 1) % tl.length;
  state.currentFrameIdx = tl[state.seqPos].cam;
  return true;
}

// ==========================================================================
// 2. LICHOBĚŽNÍKOVÁ 3D TRANSFORMACE: PÁR ROVNIC W_i(x,y) A W_i^-1(u,v)
//    Svislé měřítko 1 + θ·u a zakřivení k1 jsou tvoje; vodorovná složka je od v3.7 volitelná (ktCoef: fyzikální −1 nebo původní 0,30).
//    Odkud se bere theta:
//    Ručně: theta = (cam-1.5)*0.055*síla   (pevné procento, jako dřív)
//    Auto : theta = (cam-1.5) * násobek * W*krok/(2 f^2)  = natočení, které by měly kamery při sbíhání k bodu v hloubce, kde je krok
//           (krok = f*B/Z se změří shodou bodu, f plyne ze zorného úhlu čočky) => správně pro blízké i vzdálené scény
// ==========================================================================
function effectiveStep() {                      // společný krok rozteče (HD px na jednu kameru), z aktuálně použitých bodů
  const rp = state.rawMatchedPoints; let s = 0, n = 0;
  for (let c = 0; c < 4; c++) if (c !== REF_CAM && rp[c] && rp[REF_CAM]) { s += (rp[c].x - rp[REF_CAM].x) / (c - REF_CAM); n++; }
  return n ? s / n : 0;
}
function getCamTheta(camIdx) {
  if (state.ktMode === 'auto') {
    if (state.handheld) return 0; // u fotek z mobilu/ruky neznáme rozteč ani natočení (toe-in) => čistý posun bez umělého lichoběžníku
    const f = focalHD();
    const th = (camIdx - 1.5) * state.autoMult * W * Math.abs(effectiveStep()) / (2 * f * f);
    return Math.max(-0.14, Math.min(0.14, th));
  }
  return (camIdx - 1.5) * 0.055 * state.keystoneStrength;
}
// v3.7: vodorovná složka lichoběžníku. Natočení kamery o malý úhel kolem svislé osy je homografie: svislé měřítko 1 + θ·u (stejné v obou
// tvarech) a vodorovně x -> x / (1 − θ·x), tj. koeficient −1. Původní rovnice měly +0,30 (opačné znaménko a asi třetinová síla).
// Dopředná: u = x / (1 + c·θ·x); zpětná: x = u / (1 − c·θ·u) (přesná inverze); c = −1 (fyzikální) nebo 0,30 (původní).
function ktCoef() { return state.ktShape === 'classic' ? 0.30 : -1; }
function forwardWarpPoint(x, y, camIdx) {
  const theta = getCamTheta(camIdx);
  const k1 = state.lensK1;
  const hx = W / 2, hy = H / 2;
  const nx = (x - hx) / hx;
  const ny = (y - hy) / hy;
  const denom = 1 + ktCoef() * theta * nx;
  const nu = Math.abs(denom) > 0.001 ? (nx / denom) : nx;
  const scaleY = 1 + theta * nu + k1 * (nu * nu);
  const nv = ny * scaleY;
  return { u: hx + hx * nu, v: hy + hy * nv };
}
function inverseWarpPoint(u, v, camIdx) {
  const theta = getCamTheta(camIdx);
  const k1 = state.lensK1;
  const hx = W / 2, hy = H / 2;
  const nu = (u - hx) / hx;
  const nv = (v - hy) / hy;
  const denom = 1 - ktCoef() * theta * nu;
  const nx = Math.abs(denom) > 0.001 ? (nu / denom) : nu;
  const scaleY = 1 + theta * nu + k1 * (nu * nu);
  const ny = Math.abs(scaleY) > 0.001 ? (nv / scaleY) : nv;
  return { x: hx + hx * nx, y: hy + hy * ny };
}
function scaleYAtColumn(u, camIdx) {          // svislé měřítko ve sloupci u (spojité souřadnice)
  const nu = (u - W / 2) / (W / 2);
  return 1 + getCamTheta(camIdx) * nu + state.lensK1 * nu * nu;
}
function isIdentityWarp() { return Math.abs(getCamTheta(3)) < AUTO_KT_IDENTITY && Math.abs(getCamTheta(0)) < AUTO_KT_IDENTITY && Math.abs(state.lensK1) < 0.001; }

// Platná oblast deformovaného snímku (lichoběžník se šikmými stěnami): sloupce uMin..uMax a výška ve sloupci u.
// Okraje pásů se kreslí přesně; svislé měřítko je v rámci pásu konstantní => rezerva "margin" pro ořez.
function warpValidInfo(cam) {
  const theta = getCamTheta(cam), k1 = state.lensK1, a = ktCoef() * theta, hx = W / 2;
  let uMin = Infinity, uMax = -Infinity, maxSlope = 0, prev = null;
  for (let u = 0; u < W; u++) {
    const nu = (u + 0.5 - hx) / hx;
    const denom = 1 - a * nu;
    const nx = Math.abs(denom) > 0.001 ? nu / denom : nu;
    const sx = hx + hx * nx - 0.5;
    const s = 1 + theta * nu + k1 * nu * nu;
    if (sx < 0 || sx > W - 1 || s < 0.05) { prev = null; continue; }
    if (u < uMin) uMin = u;
    if (u + 1 > uMax) uMax = u + 1;
    if (prev !== null) maxSlope = Math.max(maxSlope, Math.abs(s - prev));
    prev = s;
  }
  if (!(uMin < uMax)) return null;
  const margin = maxSlope * (W / WARP_STRIPS / 2) * (H / 2) + 1;
  return {
    uMin: uMin, uMax: uMax, margin: margin,
    half: function (u, exact) { const s = scaleYAtColumn(u, cam); return Math.max(0, (H / 2 - 0.5) * s - (exact ? 0 : margin)); }
  };
}

// Přepočet polohy bodu po deformaci a posunů: [X_nové, Y_nové] = W_i(X_i, Y_i); kotva = bod referenční Fotky 2
function rebuildWarpedCanvasesAndShifts() {
  if (state.rawFrames.length < 4) return;
  for (let cam = 0; cam < 4; cam++) {
    const rp = state.rawMatchedPoints[cam];
    const wp = forwardWarpPoint(rp.x + 0.5, rp.y + 0.5, cam);       // indexový prostor pixelů => +-0.5
    state.warpedMatchedPoints[cam] = { x: wp.u - 0.5, y: wp.v - 0.5 };
  }
  const anchor = state.warpedMatchedPoints[REF_CAM];
  for (let cam = 0; cam < 4; cam++) {
    state.finalShifts[cam] = { dx: anchor.x - state.warpedMatchedPoints[cam].x, dy: anchor.y - state.warpedMatchedPoints[cam].y };
  }
  recalcSafeBlueCropBox();
  applyOverlapEqualization();                                       // v3.9: vyrovnání jasu/barev až na společném překryvu safeBlueBox!
  if (engineHooks.onRebuild) engineHooks.onRebuild();
}
let rebuildQueued = false;
function scheduleRebuild() {                   // sloučí lavinu "input" událostí posuvníků do 1 přepočtu na snímek
  if (rebuildQueued) return;
  rebuildQueued = true;
  requestAnimationFrame(() => { rebuildQueued = false; rebuildWarpedCanvasesAndShifts(); });
}

// Největší obdélník 4:3 uvnitř průniku platných oblastí VŠECH čtyř posunutých lichoběžníků (hlídá všechny šikmé stěny).
// Mezi stejně velkými možnostmi vybere tu, jejíž střed je nejblíž kotvě (červenému bodu).
function recalcSafeBlueCropBox() {
  const STEP = 4, sh = state.finalShifts, infos = [];
  state.cropNote = '';
  for (let c = 0; c < 4; c++) { const inf = warpValidInfo(c); if (inf) infos.push(inf); }
  const fallback = () => {
    const bw = W * 0.6;
    state.cropNote = 'small';
    state.safeBlueBox = { x: (W - bw) / 2, y: (H - bw * 0.75) / 2, w: bw, h: bw * 0.75 };
  };
  if (infos.length < 4) return fallback();
  let X0 = -Infinity, X1 = Infinity;
  for (let c = 0; c < 4; c++) { X0 = Math.max(X0, infos[c].uMin + sh[c].dx); X1 = Math.min(X1, infos[c].uMax + sh[c].dx); }
  X0 = Math.ceil(X0) + 1; X1 = Math.floor(X1) - 1;
  const n = Math.floor((X1 - X0) / STEP) + 1;
  if (n < 40) return fallback();
  const L = new Float32Array(n), U = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = X0 + i * STEP;
    let lo = -Infinity, hi = Infinity;
    for (let c = 0; c < 4; c++) {
      const hh = infos[c].half(x - sh[c].dx, false), cy = H / 2 + sh[c].dy;
      lo = Math.max(lo, cy - hh); hi = Math.min(hi, cy + hh);
    }
    L[i] = lo; U[i] = hi;
  }
  const ratio = H / W;
  const feasibleAt = (m, i) => {               // okno o m vzorcích od i: výška průniku musí pojmout 4:3
    let lo = -Infinity, hi = Infinity;
    for (let j = i; j < i + m; j++) { if (L[j] > lo) lo = L[j]; if (U[j] < hi) hi = U[j]; }
    return (hi - lo) >= (m - 1) * STEP * ratio ? { lo: lo, hi: hi } : null;
  };
  const exists = (m) => { for (let i = 0; i + m <= n; i++) if (feasibleAt(m, i)) return true; return false; };
  let lo = 30, hi = n;
  if (!exists(lo)) return fallback();
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (exists(mid)) lo = mid; else hi = mid - 1; }
  const m = lo, bw = (m - 1) * STEP, bh = bw * ratio, anchor = state.warpedMatchedPoints[REF_CAM];
  let bestI = -1, bestD = Infinity, bestR = null;
  for (let i = 0; i + m <= n; i++) {
    const r = feasibleAt(m, i);
    if (!r) continue;
    const d = Math.abs(X0 + i * STEP + bw / 2 - (anchor.x + 0.5));
    if (d < bestD) { bestD = d; bestI = i; bestR = r; }
  }
  const x = X0 + bestI * STEP;
  const y = Math.max(bestR.lo, Math.min(bestR.hi - bh, anchor.y + 0.5 - bh / 2));
  state.safeBlueBox = { x: x, y: y, w: bw, h: bh };
}

// ==========================================================================
// 3. VYKRESLENÍ V JEDNOM PRŮCHODU (120 svislých pásů; deformace + posun + ořez najednou => jediné převzorkování)
//    view = { k: zvětšení, tx, ty: posun, x0, x1: vodorovný rozsah cíle v pixelech }
// ==========================================================================
function drawWarpedStrips(ctx, cam, view) {
  const src = state.rawFrames[cam];
  if (!src) return;
  const sh = state.finalShifts[cam] || { dx: 0, dy: 0 };
  const k = view.k, tx = view.tx, ty = view.ty;
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  if (isIdentityWarp()) {                      // bez deformace stačí jedno volání (výsledek je stejný jako u pásů)
    ctx.drawImage(src, 0, 0, W, H, k * sh.dx + tx, k * sh.dy + ty, k * W, k * H);
    return;
  }
  const info = warpValidInfo(cam);
  if (!info) return;
  const xa = Math.max(view.x0, Math.ceil(k * (info.uMin + sh.dx) + tx));
  const xb = Math.min(view.x1, Math.floor(k * (info.uMax + sh.dx) + tx));
  if (xb - xa < 2) return;
  const hy = H / 2;
  for (let i = 0; i < WARP_STRIPS; i++) {
    const X0 = Math.round(xa + (xb - xa) * i / WARP_STRIPS), X1 = Math.round(xa + (xb - xa) * (i + 1) / WARP_STRIPS);
    if (X1 <= X0) continue;
    const u0 = (X0 - tx) / k - sh.dx, u1 = (X1 - tx) / k - sh.dx;
    const s = scaleYAtColumn((u0 + u1) / 2, cam);
    if (!(s > 0.05)) continue;
    const a = inverseWarpPoint(u0, hy, cam).x, b = inverseWarpPoint(u1, hy, cam).x;   // zdrojové okraje pásu (přesně)
    if (b <= 0 || a >= W || !(b > a)) continue;
    let sx0 = a, sx1 = b, d0 = X0, d1 = X1;
    if (a < 0) { d0 = X0 + (-a) * (X1 - X0) / (b - a); sx0 = 0; }
    if (b > W) { d1 = X1 - (b - W) * (X1 - X0) / (b - a); sx1 = W; }
    const yt = k * (hy - hy * s + sh.dy) + ty, yb = k * (hy + hy * s + sh.dy) + ty;
    ctx.drawImage(src, sx0, 0, sx1 - sx0, H, d0, yt, d1 - d0, yb - yt);
  }
}

function outlineValidRegion(ctx, cam, view) {
  const info = warpValidInfo(cam), sh = state.finalShifts[cam];
  if (!info) return;
  const px = (u) => view.k * (u + sh.dx) + view.tx, py = (v) => view.k * (v + sh.dy) + view.ty;
  ctx.beginPath();
  for (let u = info.uMin; u <= info.uMax; u += 8) { const y = H / 2 - info.half(u + 0.5, true) - 0.5; if (u === info.uMin) ctx.moveTo(px(u), py(y)); else ctx.lineTo(px(u), py(y)); }
  ctx.lineTo(px(info.uMax), py(H / 2 - info.half(info.uMax - 0.5, true) - 0.5));
  ctx.lineTo(px(info.uMax), py(H / 2 + info.half(info.uMax - 0.5, true) + 0.5));
  for (let u = info.uMax; u >= info.uMin; u -= 8) ctx.lineTo(px(u), py(H / 2 + info.half(u - 0.5, true) + 0.5));
  ctx.closePath(); ctx.stroke();
}

// Symetrický nákres (jen Dev panel): celý zohýbaný lichoběžník aktuální fotky, slabé obrysy ostatních tří, modrý ořezový rám a červená kotva
function drawBlueprint(ctx, cam) {
  const k = 0.83, view = { k: k, tx: (W - W * k) / 2, ty: (H - H * k) / 2, x0: 0, x1: W };
  const bb = state.safeBlueBox, anchor = state.warpedMatchedPoints[REF_CAM];
  const colors = ['#F87171', '#FACC15', '#34D399', '#A78BFA'];
  drawWarpedStrips(ctx, cam, view);
  ctx.lineWidth = 1.5 * S;
  for (let c = 0; c < 4; c++) { if (c === cam) continue; ctx.strokeStyle = colors[c]; ctx.globalAlpha = 0.55; outlineValidRegion(ctx, c, view); }
  ctx.globalAlpha = 1; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2.2 * S; outlineValidRegion(ctx, cam, view);
  ctx.strokeStyle = '#38BDF8'; ctx.lineWidth = 3 * S;
  ctx.strokeRect(view.k * bb.x + view.tx, view.k * bb.y + view.ty, view.k * bb.w, view.k * bb.h);
  ctx.fillStyle = '#38BDF8'; ctx.font = 'bold ' + Math.round(11 * S) + 'px sans-serif';
  ctx.fillText('CROP (OUTPUT)', view.k * bb.x + view.tx + 8 * S, view.k * bb.y + view.ty + 16 * S);
  ctx.fillStyle = '#EF4444'; ctx.beginPath();
  ctx.arc(view.k * (anchor.x + 0.5) + view.tx, view.k * (anchor.y + 0.5) + view.ty, 6 * S, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.6 * S; ctx.stroke();
  ctx.fillStyle = '#E2E8F0'; ctx.font = 'bold ' + Math.round(11 * S) + 'px sans-serif';
  ctx.fillText('Cam ' + (cam + 1) + (cam === REF_CAM ? ' (ref)' : ''), 12 * S, 18 * S);
}

function applyFilmLook(ctx, outW, outH) {
  const name = state.filmLook || 'original';
  const amt = Math.max(0, Math.min(1, (state.filmStrength == null ? 65 : state.filmStrength) / 100));
  const f = FILM_LOOKS[name];
  if (!f || name === 'original' || amt <= 0.005) return;
  const img = ctx.getImageData(0, 0, outW, outH), d = img.data;
  const con = 1 + (f.con - 1) * amt;
  const sat = 1 + (f.sat - 1) * amt;
  const rm = 1 + (f.r - 1) * amt, gm = 1 + (f.g - 1) * amt, bm = 1 + (f.b - 1) * amt;
  const lift = f.lift * amt, warm = f.warm * amt;
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];
    r = (r - 128) * con + 128 + lift;
    g = (g - 128) * con + 128 + lift;
    b = (b - 128) * con + 128 + lift;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (f.mono) {
      r = r + (lum - r) * amt;
      g = g + (lum - g) * amt;
      b = b + (lum - b) * amt;
    } else {
      r = lum + (r - lum) * sat;
      g = lum + (g - lum) * sat;
      b = lum + (b - lum) * sat;
    }
    r = r * rm + warm * 0.45;
    g = g * gm + warm * 0.15;
    b = b * bm - warm * 0.35;
    d[i]     = r < 0 ? 0 : (r > 255 ? 255 : r);
    d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
    d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
  }
  ctx.putImageData(img, 0, 0);
  if (f.vig > 0) {
    const v = f.vig * amt;
    const grd = ctx.createRadialGradient(outW * 0.5, outH * 0.48, outW * 0.26, outW * 0.5, outH * 0.5, outW * 0.72);
    grd.addColorStop(0, 'rgba(0,0,0,0)');
    grd.addColorStop(1, 'rgba(10,8,6,' + v.toFixed(3) + ')');
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, outW, outH);
  }
}

function renderCropTo(ctx, cam, outW, outH) {             // výřez ve zvolené velikosti (GIF, video, plátno)
  ctx.fillStyle = '#05070B';
  ctx.fillRect(0, 0, outW, outH);
  if (state.autoCrop) {
    const bb = state.safeBlueBox, k = outW / bb.w;           // 4:3 výřez => stejné zvětšení v ose x i y
    drawWarpedStrips(ctx, cam, { k: k, tx: -k * bb.x, ty: -k * bb.y, x0: 0, x1: outW });
  } else {
    drawWarpedStrips(ctx, cam, { k: outW / W, tx: 0, ty: 0, x0: 0, x1: outW });
  }
  applyFilmLook(ctx, outW, outH);
}
function renderFrame(ctx, camIdx, w, h) {                  // vykreslí výřez (nebo nákres) snímku camIdx do ctx o velikosti w x h
  if (!state.rawFrames[camIdx]) return;
  if (state.showBlueprint && !state.recording && w === W && h === H) {
    ctx.fillStyle = '#05070B'; ctx.fillRect(0, 0, W, H);
    drawBlueprint(ctx, camIdx);
  } else {
    renderCropTo(ctx, camIdx, w, h);
  }
}

// v3.5: PŘEDVYKRESLENÍ. Deformace + ořez jsou 120 pásů na snímek (pod 4x zpomalením procesoru ~140 ms), takže přehrávání při 10+ fps sekalo.
// Hotový snímek (hlavní plátno W x H) se vykreslí jednou, přehrávání pak jen kopíruje plátno. Podpis (posuny, natočení, k1, ořez, sada snímků) hlídá,
// kdy je potřeba nový; zbylé snímky se dopočítají na pozadí po každé změně, jakmile se parametry na chvíli ustálí.
const warpCache = { sig: '', canvases: [null, null, null, null], timer: null };
function warpCacheSig() {
  const f = (v) => Math.round(v * 1000) / 1000, bb = state.safeBlueBox;
  const parts = [state.framesVer, state.autoCrop ? 1 : 0, Math.round(state.lensK1 * 1e5), state.ktShape, state.filmLook || 'original', Math.round(state.filmStrength || 0), bb ? [f(bb.x), f(bb.y), f(bb.w), f(bb.h)].join(',') : '-'];
  for (let c = 0; c < 4; c++) { const sh = state.finalShifts[c] || { dx: 0, dy: 0 }; parts.push(f(sh.dx) + ',' + f(sh.dy) + ',' + Math.round(getCamTheta(c) * 1e6)); }
  return parts.join('|');
}
function warpCacheCheck() {                          // podpis se změnil => dosavadní předvykreslené snímky už neplatí
  const sg = warpCacheSig();
  if (sg !== warpCache.sig) { warpCache.sig = sg; warpCache.canvases = [null, null, null, null]; }
}
function invalidateWarpCache() { warpCache.sig = ''; warpCache.canvases = [null, null, null, null]; clearTimeout(warpCache.timer); warpCache.timer = null; }
function cachedWarpedCanvas(cam) {
  warpCacheCheck();
  if (!state.rawFrames[cam]) return null;
  let c = warpCache.canvases[cam];
  if (!c) {
    c = document.createElement('canvas'); c.width = W; c.height = H;
    renderCropTo(c.getContext('2d'), cam, W, H);
    warpCache.canvases[cam] = c;
  }
  if (warpCache.canvases.some((x, i) => !x && state.rawFrames[i])) scheduleWarpPrewarm();
  return c;
}
function scheduleWarpPrewarm() {                      // dopočítá chybějící snímky po jednom (každý v samostatné úloze), až se parametry 200 ms nemění
  clearTimeout(warpCache.timer);
  warpCache.timer = setTimeout(async () => {
    warpCache.timer = null;
    for (let c = 0; c < 4; c++) {
      warpCacheCheck();
      if (!state.rawFrames[c] || warpCache.canvases[c]) continue;
      const sg = warpCache.sig;
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      renderCropTo(cv.getContext('2d'), c, W, H);
      if (warpCacheSig() === sg) warpCache.canvases[c] = cv;       // mezitím se nic nezměnilo
      await new Promise((res) => setTimeout(res, 0));
    }
  }, 200);
}
function renderFrameCached(ctx, camIdx) {              // hlavní plátno W x H (přehrávání); nákres v Dev panelu jde dál přímo přes renderFrame
  if (!state.rawFrames[camIdx]) return;
  if (state.showBlueprint && !state.recording) { renderFrame(ctx, camIdx, W, H); return; }
  const c = cachedWarpedCanvas(camIdx);
  if (c) ctx.drawImage(c, 0, 0);
}

// ==========================================================================
// 4. HLEDÁNÍ BODU NAPŘÍČ 4 SNÍMKY — ZNCC (odolné vůči jasu/kontrastu), 3stupňová pyramida (1/4 -> 1/2 -> plné), sub-pixel,
//    SYMETRICKY od referenční Fotky 2: doleva k Fotce 1 (násobitel -1), doprava k Fotkám 3 a 4 (+1, +2)
//    (čisté funkce bez DOM => jdou testovat v Node)
// ==========================================================================
function downsample2(g, w, h) {
  const w2 = w >> 1, h2 = h >> 1, o = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    let i = 2 * y * w, j = y * w2;
    for (let x = 0; x < w2; x++, i += 2, j++) o[j] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) * 0.25;
  }
  return o;
}
function patchInside(x, y, hs, w, h) { return x - hs >= 0 && x + hs < w && y - hs >= 0 && y + hs < h; }
function patchVar(g, w, cx, cy, hs) {
  let s = 0, ss = 0, n = 0;
  for (let dy = -hs; dy <= hs; dy++) {
    let i = (cy + dy) * w + cx - hs;
    for (let dx = -hs; dx <= hs; dx++, i++) { const a = g[i]; s += a; ss += a * a; n++; }
  }
  return (ss - s * s / n) / n;
}
// zero-mean normalized cross-correlation dvou čtvercových vzorků (poloviční velikost hs). Rozsah -1..1, -1 = bez textury.
function znccPatch(A, B, w, ax, ay, bx, by, hs) {
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
  for (let dy = -hs; dy <= hs; dy++) {
    let ia = (ay + dy) * w + ax - hs, ib = (by + dy) * w + bx - hs;
    for (let dx = -hs; dx <= hs; dx++, ia++, ib++) {
      const a = A[ia], b = B[ib];
      sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b; n++;
    }
  }
  const va = saa - sa * sa / n, vb = sbb - sb * sb / n;
  if (va < FLAT_VAR * n || vb < FLAT_VAR * n) return -1;
  return (sab - sa * sb / n) / Math.sqrt(va * vb);
}
function parabolaOffset(zm, z0, zp) {          // vrchol paraboly přes 3 vzorky => posun -0.5..0.5 px
  const d = zm - 2 * z0 + zp;
  if (!(d < -1e-9)) return 0;
  return Math.max(-0.5, Math.min(0.5, 0.5 * (zm - zp) / d));
}

// Pyramida (1/2, 1/4 a 1/8) + globální hrubý posun každé fotky vůči REF_CAM (epipolární reference pro handheld).
let _pyr = null;
function globalShiftOnL3(A, B, w3, h3) {
  const mx = 56, my = 18;
  const tplW = w3 - 2 * mx, tplH = h3 - 2 * my;
  let sa = 0, saa = 0, n = 0;
  for (let y = my; y < my + tplH; y += 2) {
    let ia = y * w3 + mx;
    for (let x = 0; x < tplW; x += 2, ia += 2) { const a = A[ia]; sa += a; saa += a * a; n++; }
  }
  const va = saa - sa * sa / n;
  if (va < FLAT_VAR * n) return { dx: 0, dy: 0, score: -1 };
  const evalAt = (dx, dy) => {
    let sb = 0, sbb = 0, sab = 0;
    for (let y = my; y < my + tplH; y += 2) {
      let ia = y * w3 + mx, ib = (y + dy) * w3 + mx + dx;
      for (let x = 0; x < tplW; x += 2, ia += 2, ib += 2) {
        const a = A[ia], b = B[ib]; sb += b; sbb += b * b; sab += a * b;
      }
    }
    const vb = sbb - sb * sb / n;
    return vb < FLAT_VAR * n ? -2 : (sab - sa * sb / n) / Math.sqrt(va * vb);
  };
  let best = -2, bdx = 0, bdy = 0;
  for (let dy = -my; dy <= my; dy += 2) {
    for (let dx = -mx; dx <= mx; dx += 2) {
      const z = evalAt(dx, dy);
      if (z > best) { best = z; bdx = dx; bdy = dy; }
    }
  }
  // Jemný průchod po 1 px na L3 (±2) => přesnost 8 HD px místo 16 HD px
  const cx = bdx, cy = bdy;
  for (let dy = Math.max(-my, cy - 2); dy <= Math.min(my, cy + 2); dy++) {
    for (let dx = Math.max(-mx, cx - 2); dx <= Math.min(mx, cx + 2); dx++) {
      const z = evalAt(dx, dy);
      if (z > best) { best = z; bdx = dx; bdy = dy; }
    }
  }
  return { dx: bdx * 8, dy: bdy * 8, score: best };
}
function pyramidFor(gray, w1, h1) {
  if (_pyr && _pyr.g.length === gray.length && _pyr.g.every((g, i) => g === gray[i])) return _pyr;
  const w2 = w1 >> 1, h2 = h1 >> 1, w3 = w2 >> 1, h3 = h2 >> 1;
  const L1 = gray.map((g) => downsample2(g, W, H));
  const L2 = L1.map((g) => downsample2(g, w1, h1));
  const L3 = L2.map((g) => downsample2(g, w2, h2));
  const gsh = L3.map((im, c) => (c === REF_CAM ? { dx: 0, dy: 0, score: 1 } : globalShiftOnL3(L3[REF_CAM], im, w3, h3)));
  _pyr = { g: gray.slice(), L1: L1, L2: L2, L3: L3, globalShift: gsh };
  return _pyr;
}
// Automatické seřazení 4 handheld fotek zleva doprava — přísná validace (minScore >= 0.65, transitivní konzistence, jasný odstup sousedů).
// Když si algoritmus není jistý, nechá původní pořadí (0 % riziko falešného rozházení).
function autoOrderHandheldGray(gray) {
  if (!gray || gray.length !== 4) return { order: [0, 1, 2, 3], reordered: false, ok: false, positions: [0, 0, 0, 0], minScore: 0, maxResid: 0, span: 0 };
  const w1 = W >> 1, h1 = H >> 1, w3 = W >> 3, h3 = H >> 3;
  const L3 = pyramidFor(gray, w1, h1).L3;
  const pairDx = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  let minScore = 1;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const sh = globalShiftOnL3(L3[i], L3[j], w3, h3);
      if (sh.score < minScore) minScore = sh.score;
      // sh.dx < 0 => obsah v j je posunutý doleva => kamera j je víc vpravo (+pos)
      pairDx[i][j] = -sh.dx / 8;
      pairDx[j][i] = sh.dx / 8;
    }
  }
  const pos = [0, 1, 2, 3].map((k) => (pairDx[0][k] + pairDx[1][k] + pairDx[2][k] + pairDx[3][k]) / 4);
  // Kontrola transitivní konzistence všech 6 dvojic: (pos[j] - pos[i]) musí sedět na přímo změřené pairDx[i][j]
  let maxResid = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const r = Math.abs((pos[j] - pos[i]) - pairDx[i][j]) * 8;
      if (r > maxResid) maxResid = r;
    }
  }
  const order = [0, 1, 2, 3].sort((a, b) => pos[a] - pos[b]);
  const span = (pos[order[3]] - pos[order[0]]) * 8;
  const minGap = Math.min(pos[order[1]] - pos[order[0]], pos[order[2]] - pos[order[1]], pos[order[3]] - pos[order[2]]) * 8;
  const residLim = Math.max(36, 0.22 * span);
  const ok = minScore >= 0.65 && maxResid <= residLim && span >= 24 && minGap >= 8;
  if (!ok) {
    return { order: [0, 1, 2, 3], reordered: false, ok: false, positions: pos.map((v) => v * 8), minScore: minScore, maxResid: maxResid, span: span };
  }
  const reordered = order.some((v, idx) => v !== idx);
  return { order: reordered ? order : [0, 1, 2, 3], reordered: reordered, ok: true, positions: pos.map((v) => v * 8), minScore: minScore, maxResid: maxResid, span: span };
}
function autoOrderCanvases(canvases) {
  if (!canvases || canvases.length !== 4) return { canvases: canvases, order: [0, 1, 2, 3], reordered: false, ok: false };
  const gray = canvases.map((c) => rgbaToGray(c.getContext('2d').getImageData(0, 0, W, H).data));
  const r = autoOrderHandheldGray(gray);
  return { canvases: r.order.map((i) => canvases[i]), order: r.order, reordered: r.reordered, ok: r.ok, positions: r.positions, minScore: r.minScore, maxResid: r.maxResid };
}
// gray = pole 4 šedých snímků W*H; (px,py) = bod v referenční fotce. Vrací { points[4], step, flat, weak, ambiguous }
function matchPivot(gray, px, py, opt) {
  const o = Object.assign({ ref: REF_CAM, maxStep: 100 * S, searchX: 16 * S, searchY: 20 * S, half: 20 * S, vy: 2, independent: false, maxX: 420, maxY: 220 }, opt || {});
  const ref = o.ref;
  let hs = Math.round(o.half);
  const res = { points: [], step: 0, flat: false, weak: false, ambiguous: false, ref: ref, reason: '' };
  for (let c = 0; c < 4; c++) res.points.push({ x: px, y: py, score: c === ref ? 1 : -1, fbErr: 0 });
  if (!patchInside(px, py, hs, W, H)) { res.flat = true; res.reason = 'okraj'; return res; }
  // Adaptivní zvětšení okna, pokud uživatel klikl na jemný detail / méně texturované místo
  if (patchVar(gray[ref], W, px, py, hs) < FLAT_VAR) {
    const bigHs = Math.round(32 * S);
    if (patchInside(px, py, bigHs, W, H) && patchVar(gray[ref], W, px, py, bigHs) >= FLAT_VAR) hs = bigHs;
    else { res.flat = true; res.reason = 'bez textury'; return res; }
  }
  const hs1 = Math.max(4, Math.round(hs / 2)), hs2 = Math.max(4, Math.round(hs / 4));
  const w1 = W >> 1, h1 = H >> 1, w2 = W >> 2, h2 = H >> 2, w3 = W >> 3, h3 = H >> 3;

  const pyr = pyramidFor(gray, w1, h1), L1 = pyr.L1, L2 = pyr.L2, L3 = pyr.L3;
  const px1 = Math.round(px / 2), py1 = Math.round(py / 2), px2 = Math.round(px / 4), py2 = Math.round(py / 4);
  const px3 = Math.round(px / 8), py3 = Math.round(py / 8);
  const others = [0, 1, 2, 3].filter((c) => c !== ref);

  const refineFromL2 = (c, ax, ay) => {
    let b = -2, bx = 2 * ax, by = 2 * ay;
    for (let dy = 2 * ay - 3; dy <= 2 * ay + 3; dy++) {
      for (let dx = 2 * ax - 3; dx <= 2 * ax + 3; dx++) {
        if (!patchInside(px1 + dx, py1 + dy, hs1, w1, h1)) continue;
        const z = znccPatch(L1[ref], L1[c], w1, px1, py1, px1 + dx, py1 + dy, hs1);
        if (z > b) { b = z; bx = dx; by = dy; }
      }
    }
    let f = -2, fx = 2 * bx, fy = 2 * by;
    for (let dy = 2 * by - 3; dy <= 2 * by + 3; dy++) {
      for (let dx = 2 * bx - 3; dx <= 2 * bx + 3; dx++) {
        if (!patchInside(px + dx, py + dy, hs, W, H)) continue;
        const z = znccPatch(gray[ref], gray[c], W, px, py, px + dx, py + dy, hs);
        if (z > f) { f = z; fx = dx; fy = dy; }
      }
    }
    let ox = 0, oy = 0;
    if (f > -1 && patchInside(px + fx - 1, py + fy, hs, W, H) && patchInside(px + fx + 1, py + fy, hs, W, H) && patchInside(px + fx, py + fy - 1, hs, W, H) && patchInside(px + fx, py + fy + 1, hs, W, H)) {
      ox = parabolaOffset(znccPatch(gray[ref], gray[c], W, px, py, px + fx - 1, py + fy, hs), f, znccPatch(gray[ref], gray[c], W, px, py, px + fx + 1, py + fy, hs));
      oy = parabolaOffset(znccPatch(gray[ref], gray[c], W, px, py, px + fx, py + fy - 1, hs), f, znccPatch(gray[ref], gray[c], W, px, py, px + fx, py + fy + 1, hs));
    }
    return { x: px + fx + ox, y: py + fy + oy, score: f, fbErr: 0 };
  };

  // Forward-Backward Consistency Check (PRO standard z KLT/OpenCV):
  // Z nalezeného bodu (cx, cy) v kameře c hledáme zpátky do ref; skutečný fyzický bod se vrátí na <= 2.5 px od (px, py).
  const fbVerify = (c, cx, cy) => {
    const cx1 = Math.round(cx / 2), cy1 = Math.round(cy / 2);
    if (!patchInside(cx1, cy1, hs1, w1, h1)) return 99;
    let b = -2, bx = px1, by = py1;
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const tx = px1 + dx, ty = py1 + dy;
        if (!patchInside(tx, ty, hs1, w1, h1)) continue;
        const z = znccPatch(L1[c], L1[ref], w1, cx1, cy1, tx, ty, hs1);
        if (z > b) { b = z; bx = tx; by = ty; }
      }
    }
    const cxi = Math.round(cx), cyi = Math.round(cy);
    if (!patchInside(cxi, cyi, hs, W, H)) return Math.hypot(2 * bx - px, 2 * by - py);
    let f = -2, fx = 2 * bx, fy = 2 * by;
    for (let dy = 2 * by - 3; dy <= 2 * by + 3; dy++) {
      for (let dx = 2 * bx - 3; dx <= 2 * bx + 3; dx++) {
        if (!patchInside(dx, dy, hs, W, H)) continue;
        const z = znccPatch(gray[c], gray[ref], W, cxi, cyi, dx, dy, hs);
        if (z > f) { f = z; fx = dx; fy = dy; }
      }
    }
    return Math.hypot(fx - px, fy - py);
  };

  // Outlier Guard (ochrana proti okluzi 1 kamery ze 4):
  // Když 2 ze 3 ostatních kamer sedí čistě (score >= 0.72, fbErr <= 4 px) a 1 kamera uletěla (okluze), zkusí lokálně kolem predikce ze zbylých kamer.
  const applyOutlierGuard = () => {
    const good = others.filter((c) => res.points[c].score >= 0.72 && res.points[c].fbErr <= 4.0);
    const bad = others.filter((c) => res.points[c].score < 0.58 || res.points[c].fbErr > 8.0);
    if (good.length < 2 || bad.length !== 1) return;
    const bc = bad[0];
    // odhad kroku dx/dy z dobrých kamer
    let sx = 0, sy = 0;
    good.forEach((c) => { sx += (res.points[c].x - px) / (c - ref); sy += (res.points[c].y - py) / (c - ref); });
    const stepX = sx / good.length, stepY = sy / good.length;
    const predX = px + (bc - ref) * stepX, predY = py + (bc - ref) * stepY;
    // lokální ověření v +-18 HD px kolem predikce
    const ax = Math.round((predX - px) / 4), ay = Math.round((predY - py) / 4);
    let bestZ = -2, bestLx = ax, bestLy = ay;
    for (let dy = ay - 4; dy <= ay + 4; dy++) {
      for (let dx = ax - 4; dx <= ax + 4; dx++) {
        if (!patchInside(px2 + dx, py2 + dy, hs2, w2, h2)) continue;
        const z = znccPatch(L2[ref], L2[bc], w2, px2, py2, px2 + dx, py2 + dy, hs2);
        if (z > bestZ) { bestZ = z; bestLx = dx; bestLy = dy; }
      }
    }
    const cand = refineFromL2(bc, bestLx, bestLy);
    cand.fbErr = fbVerify(bc, cand.x, cand.y);
    if (cand.score >= 0.55 && cand.fbErr <= 5.0) {
      res.points[bc] = cand;
    } else if (patchInside(Math.round(predX), Math.round(predY), 4, W, H)) {
      // okluze na této 1 kameře => bezpečná geometrická predikce místo skoku o 200 px
      res.points[bc] = { x: predX, y: predY, score: Math.max(0.5, cand.score), fbErr: 0, predicted: true };
    }
  };

  if (o.independent) {
    // Režim pro fotky z ruky / mobilu (v3.9 PRO):
    // 4úrovňová pyramida (1/8 kontext -> 1/4 top-4 -> 1/2 -> 1/1) + epipolární horizont + Forward-Backward check + Outlier Guard.
    const maxMargin3 = Math.min(px3, w3 - 1 - px3, py3, h3 - 1 - py3);
    const hs3 = Math.max(4, Math.min(10, maxMargin3)); // až 21x21 na 1/8 = 168x168 HD px kontextu
    const rx3 = Math.round(o.maxX / 8), ry3 = Math.round(o.maxY / 8);
    let anyAmb = false;
    for (let i = 0; i < others.length; i++) {
      const c = others[i];
      const gsh = (ref === REF_CAM && pyr.globalShift && pyr.globalShift[c] && pyr.globalShift[c].score >= 0.45) ? pyr.globalShift[c] : null;
      const gdy = gsh ? gsh.dy : 0;
      const gdy3 = Math.round(gdy / 8);
      const ryLoc = gsh ? Math.min(ry3, 14) : ry3;
      const peaks = [];
      for (let dy = gdy3 - ryLoc; dy <= gdy3 + ryLoc; dy++) {
        for (let dx = -rx3; dx <= rx3; dx++) {
          if (!patchInside(px3 + dx, py3 + dy, hs3, w3, h3)) continue;
          const z = znccPatch(L3[ref], L3[c], w3, px3, py3, px3 + dx, py3 + dy, hs3);
          if (z > 0.2) {
            const dyPen = gsh ? Math.max(0, Math.abs(dy * 8 - gdy) - 24) * 0.0022 : 0;
            peaks.push({ z: z, eff: z - dyPen, dx: dx, dy: dy });
          }
        }
      }
      peaks.sort((a, b) => b.eff - a.eff);
      const cands = [];
      for (let k = 0; k < peaks.length && cands.length < 4; k++) {
        const p = peaks[k];
        if (cands.every((q) => Math.hypot(p.dx - q.dx, p.dy - q.dy) >= 6)) cands.push(p);
      }
      if (!cands.length) cands.push({ z: -2, eff: -2, dx: 0, dy: gdy3 });
      const refined2 = [];
      const hs2c = Math.max(6, hs2);
      for (let k = 0; k < cands.length; k++) {
        const cx2 = 2 * cands[k].dx, cy2 = 2 * cands[k].dy;
        let locZ = -2, locX = cx2, locY = cy2;
        for (let dy = cy2 - 4; dy <= cy2 + 4; dy++) {
          for (let dx = cx2 - 4; dx <= cx2 + 4; dx++) {
            if (!patchInside(px2 + dx, py2 + dy, hs2c, w2, h2)) continue;
            const z = znccPatch(L2[ref], L2[c], w2, px2, py2, px2 + dx, py2 + dy, hs2c);
            if (z > locZ) { locZ = z; locX = dx; locY = dy; }
          }
        }
        const dyPen2 = gsh ? Math.max(0, Math.abs(locY * 4 - gdy) - 24) * 0.0025 : 0;
        refined2.push({ z: locZ, eff: locZ - dyPen2, x: locX, y: locY });
      }
      refined2.sort((a, b) => b.eff - a.eff);
      // Forward-Backward check na top 2 kandidátech (pokud #1 selže v FB-checku, dá šanci #2!)
      let chosen = refineFromL2(c, refined2[0].x, refined2[0].y);
      chosen.fbErr = fbVerify(c, chosen.x, chosen.y);
      let chosenEff = chosen.score - (gsh ? Math.max(0, Math.abs((chosen.y - py) - gdy) - 24) * 0.0025 : 0) - Math.max(0, chosen.fbErr - 3.0) * 0.04;
      if (chosen.fbErr > 3.5 && refined2.length > 1) {
        for (let k = 1; k < Math.min(3, refined2.length); k++) {
          const alt = refineFromL2(c, refined2[k].x, refined2[k].y);
          alt.fbErr = fbVerify(c, alt.x, alt.y);
          const altEff = alt.score - (gsh ? Math.max(0, Math.abs((alt.y - py) - gdy) - 24) * 0.0025 : 0) - Math.max(0, alt.fbErr - 3.0) * 0.04;
          if (altEff > chosenEff) { chosen = alt; chosenEff = altEff; }
        }
      }
      let second2 = -2;
      for (let k = 1; k < refined2.length; k++) {
        if (Math.hypot(refined2[k].x - refined2[0].x, refined2[k].y - refined2[0].y) >= 8) { second2 = refined2[k].z; break; }
      }
      if (refined2[0].z > 0 && second2 > 0.94 * refined2[0].z && chosen.fbErr > 2.5) anyAmb = true;
      res.points[c] = chosen;
    }
    applyOutlierGuard();
    res.ambiguous = anyAmb;
    let stepSum = 0;
    for (let i = 0; i < others.length; i++) { const c = others[i]; stepSum += (res.points[c].x - px) / (c - ref); }
    res.step = stepSum / others.length;
    res.weak = others.some((c) => res.points[c].score < MIN_MATCH_SCORE && !res.points[c].predicted);
    return res;
  }

  // 1) společný krok rozteče na 1/4 velikosti (pevná 4-čočková soustava Parallax); toleruje 1 krajní fotku mimo okraj
  const S2 = Math.round(o.maxStep / 4);
  const sc = new Float32Array(2 * S2 + 1).fill(-2);
  for (let s = -S2; s <= S2; s++) {
    let sum = 0, valid = 0;
    for (let i = 0; i < others.length; i++) {
      const c = others[i], bx = px2 + (c - ref) * s;
      let bestc = -2;
      for (let dy = -o.vy; dy <= o.vy; dy++) {
        if (!patchInside(bx, py2 + dy, hs2, w2, h2)) continue;
        const z = znccPatch(L2[ref], L2[c], w2, px2, py2, bx, py2 + dy, hs2);
        if (z > bestc) bestc = z;
      }
      if (bestc > -1.5) { sum += bestc; valid++; }
    }
    if (valid >= 2) sc[s + S2] = (sum / valid) - (others.length - valid) * 0.08;
  }
  let bi = S2;
  for (let i = 0; i < sc.length; i++) if (sc[i] > sc[bi]) bi = i;
  let second = -2;
  for (let i = 0; i < sc.length; i++) if (Math.abs(i - bi) > 3 && sc[i] > second) second = sc[i];
  const s2 = bi - S2;
  res.ambiguous = sc[bi] > 0 && second > 0.92 * sc[bi];

  // 2) každý snímek zvlášť: 1/4 (široké okno) -> 1/2 (+-3) -> plné rozlišení (+-3) -> sub-pixel + FB check + Outlier Guard.
  const sx2 = Math.round(o.searchX / 4) + 1, sy2 = Math.round(o.searchY / 4) + 1;
  for (let i = 0; i < others.length; i++) {
    const c = others[i], m = c - ref;
    let a = -2, ax = m * s2, ay = 0;
    for (let dy = -sy2; dy <= sy2; dy++) {
      for (let dx = m * s2 - sx2; dx <= m * s2 + sx2; dx++) {
        if (!patchInside(px2 + dx, py2 + dy, hs2, w2, h2)) continue;
        const z = znccPatch(L2[ref], L2[c], w2, px2, py2, px2 + dx, py2 + dy, hs2);
        if (z > a) { a = z; ax = dx; ay = dy; }
      }
    }
    const pt = refineFromL2(c, ax, ay);
    pt.fbErr = fbVerify(c, pt.x, pt.y);
    res.points[c] = pt;
  }
  applyOutlierGuard();
  let stepSum = 0;
  for (let i = 0; i < others.length; i++) { const c = others[i]; stepSum += (res.points[c].x - px) / (c - ref); }
  res.step = stepSum / others.length;
  res.weak = others.some((c) => res.points[c].score < MIN_MATCH_SCORE && !res.points[c].predicted);
  return res;
}

// v3.5: fotky z ruky nemají mezi snímky stejný krok (a při špatném pořadí souborů ani stejný směr); pozadí pak při přehrávání poskakuje.
// Měří se posun bodu mezi sousedními snímky: liší se víc než o max(8 px při 800 px šířky, 35 % průměru) nebo míří jinam => 'uneven'.
function stepsUneven(points) {
  const d = [points[1].x - points[0].x, points[2].x - points[1].x, points[3].x - points[2].x];
  const mean = (d[0] + d[1] + d[2]) / 3, dev = Math.max(Math.abs(d[0] - mean), Math.abs(d[1] - mean), Math.abs(d[2] - mean));
  const mixed = Math.abs(mean) > 3 * S && d.some((v) => Math.abs(v) > 3 * S && v * mean < 0);
  return mixed || dev > Math.max(8 * S, 0.35 * Math.abs(mean));
}

function findRedPointAcross4Frames(pivX, pivY) {
  if (state.rawFrames.length < 4 || state.grayFrames.length < 4) return null;
  const px = Math.max(0, Math.min(W - 1, Math.round(pivX)));
  const py = Math.max(0, Math.min(H - 1, Math.round(pivY)));
  state.pivotPoint = { x: px, y: py };
  const r = matchPivot(state.grayFrames, px, py, state.handheld ? HANDHELD_OPTS : null);
  state.rawMatchedPoints = r.points;
  state.stepDxEstimate = r.step;
  state.matchNote = r.flat ? 'flat' : (r.weak ? 'weak' : (state.handheld && stepsUneven(r.points) ? 'uneven' : (r.ambiguous ? 'ambiguous' : '')));
  if (engineHooks.onMatch) engineHooks.onMatch(r);
  rebuildWarpedCanvasesAndShifts();
  return r;
}

// Auto-pivot: 7x5 vzorků uprostřed záběru. Hlavní objekt bývá uprostřed, proto se nejdřív hledá jen v prostředních 5x3 vzorcích
// (celá mřížka až když tam nic spolehlivého není). Spolehlivé vzorky se seřadí od nejbližšího (největší krok) a seskupí podle
// hloubky; vybere se nejbližší skupina s aspoň AUTO_PIVOT_MIN_SAMPLES členy (ne osamělý bod v popředí ani pozadí). V ní se vezme
// vzorek v prostřední hloubce nejblíž středu záběru. Nic spolehlivého: nejlépe shodný vzorek, jinak střed.
// Shi-Tomasi / 2D rohový snapping v okolí buňky mřížky na L2 (1/4):
// Místo slepého bodu na zdi najde nejvýraznější 2D roh (silný gradient v X i Y současně) uvnitř buňky.
function snapToCornerL2(L2ref, w2, h2, cx, cy, rad) {
  let best = 0, bx = cx, by = cy;
  const x0 = Math.max(10, cx - rad), x1 = Math.min(w2 - 11, cx + rad);
  const y0 = Math.max(10, cy - rad), y1 = Math.min(h2 - 11, cy + rad);
  for (let y = y0; y <= y1; y += 2) {
    for (let x = x0; x <= x1; x += 2) {
      let sxx = 0, syy = 0, sxy = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const row = (y + dy) * w2;
        for (let dx = -2; dx <= 2; dx++) {
          const i = row + x + dx;
          const gx = L2ref[i + 1] - L2ref[i - 1];
          const gy = L2ref[i + w2] - L2ref[i - w2];
          sxx += gx * gx; syy += gy * gy; sxy += gx * gy;
        }
      }
      // menší vlastní číslo strukturního tenzoru (Shi-Tomasi corner response)
      const tr = sxx + syy, disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
      const lamMin = 0.5 * (tr - disc);
      if (lamMin > best) { best = lamMin; bx = x; by = y; }
    }
  }
  return best > 400 ? { x: bx * 4, y: by * 4 } : { x: cx * 4, y: cy * 4 };
}
const AUTO_COLS = 7, AUTO_ROWS = 5;
function autoPivotCandidate(gray, i, j) {           // jeden vzorek mřížky (sloupec i, řádek j): snap na 2D roh + shoda přes čtyři snímky
  const others = [0, 1, 2, 3].filter((c) => c !== REF_CAM);
  const gx = Math.round(W * (0.2 + 0.6 * i / (AUTO_COLS - 1))), gy = Math.round(H * (0.22 + 0.56 * j / (AUTO_ROWS - 1)));
  const w1 = W >> 1, h1 = H >> 1, w2 = W >> 2, h2 = H >> 2;
  const pyr = pyramidFor(gray, w1, h1);
  const snapped = snapToCornerL2(pyr.L2[REF_CAM], w2, h2, Math.round(gx / 4), Math.round(gy / 4), 12);
  const px = snapped.x, py = snapped.y;
  const r = matchPivot(gray, px, py, state.handheld ? HANDHELD_OPTS : null);
  const sc = Math.min.apply(null, others.map((c) => r.points[c].score));
  const maxFb = Math.max.apply(null, others.map((c) => r.points[c].fbErr || 0));
  return { x: px, y: py, step: r.step, score: sc, flat: r.flat, central: i >= 1 && i <= AUTO_COLS - 2 && j >= 1 && j <= AUTO_ROWS - 2, ok: !r.flat && !r.weak && !r.ambiguous && maxFb <= 4.0 };
}
function autoPivotChoose(cand) {                    // z vzorků vybere bod (čistá funkce)
  const choose = (pool) => {
    const good = pool.filter((c) => c.ok).sort((a, b) => Math.abs(b.step) - Math.abs(a.step));   // nejbližší první
    const groups = [];
    good.forEach((c) => {
      const g = groups[groups.length - 1], a = Math.abs(c.step);
      if (g && Math.abs(g.lastStep) - a <= Math.max(3 * S, 0.12 * Math.abs(g.lastStep))) { g.items.push(c); g.lastStep = c.step; } else groups.push({ items: [c], lastStep: c.step });
    });
    const need = Math.max(AUTO_PIVOT_MIN_SAMPLES, Math.ceil(0.08 * good.length));
    const pick = groups.find((g) => g.items.length >= need);
    if (!pick) return null;
    const mid = pick.items.slice().sort((a, b) => Math.abs(a.step) - Math.abs(b.step))[Math.floor((pick.items.length - 1) / 2)], ms = Math.abs(mid.step);
    const near = pick.items.filter((c) => Math.abs(Math.abs(c.step) - ms) <= Math.max(2 * S, 0.06 * ms));       // vzorky v hloubce prostředního, z nich ten nejblíž středu
    const best = near.sort((a, b) => Math.hypot(a.x - W / 2, a.y - H / 2) - Math.hypot(b.x - W / 2, b.y - H / 2))[0];
    return { x: best.x, y: best.y, step: best.step, n: good.length, group: pick.items.length, fallback: false };
  };
  const res = choose(cand.filter((c) => c.central)) || choose(cand);
  if (res) return res;
  const rest = cand.filter((c) => !c.flat).sort((a, b) => b.score - a.score);
  if (rest.length) return { x: rest[0].x, y: rest[0].y, step: rest[0].step, n: 0, group: 0, fallback: true };
  return { x: Math.round(W / 2), y: Math.round(H / 2), step: 0, n: 0, group: 0, fallback: true };
}
function findAutoPivot(gray) {                      // synchronně (testy, Node); aplikace používá findAutoPivotAsync
  gray = gray || state.grayFrames;
  const cand = [];
  for (let j = 0; j < AUTO_ROWS; j++) for (let i = 0; i < AUTO_COLS; i++) cand.push(autoPivotCandidate(gray, i, j));
  return autoPivotChoose(cand);
}
// v3.5: totéž po částech. Mezi vzorky se vrací řízení prohlížeči (po ~24 ms práce), takže stránka nezamrzne (dřív 1-5 s v kuse na telefonu)
// a jde ukazovat postup. opts = { onProgress(hotovo, celkem), cancelled(): true => hledání se přeruší a vrátí null, sliceMs }
async function findAutoPivotAsync(gray, opts) {
  gray = gray || state.grayFrames;
  const o = opts || {}, cand = [], total = AUTO_COLS * AUTO_ROWS, slice = o.sliceMs || 24;
  let last = Date.now();
  for (let j = 0; j < AUTO_ROWS; j++) {
    for (let i = 0; i < AUTO_COLS; i++) {
      if (o.cancelled && o.cancelled()) return null;
      cand.push(autoPivotCandidate(gray, i, j));
      if (o.onProgress) o.onProgress(cand.length, total);
      if (Date.now() - last >= slice) { await new Promise((res) => setTimeout(res, 0)); last = Date.now(); }
    }
  }
  if (o.cancelled && o.cancelled()) return null;
  return autoPivotChoose(cand);
}

// ==========================================================================
// 5. SNÍMKY, KALIBRACE MODULU A VYROVNÁNÍ JASU MEZI KAMERAMI
// ==========================================================================
function createFrameCanvas() {                 // snímek, ze kterého čteme pixely (getImageData) => CPU plátno
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  c.getContext('2d', { willReadFrequently: true });   // musí být první volání getContext na tomto plátně
  return c;
}
function rgbaToGray(d) {
  const g = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (77 * d[j] + 150 * d[j + 1] + 29 * d[j + 2]) >> 8;
  return g;
}
// Každý senzor má vlastní auto-expozici i vyvážení bílé => mezi snímky jsou rozdíly jasu/barev, které by ve wiggle blikaly.
// v3.9: Statistiky R/G/B se počítají PŘESNĚ na společném překryvu (safeBlueBox posunutý o finalShifts každého snímku),
// takže všechny 4 fotky se srovnávají na identickém výřezu scény (i při velkém posunu bez falešného ztmavení!).
function channelStatsBox(d, x0, y0, x1, y1) {
  x0 = Math.max(0, Math.min(W - 1, Math.floor(x0))); x1 = Math.max(x0 + 1, Math.min(W, Math.ceil(x1)));
  y0 = Math.max(0, Math.min(H - 1, Math.floor(y0))); y1 = Math.max(y0 + 1, Math.min(H, Math.ceil(y1)));
  const sum = [0, 0, 0], sq = [0, 0, 0];
  let n = 0;
  for (let y = y0; y < y1; y += 3) {
    for (let x = x0; x < x1; x += 3) {
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) { const v = d[i + c]; sum[c] += v; sq[c] += v * v; }
      n++;
    }
  }
  if (!n) return { mean: [128, 128, 128], std: [40, 40, 40] };
  const mean = sum.map((s) => s / n);
  return { mean: mean, std: sq.map((q, c) => Math.sqrt(Math.max(1, q / n - mean[c] * mean[c]))) };
}
function channelStats(d) { return channelStatsBox(d, W * 0.2, H * 0.2, W * 0.8, H * 0.8); }
function equalizedCopy(canvas, rgba, st, ref) {
  const gains = [0, 1, 2].map((c) => Math.max(0.75, Math.min(1.35, ref.std[c] / st.std[c])));
  const dm = [0, 1, 2].map((c) => Math.abs(ref.mean[c] - st.mean[c]));
  if (Math.max.apply(null, gains.map((g) => Math.abs(g - 1))) < 0.015 && Math.max.apply(null, dm) < 1.5) return canvas;   // prakticky shodné
  const lut = [0, 1, 2].map((c) => { const l = new Uint8ClampedArray(256); for (let v = 0; v < 256; v++) l[v] = gains[c] * (v - st.mean[c]) + ref.mean[c]; return l; });
  const out = createFrameCanvas(), g = out.getContext('2d'), img = g.createImageData(W, H), o = img.data;
  for (let i = 0; i < o.length; i += 4) { o[i] = lut[0][rgba[i]]; o[i + 1] = lut[1][rgba[i + 1]]; o[i + 2] = lut[2][rgba[i + 2]]; o[i + 3] = 255; }
  g.putImageData(img, 0, 0);
  return out;
}
function applyOverlapEqualization() {
  if (!state.rectifiedFrames || state.rectifiedFrames.length < 4 || !state.rectifiedRgba || state.rectifiedRgba.length < 4) return;
  if (!state.equalize) {
    if (state.eqApplied || state.eqSig !== 'off') {
      state.rawFrames = state.rectifiedFrames.slice();
      state.eqApplied = false; state.eqSig = 'off'; state.framesVer++;
    }
    return;
  }
  const bb = state.safeBlueBox || { x: W * 0.2, y: H * 0.2, w: W * 0.6, h: H * 0.6 };
  const sh = state.finalShifts;
  const sig = state.rectifiedFrames[0] ? ([Math.round(bb.x / 8), Math.round(bb.y / 8), Math.round(bb.w / 8), Math.round(bb.h / 8)].concat(sh.map((s) => Math.round(s.dx / 8) + ',' + Math.round(s.dy / 8))).join('|')) : '';
  if (sig && sig === state.eqSig) return; // překryv se nezměnil => nepřepočítávat
  const stats = state.rectifiedRgba.map((rgba, c) => {
    const dx = sh[c] ? sh[c].dx : 0, dy = sh[c] ? sh[c].dy : 0;
    return channelStatsBox(rgba, bb.x - dx, bb.y - dy, bb.x + bb.w - dx, bb.y + bb.h - dy);
  });
  const next = state.rectifiedFrames.slice();
  for (let c = 0; c < 4; c++) if (c !== REF_CAM) next[c] = equalizedCopy(state.rectifiedFrames[c], state.rectifiedRgba[c], stats[c], stats[REF_CAM]);
  state.rawFrames = next;
  state.eqApplied = next.some((f, i) => f !== state.rectifiedFrames[i]);
  state.eqSig = sig;
  state.framesVer++;
}
// Kalibrace modulu: čočky nejsou nalepené dokonale => každý snímek má svislý posun dy (px při šířce 800), náklon roll (rad) a měřítko scale
// vůči referenční Fotce 2. Transformace zdroj -> srovnaný snímek: otočení o roll a změna měřítka kolem středu + svislý posun.
function rigIsIdentity(rc) { return !rc || (Math.abs(rc.dy) < 0.05 && Math.abs(rc.roll) < 1e-5 && Math.abs(rc.scale - 1) < 1e-4); }
function rectifyFrame(canvas, cam, rig) {
  const rc = rig && rig.cams && rig.cams[cam];
  if (cam === REF_CAM || rigIsIdentity(rc)) return canvas;
  const out = createFrameCanvas(), g = out.getContext('2d');
  const cx = W / 2, cy = H / 2, s = rc.scale, r = rc.roll, cs = s * Math.cos(r), sn = s * Math.sin(r);
  g.imageSmoothingEnabled = true; if ('imageSmoothingQuality' in g) g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0);                                     // podklad (okraje, které transformace nepokryje, nezůstanou průhledné)
  g.setTransform(cs, sn, -sn, cs, cx - (cs * cx - sn * cy), cy + rc.dy * S - (sn * cx + cs * cy));
  g.drawImage(canvas, 0, 0);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return out;
}
function setRawFrames(canvases, opts) {
  const o = opts || {};
  state.sourceFrames = canvases;
  const useRig = state.rigOn && state.rig && o.rig !== false;
  const rectified = canvases.map((c, i) => (useRig ? rectifyFrame(c, i, state.rig) : c));
  const rgba = rectified.map((c) => c.getContext('2d').getImageData(0, 0, W, H).data);
  state.rectifiedFrames = rectified;
  state.rectifiedRgba = rgba;
  state.grayFrames = rgba.map(rgbaToGray);                      // ZNCC je vůči jasu/kontrastu odolná => stačí šedá z originálu
  state.rawFrames = rectified.slice();
  state.eqSig = '';
  state.eqApplied = false;
  state.framesVer++;
}
// Odhad kalibrace modulu ze série vyfocené na ROVNÝ TEXTUROVANÝ povrch (noviny, zeď s omítkou) z 30-80 cm.
// U rovnoběžných kamer je svislá paralaxa nulová bez ohledu na hloubku => y_ref - y_c = c0 + c1*X + c2*Y (X,Y od středu) jde fitovat
// robustními nejmenšími čtverci. gray = 4 šedé snímky W*H. distMm (nepovinné) = vzdálenost k ploše => odhad ohniska f = krok * Z / B.
function estimateRig(gray, opts) {
  const o = Object.assign({ cols: 9, rows: 7, distMm: 0, handheld: false }, opts || {});
  const others = [0, 1, 2, 3].filter((c) => c !== REF_CAM), pts = others.map(() => []), steps = [];
  const mo = Object.assign({ vy: 6, searchY: 30 * S }, o.handheld ? HANDHELD_OPTS : {});
  for (let j = 0; j < o.rows; j++) {
    for (let i = 0; i < o.cols; i++) {
      const px = Math.round(W * (0.12 + 0.76 * i / (o.cols - 1))), py = Math.round(H * (0.14 + 0.72 * j / (o.rows - 1)));
      const r = matchPivot(gray, px, py, mo);
      if (r.flat || r.ambiguous) continue;
      if (!others.every((c) => r.points[c].score >= 0.8)) continue;
      steps.push(r.step);
      others.forEach((c, k) => pts[k].push({ X: r.points[c].x - W / 2, Y: r.points[c].y - H / 2, d: py - r.points[c].y }));
    }
  }
  const res = { cams: [0, 1, 2, 3].map(() => ({ dy: 0, roll: 0, scale: 1, rms: 0, n: 0 })), ok: false, note: '', step: 0, hfov: 0, nPoints: steps.length };
  if (steps.length < 12) { res.note = 'few'; return res; }
  steps.sort((a, b) => a - b);
  res.step = steps[steps.length >> 1];
  let allOk = true;
  others.forEach((c, k) => {
    let use = pts[k].slice(), fit = fitPlane(use);
    if (fit) {                                                   // ořezané nejmenší čtverce: opakující se vzor může dát špatnou shodu o celou periodu => odlehlé hodnoty
      const resid = (q, f) => Math.abs(q.d - (f.c0 + f.c1 * q.X + f.c2 * q.Y));
      for (let pass = 0; pass < 4 && fit; pass++) {
        const sorted = use.slice().sort((a, b) => resid(a, fit) - resid(b, fit));
        const keepN = pass === 0 ? Math.max(10, Math.floor(use.length * 0.6)) : use.length;
        let keep = sorted.slice(0, keepN);
        if (pass > 0) { const lim = Math.max(1.5, 3 * fit.sigma); keep = sorted.filter((q) => resid(q, fit) <= lim); }
        if (keep.length < 10) break;
        const nf = fitPlane(keep);
        if (!nf) break;
        use = keep; fit = nf;
      }
    }
    if (!fit) { allOk = false; return; }
    const sc = 1 + fit.c2;
    const dy800 = fit.c0 / S, rollRad = fit.c1 / sc, rms800 = fit.sigma / S;
    res.cams[c] = { dy: dy800, roll: rollRad, scale: sc, rms: rms800, n: use.length };
    // Fyzikální sanity-limity: odmítne nesmyslnou kalibraci (špatný terč / příliš blízko)
    if (use.length < 12 || rms800 > 1.0 || Math.abs(dy800) > 60 || Math.abs(rollRad) > 0.10 || sc < 0.92 || sc > 1.08) allOk = false;
  });
  res.ok = allOk;
  if (!allOk) res.note = 'weak';
  if (o.distMm > 0 && Math.abs(res.step) > 1) { const f = Math.abs(res.step) * o.distMm / BASELINE_MM; res.hfov = hfovFromFocalHD(f); }
  return res;
}
function fitPlane(p) {                                           // d = c0 + c1*X + c2*Y (nejmenší čtverce, normální rovnice 3x3)
  const n = p.length; if (n < 6) return null;
  let sx = 0, sy = 0, sd = 0, sxx = 0, syy = 0, sxy = 0, sxd = 0, syd = 0;
  p.forEach((q) => { sx += q.X; sy += q.Y; sd += q.d; sxx += q.X * q.X; syy += q.Y * q.Y; sxy += q.X * q.Y; sxd += q.X * q.d; syd += q.Y * q.d; });
  const A = [[n, sx, sy, sd], [sx, sxx, sxy, sxd], [sy, sxy, syy, syd]];
  for (let i = 0; i < 3; i++) {                                  // Gauss s částečným výběrem pivotu
    let m = i; for (let r = i + 1; r < 3; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    if (Math.abs(A[m][i]) < 1e-9) return null;
    const t = A[i]; A[i] = A[m]; A[m] = t;
    for (let r = i + 1; r < 3; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < 4; c++) A[r][c] -= f * A[i][c]; }
  }
  const c2 = A[2][3] / A[2][2], c1 = (A[1][3] - A[1][2] * c2) / A[1][1], c0 = (A[0][3] - A[0][1] * c1 - A[0][2] * c2) / A[0][0];
  let se = 0; p.forEach((q) => { const e = q.d - (c0 + c1 * q.X + c2 * q.Y); se += e * e; });
  return { c0: c0, c1: c1, c2: c2, sigma: Math.sqrt(se / n) };
}

// ==========================================================================
// 6. PRAVÝ 3D PROJEKČNÍ SIMULÁTOR (pro testování bez hardwaru)
//    Perspektivní rovnice u = f * (X - X_cam) / Z, kamery ROVNOBĚŽNÉ a posunuté o BASELINE_MM => jen vodorovná paralaxa.
//    Kreslí se ve vektorech ve 4:3 návrhu 800x600 a zvětšuje na HD, takže nic není rozmazané.
// ==========================================================================
// Starší prohlížeče (iOS Safari < 16, Chrome < 99) nemají ctx.roundRect => demo scéna by spadla hned při startu. Náhrada přes arcTo.
if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
    r = Math.max(0, Math.min(Array.isArray(r) ? (r[0] || 0) : (r || 0), Math.abs(w) / 2, Math.abs(h) / 2));
    this.moveTo(x + r, y);
    this.arcTo(x + w, y, x + w, y + h, r);
    this.arcTo(x + w, y + h, x, y + h, r);
    this.arcTo(x, y + h, x, y, r);
    this.arcTo(x, y, x + w, y, r);
    this.closePath();
  };
}
function project3D(X, Y, Z, camX) {
  const f = SIM_F;
  return { x: 400 + (f * (X - camX)) / Z, y: 300 + (f * Y) / Z, scale: f / Z };
}
function generateTrue3DSceneFrames(seed, opts) {
  seed = seed || 0;
  const newFrames = [];
  const hueShift = (seed * 65) % 360;
  const lensPositions = SIM_CAM_X;
  for (let camIdx = 0; camIdx < 4; camIdx++) {
    const camX = lensPositions[camIdx];
    const c = createFrameCanvas();
    const ctx = c.getContext('2d');
    ctx.scale(S, S);
    const bgGrad = ctx.createRadialGradient(400, 300, 50, 400, 300, 520);
    bgGrad.addColorStop(0, '#17153B'); bgGrad.addColorStop(1, '#07090E');
    ctx.fillStyle = bgGrad; ctx.fillRect(0, 0, 800, 600);
    for (let z = 720; z >= 220; z -= 50) {
      const tl = project3D(-360, -240, z, camX), tr = project3D(360, -240, z, camX);
      const br = project3D(360, 240, z, camX), bl = project3D(-360, 240, z, camX);
      ctx.strokeStyle = z === 670 ? 'rgba(236,72,153,0.55)' : 'rgba(56,189,248,0.22)';
      ctx.lineWidth = z === 670 ? 3 : 1.5;
      ctx.beginPath(); ctx.moveTo(tl.x, tl.y); ctx.lineTo(tr.x, tr.y); ctx.lineTo(br.x, br.y); ctx.lineTo(bl.x, bl.y); ctx.closePath(); ctx.stroke();
    }
    const corners = [[-360, -240], [360, -240], [360, 240], [-360, 240], [-180, 240], [180, 240], [-180, -240], [180, -240]];
    ctx.strokeStyle = 'rgba(56,189,248,0.28)'; ctx.lineWidth = 1.5;
    corners.forEach(([cx, cy]) => {
      const pNear = project3D(cx, cy, 200, camX), pFar = project3D(cx, cy, 720, camX);
      ctx.beginPath(); ctx.moveTo(pNear.x, pNear.y); ctx.lineTo(pFar.x, pFar.y); ctx.stroke();
    });
    const signPos = project3D(0, -115, 680, camX);
    ctx.save(); ctx.translate(signPos.x, signPos.y);
    ctx.fillStyle = 'rgba(15,23,42,0.9)'; ctx.strokeStyle = '#EC4899'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.roundRect(-195, -34, 390, 62, 10); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#F472B6'; ctx.font = 'bold 26px monospace'; ctx.textAlign = 'center';
    ctx.fillText('★ WIGGLE CLUB 3D ★', 0, 8); ctx.restore();
    const torso = project3D(0, 145, 335, camX);
    ctx.fillStyle = 'hsl(' + hueShift + ', 75%, 48%)'; ctx.strokeStyle = '#FFF'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.roundRect(torso.x - 115, torso.y - 60, 230, 175, 45); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    for (let tx = -80; tx <= 80; tx += 40) { const pT = project3D(tx, 130, 325, camX); ctx.fillRect(pT.x - 10, pT.y - 30, 20, 85); }
    const earL = project3D(-62, -5, 330, camX), earR = project3D(62, -5, 330, camX);
    ctx.fillStyle = '#EAB308'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(earL.x, earL.y, 18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.arc(earR.x, earR.y, 18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    const head = project3D(0, -8, 310, camX);
    const headGrad = ctx.createRadialGradient(head.x - 15, head.y - 15, 10, head.x, head.y, 78);
    headGrad.addColorStop(0, '#FEF08A'); headGrad.addColorStop(1, '#CA8A04');
    ctx.fillStyle = headGrad; ctx.strokeStyle = '#000'; ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.arc(head.x, head.y, 76, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    const glassL = project3D(-28, -18, 290, camX), glassR = project3D(28, -18, 290, camX);
    ctx.fillStyle = '#090D16'; ctx.strokeStyle = '#38BDF8'; ctx.lineWidth = 3;
    ctx.fillRect(glassL.x - 24, glassL.y - 16, 48, 32); ctx.strokeRect(glassL.x - 24, glassL.y - 16, 48, 32);
    ctx.fillRect(glassR.x - 24, glassR.y - 16, 48, 32); ctx.strokeRect(glassR.x - 24, glassR.y - 16, 48, 32);
    ctx.fillStyle = '#38BDF8';
    ctx.beginPath(); ctx.arc(glassL.x - 2, glassL.y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(glassR.x + 2, glassR.y, 6, 0, Math.PI * 2); ctx.fill();
    const noseTip = project3D(0, 2, 276, camX), noseBase = project3D(0, -12, 298, camX);
    ctx.strokeStyle = '#000'; ctx.lineWidth = 3.5; ctx.fillStyle = '#FACC15';
    ctx.beginPath(); ctx.moveTo(noseBase.x, noseBase.y); ctx.lineTo(noseTip.x - 9, noseTip.y + 8); ctx.lineTo(noseTip.x + 9, noseTip.y + 8); ctx.closePath(); ctx.fill(); ctx.stroke();
    const mouth = project3D(0, 28, 292, camX);
    ctx.fillStyle = '#1E293B'; ctx.beginPath(); ctx.arc(mouth.x, mouth.y, 22, 0, Math.PI); ctx.fill(); ctx.stroke();
    // kelímek VEPŘEDU (Z=170): vidět ve všech 4 snímcích
    const cupFront = project3D(70, 40, 170, camX), strawTop = project3D(53, -35, 158, camX);
    ctx.strokeStyle = '#FACC15'; ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(cupFront.x, cupFront.y - 45); ctx.lineTo(strawTop.x, strawTop.y); ctx.stroke();
    ctx.fillStyle = '#EF4444'; ctx.strokeStyle = '#FFF'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.roundRect(cupFront.x - 52, cupFront.y - 45, 104, 130, 14); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#F8FAFC'; ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('PARTY', cupFront.x, cupFront.y + 12); ctx.fillText('CUP', cupFront.x, cupFront.y + 36);
    ctx.fillStyle = '#FACC15'; ctx.beginPath(); ctx.arc(cupFront.x, cupFront.y - 16, 8, 0, Math.PI * 2); ctx.fill();
    newFrames.push(c);
  }
  if (opts && opts.rigError) return applyRigError(newFrames, opts.rigError);
  return newFrames;
}
// Rovná texturovaná plocha ve vzdálenosti distMm (kalibrační terč pro zkoušku bez hardwaru): čistá vodorovná paralaxa f*B/Z, žádná hloubka navíc.
function generateFlatTargetFrames(distMm, seed, opts) {
  distMm = distMm || 500; seed = seed || 1;
  let rng = (seed * 2654435761) >>> 0;
  const rnd = () => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; };
  const padHD = Math.ceil(S * (SIM_F * 40 / distMm)) + 8;           // kamery se dívají na plochu posunutou nejvýš o ±1.5 kroku
  const T = document.createElement('canvas'); T.width = W + 2 * padHD; T.height = H;
  const g = T.getContext('2d');
  g.fillStyle = '#B9B2A2'; g.fillRect(0, 0, T.width, T.height);
  g.scale(S, S);
  const tw = T.width / S, th = T.height / S;
  for (let i = 0; i < 2600; i++) {                                  // texturu tvoří různě velké skvrny, čárky a tečky (jako novinový papír)
    const v = Math.floor(30 + rnd() * 200), a = 0.25 + rnd() * 0.6;
    g.fillStyle = 'rgba(' + v + ',' + Math.floor(v * (0.9 + rnd() * 0.15)) + ',' + Math.floor(v * (0.8 + rnd() * 0.2)) + ',' + a + ')';
    const x = rnd() * tw, y = rnd() * th, s = rnd() < 0.7 ? 1.5 + rnd() * 5 : 6 + rnd() * 26;
    if (rnd() < 0.5) g.fillRect(x, y, s * (0.4 + rnd() * 2), s * (0.4 + rnd() * 1.2)); else { g.beginPath(); g.arc(x, y, s / 2, 0, Math.PI * 2); g.fill(); }
  }
  const frames = [];
  for (let c = 0; c < 4; c++) {
    const cv = createFrameCanvas(), cx = cv.getContext('2d');
    cx.imageSmoothingEnabled = true;
    cx.drawImage(T, -padHD - S * SIM_F * SIM_CAM_X[c] / distMm, 0);
    frames.push(cv);
  }
  return opts && opts.rigError ? applyRigError(frames, opts.rigError) : frames;
}
// Realistické testovací scény (scenes.js): 4 snímky 800x600 se skutečnou paralaxou, zvětšené na HD jako opravdové fotky z foťáku.
// Jedna kamera se počítá několik sekund, proto 4 Web Workery vedle sebe (zdroj dává WcScenesFactory.toString()); když Worker není k dispozici
// nebo selže, jde se po jedné kameře v hlavním vlákně (s přestávkou mezi kamerami, aby stránka nezamrzla).
function renderScenesInWorkers(id, seed, ro, onDone) {
  return new Promise((resolve, reject) => {
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL || typeof WcScenesFactory !== 'function') { reject(new Error('no worker')); return; }
    const code = '(function(){var S=(' + WcScenesFactory.toString() + ')();onmessage=function(e){var d=e.data;try{var sc=S.prepare(d.id,d.seed),img=S.render(sc,d.cam,d.opts);' +
      'postMessage({cam:d.cam,w:img.w,h:img.h,buf:img.data.buffer},[img.data.buffer]);}catch(err){postMessage({cam:d.cam,err:String(err&&err.message||err)});}};})();';
    const workers = [], out = [null, null, null, null]; let url = '', left = 4, over = false;
    const finish = (err) => {
      if (over) return; over = true;
      workers.forEach((w) => { try { w.terminate(); } catch (x) { /* nic */ } });
      try { if (url) URL.revokeObjectURL(url); } catch (x) { /* nic */ }
      if (err) reject(err); else resolve(out);
    };
    try { url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' })); } catch (x) { reject(x); return; }
    for (let i = 0; i < 4; i++) {
      let w;
      try { w = new Worker(url); } catch (x) { finish(x); return; }
      workers.push(w);
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m.err) { finish(new Error(m.err)); return; }
        out[m.cam] = { w: m.w, h: m.h, data: new Uint8ClampedArray(m.buf) };
        left--; if (onDone) onDone(4 - left);
        if (left === 0) finish(null);
      };
      w.onerror = (ev) => { finish(new Error((ev && ev.message) || 'worker')); };
      w.postMessage({ id: id, seed: seed, cam: i, opts: ro });
    }
  });
}
async function generateSceneFrames(id, seed, opts) {
  opts = opts || {};
  const ro = { sensor: !!opts.sensor, seed: seed, aa: true }, prog = opts.onProgress || (() => {});
  let imgs = null;
  try { imgs = await renderScenesInWorkers(id, seed, ro, prog); } catch (x) { imgs = null; }
  if (!imgs) {
    const sc = WcScenes.prepare(id, seed); imgs = [];
    for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 0)); imgs.push(WcScenes.render(sc, i, ro)); prog(i + 1); }
  }
  const frames = imgs.map((im) => {
    const small = document.createElement('canvas'); small.width = im.w; small.height = im.h;
    small.getContext('2d').putImageData(new ImageData(im.data, im.w, im.h), 0, 0);
    const c = createFrameCanvas(), g = c.getContext('2d');
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(small, 0, 0, W, H);
    return c;
  });
  return opts.rigError ? applyRigError(frames, opts.rigError) : frames;
}
// Tlačítka hloubky u realistických scén: bod ve scéně (mm) -> pixely v REFERENČNÍ Fotce 2 (HD)
function sceneDepthPx(id, seed, n) {
  const pv = WcScenes.pivots(id, seed)[n];
  if (!pv) return null;
  const p = WcScenes.project(pv.p, REF_CAM);
  return [p[0] * S, p[1] * S];
}
// Zkouška kalibrace bez hardwaru: znehodnotí snímky přesně tak, jak to dělá nepřesně přilepená čočka (dy v px@800, roll v rad, scale)
function applyRigError(frames, err) {
  return frames.map((c, i) => {
    const e = err[i]; if (!e) return c;
    const out = createFrameCanvas(), g = out.getContext('2d');
    const cx = W / 2, cy = H / 2, cs = e.scale * Math.cos(e.roll), sn = e.scale * Math.sin(e.roll);
    g.fillStyle = '#05070B'; g.fillRect(0, 0, W, H);
    g.setTransform(cs, sn, -sn, cs, cx - (cs * cx - sn * cy), cy + e.dy * S - (sn * cx + cs * cy));
    g.drawImage(c, 0, 0);
    return out;
  });
}
// Tři tlačítka hloubky v Dev panelu: body ve scéně (mm) -> pixely v REFERENČNÍ Fotce 2 (HD)
const DEPTH_TARGETS = { cup: [70, 34.8, 170], face: [-28, -18, 290], sign: [-140, -115, 680] };
function depthTargetPx(name) {
  const t = DEPTH_TARGETS[name], p = project3D(name === 'sign' ? 0 : t[0], t[1], t[2], SIM_CAM_X[REF_CAM]);
  return [(p.x + (name === 'sign' ? t[0] * 0.78 : 0)) * S, p.y * S];      // nápis se kreslí ve fixní velikosti => posun od středu v px
}

// ==========================================================================
// 7. 100% OFFLINE GIF89a: adaptivní 256barevná paleta (median-cut), Bayer 4x4 dithering, LZW — žádné stahování skriptů
// ==========================================================================
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function ByteSink() { this.buf = new Uint8Array(1 << 16); this.n = 0; }
ByteSink.prototype.ensure = function (extra) {
  if (this.n + extra <= this.buf.length) return;
  let cap = this.buf.length * 2;
  while (cap < this.n + extra) cap *= 2;
  const nb = new Uint8Array(cap); nb.set(this.buf.subarray(0, this.n)); this.buf = nb;
};
ByteSink.prototype.byte = function (b) { this.ensure(1); this.buf[this.n++] = b & 255; };
ByteSink.prototype.bytes = function (arr, len) { len = (len === undefined) ? arr.length : len; this.ensure(len); this.buf.set(arr.subarray(0, len), this.n); this.n += len; };
ByteSink.prototype.u16 = function (v) { this.byte(v & 255); this.byte((v >> 8) & 255); };
ByteSink.prototype.str = function (s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); };
ByteSink.prototype.result = function () { return this.buf.slice(0, this.n); };

function buildGifPalette(frames, pixelCount) {
  const cnt = new Int32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  const stride = Math.max(1, Math.floor(pixelCount / 90000));
  frames.forEach((d) => {
    for (let p = 0; p < pixelCount; p += stride) {
      const i = p * 4, r = d[i], g = d[i + 1], b = d[i + 2], k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      cnt[k]++; sr[k] += r; sg[k] += g; sb[k] += b;
    }
  });
  const bins = [];
  for (let k = 0; k < 32768; k++) if (cnt[k]) bins.push(k);
  const total = (arr) => arr.reduce((s, k) => s + cnt[k], 0);
  const axisVal = (k, ax) => (ax === 0 ? (k >> 10) : (ax === 1 ? ((k >> 5) & 31) : (k & 31)));
  const boxes = [{ bins: bins, n: total(bins) }];
  while (boxes.length < 256) {
    let bi = -1, bn = 0;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].bins.length > 1 && boxes[i].n > bn) { bn = boxes[i].n; bi = i; }
    if (bi < 0) break;
    const box = boxes[bi], mn = [31, 31, 31], mx = [0, 0, 0];
    box.bins.forEach((k) => { for (let ax = 0; ax < 3; ax++) { const v = axisVal(k, ax); if (v < mn[ax]) mn[ax] = v; if (v > mx[ax]) mx[ax] = v; } });
    let axis = 0;
    for (let a = 1; a < 3; a++) if (mx[a] - mn[a] > mx[axis] - mn[axis]) axis = a;
    box.bins.sort((p, q) => axisVal(p, axis) - axisVal(q, axis));
    let acc = 0, cut = 1;
    for (let i = 0; i < box.bins.length - 1; i++) { acc += cnt[box.bins[i]]; cut = i + 1; if (acc >= box.n / 2) break; }
    const a1 = box.bins.slice(0, cut), a2 = box.bins.slice(cut);
    boxes.splice(bi, 1, { bins: a1, n: total(a1) }, { bins: a2, n: total(a2) });
  }
  const pal = new Uint8Array(256 * 3);
  boxes.forEach((box, i) => {
    let n = 0, r = 0, g = 0, b = 0;
    box.bins.forEach((k) => { n += cnt[k]; r += sr[k]; g += sg[k]; b += sb[k]; });
    pal[i * 3] = Math.round(r / n); pal[i * 3 + 1] = Math.round(g / n); pal[i * 3 + 2] = Math.round(b / n);
  });
  return { palette: pal, size: boxes.length };
}
function buildGifLut(pal, size) {              // 5 bitů na kanál => nejbližší barva z palety pro každou z 32768 buněk
  const lut = new Uint8Array(32768);
  for (let k = 0; k < 32768; k++) {
    const r = ((k >> 10) << 3) + 4, g = (((k >> 5) & 31) << 3) + 4, b = ((k & 31) << 3) + 4;
    let best = 0, bd = Infinity;
    for (let i = 0; i < size; i++) {
      const dr = pal[i * 3] - r, dg = pal[i * 3 + 1] - g, db = pal[i * 3 + 2] - b, d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < bd) { bd = d; best = i; }
    }
    lut[k] = best;
  }
  return lut;
}
function quantizeFrame(d, w, h, lut, dither) {
  const idx = new Uint8Array(w * h), spread = dither ? 26 / 16 : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, t = dither ? (BAYER4[((y & 3) << 2) | (x & 3)] - 7.5) * spread : 0;
      let r = d[i] + t, g = d[i + 1] + t, b = d[i + 2] + t;
      r = r < 0 ? 0 : (r > 255 ? 255 : r); g = g < 0 ? 0 : (g > 255 ? 255 : g); b = b < 0 ? 0 : (b > 255 ? 255 : b);
      idx[y * w + x] = lut[(((r | 0) >> 3) << 10) | (((g | 0) >> 3) << 5) | ((b | 0) >> 3)];
    }
  }
  return idx;
}
// LZW podle specifikace GIF: min. velikost kódu 8, tabulka max 4096 kódů, po zaplnění CLEAR; data v podblocích po 255 B
const LZW_HSIZE = 10007, LZW_HKEY = new Int32Array(LZW_HSIZE), LZW_HVAL = new Int32Array(LZW_HSIZE);
function lzwEncode(sink, idx, minCodeSize) {
  const clear = 1 << minCodeSize, eoi = clear + 1, sub = new Uint8Array(255);
  let nextCode = eoi + 1, codeSize = minCodeSize + 1, cur = 0, curShift = 0, subLen = 0;
  const flushSub = () => { if (subLen > 0) { sink.byte(subLen); sink.bytes(sub, subLen); subLen = 0; } };
  const putByte = (b) => { sub[subLen++] = b; if (subLen === 255) flushSub(); };
  const emit = (code) => { cur |= code << curShift; curShift += codeSize; while (curShift >= 8) { putByte(cur & 255); cur >>>= 8; curShift -= 8; } };
  sink.byte(minCodeSize);
  LZW_HKEY.fill(-1);
  emit(clear);
  let prefix = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i], key = (prefix << 8) | k;
    let h = (key * 2654435761 >>> 0) % LZW_HSIZE, found = -1;
    while (LZW_HKEY[h] !== -1) { if (LZW_HKEY[h] === key) { found = LZW_HVAL[h]; break; } h = (h + 1 === LZW_HSIZE) ? 0 : h + 1; }
    if (found >= 0) { prefix = found; continue; }
    emit(prefix);
    if (nextCode === 4096) { emit(clear); nextCode = eoi + 1; codeSize = minCodeSize + 1; LZW_HKEY.fill(-1); }
    else { if (nextCode >= (1 << codeSize)) codeSize++; LZW_HKEY[h] = key; LZW_HVAL[h] = nextCode++; }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (curShift > 0) putByte(cur & 255);
  flushSub();
  sink.byte(0);
}
// frames = pole RGBA dat (Uint8ClampedArray w*h*4); stejný objekt vícekrát => zakóduje se jen jednou
function encodeGif(frames, w, h, delayCs, opts) {
  const o = Object.assign({ dither: true, loop: 0 }, opts || {});
  const uniq = Array.from(new Set(frames));
  const pq = buildGifPalette(uniq, w * h), lut = buildGifLut(pq.palette, pq.size);
  const out = new ByteSink(), memo = new Map();
  out.str('GIF89a'); out.u16(w); out.u16(h); out.byte(0xF7); out.byte(0); out.byte(0);
  out.bytes(pq.palette, 768);
  out.byte(0x21); out.byte(0xFF); out.byte(11); out.str('NETSCAPE2.0'); out.byte(3); out.byte(1); out.u16(o.loop); out.byte(0);
  frames.forEach((d, fi) => {
    let lz = memo.get(d);
    if (!lz) { const sink = new ByteSink(); lzwEncode(sink, quantizeFrame(d, w, h, lut, o.dither), 8); lz = sink.result(); memo.set(d, lz); }
    out.byte(0x21); out.byte(0xF9); out.byte(4); out.byte(0x04); out.u16(Array.isArray(delayCs) ? delayCs[fi] : delayCs); out.byte(0); out.byte(0);
    out.byte(0x2C); out.u16(0); out.u16(0); out.u16(w); out.u16(h); out.byte(0);
    out.bytes(lz);
  });
  out.byte(0x3B);
  return out.result();
}
