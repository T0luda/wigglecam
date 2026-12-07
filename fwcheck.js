/* ============================================================================
 * Parallax — kontrola souboru s firmwarem (.bin) přímo v telefonu, ještě před nahráním do foťáku.
 * Je to protějšek firmware_master/image_check.h: stejná pravidla, stejné krátké názvy výsledků. Firmware kontrolu zopakuje; tady se jen ušetří
 * čekání na nahrání několika MB a špatný soubor se vysvětlí lidsky.
 * Neobsahuje nic z prohlížeče (žádné DOM, žádný globální stav), takže ji jde spustit i v Node: dev server simulátoru foťáku ji používá
 * stejně jako telefon a test/fw (test_image_vs_js) ji porovnává s C++ na stovkách upravených souborů.
 *
 * Co se kontroluje (viz image_check.h):
 *   1) hlavička obrazu aplikace ESP32: bajt 0 = 0xE9, typ čipu (offset 12) = 9 (ESP32-S3), popis aplikace (offset 32) má magii 0xABCD5432,
 *   2) značka Parallax "WCFW<druh>:<verze>:p<protokol>[:m<režim>]" ukončená nulou; druh M = foťák (master), S = moduly čoček 2 až 4 (slave),
 *   3) verze protokolu SPI shodná s tou, kterou mluví foťák (PROTO = WC_PROTO_VER v protocol.h),
 *   4) v3.7: režim napájení (POWER_MODE, přípona :m0 / :m1) shodný s druhou stranou; značka bez přípony (3.6) režim neříká a nekontroluje se.
 * ========================================================================== */
