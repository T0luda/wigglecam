/* ============================================================================
 * WiggleCam 3D — scenes.js v1  (společný generátor testovacích scén; bez DOM, běží v prohlížeči i v Node)
 * Malý ray-caster se SKUTEČNOU paralaxou: 4 rovnoběžné kamery po 20 mm (-30/-10/10/30 mm), f = 616 px při 800x600 (~66° vodorovně).
 * Scény: "studio" = stůl s hračkami (0,2-0,9 m), "room" = pokoj (1-6,5 m), "street" = ulice (3-100 m a nekonečno).
 * Povrchy mají procedurální textury (dřevo, dlaždice, omítka, cihly, okna...), stíny a zakrytí okolním světlem se předpočítají do světelných
 * map ploch, hrany se vyhlazují adaptivně. Volitelně "realistický senzor": šum, vinětace, rozdílná expozice a barva čoček, měkkost objektivu.
 * Soubor definuje funkci WcScenesFactory() a z ní jedinou globální WcScenes (aplikace z textu továrny postaví Web Worker).
 * API: WcScenes.ids, WcScenes.prepare(id, seed) -> scéna, WcScenes.render(scéna, cam, {sensor, rig, seed}) -> {w, h, data (RGBA)},
 *      WcScenes.pivots(id, seed) -> [{id, p:[x,y,z] mm}], WcScenes.project(p, cam) -> [px, py] v 800x600.
 * Souřadnice: mm, kamera i je v (CAM_X[i], 0, 0) a dívá se do +Z; X doprava, Y DOLŮ (strop má záporné y), Z dopředu.
 * ========================================================================== */
