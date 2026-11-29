/* Headless test of the eye sore pattern generator (v2.7).
   Loads js/core.js + js/eyesore.js (pure, DOM-free) and exercises the
   guarantees the feature depends on. Run: node test/eyesore.test.js */
"use strict";
const fs = require("fs");
const path = require("path");

const repo = path.join(__dirname, "..");
const cmSrc = fs.readFileSync(path.join(repo, "js", "core.js"), "utf8");
const eySrc = fs.readFileSync(path.join(repo, "js", "eyesore.js"), "utf8");
const EYESORE = eval(`${cmSrc}; ${eySrc}; EYESORE;`);

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok  ${name}`);
  else { failures++; console.error(`FAIL  ${name} — ${detail}`); }
}

/* synthetic pool: 24 blocks, hues spread over the full wheel */
const POOL = [];
for (let i = 0; i < 24; i++) {
  const hue = Math.round(i * 15);          // 0..345 degrees
  const light = 20 + (i % 4) * 20;         // 20..80
  POOL.push({
    name: `b${i}`, code: `b${i}`, category: "Test",
    color: `hsl(${hue}, 80%, ${light}%)`.replace(/hsl\((.+)\)/, (_, inner) => {
      const [h, s, l] = inner.split(",").map(x => parseFloat(x));
      return hslToHex(h, s / 100, l / 100);
    }),
  });
}
function hslToHex(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
const COLORS = POOL.map(b => {
  const n = parseInt(b.color.slice(1), 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
});

const SPEC = (over) => ({ slider: 40, style: "noise", symmetry: "none", seed: 1234, ...over });
const TW = 32, TH = 16;

/* --- 1: same seed → identical tile --- */
{
  const a = EYESORE.renderPattern(SPEC(), TW, TH, COLORS);
  const b = EYESORE.renderPattern(SPEC(), TW, TH, COLORS);
  check("deterministic: same spec → same pixels", Buffer.from(a).equals(Buffer.from(b)));
}

/* --- 2: different seed → different tile --- */
{
  const a = EYESORE.renderPattern(SPEC(), TW, TH, COLORS);
  const b = EYESORE.renderPattern(SPEC({ seed: 5678 }), TW, TH, COLORS);
  check("different seed → different pixels", !Buffer.from(a).equals(Buffer.from(b)));
}

/* --- 3: mirror X is symmetric, pixel-exact --- */
{
  const idx = EYESORE.renderPattern(SPEC({ symmetry: "x" }), TW, TH, COLORS);
  let sym = true;
  for (let y = 0; y < TH && sym; y++)
    for (let x = 0; x < TW; x++)
      if (idx[y * TW + x] !== idx[y * TW + (TW - 1 - x)]) { sym = false; break; }
  check("mirror X symmetry is pixel-exact", sym);
}

/* --- 4: mirror XY is symmetric on both axes --- */
{
  const idx = EYESORE.renderPattern(SPEC({ symmetry: "xy" }), TW, TH, COLORS);
  let sym = true;
  for (let y = 0; y < TH && sym; y++)
    for (let x = 0; x < TW; x++)
      if (idx[y * TW + x] !== idx[(TH - 1 - y) * TW + (TW - 1 - x)]) { sym = false; break; }
  check("mirror XY symmetry is pixel-exact", sym);
}

/* --- 5: mirrored tiles wrap at the edge (pixel(tw-1) === pixel(0)) --- */
{
  const idx = EYESORE.renderPattern(SPEC({ symmetry: "x" }), TW, TH, COLORS);
  let seam = true;
  for (let y = 0; y < TH; y++)
    if (idx[y * TW + TW - 1] !== idx[y * TW]) { seam = false; break; }
  check("mirror X tile wraps at the seam", seam);
}

/* --- 6: seamless noise field is periodic in the tile --- */
{
  let wrap = true;
  for (const style of ["noise", "camo"]) {
    const f = (x, y) => EYESORE.sampleField(SPEC({ style }), TW, TH, x, y);
    for (let y = 0; y < TH; y++) {
      if (f(0, y) !== f(TW, y)) { wrap = false; break; }
      if (f(TW - 1, y) !== f(TW - 1 + TW, y)) { wrap = false; break; }
    }
    for (let x = 0; x < TW; x++) {
      if (f(x, 0) !== f(x, TH)) { wrap = false; break; }
      if (f(x, TH - 1) !== f(x, TH - 1 + TH)) { wrap = false; break; }
    }
  }
  check("noise/camo field wraps: f(x) === f(x+tw), f(y) === f(y+th)", wrap);
}

/* --- 7: material count follows the slider: 2 → 16 --- */
{
  const lo = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(7), 0, EYESORE.materialCount(0));
  const hi = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(7), 1, EYESORE.materialCount(1));
  check("materialCount: slider 0 → 2", EYESORE.materialCount(0) === 2, EYESORE.materialCount(0));
  check("materialCount: slider max → 16 (VS cap)", EYESORE.materialCount(1) === 16, EYESORE.materialCount(1));
  check("picked length matches count at both ends", lo.length === 2 && hi.length === 16, `${lo.length}/${hi.length}`);
}

/* --- 8: picks are distinct blocks, indices stay in range --- */
{
  const idx = EYESORE.renderPattern(SPEC({ slider: 100 }), TW, TH, COLORS);
  let ok = true;
  for (const v of idx) if (v < 0 || v >= COLORS.length) { ok = false; break; }
  check("all indices within palette range", ok);
  const picked = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(9), 0.5, 10);
  check("picks are distinct blocks", new Set(picked.map(b => b.code)).size === picked.length);
}

/* --- 9: hue harmony at calm slider, spread at max --- */
{
  const hueOf = b => {
    const o = CM_rgbToOklab(b.color);
    return Math.atan2(o[2], o[1]);
  };
  function CM_rgbToOklab(hex) {
    // replicate CM.rgbToOklab through the loaded namespace
    return EYESORE_CM.rgbToOklab(...hexToRgbArr(hex));
  }
  function hexToRgbArr(h) {
    const n = parseInt(h.slice(1), 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  global.EYESORE_CM = eval(`${cmSrc}; CM;`);
  const calm = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(11), 0, 6);
  const wild = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(11), 1, 16);
  const spreadOf = list => {
    const hs = list.map(hueOf).sort((a, b) => a - b);
    // max circular gap tells how evenly the wheel is covered
    let maxGap = 0;
    for (let i = 0; i < hs.length; i++) {
      const d = (hs[(i + 1) % hs.length] - hs[i] + Math.PI * 2) % (Math.PI * 2);
      if (d > maxGap) maxGap = d;
    }
    return maxGap;
  };
  check("calm picks cluster in one hue family (large gap in wheel coverage)", spreadOf(calm) > 3.5, spreadOf(calm).toFixed(2));
  check("max-eyesore picks cover the wheel (small gap)", spreadOf(wild) < 1.2, spreadOf(wild).toFixed(2));
}

/* --- 10: small pool → never more picks than the pool holds --- */
{
  const small = POOL.slice(0, 5);
  const picked = EYESORE.pickMaterials(small, EYESORE.mulberry32(3), 1, 16);
  check("pool smaller than cap respected", picked.length === 5, picked.length);
}

/* --- 11: every style renders without crashing and uses ≤ 16 bands --- */
{
  let ok = true;
  for (const style of ["noise", "checker", "stripes", "camo"]) {
    for (const sym of ["none", "x", "y", "xy"]) {
      for (const slider of [0, 100]) {
        const idx = EYESORE.renderPattern(SPEC({ style, symmetry: sym, slider }), TW, TH, COLORS);
        if (idx.length !== TW * TH) ok = false;
        for (const v of idx) if (v > 15) ok = false;
      }
    }
  }
  check("all styles × symmetries × extremes render valid tiles", ok);
}

process.exit(failures ? 1 : 0);