const WcFwCheck = (function () {
  'use strict';
  const HDR = 36;                    // tolik bajtů hlavičky se čte (24 B hlavička obrazu + 8 B hlavička segmentu + 4 B magie popisu aplikace)
  const WIN = 32;                    // okno bajtů před nulou, ve kterém se hledá značka (nejdelší značka má 26 B)
  const PROTO = 3;                   // WC_PROTO_VER v protocol.h (hlídá test v test/fw/run_fw_tests.sh)
  const MAX_SLAVE = 1280 * 1024;     // WC_OTA_MAX_IMAGE v protocol.h
  const MAX_MASTER = 0x330000;       // oddíl aplikace ve schématu default_8MB (firmware bere velikost skutečného oddílu)
  const MIN_BYTES = 1024;            // menší soubor nemůže být firmware

  const isDigit = (c) => c >= 0x30 && c <= 0x39;

  // Právě přišla nula na pozici end (a před ní číslice): platí posledních nejvýš WIN bajtů před ní. Je to značka? Vrací { kind, major, minor, proto, mode } nebo null.
  // Přesný přepis WcImageScan::parseTail z image_check.h.
  function parseTail(b, end) {
    const m = Math.min(end, WIN), base = end - m;
    let k = -1;
    for (let i = m - 4; i >= 0; i--) {
      if (b[base + i] === 0x57 && b[base + i + 1] === 0x43 && b[base + i + 2] === 0x46 && b[base + i + 3] === 0x57) { k = i; break; }   // "WCFW"
    }
    if (k < 0) return null;
    let i = k + 4;
    if (i >= m) return null;
    const kind = b[base + i++];
    if (kind < 0x41 || kind > 0x5A) return null;                                  // A až Z
    if (i >= m || b[base + i++] !== 0x3A) return null;                            // ':'
    const verStart = i;
    while (i < m && (b[base + i] === 0x2E || isDigit(b[base + i]))) i++;          // číslice a tečky
    const verEnd = i;
    if (verEnd === verStart || verEnd - verStart > 11) return null;
    if (i + 1 >= m || b[base + i] !== 0x3A || b[base + i + 1] !== 0x70) return null;   // ":p"
    i += 2;
    const protoStart = i;
    let pv = 0;
    while (i < m && isDigit(b[base + i])) { pv = pv * 10 + (b[base + i] - 0x30); i++; }
    if (i === protoStart || i - protoStart > 3 || pv > 255) return null;
    let mode = 255;                                                               // v3.7: volitelně ":m" a jedna číslice (režim napájení)
    if (i + 2 < m && b[base + i] === 0x3A && b[base + i + 1] === 0x6D && isDigit(b[base + i + 2])) { mode = b[base + i + 2] - 0x30; i += 3; }
    if (i !== m) return null;                                                     // značka musí končit přesně před nulou

    // verze "major.minor[.cokoli]"
    let a = 0, c = 0, p = base + verStart;
    const ve = base + verEnd;
    let okA = false, okB = false;
    while (p < ve && isDigit(b[p])) { a = a * 10 + (b[p] - 0x30); okA = true; p++; if (a > 254) break; }
    if (okA && p < ve && b[p] === 0x2E) {
      p++;
      while (p < ve && isDigit(b[p])) { c = c * 10 + (b[p] - 0x30); okB = true; p++; if (c > 254) break; }
    }
    return { kind: String.fromCharCode(kind), major: (okA && a <= 254) ? a : 255, minor: (okB && c <= 254) ? c : 255, proto: pv, mode: mode };
  }

  // Projde celý soubor (Uint8Array) a vrátí zjištěné údaje; o nich rozhodne verdict().
  function scan(b) {
    const n = b.length;
    const info = { bytes: n, tags: 0, mixed: false, kind: '', major: 255, minor: 255, proto: 0, mode: 255, chipId: 0, appMagic: 0, first: n > 0 ? b[0] : 0 };
    if (n >= 14) info.chipId = b[12] | (b[13] << 8);
    if (n >= HDR) info.appMagic = (b[32] | (b[33] << 8) | (b[34] << 16) | (b[35] << 24)) >>> 0;
    let prevDigit = false;
    for (let i = 0; i < n; i++) {
      const c = b[i];
      if (c === 0 && prevDigit) {
        const tg = parseTail(b, i);
        if (tg) {
          if (info.tags === 0) { info.kind = tg.kind; info.major = tg.major; info.minor = tg.minor; info.proto = tg.proto; info.mode = tg.mode; }
          else if (info.kind !== tg.kind || info.major !== tg.major || info.minor !== tg.minor || info.proto !== tg.proto || info.mode !== tg.mode) info.mixed = true;
          info.tags++;
        }
      }
      prevDigit = isDigit(c);
    }
    return info;
  }

  // Samotná hlavička obrazu (jako WcImageScan::headerVerdict)
  function headerVerdict(info) {
    if (info.bytes < HDR) return 'small';
    if (info.first !== 0xE9) return 'magic';
    if (info.chipId !== 9) return 'chip';
    if (info.appMagic !== 0xABCD5432) return 'not_app';
    return 'ok';
  }

  // Rozhodnutí po posledním bajtu (jako WcImageScan::verdict): 'ok' | 'small' | 'big' | 'magic' | 'not_app' | 'chip' | 'no_tag' | 'mixed' | 'kind' | 'proto' | 'mode'
  // wantMode: režim napájení, který má firmware mít (0 / 1); 255 nebo nic = nekontrolovat
  function verdict(info, wantKind, maxBytes, wantProto, wantMode) {
    if (info.bytes < MIN_BYTES) return 'small';
    if (info.bytes > maxBytes) return 'big';
    const hv = headerVerdict(info);
    if (hv !== 'ok') return hv;
    if (info.tags === 0) return 'no_tag';
    if (info.mixed) return 'mixed';
    if (info.kind !== wantKind) return 'kind';
    if (info.proto !== wantProto) return 'proto';
    const wm = wantMode === undefined || wantMode === null ? 255 : wantMode;
    if (wm !== 255 && info.mode !== 255 && info.mode !== wm) return 'mode';
    return 'ok';
  }

  // Vše najednou: { err: 'ok' | ..., version: '3.6' | '?', kind, major, minor, proto, mode, tags, mixed, bytes }
  function inspect(b, wantKind, maxBytes, wantProto, wantMode) {
    const info = scan(b);
    const max = maxBytes === undefined ? (wantKind === 'S' ? MAX_SLAVE : MAX_MASTER) : maxBytes;
    info.err = verdict(info, wantKind, max, wantProto === undefined ? PROTO : wantProto, wantMode);
    info.version = (info.major === 255 || info.minor === 255) ? '?' : info.major + '.' + info.minor;
    return info;
  }

  return { PROTO: PROTO, MAX_SLAVE: MAX_SLAVE, MAX_MASTER: MAX_MASTER, MIN_BYTES: MIN_BYTES, HDR: HDR, scan: scan, headerVerdict: headerVerdict, verdict: verdict, inspect: inspect };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = WcFwCheck;