function WcScenesFactory() {                                   // továrna: WcScenesFactory.toString() dává zdroj pro Web Worker (paralelní vykreslení 4 kamer)
  'use strict';
  var W = 800, H = 600;
  var F = 400 / Math.tan(66 * Math.PI / 360);                 // ohnisko v px (stejné jako SIM_F v engine.js)
  var CAM_X = [-30, -10, 10, 30];
  var EPS = 1e-4, TILE = 16;
  var K_ELL = 1, K_BOX = 2, K_FRU = 3, K_PLN = 4;
  var IDS = ['studio', 'room', 'street'];

  // ---------------------------------------------------------------- pomocné funkce
  function clamp(x, a, b) { return x < a ? a : (x > b ? b : x); }
  function sst(a, b, x) { var t = (x - a) / (b - a); t = t < 0 ? 0 : (t > 1 ? 1 : t); return t * t * (3 - 2 * t); }
  function mix(a, b, t) { return a + (b - a) * t; }
  function lin(c) { return [Math.pow(c[0] / 255, 2.2), Math.pow(c[1] / 255, 2.2), Math.pow(c[2] / 255, 2.2)]; }
  function mulberry(a) { return function () { a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function hash2(ix, iy, s) { var h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(s | 0, 2147483647)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
  function vnoise(x, y, s) {
    var x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    var a = hash2(x0, y0, s), b = hash2(x0 + 1, y0, s), c = hash2(x0, y0 + 1, s), d = hash2(x0 + 1, y0 + 1, s);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }
  // fraktální šum; cpp = velikost jednoho pixelu v buňkách šumu: jemné oktávy se při pohledu zdálky vytrácejí do průměru (bez moaré)
  function fbm(x, y, s, oct, cpp) {
    var sum = 0, norm = 0, amp = 0.5, f = 1;
    for (var i = 0; i < oct; i++) {
      var w = 1 - cpp * f;
      if (w > 1) w = 1;
      sum += amp * (w <= 0 ? 0.5 : 0.5 + w * (vnoise(x * f, y * f, s + i) - 0.5));
      norm += amp; amp *= 0.5; f *= 2.03;
    }
    return sum / norm;
  }
  function cov(d, aa) { var c = 0.5 - d / aa; return c < 0 ? 0 : (c > 1 ? 1 : c); }      // krytí hrany podle vzdálenosti (záporná = uvnitř)

  // ---------------------------------------------------------------- materiály a textury
  var C = [0, 0, 0];                                         // výstup textury (lineární RGB)
  var EMV = 0;                                               // emise v bodě (výchozí m.em; textura ji smí přepsat)
  function Mat(col, o) {
    o = o || {};
    this.col = lin(col); this.alt = o.alt ? lin(o.alt) : this.col;
    this.tex = o.tex || null; this.tp = o.tp || null;
    this.ks = o.ks || 0; this.sh = o.sh || 30; this.em = o.em || 0;
  }
  function mat(col, o) { return new Mat(col, o); }
  function setC(c) { C[0] = c[0]; C[1] = c[1]; C[2] = c[2]; }

  function texGrain(m, x, y, z, nx, ny, nz, fp) {            // jemné zrno (omítka, plast, kůže, srst); tp.s = velikost zrna, tp.a = síla
    var tp = m.tp, k = 1 + tp.a * (fbm((x + z * 0.7) / tp.s, y / tp.s, 3, 3, fp / tp.s) - 0.5);
    C[0] = m.col[0] * k; C[1] = m.col[1] * k; C[2] = m.col[2] * k;
  }
  function texWood(m, x, y, z, nx, ny, nz, fp) {             // prkna; tp.z = 1: podél osy z; tp.w šířka prkna, tp.len délka prkna
    var tp = m.tp, u = tp.z ? z : x, v = tp.z ? x : z;
    var id = Math.floor(v / tp.w), fv = v / tp.w - id;
    var so = (u + hash2(id, 3, 17) * tp.len) / tp.len, seg = Math.floor(so), fu = so - seg;
    var rid = hash2(id, seg, 5), g = fbm(u / 150, v / 4.5, id * 31 + seg, 3, fp / 4.5);
    var eside = Math.min(fv, 1 - fv) * tp.w, eend = Math.min(fu, 1 - fu) * tp.len;
    var gap = Math.max(1 - sst(0, 0.7 + fp * 0.7, eside), 1 - sst(0, 0.7 + fp * 0.7, eend));
    var k = (0.72 + 0.5 * rid) * (0.8 + 0.4 * g) * (1 - 0.65 * gap), t = 0.6 * rid;
    C[0] = mix(m.col[0], m.alt[0], t) * k; C[1] = mix(m.col[1], m.alt[1], t) * k; C[2] = mix(m.col[2], m.alt[2], t) * k;
  }
  function texTiles(m, x, y, z, nx, ny, nz, fp) {            // dlaždice se spárami; tp.s velikost, tp.g šířka spáry, tp.gc barva spáry, tp.chk šachovnice
    var tp = m.tp, s = tp.s, u = x / s, v = z / s, iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv;
    var e = Math.min(fu, 1 - fu, fv, 1 - fv) * s, r = hash2(iu, iv, 9), chk = tp.chk ? ((iu + iv) & 1) : 0;
    var n = fbm(x / 22, z / 22, 4, 3, fp / 22), k = (0.9 + 0.16 * r) * (0.92 + 0.16 * n), cr = chk ? m.alt : m.col;
    var gw = tp.g * 0.5, gr = 1 - sst(gw - 0.4 * fp - 0.05, gw + 0.4 * fp + 0.05, e), gc = tp.gc;
    var r0 = mix(cr[0] * k, gc[0], gr), g0 = mix(cr[1] * k, gc[1], gr), b0 = mix(cr[2] * k, gc[2], gr);
    var w = sst(0.25 * s, 0.9 * s, fp), av = tp.chk ? 0.5 : 0;                // zdálky splyne do průměrné barvy
    C[0] = mix(r0, mix(m.col[0], m.alt[0], av) * 0.95, w); C[1] = mix(g0, mix(m.col[1], m.alt[1], av) * 0.95, w); C[2] = mix(b0, mix(m.col[2], m.alt[2], av) * 0.95, w);
  }
  var PC = {
    cream: lin([238, 228, 205]), ink: lin([28, 30, 48]), red: lin([214, 60, 48]), org: lin([240, 140, 50]), yel: lin([245, 205, 70]),
    teal: lin([40, 150, 150]), blue: lin([40, 80, 170]), pink: lin([226, 110, 150]), navy: lin([24, 34, 80]), green: lin([70, 150, 80]), white: lin([244, 242, 236])
  };
  function paint(col, c) { C[0] = mix(C[0], col[0], c); C[1] = mix(C[1], col[1], c); C[2] = mix(C[2], col[2], c); }
  function poster(kind, u, v, aa) {                          // plakát v souřadnicích 0..1 (u doprava, v dolů); aa = velikost pixelu v těchto jednotkách
    var a = Math.max(aa, 0.004), i;
    if (kind === 0) {                                        // západ slunce: nebe, pruhované slunce, dvě pohoří
      var gv = clamp(v / 0.75, 0, 1);
      C[0] = mix(PC.navy[0], PC.org[0], gv * gv); C[1] = mix(PC.navy[1], PC.pink[1] * 0.6 + PC.org[1] * 0.4, gv * gv); C[2] = mix(PC.navy[2], PC.pink[2] * 0.7, gv);
      var ds = Math.hypot(u - 0.5, v - 0.5) - 0.24, cs = cov(ds, a);
      if (v > 0.5) { var q = (v - 0.5) * 12, gap = (q - Math.floor(q)) < (v - 0.5) * 2.6 ? 1 : 0; cs *= 1 - gap; }
      paint([mix(PC.yel[0], PC.org[0], v), mix(PC.yel[1], PC.org[1], v), mix(PC.yel[2], PC.org[2], v)], cs);
      var r1 = 0.72 + 0.06 * Math.sin(u * 9 + 1) + 0.04 * Math.sin(u * 23), r2 = 0.84 + 0.05 * Math.sin(u * 7 + 2) + 0.025 * Math.sin(u * 31);
      paint(PC.teal.map(function (c) { return c * 0.35; }), cov(r1 - v, a)); paint(PC.ink, cov(r2 - v, a));
    } else if (kind === 1) {                                 // geometrie: kruh, čtverec, pruhy, půlkruh
      setC(PC.cream);
      var bx = Math.max(Math.abs(u - 0.72) - 0.17, Math.abs(v - 0.34) - 0.17);
      paint(PC.blue, cov(bx, a)); paint(PC.teal, cov(Math.hypot(u - 0.3, v - 0.36) - 0.22, a)); paint(PC.pink, cov(Math.hypot(u - 0.56, v - 0.5) - 0.09, a));
      if (v > 0.62) { var st = (u + v) * 9, f = st - Math.floor(st); paint(PC.yel, cov(Math.abs(f - 0.5) - 0.22, a * 9) * sst(0.62, 0.66, v)); }
      paint(PC.navy, cov(Math.hypot(u - 0.62, v - 1.02) - 0.33, a)); paint(PC.red, cov(Math.hypot(u - 0.2, v - 0.78) - 0.06, a));
    } else {                                                 // svislé pruhy + bílý kruh s prstencem
      var band = Math.floor(u * 7), cols = [PC.red, PC.org, PC.yel, PC.teal, PC.blue, PC.navy, PC.pink];
      setC(cols[band % 7]);
      var d0 = Math.hypot(u - 0.5, v - 0.5);
      paint(PC.white, cov(d0 - 0.3, a)); paint(PC.ink, cov(Math.abs(d0 - 0.22) - 0.012, a)); paint(PC.ink, cov(d0 - 0.06, a));
    }
  }
  function wallFrames(frames, x, y, aaMm, base, fn) {        // rámečky s plakáty na stěně: vrací true, když bod patří do rámečku (barva v C)
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i], ex = Math.min(x - (f.x0 - 10), (f.x1 + 10) - x), ey = Math.min(y - (f.y0 - 10), (f.y1 + 10) - y);
      if (ex < 0 || ey < 0) continue;
      var e = Math.min(ex, ey);
      if (e < 10) { C[0] = 0.045; C[1] = 0.026; C[2] = 0.016; return true; }
      if (e < 19) { setC(PC.white); C[0] *= 0.92; C[1] *= 0.92; C[2] *= 0.92; return true; }
      poster(f.k, (x - f.x0 - 9) / (f.x1 - f.x0 - 18), (y - f.y0 - 9) / (f.y1 - f.y0 - 18), aaMm / (f.x1 - f.x0 - 18));
      return true;
    }
    return false;
  }
  function skyColor(dx, dy, out, toL) {                      // nebe a mraky; dy < 0 = nahoru
    var e = clamp(-dy / Math.sqrt(1 + dx * dx + dy * dy), 0, 1), t = Math.sqrt(e);
    var r = mix(0.74, 0.20, t), g = mix(0.84, 0.42, t), b = mix(0.96, 0.85, t);
    if (e > 0.01) {
      var q = 1 / (e + 0.12), n = fbm(dx * q * 0.9 + 3.1, q * 0.9, 77, 5, 0.02 * q), cl = sst(0.5, 0.78, n) * sst(0.01, 0.2, e);
      r = mix(r, 1.0, cl * 0.9); g = mix(g, 1.0, cl * 0.9); b = mix(b, 1.0, cl * 0.92);
    }
    out[0] = r; out[1] = g; out[2] = b;
  }

  // ---------------------------------------------------------------- geometrie
  function Obj(k, m) {
    this.k = k; this.m = m; this.mc = null; this.mb = null;
    this.cx = 0; this.cy = 0; this.cz = 0; this.rx = 1; this.ry = 1; this.rz = 1; this.ca = 1; this.sa = 0;
    this.y0 = 0; this.y1 = 0; this.r0 = 0; this.r1 = 0; this.ax = 0; this.pv = 0; this.pn = 1;
    this.bx = 0; this.by = 0; this.bz = 0; this.br = 0;
    this.cand = null; this.lmSpec = null; this.lm = null; this.id = 0; this.noShadow = false; this.noAO = false; this.aoR = 60; this.aoK = 0.45;
  }
  function ell(x, y, z, rx, ry, rz, m) { var o = new Obj(K_ELL, m); o.cx = x; o.cy = y; o.cz = z; o.rx = rx; o.ry = ry; o.rz = rz; return o; }
  function sph(x, y, z, r, m) { return ell(x, y, z, r, r, r, m); }
  function box(x, y, z, hx, hy, hz, m, rot) { var o = new Obj(K_BOX, m); o.cx = x; o.cy = y; o.cz = z; o.rx = hx; o.ry = hy; o.rz = hz; o.ca = Math.cos(rot || 0); o.sa = Math.sin(rot || 0); return o; }
  function fru(x, z, y0, y1, r0, r1, m, mTop, mBot) {          // svislý komolý kužel / válec; y0 = horní okraj (menší y), r0 jeho poloměr
    var o = new Obj(K_FRU, m); o.cx = x; o.cz = z; o.y0 = y0; o.y1 = y1; o.r0 = r0; o.r1 = r1; o.mc = mTop || null; o.mb = mBot || null; return o;
  }
  function pln(ax, v, nrm, m, lm, aoR, aoK) {                  // rovina kolmá na osu ax (0 x, 1 y, 2 z), normála míří ve směru nrm (+1/-1)
    var o = new Obj(K_PLN, m); o.ax = ax; o.pv = v; o.pn = nrm; o.lmSpec = lm || null; if (aoR) o.aoR = aoR; if (aoK !== undefined) o.aoK = aoK; return o;
  }
  function blade(list, x0, y0, z0, x1, y1, z1, r0, r1, n, m) {  // řetízek koulí = stéblo, list, rukojeť
    for (var i = 0; i < n; i++) { var t = n > 1 ? i / (n - 1) : 0; list.push(sph(mix(x0, x1, t), mix(y0, y1, t), mix(z0, z1, t), mix(r0, r1, t), m)); }
  }
  function bounds(o) {
    if (o.k === K_ELL) { o.bx = o.cx; o.by = o.cy; o.bz = o.cz; o.br = Math.max(o.rx, o.ry, o.rz); }
    else if (o.k === K_BOX) { o.bx = o.cx; o.by = o.cy; o.bz = o.cz; o.br = Math.sqrt(o.rx * o.rx + o.ry * o.ry + o.rz * o.rz); }
    else if (o.k === K_FRU) { var rm = Math.max(o.r0, o.r1), hh = (o.y1 - o.y0) / 2; o.bx = o.cx; o.by = (o.y0 + o.y1) / 2; o.bz = o.cz; o.br = Math.sqrt(rm * rm + hh * hh); }
    if (o.br > 4000) o.noAO = true;
  }

  // ---------------------------------------------------------------- průsečíky (vracejí t > EPS nebo -1; PART = která část tělesa)
  var PART = 0, NX = 0, NY = 0, NZ = 0;
  function isectEll(o, ox, oy, oz, dx, dy, dz) {
    var ix = 1 / o.rx, iy = 1 / o.ry, iz = 1 / o.rz;
    var px = (ox - o.cx) * ix, py = (oy - o.cy) * iy, pz = (oz - o.cz) * iz, qx = dx * ix, qy = dy * iy, qz = dz * iz;
    var a = qx * qx + qy * qy + qz * qz, b = px * qx + py * qy + pz * qz, c = px * px + py * py + pz * pz - 1, disc = b * b - a * c;
    if (disc < 0) return -1;
    var s = Math.sqrt(disc), t = (-b - s) / a;
    return t > EPS ? t : -1;
  }
  function isectBox(o, ox, oy, oz, dx, dy, dz) {
    var px = ox - o.cx, pz = oz - o.cz, py = oy - o.cy;
    var lx = px * o.ca - pz * o.sa, lz = px * o.sa + pz * o.ca, ldx = dx * o.ca - dz * o.sa, ldz = dx * o.sa + dz * o.ca;
    var t0 = -1e30, t1 = 1e30, part = 0, ta, tb, tmp, inv;
    if (Math.abs(ldx) < 1e-12) { if (Math.abs(lx) > o.rx) return -1; }
    else { inv = 1 / ldx; ta = (-o.rx - lx) * inv; tb = (o.rx - lx) * inv; if (ta > tb) { tmp = ta; ta = tb; tb = tmp; } if (ta > t0) { t0 = ta; part = ldx > 0 ? 0 : 1; } if (tb < t1) t1 = tb; }
    if (Math.abs(dy) < 1e-12) { if (Math.abs(py) > o.ry) return -1; }
    else { inv = 1 / dy; ta = (-o.ry - py) * inv; tb = (o.ry - py) * inv; if (ta > tb) { tmp = ta; ta = tb; tb = tmp; } if (ta > t0) { t0 = ta; part = dy > 0 ? 2 : 3; } if (tb < t1) t1 = tb; }
    if (Math.abs(ldz) < 1e-12) { if (Math.abs(lz) > o.rz) return -1; }
    else { inv = 1 / ldz; ta = (-o.rz - lz) * inv; tb = (o.rz - lz) * inv; if (ta > tb) { tmp = ta; ta = tb; tb = tmp; } if (ta > t0) { t0 = ta; part = ldz > 0 ? 4 : 5; } if (tb < t1) t1 = tb; }
    if (t0 > t1 || t0 <= EPS) return -1;
    PART = part; return t0;
  }
  function isectFru(o, ox, oy, oz, dx, dy, dz) {
    var best = -1, ex = ox - o.cx, ez = oz - o.cz, h = o.y1 - o.y0, k = (o.r1 - o.r0) / h, A = o.r0 + k * (oy - o.y0), B = k * dy;
    var a = dx * dx + dz * dz - B * B, b = ex * dx + ez * dz - A * B, c = ex * ex + ez * ez - A * A, t, y, px, pz, rr;
    if (Math.abs(a) > 1e-12) {
      var disc = b * b - a * c;
      if (disc >= 0) {
        var s = Math.sqrt(disc), t1 = (-b - s) / a, t2 = (-b + s) / a;
        if (t1 > t2) { t = t1; t1 = t2; t2 = t; }
        y = oy + dy * t1;
        if (t1 > EPS && y >= o.y0 && y <= o.y1) { best = t1; PART = 0; }
        else { y = oy + dy * t2; if (t2 > EPS && y >= o.y0 && y <= o.y1) { best = t2; PART = 0; } }
      }
    } else if (Math.abs(b) > 1e-12) {
      t = -c / (2 * b); y = oy + dy * t;
      if (t > EPS && y >= o.y0 && y <= o.y1) { best = t; PART = 0; }
    }
    if (Math.abs(dy) > 1e-12) {
      t = (o.y0 - oy) / dy;
      if (t > EPS && (best < 0 || t < best)) { px = ex + dx * t; pz = ez + dz * t; if (px * px + pz * pz <= o.r0 * o.r0) { best = t; PART = 1; } }
      t = (o.y1 - oy) / dy;
      if (t > EPS && (best < 0 || t < best)) { px = ex + dx * t; pz = ez + dz * t; if (px * px + pz * pz <= o.r1 * o.r1) { best = t; PART = 2; } }
    }
    return best;
  }
  function isectPln(o, ox, oy, oz, dx, dy, dz) {
    var d = o.ax === 0 ? dx : (o.ax === 1 ? dy : dz), p = o.ax === 0 ? ox : (o.ax === 1 ? oy : oz);
    if (d * o.pn >= 0) return -1;                             // rovinou se prochází jen zepředu
    var t = (o.pv - p) / d;
    return t > EPS ? t : -1;
  }
  function isect(o, ox, oy, oz, dx, dy, dz) {
    switch (o.k) { case K_ELL: return isectEll(o, ox, oy, oz, dx, dy, dz); case K_BOX: return isectBox(o, ox, oy, oz, dx, dy, dz); case K_FRU: return isectFru(o, ox, oy, oz, dx, dy, dz); default: return isectPln(o, ox, oy, oz, dx, dy, dz); }
  }
  function normalAt(o, part, x, y, z) {
    var l;
    if (o.k === K_ELL) { NX = (x - o.cx) / (o.rx * o.rx); NY = (y - o.cy) / (o.ry * o.ry); NZ = (z - o.cz) / (o.rz * o.rz); l = Math.sqrt(NX * NX + NY * NY + NZ * NZ); NX /= l; NY /= l; NZ /= l; }
    else if (o.k === K_BOX) {
      var s = (part & 1) ? 1 : -1, ax = part >> 1, lx = 0, lz = 0; NY = 0;
      if (ax === 0) lx = s; else if (ax === 1) { NY = s; } else if (ax === 2) lz = s;
      // kódy stěn kvádru: 0 = -x, 1 = +x, 2 = -y, 3 = +y, 4 = -z, 5 = +z (v místní soustavě kvádru)
      NX = lx * o.ca + lz * o.sa; NZ = -lx * o.sa + lz * o.ca;
    } else if (o.k === K_FRU) {
      if (part === 1) { NX = 0; NY = -1; NZ = 0; } else if (part === 2) { NX = 0; NY = 1; NZ = 0; }
      else { var k = (o.r1 - o.r0) / (o.y1 - o.y0), r = o.r0 + k * (y - o.y0); NX = x - o.cx; NY = -r * k; NZ = z - o.cz; l = Math.sqrt(NX * NX + NY * NY + NZ * NZ); NX /= l; NY /= l; NZ /= l; }
    } else { NX = 0; NY = 0; NZ = 0; if (o.ax === 0) NX = o.pn; else if (o.ax === 1) NY = o.pn; else NZ = o.pn; }
  }

  // ---------------------------------------------------------------- scéna, světlo, stíny
  function newScene() {
    return { objs: [], planes: [], holes: [], toL: [0, -1, 0], sun: [2, 2, 2], sky: [0.5, 0.6, 0.8], gnd: [0.3, 0.3, 0.3], ambK: 0.6, soft: 0.06,
      fog: 0, fogCol: [0.7, 0.78, 0.9], bg: function (dx, dy, out) { out[0] = 0.01; out[1] = 0.011; out[2] = 0.015; }, pivots: [], expo: 1, jit: null, lu: null, lv: null };
  }
  function norm3(v) { var l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); return [v[0] / l, v[1] / l, v[2] / l]; }
  function jitterDir(sc, q, K, rot) {                         // směr ke slunci (kruhový zdroj o poloměru sc.soft) pro měkké stíny
    var r = sc.soft * Math.sqrt((q + 0.5) / K), th = q * 2.399963 + rot, c = Math.cos(th) * r, s = Math.sin(th) * r, L = sc.toL, u = sc.lu, v = sc.lv;
    var x = L[0] + u[0] * c + v[0] * s, y = L[1] + u[1] * c + v[1] * s, z = L[2] + u[2] * c + v[2] * s, l = Math.sqrt(x * x + y * y + z * z);
    return [x / l, y / l, z / l];
  }
  function blocked(sc, ox, oy, oz, lx, ly, lz, cand) {        // je cesta ke slunci zastíněná? (stěny s otvory a tělesa); (lx,ly,lz) je jednotkový vektor
    var h = sc.holes, i, k, o, t, bt = 1e30, bh = null;
    for (i = 0; i < h.length; i++) {                          // stěny místnosti: rozhoduje první protnutá; plná stěna stíní, v otvoru (okno) slunce projde
      o = h[i];
      var d = o.ax === 0 ? lx : (o.ax === 1 ? ly : lz), p = o.ax === 0 ? ox : (o.ax === 1 ? oy : oz);
      if (d === 0) continue;
      t = (o.v - p) / d;
      if (t > 0 && t < bt) { bt = t; bh = o; }
    }
    if (bh) {
      if (bh.full) return true;
      var qa = bh.ax === 0 ? oy + ly * bt : ox + lx * bt, qb = bh.ax === 2 ? oy + ly * bt : oz + lz * bt;
      if (qa < bh.a0 || qa > bh.a1 || qb < bh.b0 || qb > bh.b1) return true;
    }
    for (k = 0; k < cand.length; k++) {
      o = cand[k];
      var ex = o.bx - ox, ey = o.by - oy, ez = o.bz - oz, tca = ex * lx + ey * ly + ez * lz;
      if (tca < -o.br) continue;
      if (ex * ex + ey * ey + ez * ez - tca * tca > o.br * o.br) continue;
      if (isect(o, ox, oy, oz, lx, ly, lz) > 0) return true;
    }
    return false;
  }
  function aoPlanes(sc, x, y, z, skip) {                      // přiblížení k ostatním plochám (podlaha, stěny) = kontaktní ztmavení
    var ao = 1, ps = sc.planes;
    for (var i = 0; i < ps.length; i++) {
      var q = ps[i];
      if (q === skip) continue;
      var d = ((q.ax === 0 ? x : (q.ax === 1 ? y : z)) - q.pv) * q.pn;
      if (d > 0 && d < q.aoR * 4) ao *= 1 - q.aoK * Math.exp(-d / q.aoR);
    }
    return ao;
  }
  function planePoint(p, u, v, out) {
    if (p.ax === 0) { out[0] = p.pv + p.pn * 0.8; out[1] = v; out[2] = u; } else if (p.ax === 1) { out[0] = u; out[1] = p.pv + p.pn * 0.8; out[2] = v; } else { out[0] = u; out[1] = v; out[2] = p.pv + p.pn * 0.8; }
  }
  function buildLightmap(sc, p) {                             // stín od slunce + zakrytí okolím pro každý texel plochy (společné pro všechny čtyři kamery)
    var s = p.lmSpec, res = s.res, nu = Math.ceil((s.u1 - s.u0) / res), nv = Math.ceil((s.v1 - s.v0) / res), data = new Float32Array(nu * nv * 2);
    var K = s.k || 12, casters = sc.objs.filter(function (o) { return !o.noShadow; }), P = [0, 0, 0], N = [0, 0, 0], L = sc.toL, i, j, q, k;
    N[p.ax] = p.pn;
    var facing = N[0] * L[0] + N[1] * L[1] + N[2] * L[2] > 0, aos = sc.objs.filter(function (o) { return !o.noAO; });
    for (j = 0; j < nv; j++) {
      for (i = 0; i < nu; i++) {
        planePoint(p, s.u0 + (i + 0.5) * res, s.v0 + (j + 0.5) * res, P);
        var lit = 0;
        if (facing) { var rot = hash2(i, j, 3) * 6.2832; for (q = 0; q < K; q++) { var d = jitterDir(sc, q, K, rot); if (!blocked(sc, P[0], P[1], P[2], d[0], d[1], d[2], casters)) lit++; } lit /= K; }
        var ao = aoPlanes(sc, P[0], P[1], P[2], p), occ = 0;
        for (k = 0; k < aos.length; k++) {
          var o = aos[k], ex = o.bx - P[0], ey = o.by - P[1], ez = o.bz - P[2], d2 = ex * ex + ey * ey + ez * ez;
          if (d2 < 9 * o.br * o.br) { var cn = (N[0] * ex + N[1] * ey + N[2] * ez) / Math.sqrt(d2); if (cn > 0) occ += 0.7 * o.br * o.br / d2 * cn; }
        }
        ao *= clamp(1 - occ, 0.3, 1);
        data[(j * nu + i) * 2] = lit; data[(j * nu + i) * 2 + 1] = ao;
      }
    }
    p.lm = { u0: s.u0, v0: s.v0, res: res, nu: nu, nv: nv, data: data };
  }
  function canShadow(c, o, L) {                               // může těleso c (obalová koule) zastínit těleso o ve směru ke slunci?
    var wx = c.bx - o.bx, wy = c.by - o.by, wz = c.bz - o.bz, t = wx * L[0] + wy * L[1] + wz * L[2], rr = o.br + c.br;
    if (t < -rr) return false;
    return wx * wx + wy * wy + wz * wz - t * t < rr * rr;
  }
  function finalize(sc) {
    var i, L = norm3(sc.toL), a = Math.abs(L[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    sc.toL = L;
    sc.lu = norm3([a[1] * L[2] - a[2] * L[1], a[2] * L[0] - a[0] * L[2], a[0] * L[1] - a[1] * L[0]]);
    sc.lv = [L[1] * sc.lu[2] - L[2] * sc.lu[1], L[2] * sc.lu[0] - L[0] * sc.lu[2], L[0] * sc.lu[1] - L[1] * sc.lu[0]];
    sc.jit = []; for (i = 0; i < 16; i++) sc.jit.push(jitterDir(sc, i, 16, 0.7));
    sc.objs.forEach(function (o, n) { o.id = n + 1; bounds(o); });
    sc.planes.forEach(function (p, n) { p.id = 1000 + n; });
    var casters = sc.objs.filter(function (o) { return !o.noShadow; });
    sc.objs.forEach(function (o) { o.cand = casters.filter(function (c) { return c !== o && canShadow(c, o, L); }); });
    sc.planes.forEach(function (p) { if (p.lmSpec) buildLightmap(sc, p); });
    return sc;
  }
  var LS = 1, LA = 1;
  function sampleLM(p, x, y, z) {                             // bilineární čtení světelné mapy plochy (stín, zakrytí)
    var lm = p.lm, u = p.ax === 0 ? z : x, v = p.ax === 1 ? z : y, nu = lm.nu, nv = lm.nv, d = lm.data;
    var fu = (u - lm.u0) / lm.res - 0.5, fv = (v - lm.v0) / lm.res - 0.5, iu = Math.floor(fu), iv = Math.floor(fv), tu = fu - iu, tv = fv - iv;
    var i0 = iu < 0 ? 0 : (iu > nu - 1 ? nu - 1 : iu), i1 = iu + 1 < 0 ? 0 : (iu + 1 > nu - 1 ? nu - 1 : iu + 1);
    var j0 = iv < 0 ? 0 : (iv > nv - 1 ? nv - 1 : iv), j1 = iv + 1 < 0 ? 0 : (iv + 1 > nv - 1 ? nv - 1 : iv + 1);
    var a = (j0 * nu + i0) * 2, b = (j0 * nu + i1) * 2, c = (j1 * nu + i0) * 2, e = (j1 * nu + i1) * 2;
    LS = (d[a] * (1 - tu) + d[b] * tu) * (1 - tv) + (d[c] * (1 - tu) + d[e] * tu) * tv;
    LA = (d[a + 1] * (1 - tu) + d[b + 1] * tu) * (1 - tv) + (d[c + 1] * (1 - tu) + d[e + 1] * tu) * tv;
  }

  // ---------------------------------------------------------------- vykreslení
  function trace(sc, camX, list, sx, sy, hs) {                // jeden paprsek: vrací id zasaženého tělesa (0 = pozadí), barva (lineární RGB) je v C
    var dx = (sx - 400) / F, dy = (sy - 300) / F, i, o, t, best = 1e30, bo = null, bp = 0;
    for (i = 0; i < list.length; i++) { o = list[i]; t = isect(o, camX, 0, 0, dx, dy, 1); if (t > 0 && t < best) { best = t; bo = o; bp = PART; } }
    var ps = sc.planes;
    for (i = 0; i < ps.length; i++) { o = ps[i]; t = isectPln(o, camX, 0, 0, dx, dy, 1); if (t > 0 && t < best) { best = t; bo = o; bp = 0; } }
    if (!bo) { sc.bg(dx, dy, C, sc); return 0; }
    var px = camX + best * dx, py = best * dy, pz = best;
    normalAt(bo, bp, px, py, pz);
    var nx = NX, ny = NY, nz = NZ, m = bo.m, dd = Math.sqrt(1 + dx * dx + dy * dy);
    if (bo.k === K_FRU) { if (bp === 1 && bo.mc) m = bo.mc; else if (bp === 2 && bo.mb) m = bo.mb; }
    var ndv = Math.abs(nx * dx + ny * dy + nz) / dd, fp = best / F / (ndv < 0.06 ? 0.06 : ndv);
    EMV = m.em;
    if (m.tex) m.tex(m, px, py, pz, nx, ny, nz, fp); else { C[0] = m.col[0]; C[1] = m.col[1]; C[2] = m.col[2]; }
    var ar = C[0], ag = C[1], ab = C[2], L = sc.toL, nl = nx * L[0] + ny * L[1] + nz * L[2], sh = 1, ao = 1;
    if (bo.lm) { sampleLM(bo, px, py, pz); sh = LS; ao = LA; }
    else {
      ao = aoPlanes(sc, px, py, pz, null);
      if (nl > 0) {                                           // dva paprsky ke slunci (různé body kotouče) = měkčí a méně zrnitý stín
        var jd = sc.jit[hs & 15], je = sc.jit[(hs >>> 4) & 15], cd = bo.cand || [];
        sh = (blocked(sc, px + nx * 0.6, py + ny * 0.6, pz + nz * 0.6, jd[0], jd[1], jd[2], cd) ? 0 : 0.5) + (blocked(sc, px + nx * 0.6, py + ny * 0.6, pz + nz * 0.6, je[0], je[1], je[2], cd) ? 0 : 0.5);
      }
    }
    var dif = nl > 0 ? nl * sh : 0, hemi = 0.5 - 0.5 * ny, k = sc.ambK * ao, sun = sc.sun;
    var cr = ar * (sun[0] * dif + (sc.gnd[0] + (sc.sky[0] - sc.gnd[0]) * hemi) * k);
    var cg = ag * (sun[1] * dif + (sc.gnd[1] + (sc.sky[1] - sc.gnd[1]) * hemi) * k);
    var cb = ab * (sun[2] * dif + (sc.gnd[2] + (sc.sky[2] - sc.gnd[2]) * hemi) * k);
    if (m.ks > 0 && dif > 0) {                                 // lesk (Blinn-Phong)
      var vx = -dx / dd, vy = -dy / dd, vz = -1 / dd, hx = L[0] + vx, hy = L[1] + vy, hz = L[2] + vz, hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
      var ndh = (nx * hx + ny * hy + nz * hz) / hl;
      if (ndh > 0) { var sp = m.ks * Math.pow(ndh, m.sh) * sh; cr += sun[0] * sp; cg += sun[1] * sp; cb += sun[2] * sp; }
    }
    if (EMV > 0) { cr += ar * EMV; cg += ag * EMV; cb += ab * EMV; }
    if (sc.fog > 0) { var f = 1 - Math.exp(-best * dd / sc.fog), fc = sc.fogCol; cr = mix(cr, fc[0], f); cg = mix(cg, fc[1], f); cb = mix(cb, fc[2], f); }
    C[0] = cr; C[1] = cg; C[2] = cb;
    return bo.id;
  }
  function buildTiles(sc, camX) {                             // seznamy těles pro dlaždice 16x16 px podle průmětu obalové koule
    var nx = Math.ceil(W / TILE), ny = Math.ceil(H / TILE), lists = new Array(nx * ny), i, k, margin = 14;
    for (i = 0; i < nx * ny; i++) lists[i] = [];
    for (k = 0; k < sc.objs.length; k++) {
      var o = sc.objs[k], X = o.bx - camX, Y = o.by, Z = o.bz, R = o.br, rx = Math.sqrt(X * X + Z * Z), ry = Math.sqrt(Y * Y + Z * Z), x0, x1, y0, y1;
      var all = Z - R < 20 || rx <= R * 1.001 || ry <= R * 1.001;
      if (!all) {
        var ph = Math.atan2(X, Z), dph = Math.asin(R / rx), th = Math.atan2(Y, Z), dth = Math.asin(R / ry);
        if (ph + dph >= 1.5 || ph - dph <= -1.5 || th + dth >= 1.5 || th - dth <= -1.5) all = true;
        else { x0 = 400 + F * Math.tan(ph - dph); x1 = 400 + F * Math.tan(ph + dph); y0 = 300 + F * Math.tan(th - dth); y1 = 300 + F * Math.tan(th + dth); }
      }
      if (all) { x0 = -1e9; x1 = 1e9; y0 = -1e9; y1 = 1e9; }
      if (x1 + margin < 0 || x0 - margin > W || y1 + margin < 0 || y0 - margin > H) continue;
      var tx0 = clamp(Math.floor((x0 - margin) / TILE), 0, nx - 1), tx1 = clamp(Math.floor((x1 + margin) / TILE), 0, nx - 1);
      var ty0 = clamp(Math.floor((y0 - margin) / TILE), 0, ny - 1), ty1 = clamp(Math.floor((y1 + margin) / TILE), 0, ny - 1);
      for (var ty = ty0; ty <= ty1; ty++) for (var tx = tx0; tx <= tx1; tx++) lists[ty * nx + tx].push(o);
    }
    return { nx: nx, lists: lists };
  }
  var TONE = null;
  function toneLut() {
    if (TONE) return TONE;
    TONE = new Uint8Array(4098);
    for (var i = 0; i < 4098; i++) TONE[i] = Math.round(255 * Math.pow(1 - Math.exp(-1.35 * i / 512), 1 / 2.2));
    return TONE;
  }
  var SENS = {                                                // vlastnosti čtyř senzorů (liší se jako opravdové levné moduly)
    gain: [1.0, 0.92, 1.07, 0.97], off: [0, 7, -6, 3], tint: [[1, 1, 1], [1.02, 1, 0.95], [0.96, 1, 1.05], [1, 1.03, 1]],
    vig: [1.0, 0.85, 1.15, 1.0], cx: [0, 6, -5, 3], cy: [0, -4, 3, 2]
  };
  function softBlur(buf, k) {                                 // měkkost objektivu: smíchá snímek s vlastním rozostřením 3x3
    var tmp = new Float32Array(buf.length), x, y, c, i;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var xl = x > 0 ? x - 1 : 0, xr = x < W - 1 ? x + 1 : W - 1;
      for (c = 0; c < 3; c++) tmp[(y * W + x) * 3 + c] = 0.25 * buf[(y * W + xl) * 3 + c] + 0.5 * buf[(y * W + x) * 3 + c] + 0.25 * buf[(y * W + xr) * 3 + c];
    }
    for (y = 0; y < H; y++) {
      var yu = y > 0 ? y - 1 : 0, yd = y < H - 1 ? y + 1 : H - 1;
      for (x = 0; x < W; x++) for (c = 0; c < 3; c++) {
        i = (y * W + x) * 3 + c;
        buf[i] = buf[i] * (1 - k) + k * (0.25 * tmp[(yu * W + x) * 3 + c] + 0.5 * tmp[i] + 0.25 * tmp[(yd * W + x) * 3 + c]);
      }
    }
  }
  function toImage(sc, buf, cam, opts) {                      // lineární float -> 8bit RGBA (tónová křivka, gama; u senzoru vinětace, odchylky čoček, šum)
    var out = new Uint8ClampedArray(W * H * 4), T = toneLut(), sensor = !!opts.sensor, expo = sc.expo * 512, x, y, c, i, o;
    var rs = (((opts.seed | 0) * 7919 + cam * 104729 + 1) >>> 0) || 1;
    var vs = SENS.vig[cam], cx = 400 + SENS.cx[cam], cy = 300 + SENS.cy[cam], R2 = 1130 * 1130, gain = SENS.gain[cam], off = SENS.off[cam], tint = SENS.tint[cam];
    if (sensor) softBlur(buf, 0.45);
    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) {
        i = (y * W + x) * 3; o = (y * W + x) * 4;
        var vg = 1;
        if (sensor) { var r2 = ((x - cx) * (x - cx) + (y - cy) * (y - cy)) * vs / R2; vg = 1 / ((1 + r2) * (1 + r2)); }
        for (c = 0; c < 3; c++) {
          var q = (buf[i + c] * vg * expo) | 0, v = T[q < 0 ? 0 : (q > 4097 ? 4097 : q)];
          if (sensor) {
            rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5;
            var a = (rs >>> 0) / 4294967296; rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5;
            var b = (rs >>> 0) / 4294967296, nz = (a + b - 1) * 2.45, d = 1 - v / 255;
            v = v * tint[c] * gain + off + nz * (1.5 + 2.8 * d * d);
          }
          out[o + c] = v;
        }
        out[o + 3] = 255;
      }
    }
    return out;
  }
  function hsh(x, y, c) { var h = (Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(c + 1, 1274126177)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; }
  function renderCam(sc, cam, opts) {
    opts = opts || {};
    var camX = CAM_X[cam], T = buildTiles(sc, camX), buf = new Float32Array(W * H * 3), ids = new Int32Array(W * H);
    var rig = opts.rig || null, rcs = 1, rsn = 0, rdy = 0, x, y, i, sx, sy, qx, qy, id;
    if (rig) { rcs = Math.cos(-rig.roll) / rig.scale; rsn = Math.sin(-rig.roll) / rig.scale; rdy = rig.dy; }
    for (y = 0; y < H; y++) {
      var rowT = (y >> 4) * T.nx;
      for (x = 0; x < W; x++) {
        sx = x + 0.5; sy = y + 0.5;
        if (rig) { qx = sx - 400; qy = sy - 300 - rdy; sx = 400 + rcs * qx - rsn * qy; sy = 300 + rsn * qx + rcs * qy; }
        i = y * W + x;
        id = trace(sc, camX, T.lists[rowT + (x >> 4)], sx, sy, hsh(x, y, cam * 5));
        ids[i] = id; buf[i * 3] = C[0]; buf[i * 3 + 1] = C[1]; buf[i * 3 + 2] = C[2];
      }
    }
    if (opts.aa !== false) {                                  // hrany (soused s jiným tělesem) se dopočítají 4 podvzorky
      var OFF = [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]], s;
      for (y = 0; y < H; y++) {
        for (x = 0; x < W; x++) {
          i = y * W + x; id = ids[i];
          if ((x > 0 && ids[i - 1] !== id) || (x < W - 1 && ids[i + 1] !== id) || (y > 0 && ids[i - W] !== id) || (y < H - 1 && ids[i + W] !== id)) {
            var r = buf[i * 3], g = buf[i * 3 + 1], b = buf[i * 3 + 2], list = T.lists[(y >> 4) * T.nx + (x >> 4)];
            for (s = 0; s < 4; s++) {
              sx = x + 0.5 + OFF[s][0]; sy = y + 0.5 + OFF[s][1];
              if (rig) { qx = sx - 400; qy = sy - 300 - rdy; var tx = 400 + rcs * qx - rsn * qy; sy = 300 + rsn * qx + rcs * qy; sx = tx; }
              trace(sc, camX, list, sx, sy, hsh(x, y, cam * 5 + s + 1));
              r += C[0]; g += C[1]; b += C[2];
            }
            buf[i * 3] = r / 5; buf[i * 3 + 1] = g / 5; buf[i * 3 + 2] = b / 5;
          }
        }
      }
    }
    return { w: W, h: H, data: toImage(sc, buf, cam, opts) };
  }

  // ---------------------------------------------------------------- další textury
  function texFabric(m, x, y, z, nx, ny, nz, fp) {            // tkanina: jemné předení + zrno; tp.s = rozteč vláken
    var tp = m.tp, u = (x + z * 0.6) / tp.s, v = y / tp.s, amp = tp.a * (1 - sst(0.25 * tp.s, 0.7 * tp.s, fp));
    var w = Math.sin(u * 6.283) * Math.sin(v * 6.283), k = 1 + amp * w * 0.5 + 0.14 * (fbm(u * 0.4, v * 0.4, 21, 3, fp / tp.s * 0.4) - 0.5);
    C[0] = m.col[0] * k; C[1] = m.col[1] * k; C[2] = m.col[2] * k;
  }
  function texBall(m, x, y, z, nx, ny, nz, fp) {              // plážový míč: 6 dílů, bílé čepičky, tmavé švy
    var tp = m.tp, a = Math.atan2(x - tp.c[0], z - tp.c[2]), q = (a / Math.PI + 1) * 3, panel = Math.floor(q) % 6, f = q - Math.floor(q);
    var col = [PC.red, PC.white, PC.blue, PC.white, PC.yel, PC.white][panel], dy = Math.abs((y - tp.c[1]) / tp.r), cap = sst(0.84, 0.88, dy);
    var seam = 1 - 0.55 * (1 - sst(0.0, 0.03 + fp / 40, Math.min(f, 1 - f)));
    C[0] = mix(col[0], PC.white[0], cap) * seam; C[1] = mix(col[1], PC.white[1], cap) * seam; C[2] = mix(col[2], PC.white[2], cap) * seam;
    if (dy > 0.985) { C[0] = 0.3; C[1] = 0.3; C[2] = 0.32; }
  }
  function texBand(m, x, y, z, nx, ny, nz, fp) {              // hrnek / válec s vodorovným pruhem tp.y0..tp.y1
    var tp = m.tp, c = cov(Math.abs(y - (tp.y0 + tp.y1) / 2) - (tp.y1 - tp.y0) / 2, fp + 0.4);
    C[0] = mix(m.col[0], m.alt[0], c); C[1] = mix(m.col[1], m.alt[1], c); C[2] = mix(m.col[2], m.alt[2], c);
  }
  function texBook(m, x, y, z, nx, ny, nz, fp) {              // kniha: desky nahoře, dole a na hřbetu, na ostatních stranách listy; tp = {ca, sa, cx, cz, hx, hz, alt}
    var tp = m.tp, lnx = nx * tp.ca - nz * tp.sa;
    if (Math.abs(ny) > 0.5) {
      var lx = (x - tp.cx) * tp.ca - (z - tp.cz) * tp.sa, lz = (x - tp.cx) * tp.sa + (z - tp.cz) * tp.ca;
      var plate = cov(Math.max(Math.abs(lx) - 0.6 * tp.hx, Math.abs(lz) - 0.32 * tp.hz), fp + 0.3);
      C[0] = mix(m.col[0], m.alt[0], plate); C[1] = mix(m.col[1], m.alt[1], plate); C[2] = mix(m.col[2], m.alt[2], plate);
    } else if (lnx < -0.5) { setC(m.col); }
    else { var st = 0.86 + 0.14 * Math.sin(y * 3.4) * (1 - sst(0.4, 1.2, fp)); C[0] = PC.cream[0] * st; C[1] = PC.cream[1] * st; C[2] = PC.cream[2] * st; }
  }
  function texFacade(m, x, y, z, nx, ny, nz, fp) {            // fasáda: patra s okny, pruhy mezi patry, volitelně cihly; tp: {pitch, floorH, shop, brick, glass}
    var tp = m.tp, u = Math.abs(nx) > 0.5 ? z : x, h = 1600 - y;
    var r0 = m.col[0], g0 = m.col[1], b0 = m.col[2];
    if (tp.brick) {
      var row = Math.floor(h / 65), bx = (u + (row & 1) * 125) / 250, fx = bx - Math.floor(bx), fy = h / 65 - row;
      var mort = (1 - sst(0.0, 0.05 + fp / 250, Math.min(fx, 1 - fx))) + (1 - sst(0.0, 0.1 + fp / 65, Math.min(fy, 1 - fy)));
      var bk = 0.8 + 0.4 * hash2(Math.floor(bx), row, 3); mort = Math.min(1, mort) * (1 - sst(40, 120, fp));
      r0 *= bk * (1 - 0.55 * mort) + 0.7 * mort * 0.3; g0 *= bk * (1 - 0.55 * mort) + 0.7 * mort * 0.3; b0 *= bk * (1 - 0.55 * mort) + 0.7 * mort * 0.3;
    } else { var n = 1 + 0.1 * (fbm(u / 60, h / 60, 5, 3, fp / 60) - 0.5); r0 *= n; g0 *= n; b0 *= n; }
    var iu = Math.floor(u / tp.pitch), iv = Math.floor(h / tp.floorH), fu = u / tp.pitch - iu, fv = h / tp.floorH - iv;
    var shop = iv === 0 && tp.shop, a0 = shop ? 0.08 : 0.2, a1 = shop ? 0.92 : 0.8, b0w = shop ? 0.1 : 0.3, b1w = shop ? 0.82 : 0.8;
    var dx = Math.min(fu - a0, a1 - fu) * tp.pitch, dy = Math.min(fv - b0w, b1w - fv) * tp.floorH;
    var win = cov(-Math.min(dx, dy), fp + 1) * (h > 0 ? 1 : 0);
    if (win > 0) {
      var lit = hash2(iu, iv, 17) < 0.18, gv = clamp((fv - b0w) / (b1w - b0w), 0, 1), fr = Math.min(dx, dy) < 90 ? 0.55 : 1;
      var gr = lit ? 0.55 : 0.06 + 0.3 * (1 - gv) * (1 - gv), gg = lit ? 0.42 : 0.09 + 0.34 * (1 - gv) * (1 - gv), gb = lit ? 0.2 : 0.15 + 0.4 * (1 - gv) * (1 - gv);
      var av = sst(0.1 * tp.pitch, 0.5 * tp.pitch, fp);        // zdálky splyne
      gr = mix(gr, 0.2, av * 0.6); gg = mix(gg, 0.24, av * 0.6); gb = mix(gb, 0.3, av * 0.6);
      r0 = mix(r0, gr * fr + (fr < 1 ? 0.5 * r0 : 0), win); g0 = mix(g0, gg * fr + (fr < 1 ? 0.5 * g0 : 0), win); b0 = mix(b0, gb * fr + (fr < 1 ? 0.5 * b0 : 0), win);
    }
    var band = cov(Math.abs(fv - 0.97) * tp.floorH - 90, fp + 1) * 0.35; r0 *= 1 - band; g0 *= 1 - band; b0 *= 1 - band;
    C[0] = r0; C[1] = g0; C[2] = b0;
  }
  function texAsphalt(m, x, y, z, nx, ny, nz, fp) {           // asfalt s čarami a přechodem pro chodce
    var g = fbm(x / 35, z / 35, 12, 4, fp / 35), k = 0.65 + 0.7 * g, ax = Math.abs(x), r = m.col[0] * k, gg = m.col[1] * k, b = m.col[2] * k;
    var dz = ((z % 9000) + 9000) % 9000, line = cov(ax - 60, fp + 1) * cov(Math.abs(dz - 2250) - 2250, fp + 1);
    line = Math.max(line, cov(Math.abs(ax - 2850) - 55, fp + 1));
    if (z > 6200 && z < 7700 && ax < 3000) line = Math.max(line, cov(Math.abs(((x + 3000) % 1000 + 1000) % 1000 - 500) - 270, fp + 1) * cov(Math.abs(z - 6950) - 750, fp + 1));
    var l = line * 0.85; C[0] = mix(r, 0.75, l); C[1] = mix(gg, 0.75, l); C[2] = mix(b, 0.72, l);
  }
  function texCar(m, x, y, z, nx, ny, nz, fp) {               // karoserie s tmavými okny (kabina); tp = {cx, cz, hx, hz, y0, y1}
    var tp = m.tp;
    if (Math.abs(ny) < 0.5 && y > tp.y0 && y < tp.y1) {
      var inside = Math.abs(nx) > 0.5 ? Math.abs(z - tp.cz) < tp.hz - 90 : Math.abs(x - tp.cx) < tp.hx - 90;
      if (inside) { var gv = (y - tp.y0) / (tp.y1 - tp.y0); C[0] = 0.015 + 0.06 * (1 - gv); C[1] = 0.02 + 0.08 * (1 - gv); C[2] = 0.03 + 0.12 * (1 - gv); return; }
    }
    C[0] = m.col[0]; C[1] = m.col[1]; C[2] = m.col[2];
  }

  function texFoliage(m, x, y, z, nx, ny, nz, fp) {           // koruna / keř: shluky listů a tmavé mezery; tp.s = velikost shluků (mm)
    var tp = m.tp, s = tp.s, u = (x + z * 0.37) / s, v = y / s;
    var a = fbm(u, v, 61, 4, fp / s), b = fbm(u * 5.1, v * 5.1, 62, 3, fp / s * 5.1);
    var k = 0.42 + 1.05 * a * (0.62 + 0.76 * b), t = sst(0.3, 0.72, b * 0.7 + a * 0.5);
    C[0] = mix(m.col[0], m.alt[0], t) * k; C[1] = mix(m.col[1], m.alt[1], t) * k; C[2] = mix(m.col[2], m.alt[2], t) * k;
  }

  // ---------------------------------------------------------------- scény
  var BUILD = {};
  function pick(R, list) { return list[Math.floor(R() * list.length) % list.length]; }
  function jit(R, a) { return (R() - 0.5) * 2 * a; }
  function person(sc, x, z, fy, cols) {                       // postava ~1,75 m; fy = y podlahy; vrací [x, y, z] čela
    var o = sc.objs;
    var skin = mat(cols.skin, { tex: texGrain, tp: { s: 5, a: 0.08 }, ks: 0.1, sh: 22 }), shirt = mat(cols.shirt, { tex: texFabric, tp: { s: 3.2, a: 0.5 } });
    var trou = mat(cols.trousers, { tex: texFabric, tp: { s: 2.6, a: 0.4 } }), hat = mat(cols.hat, { tex: texFabric, tp: { s: 3.8, a: 0.6 } }), scarf = mat(cols.scarf, { tex: texFabric, tp: { s: 4.5, a: 0.6 } });
    var dark = mat([20, 20, 24], { ks: 0.6, sh: 80 }), shoe = mat([34, 28, 26], { ks: 0.3, sh: 40 }), mouth = mat([120, 40, 48]);
    function Y(h) { return fy - h; }
    o.push(fru(x - 82, z, Y(900), Y(70), 78, 50, trou), fru(x + 82, z, Y(900), Y(70), 78, 50, trou));
    o.push(ell(x - 82, Y(35), z - 45, 48, 35, 110, shoe), ell(x + 82, Y(35), z - 45, 48, 35, 110, shoe));
    o.push(ell(x, Y(930), z, 178, 110, 100, trou), ell(x, Y(1210), z, 176, 290, 100, shirt), ell(x, Y(1440), z, 212, 78, 92, shirt));
    o.push(ell(x - 236, Y(1130), z, 48, 300, 56, shirt), ell(x + 236, Y(1130), z, 48, 300, 56, shirt));
    o.push(ell(x - 238, Y(790), z, 42, 66, 40, skin), ell(x + 238, Y(790), z, 42, 66, 40, skin));
    o.push(fru(x, z, Y(1570), Y(1460), 48, 58, skin), fru(x, z, Y(1552), Y(1478), 72, 88, scarf));
    o.push(ell(x, Y(1650), z, 90, 118, 98, skin), ell(x, Y(1715), z + 6, 98, 78, 106, hat));
    o.push(sph(x - 36, Y(1668), z - 92, 10, dark), sph(x + 36, Y(1668), z - 92, 10, dark));
    o.push(ell(x, Y(1622), z - 95, 12, 20, 14, skin), ell(x, Y(1576), z - 88, 27, 6, 8, mouth));
    return [x, Y(1646), z - 97];
  }
  function leafMat(c, c2) { return mat(c, { alt: c2, tex: texGrain, tp: { s: 9, a: 0.5 }, ks: 0.12, sh: 30 }); }

  // ---------- STUDIO: stůl s hračkami, zeď s plakáty
  BUILD.studio = function (R) {
    var sc = newScene(), o = sc.objs, TY = 90, ox = jit(R, 10), oz = jit(R, 10);
    sc.toL = [-0.46, -0.80, -0.40]; sc.sun = [2.3, 2.1, 1.85]; sc.sky = [0.55, 0.62, 0.78]; sc.gnd = [0.40, 0.33, 0.26]; sc.ambK = 0.6; sc.soft = 0.055;
    var wood = mat([204, 150, 96], { alt: [170, 114, 66], tex: texWood, tp: { z: 0, w: 70, len: 520 }, ks: 0.12, sh: 26 });
    var frames = [{ x0: -330, x1: -140, y0: -345, y1: -135, k: 0 }, { x0: 105, x1: 215, y0: -330, y1: -225, k: 1 }, { x0: 240, x1: 315, y0: -300, y1: -225, k: 2 }];
    var wall = mat([96, 138, 146], {
      tex: function (m, x, y, z, nx, ny, nz, fp) {
        if (wallFrames(frames, x, y, fp)) return;
        var k = 1 + 0.08 * (fbm(x / 20, y / 20, 41, 3, fp / 20) - 0.5), sk = 1 - 0.5 * cov(Math.abs(y - 88) - 14, fp + 1);   // lišta u stolu
        C[0] = m.col[0] * k * sk; C[1] = m.col[1] * k * sk; C[2] = m.col[2] * k * sk;
      }
    });
    sc.planes.push(pln(1, TY, -1, wood, { u0: -800, u1: 800, v0: 100, v1: 880, res: 7, k: 14 }, 40, 0.55));
    sc.planes.push(pln(2, 860, -1, wall, { u0: -800, u1: 800, v0: -480, v1: 100, res: 9, k: 12 }, 70, 0.4));
    // plážový míč (vpravo vpředu)
    var bx = 85 + ox, bz = 255 + oz, ball = mat([240, 240, 240], { tex: texBall, tp: { c: [bx, TY - 40, bz], r: 40 }, ks: 0.4, sh: 70 });
    o.push(sph(bx, TY - 40, bz, 40, ball));
    // hrnek s kávou, ucho z kuliček
    var mx = 35 + jit(R, 8), mz = 335, mugC = pick(R, [[232, 230, 218], [220, 236, 232], [238, 218, 210]]);
    var mug = mat(mugC, { alt: pick(R, [[210, 60, 50], [40, 130, 150], [230, 160, 40]]), tex: texBand, tp: { y0: 52, y1: 64 }, ks: 0.55, sh: 90 }), coffee = mat([62, 36, 22], { ks: 0.7, sh: 120 });
    o.push(fru(mx, mz, 28, TY, 36, 31, mug, coffee));
    for (var a = -70; a <= 70; a += 14) o.push(sph(mx + 27 + 20 * Math.cos(a * Math.PI / 180), 58 + 20 * Math.sin(a * Math.PI / 180), mz, 5.4, mug));
    // knihy
    var kx = -40 + jit(R, 12), kz = 520;
    [[-5, 54, 38, 0.18, [34, 52, 110], [230, 200, 120], 8], [-2, 48, 34, -0.12, [222, 120, 44], [250, 240, 220], 7], [-7, 42, 30, 0.32, [236, 226, 200], [170, 50, 46], 6]].forEach(function (b, i) {
      var cy = TY - [8, 23, 36][i], bm = mat(b[4], { alt: b[5], tex: texBook, tp: { ca: Math.cos(b[3]), sa: Math.sin(b[3]), cx: kx + b[0], cz: kz, hx: b[1], hz: b[2] }, ks: 0.15, sh: 30 });
      o.push(box(kx + b[0], cy, kz, b[1], b[6], b[2], bm, b[3]));
    });
    // medvídek
    var tx = -150 + jit(R, 10), tz = 450, fur = mat(pick(R, [[196, 122, 62], [170, 120, 80], [208, 150, 84]]), { tex: texGrain, tp: { s: 2.4, a: 0.45 }, ks: 0.06, sh: 14 });
    var belly = mat([236, 206, 160], { tex: texGrain, tp: { s: 2.4, a: 0.4 } }), inner = mat([150, 80, 60], { tex: texGrain, tp: { s: 2.4, a: 0.4 } }), noseM = mat([26, 20, 18], { ks: 0.7, sh: 90 });
    var eye = mat([14, 12, 12], { ks: 0.9, sh: 140 }), scarf = mat(pick(R, [[190, 30, 48], [40, 110, 170], [60, 150, 80]]), { tex: texFabric, tp: { s: 3.2, a: 0.6 } });
    o.push(ell(tx, 40, tz, 38, 46, 34, fur), sph(tx, -22, tz - 6, 30, fur), sph(tx - 22, -46, tz - 4, 10, fur), sph(tx + 22, -46, tz - 4, 10, fur));
    o.push(sph(tx - 22, -45, tz - 11, 6, inner), sph(tx + 22, -45, tz - 11, 6, inner), ell(tx, -14, tz - 29, 13, 10, 9, belly), sph(tx, -19.5, tz - 38, 4.2, noseM));
    o.push(sph(tx - 11, -30, tz - 33.5, 3.4, eye), sph(tx + 11, -30, tz - 33.5, 3.4, eye), fru(tx, tz - 4, -2, 14, 26, 33, scarf));
    o.push(ell(tx - 45, 30, tz - 8, 11, 24, 13, fur), ell(tx + 45, 30, tz - 8, 11, 24, 13, fur), ell(tx - 21, 80, tz - 22, 15, 10, 19, fur), ell(tx + 21, 80, tz - 22, 15, 10, 19, fur), ell(tx, 44, tz - 28, 24, 28, 8, belly));
    // rostlina v květináči (keř na kmínku)
    var px = 250 + jit(R, 8), pz = 560, pot = mat([186, 98, 64], { tex: texGrain, tp: { s: 6, a: 0.3 }, ks: 0.1, sh: 20 }), soil = mat([48, 34, 26], { tex: texGrain, tp: { s: 4, a: 0.5 } });
    var bark = mat([92, 66, 46], { tex: texGrain, tp: { s: 6, a: 0.5 } }), leaf = mat([52, 124, 56], { alt: [120, 176, 74], tex: texFoliage, tp: { s: 40 }, ks: 0.1, sh: 22 });
    o.push(fru(px, pz, 45, TY, 32, 24, pot, soil), fru(px, pz, -85, 45, 3.5, 5, bark));
    [[0, -112, 0, 40], [-30, -84, 10, 30], [28, -86, -8, 31], [5, -150, 4, 28], [-14, -116, -30, 25], [14, -116, 30, 26]].forEach(function (c) { o.push(sph(px + c[0], c[1], pz + c[2], c[3], leaf)); });
    // lampa
    var lx = -385, lampM = mat([40, 100, 80], { ks: 0.5, sh: 60 }), metal = mat([180, 175, 168], { ks: 0.6, sh: 70 }), bulb = mat([255, 232, 180], { em: 3.5 });
    o.push(fru(lx, 700, 80, TY, 40, 42, metal), fru(lx, 700, -140, 80, 3.5, 3.5, metal), fru(lx, 700, -200, -140, 14, 58, lampM), sph(lx, -136, 700, 20, bulb));
    // kostky a pomeranč
    var rc = mat([214, 56, 48], { ks: 0.25, sh: 40 }), bc = mat([44, 90, 190], { ks: 0.25, sh: 40 }), yc = mat([240, 196, 50], { ks: 0.25, sh: 40 }), orange = mat([240, 140, 30], { tex: texGrain, tp: { s: 2.2, a: 0.5 }, ks: 0.3, sh: 50 });
    o.push(box(-128 + ox, TY - 14, 290, 14, 14, 14, rc, 0.55), box(-102 + ox, TY - 14, 318, 14, 14, 14, bc, -0.3), box(-127 + ox, TY - 42, 291, 14, 14, 14, yc, 0.2), sph(55, TY - 22, 300, 22, orange));
    sc.pivots = [{ id: 'pvMug', p: [mx, 58, mz - 35] }, { id: 'pvBear', p: [tx, -30, tz - 36] }, { id: 'pvPoster', p: [-235, -240, 860] }];
    return sc;
  };

  // ---------- ROOM: pokoj se sluncem z okna, postavou, pohovkou, rostlinou
  BUILD.room = function (R) {
    var sc = newScene(), o = sc.objs, FY = 1150, CY = -1500, XL = -2300, XR = 2300, ZB = 6500;
    sc.toL = [0.78, -0.52, 0.14]; sc.sun = [3.4, 3.0, 2.5]; sc.sky = [0.58, 0.66, 0.82]; sc.gnd = [0.50, 0.41, 0.32]; sc.ambK = 0.66; sc.soft = 0.035;
    var rugs = [[150, 52, 48], [30, 40, 80], [225, 205, 170], [200, 160, 70]].map(lin), rcx = -100, rcz = 3600, rhx = 1250, rhz = 1350;
    var floor = mat([196, 150, 100], {
      alt: [160, 112, 70], tp: { z: 1, w: 120, len: 1200 }, ks: 0.2, sh: 44,
      tex: function (m, x, y, z, nx, ny, nz, fp) {
        var d = Math.min(rhx - Math.abs(x - rcx), rhz - Math.abs(z - rcz));
        if (d < -2 - fp) { texWood(m, x, y, z, nx, ny, nz, fp); return; }
        var c = cov(-d, fp + 1.5), col;
        var u = (x - rcx) / 300, v = (z - rcz) / 300, dm = Math.abs(u - Math.floor(u + 0.5)) + Math.abs(v - Math.floor(v + 0.5));
        if (d < 40) col = rugs[2]; else if (d < 190) col = rugs[1]; else if (d < 230) col = rugs[2]; else col = dm < 0.34 ? rugs[3] : rugs[0];
        var n = 0.85 + 0.3 * fbm(x / 6, z / 6, 33, 3, fp / 6), sd = sst(0, fp + 3, Math.abs(d));
        texWood(m, x, y, z, nx, ny, nz, fp);
        C[0] = mix(C[0], col[0] * n, c); C[1] = mix(C[1], col[1] * n, c); C[2] = mix(C[2], col[2] * n, c);
        if (d > 0 && d < 20) { C[0] *= 0.85 + 0.15 * sd; C[1] *= 0.85 + 0.15 * sd; C[2] *= 0.85 + 0.15 * sd; }
      }
    });
    var plaster = mat([232, 224, 208], { tex: texGrain, tp: { s: 14, a: 0.1 } });
    var wallL = [{ x0: 2850, x1: 3550, y0: -760, y1: -300, k: 0 }, { x0: 3750, x1: 4150, y0: -700, y1: -400, k: 1 }, { x0: 4350, x1: 4800, y0: -760, y1: -300, k: 2 }];
    var leftWall = mat([226, 214, 196], {
      tex: function (m, x, y, z, nx, ny, nz, fp) {
        if (wallFrames(wallL, z, y, fp)) return;
        var k = 1 + 0.07 * (fbm(z / 22, y / 22, 8, 3, fp / 22) - 0.5), lo = y > 480 ? 0.78 : 1;
        C[0] = m.col[0] * k * lo; C[1] = m.col[1] * k * lo; C[2] = m.col[2] * k * lo;
      }
    });
    var winMat = mat([240, 246, 255], {
      em: 1.08, tex: function (m, x, y, z, nx, ny, nz, fp) {
        var wy0 = -760, wy1 = 260, wz0 = 3000, wz1 = 5200, ex = Math.min(z - wz0, wz1 - z), ey = Math.min(y - wy0, wy1 - y);
        if (ex < 0 || ey < 0) { EMV = 0; var k = 1 + 0.07 * (fbm(z / 22, y / 22, 9, 3, fp / 22) - 0.5), lo = y > 480 ? 0.78 : 1; C[0] = 0.74 * k * lo; C[1] = 0.68 * k * lo; C[2] = 0.58 * k * lo; return; }
        var frame = cov(-Math.min(ex, ey) + 55, fp + 1), bar = Math.max(cov(Math.abs(z - (wz0 + wz1) / 2) - 22, fp + 1), cov(Math.abs(y - (wy0 + wy1) / 2) - 22, fp + 1), cov(Math.abs(z - (wz0 + wz1) / 2 - 560) - 18, fp + 1) * 0, 0);
        var gv = (y - wy0) / (wy1 - wy0), n = fbm(z / 300, y / 220, 77, 4, fp / 300), cl = sst(0.45, 0.7, n);
        C[0] = mix(mix(0.42, 0.85, gv), 1, cl) * 1.0; C[1] = mix(mix(0.62, 0.9, gv), 1, cl); C[2] = mix(mix(0.9, 0.98, gv), 1, cl);
        var fw = Math.max(frame, bar) * 0.97; C[0] = mix(C[0], 0.8, fw); C[1] = mix(C[1], 0.78, fw); C[2] = mix(C[2], 0.74, fw);
      }
    });
    var backFrames = [{ x0: -1900, x1: -1700, y0: -760, y1: -520, k: 2 }];
    var backWall = mat([220, 228, 222], {
      tex: function (m, x, y, z, nx, ny, nz, fp) {
        if (wallFrames(backFrames, x, y, fp)) return;
        var dc = Math.hypot(x - 300, y + 520);                                    // hodiny
        var k = 1 + 0.07 * (fbm(x / 22, y / 22, 11, 3, fp / 22) - 0.5), lo = y > 480 ? 0.8 : 1;
        C[0] = m.col[0] * k * lo; C[1] = m.col[1] * k * lo; C[2] = m.col[2] * k * lo;
        if (x > 780 && x < 1480 && y > -1000 && y < 1150) { var dr = cov(-Math.min(x - 780, 1480 - x, y + 1000) + 30, fp + 1); C[0] = mix(C[0], 0.12, 1 - dr + 0.0); C[1] = mix(C[1], 0.07, 1 - dr); C[2] = mix(C[2], 0.045, 1 - dr); if (Math.abs(x - 1380) < 22 && Math.abs(y - 150) < 60) { C[0] = 0.8; C[1] = 0.7; C[2] = 0.35; } }
        if (dc < 160) { var c = cov(dc - 150, fp + 1), ring = cov(Math.abs(dc - 150) - 7, fp + 1), tick = 0, an = Math.atan2(x - 300, -(y + 520)) / 0.5236; if (dc > 128 && Math.abs(an - Math.round(an)) < 0.05 + fp * 0.01) tick = 1;
          var hand = Math.max(cov(Math.abs((x - 300) * 0.9 + (y + 520) * 0.43) - 4, fp + 1) * cov(Math.hypot(x - 300 + 40, y + 520 + 15) - 95, fp + 1) * 0 , 0);
          C[0] = mix(C[0], 0.9, c); C[1] = mix(C[1], 0.9, c); C[2] = mix(C[2], 0.88, c); C[0] = mix(C[0], 0.05, Math.max(ring, tick * c)); C[1] = mix(C[1], 0.05, Math.max(ring, tick * c)); C[2] = mix(C[2], 0.05, Math.max(ring, tick * c));
          var hm = Math.max(cov(Math.abs((x - 300) * 0.5 - (y + 520) * 0.866 * -1) - 4, fp + 1) * cov(-(x - 300) * 0.866 + (y + 520) * 0.5 * -1 - 0, 1) * 0, 0); }
      }
    });
    var ceil = mat([240, 238, 232]);
    sc.planes.push(pln(1, FY, -1, floor, { u0: XL, u1: XR, v0: 0, v1: ZB, res: 50, k: 12 }, 70, 0.5));
    sc.planes.push(pln(1, CY, 1, ceil, null, 150, 0.3));
    sc.planes.push(pln(0, XL, 1, leftWall, { u0: 0, u1: ZB, v0: CY, v1: FY, res: 70, k: 8 }, 140, 0.35));
    sc.planes.push(pln(0, XR, -1, winMat, null, 140, 0.35));
    sc.planes.push(pln(2, ZB, -1, backWall, { u0: XL, u1: XR, v0: CY, v1: FY, res: 70, k: 8 }, 140, 0.35));
    sc.holes = [{ ax: 0, v: XR, a0: -760, a1: 260, b0: 3000, b1: 5200 }, { ax: 2, v: ZB, full: true }, { ax: 1, v: CY, full: true }];
    // pohovka
    var sofa = mat([84, 108, 126], { tex: texFabric, tp: { s: 4, a: 0.7 } }), pil1 = mat([226, 170, 50], { tex: texFabric, tp: { s: 3.4, a: 0.6 } }), pil2 = mat([60, 150, 140], { tex: texFabric, tp: { s: 3.4, a: 0.6 } });
    o.push(box(-1520, FY - 190, 3700, 430, 190, 950, sofa), box(-1880, FY - 430, 3700, 90, 430, 950, sofa), box(-1520, FY - 380 - 120, 2800, 430, 120, 100, sofa), box(-1520, FY - 380 - 120, 4600, 430, 120, 100, sofa));
    o.push(ell(-1700, 560, 3250, 75, 175, 175, pil1), ell(-1700, 570, 4050, 75, 165, 165, pil2), ell(-1380, FY - 400 - 50, 3680, 360, 55, 400, sofa));
    // konferenční stolek s vázou, knihou a miskou
    var tw = mat([120, 78, 48], { tex: texGrain, tp: { s: 12, a: 0.3 }, ks: 0.3, sh: 40 }), vase = mat([40, 90, 170], { ks: 0.7, sh: 100 }), bowl = mat([236, 232, 220], { ks: 0.5, sh: 80 }), fruit = mat([210, 50, 40], { ks: 0.4, sh: 60 });
    o.push(box(-100, 700, 3350, 450, 22, 300, tw));
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) { o.push(box(-100 + s[0] * 410, 936, 3350 + s[1] * 260, 24, 214, 24, tw)); });
    o.push(fru(-230, 3300, 450, 678, 45, 70, vase));
    [[-60, -230, 20, [230, 90, 140]], [40, -300, -30, [240, 200, 60]], [10, -200, 40, [250, 250, 250]], [-30, -260, -50, [230, 90, 140]], [70, -240, 0, [240, 200, 60]]].forEach(function (f, i) {
      o.push(sph(-230 + f[0], 450 + f[1], 3300 + f[2], 30, mat(f[3], { tex: texGrain, tp: { s: 8, a: 0.4 } })));
      blade(o, -230, 455, 3300, -230 + f[0], 450 + f[1], 3300 + f[2], 4, 4, 8, leafMat([50, 130, 60], [80, 160, 70]));
    });
    var bkm = mat([200, 60, 50], { alt: [250, 240, 220], tex: texBook, tp: { ca: Math.cos(0.3), sa: Math.sin(0.3), cx: 40, cz: 3380, hx: 150, hz: 110 } });
    o.push(box(40, 678 - 9, 3380, 150, 9, 110, bkm, 0.3), fru(160, 3260, 633, 678, 95, 60, bowl), sph(145, 633, 3250, 28, fruit), sph(185, 625, 3290, 27, mat([240, 170, 40], { tex: texGrain, tp: { s: 5, a: 0.4 } })), sph(170, 615, 3235, 26, fruit));
    // stojací lampa, rostlina
    var pole = mat([60, 60, 66], { ks: 0.6, sh: 60 }), shade = mat([250, 230, 190], { em: 0.9, tex: texFabric, tp: { s: 4, a: 0.3 } });
    o.push(fru(1650, 2700, 1130, FY, 160, 160, pole), fru(1650, 2700, -330, 1130, 14, 14, pole), fru(1650, 2700, -640, -300, 130, 210, shade));
    var potM = mat([150, 90, 60], { tex: texGrain, tp: { s: 12, a: 0.3 }, ks: 0.12, sh: 20 });
    o.push(fru(1750, 5100, FY - 420, FY, 210, 150, potM, mat([48, 34, 26], { tex: texGrain, tp: { s: 8, a: 0.5 } })));
    var fol = mat([46, 118, 54], { alt: [118, 172, 76], tex: texFoliage, tp: { s: 150 }, ks: 0.1, sh: 22 }), trunk = mat([96, 70, 50], { tex: texGrain, tp: { s: 20, a: 0.5 } });
    o.push(fru(1750, 5100, FY - 1150, FY - 400, 30, 42, trunk));
    [[0, -1330, 0, 230], [-150, -1050, 60, 170], [150, -1080, -50, 175], [20, -1580, 20, 170], [-80, -1230, -150, 150], [90, -1220, 150, 150]].forEach(function (c) { o.push(sph(1750 + c[0], FY + c[1] - 100 + 100, 5100 + c[2], c[3], fol)); });
    // závěsná lampa
    o.push(fru(0, 3500, CY, -1290, 6, 6, pole), fru(0, 3500, -1290, -1030, 40, 190, mat([240, 120, 60], { ks: 0.4, sh: 50 })), sph(0, -1060, 3500, 95, mat([255, 240, 200], { em: 3.5 })));
    // police s knihami u zadní stěny
    var shelfM = mat([110, 76, 50], { tex: texGrain, tp: { s: 14, a: 0.3 }, ks: 0.15, sh: 30 }), sx0 = -1500, sx1 = -300;
    o.push(box(sx0, 600, 6350, 25, 560, 150, shelfM), box(sx1, 600, 6350, 25, 560, 150, shelfM));
    [0, 370, 740, 1110].forEach(function (h) { o.push(box((sx0 + sx1) / 2, FY - h - 12, 6350, (sx1 - sx0) / 2, 14, 150, shelfM)); });
    [0, 1, 2].forEach(function (row) {
      var x = sx0 + 40, base = FY - [0, 370, 740][row] - 26;
      while (x < sx1 - 60) {
        var w = 14 + 12 * R(), hgt = 170 + 150 * R(), bc = [[160, 50, 40], [40, 70, 130], [220, 170, 60], [60, 120, 80], [230, 226, 210], [120, 60, 120], [50, 50, 56]][Math.floor(R() * 7)];
        o.push(box(x + w, base - hgt / 2, 6350, w, hgt / 2, 105, mat(bc, { tex: texGrain, tp: { s: 4, a: 0.25 }, ks: 0.1, sh: 25 })));
        x += 2 * w + 3;
      }
    });
    // postava
    var skinC = pick(R, [[232, 188, 160], [200, 150, 120], [160, 110, 84]]), pxr = 230 + jit(R, 60), fc = person(sc, pxr, 2700, FY, { skin: skinC, shirt: pick(R, [[44, 70, 140], [180, 50, 60], [50, 130, 100]]), trousers: [48, 52, 64], hat: pick(R, [[230, 70, 40], [240, 190, 40], [60, 160, 160]]), scarf: pick(R, [[240, 240, 235], [200, 60, 120]]) });
    sc.pivots = [{ id: 'pvPerson', p: fc }, { id: 'pvPicture', p: [XL, -550, 3950] }, { id: 'pvShelf', p: [-1000, 590, 6245] }];   // bod musí mít kresbu, jinak ho hledání shody nechytí
    return sc;
  };

  // ---------- STREET: ulice s auty, stromem, chodcem a domy až do dálky; nebe v nekonečnu
  BUILD.street = function (R) {
    var sc = newScene(), o = sc.objs, GY = 1600, SY = 1450;
    sc.toL = [-0.50, -0.74, -0.44]; sc.sun = [2.6, 2.45, 2.2]; sc.sky = [0.55, 0.66, 0.88]; sc.gnd = [0.42, 0.40, 0.38]; sc.ambK = 0.62; sc.soft = 0.02; sc.fog = 90000; sc.fogCol = [0.62, 0.72, 0.86];
    sc.bg = function (dx, dy, out) { skyColor(dx, dy, out); };
    var asph = mat([64, 66, 70], { tex: texAsphalt, ks: 0.06, sh: 20 }), pave = mat([170, 166, 158], { alt: [150, 146, 140], tex: texTiles, tp: { s: 600, g: 10, gc: lin([70, 68, 64]), chk: 0 } });
    sc.planes.push(pln(1, GY, -1, asph, { u0: -9000, u1: 9000, v0: 0, v1: 16000, res: 90, k: 10 }, 120, 0.3));
    var bW = [[13000, 6000, 12500, [150, 70, 54], 1], [26000, 6500, 21000, [226, 214, 186], 0], [41000, 7500, 16000, [176, 176, 172], 0], [58000, 8000, 27000, [120, 140, 170], 0], [80000, 9000, 18000, [140, 84, 62], 1], [105000, 10000, 30000, [220, 212, 196], 0]];
    var bL = [[10000, 5000, 9000, [232, 200, 120], 0], [22000, 7000, 14500, [160, 80, 60], 1], [38000, 8000, 11000, [220, 214, 196], 0], [55000, 8500, 19000, [170, 172, 176], 0], [76000, 9500, 24000, [170, 200, 170], 0], [100000, 11000, 16000, [150, 90, 70], 1]];
    function bld(side, b, i) {
      var m = mat(b[3], { tex: texFacade, tp: { pitch: 3200, floorH: 3300, shop: i % 2 === 0, brick: b[4] === 1 } });
      o.push(box(side * (9000 + 6000), GY - b[2] / 2, b[0], 6000, b[2] / 2, b[1], m));
    }
    bW.forEach(function (b, i) { bld(1, b, i); }); bL.forEach(function (b, i) { bld(-1, b, i + 1); });
    o.push(box(0, GY - 20000, 140000, 22000, 20000, 6000, mat([200, 200, 196], { tex: texFacade, tp: { pitch: 3200, floorH: 3300, shop: false, brick: false } })));
    o.push(ell(0, GY, 400000, 330000, 40000, 30000, mat([110, 130, 150])));
    o.push(box(-6100, (SY + GY) / 2, 60000, 2900, (GY - SY) / 2, 60000, pave), box(6100, (SY + GY) / 2, 60000, 2900, (GY - SY) / 2, 60000, pave));
    // auto zaparkované vpravo, zády k nám
    var cc = pick(R, [[190, 40, 44], [40, 80, 150], [210, 210, 214], [30, 110, 80]]), cz = 9500, cx = 2150;
    var body = mat(cc, { ks: 0.6, sh: 80 }), cab = mat(cc, { tex: texCar, tp: { cx: cx, cz: cz + 100, hx: 800, hz: 1050, y0: 200, y1: 560 }, ks: 0.6, sh: 80 }), tire = mat([22, 22, 24], { ks: 0.1, sh: 10 }), rim = mat([190, 190, 196], { ks: 0.7, sh: 60 });
    o.push(box(cx, 1020, cz, 900, 330, 2150, body), box(cx, 430, cz + 100, 800, 260, 1050, cab));
    [[-1, -1], [-1, 1], [1, -1], [1, 1]].forEach(function (s) { o.push(ell(cx + s[0] * 890, GY - 330, cz + s[1] * 1350, 120, 330, 330, tire)); if (s[0] < 0) o.push(ell(cx - 1010, GY - 330, cz + s[1] * 1350, 25, 215, 215, rim)); });
    o.push(box(cx - 650, 920, cz - 2150, 160, 55, 14, mat([200, 20, 20], { em: 0.8 })), box(cx + 650, 920, cz - 2150, 160, 55, 14, mat([200, 20, 20], { em: 0.8 })), box(cx, 1100, cz - 2152, 260, 65, 10, mat([240, 240, 236])));
    // lampa, strom, kužely, chodec
    var pole = mat([70, 74, 80], { ks: 0.4, sh: 40 });
    o.push(fru(3600, 6000, -4900, SY, 45, 75, pole), box(2950, -4850, 6000, 650, 35, 35, pole));
    var bark = mat([86, 62, 44], { tex: texGrain, tp: { s: 40, a: 0.6 } }), crown = mat([52, 112, 52], { alt: [118, 168, 70], tex: texFoliage, tp: { s: 700 }, ks: 0.08, sh: 20 });
    o.push(fru(-4300, 7500, -1900, SY, 130, 170, bark));
    [[0, -2800, 0, 1400, 1100, 1400], [-1000, -2300, 400, 900, 750, 900], [1000, -2300, -400, 900, 750, 900], [-100, -3500, -300, 900, 700, 900], [700, -2000, 800, 800, 650, 800], [-700, -3200, -600, 800, 650, 800]].forEach(function (c) {
      o.push(ell(-4300 + c[0], c[1], 7500 + c[2], c[3], c[4], c[5], crown));
    });
    var cone = mat([240, 100, 30], { ks: 0.3, sh: 40 });
    [[-900, 3200], [-300, 4000], [400, 5000]].forEach(function (c) { o.push(fru(c[0], c[1], GY - 500, GY, 15, 120, cone), box(c[0], GY - 12, c[1], 150, 12, 150, cone)); });
    var fc = person(sc, -1400 + jit(R, 200), 4800, GY, { skin: pick(R, [[232, 188, 160], [190, 140, 110]]), shirt: pick(R, [[210, 60, 50], [60, 110, 170], [230, 190, 50]]), trousers: [44, 56, 90], hat: pick(R, [[40, 40, 44], [220, 220, 215]]), scarf: [60, 150, 90] });
    sc.pivots = [{ id: 'pvPerson', p: fc }, { id: 'pvCar', p: [cx - 650, 920, cz - 2164] }, { id: 'pvBuilding', p: [9000, -5000, 26000] }];
    return sc;
  };

  // ---------------------------------------------------------------- veřejné rozhraní
  function seedRng(seed) { return mulberry((((seed | 0) * 7919) + 13) | 0); }
  function prepare(id, seed) { if (!BUILD[id]) throw new Error('unknown scene ' + id); var sc = BUILD[id](seedRng(seed)); sc.id = id; return finalize(sc); }
  function pivots(id, seed) { return BUILD[id](seedRng(seed)).pivots; }
  function project(p, cam) { return [400 + F * (p[0] - CAM_X[cam]) / p[2], 300 + F * p[1] / p[2]]; }
  return { ids: IDS, prepare: prepare, render: renderCam, pivots: pivots, project: project, CAM_X: CAM_X, F: F, W: W, H: H };
}
var WcScenes = WcScenesFactory();
