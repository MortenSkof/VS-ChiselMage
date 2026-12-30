/* Headless test of the eye sore pattern generator (v3.3).
   Loads js/core.js + js/eyesore.js (pure, DOM-free) and exercises the
   guarantees the feature depends on. Run: node test/eyesore.test.js

   v3.3 contract:
   - the slider (spec.slider) drives colour clash + interior pattern
     aggression ONLY — it must not collapse the material palette or the motif
   - palette richness is spec.materialCount (2..16, default 6), independent
   - pickMaterials gains harmony strategies:
       monochrome | analogous | complementary | triadic
   - renderPattern uses the explicit count via colors.length
   - new masonry styles: runningBond, stackedBond, herringbone, basketweave,
     diamond, chevron, waves, framed (plus noise/checker/stripes/camo)       */
"use strict";
const fs = require("fs");
const path = require("path");

const repo = path.join(__dirname, "..");
const cmSrc = fs.readFileSync(path.join(repo, "js", "core.js"), "utf8");
const eySrc = fs.readFileSync(path.join(repo, "js", "eyesore.js"), "utf8");
const EYESORE = eval(`${cmSrc}; ${eySrc}; EYESORE;`);
global.EYESORE_CM = eval(`${cmSrc}; CM;`);

let failures = 0;
let checks = 0;
function check(name, cond, detail) {
  checks++;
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
    color: hslToHex(hue, 0.8, (20 + (i % 4) * 20) / 100),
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
const STYLES = EYESORE.STYLES || ["noise", "checker", "stripes", "camo",
  "runningBond", "stackedBond", "herringbone", "basketweave", "diamond",
  "chevron", "waves", "framed"];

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

/* --- 7: material count is explicit, default 6, slider no longer drives it --- */
{
  check("materialCount: no override → default 6", EYESORE.materialCount(0.5) === 6, EYESORE.materialCount(0.5));
  check("materialCount: slider 0 no longer forces 2", EYESORE.materialCount(0) === 6, EYESORE.materialCount(0));
  check("materialCount: slider max no longer forces 16", EYESORE.materialCount(1) === 6, EYESORE.materialCount(1));
  check("materialCount: explicit override wins", EYESORE.materialCount(0.5, 10) === 10, EYESORE.materialCount(0.5, 10));
  check("materialCount: explicit clamped to VS cap 16", EYESORE.materialCount(0.5, 99) === 16, EYESORE.materialCount(0.5, 99));
  check("materialCount: explicit clamped up to min 2", EYESORE.materialCount(0.5, 0) === 2, EYESORE.materialCount(0.5, 0));
  const def = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(7), 0.5);
  check("pickMaterials: omitted count → 6 picks", def.length === 6, def.length);
  const rich = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(7), 0, 12);
  const poor = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(7), 1, 3);
  check("pickMaterials: explicit count honoured at any slider", rich.length === 12 && poor.length === 3, `${rich.length}/${poor.length}`);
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

/* --- 9: harmony strategies place the hues --- */
{
  const hueOf = b => {
    const o = EYESORE_CM.rgbToOklab(...hexToRgbArr(b.color));
    return Math.atan2(o[2], o[1]);
  };
  function hexToRgbArr(h) {
    const n = parseInt(h.slice(1), 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  const angDist = (a, b) => {
    let d = Math.abs(a - b) % (Math.PI * 2);
    return d > Math.PI ? Math.PI * 2 - d : d;
  };
  const circMean = hs => {
    let sx = 0, sy = 0;
    for (const h of hs) { sx += Math.cos(h); sy += Math.sin(h); }
    return Math.atan2(sy, sx);
  };
  // smallest arc containing all hues = 2π − largest circular gap
  const arcOf = list => {
    const hs = list.map(hueOf).sort((a, b) => a - b);
    let maxGap = 0;
    for (let i = 0; i < hs.length; i++) {
      const d = (hs[(i + 1) % hs.length] - hs[i] + Math.PI * 2) % (Math.PI * 2);
      if (d > maxGap) maxGap = d;
    }
    return Math.PI * 2 - maxGap;
  };
  const calm = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(11), 0, 6, "analogous");
  // the synthetic pool quantizes hues coarsely (one lightness per hue), so a
  // correct calm analogous still spans a few buckets; real palettes are dense
  check("analogous calm picks cluster in one hue family", arcOf(calm) < 2.2, arcOf(calm).toFixed(2));

  // One dense hue family + scattered control blocks: with a coarse synthetic
  // pool (one lightness per hue) even a correct harmony is dragged across the
  // wheel by the lightness fan, so mono/lightness assertions use this pool.
  const familyCodes = new Set();
  const MONO_POOL = [];
  for (let k = 0; k < 12; k++) {
    const b = { code: `fam${k}`, color: hslToHex(200 + k * 3, 0.8, (20 + (k % 4) * 20) / 100) };
    familyCodes.add(b.code);
    MONO_POOL.push(b);
  }
  for (let k = 0; k < 12; k++) {
    // skip hues whose oklab position lands inside/near the family arc
    if (k >= 6 && k <= 9) continue;
    MONO_POOL.push({ code: `scat${k}`, color: hslToHex(k * 30, 0.8, (20 + (k % 4) * 20) / 100) });
  }
  // seed 17 puts baseHue inside the family's oklab arc (seed-independent rng)
  const monoLo = EYESORE.pickMaterials(MONO_POOL, EYESORE.mulberry32(17), 0, 6, "monochrome");
  const monoHi = EYESORE.pickMaterials(MONO_POOL, EYESORE.mulberry32(17), 1, 6, "monochrome");
  check("monochrome stays in one hue family (calm)", monoLo.every(b => familyCodes.has(b.code)),
    monoLo.map(b => b.code).join(","));
  check("monochrome stays in one hue family (max clash)", monoHi.every(b => familyCodes.has(b.code)),
    monoHi.map(b => b.code).join(","));

  // complementary: alternating picks sit on opposite poles ~180° apart
  const comp = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(11), 0, 6, "complementary");
  const even = comp.filter((_, i) => i % 2 === 0).map(hueOf);
  const odd = comp.filter((_, i) => i % 2 === 1).map(hueOf);
  const poleDist = angDist(circMean(even), circMean(odd) - Math.PI);
  check("complementary splits picks onto opposite poles", poleDist < 0.35, poleDist.toFixed(2));

  // triadic: three pole groups ~120° apart
  const tri = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(11), 0, 6, "triadic");
  const groups = [[], [], []];
  tri.forEach((b, i) => groups[i % 3].push(hueOf(b)));
  let triOk = true;
  for (let gI = 1; gI < 3; gI++) {
    const d = angDist(circMean(groups[0]), circMean(groups[gI]) - gI * (Math.PI * 2 / 3));
    if (d > 0.45) triOk = false;
  }
  check("triadic splits picks onto three poles ~120° apart", triOk,
    groups.map(g => circMean(g).toFixed(2)).join("/"));

  // the slider still drives clash: analogous hue reach grows with it
  const wide = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(11), 1, 6, "analogous");
  check("slider widens analogous hue reach (clash, not palette)", arcOf(wide) > arcOf(calm) + 0.1,
    `${arcOf(calm).toFixed(2)} → ${arcOf(wide).toFixed(2)}`);

  // lightness clash grows with the slider — on a same-hue lightness ladder,
  // where lightness is the only thing the picker can fan out over
  const LOk = b => EYESORE_CM.rgbToOklab(...hexToRgbArr(b.color))[0];
  const lSpread = list => Math.max(...list.map(LOk)) - Math.min(...list.map(LOk));
  const LADDER = [];
  for (let k = 0; k < 12; k++) LADDER.push({ code: `ld${k}`, color: hslToHex(210, 0.8, (20 + k * 6) / 100) });
  const lCalm = EYESORE.pickMaterials(LADDER, EYESORE.mulberry32(11), 0, 6, "monochrome");
  const lWide = EYESORE.pickMaterials(LADDER, EYESORE.mulberry32(11), 1, 6, "monochrome");
  check("slider widens lightness clash", lSpread(lWide) > lSpread(lCalm) + 0.05,
    `${lSpread(lCalm).toFixed(2)} → ${lSpread(lWide).toFixed(2)}`);

  // unknown harmony falls back gracefully
  const fb = EYESORE.pickMaterials(POOL, EYESORE.mulberry32(11), 0, 6, "nonsense");
  check("unknown harmony falls back (still 6 valid picks)", fb.length === 6 && fb.every(b => POOL.includes(b)));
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
  for (const style of STYLES) {
    for (const sym of ["none", "x", "y", "xy"]) {
      for (const slider of [0, 100]) {
        const idx = EYESORE.renderPattern(SPEC({ style, symmetry: sym, slider }), TW, TH, COLORS);
        if (idx.length !== TW * TH) ok = false;
        for (const v of idx) if (v < 0 || v > 15) ok = false;
      }
    }
  }
  check("all styles × symmetries × extremes render valid tiles", ok);
}

/* --- 12: low eyesore preserves ALL selected colours (>=4 → no flat, no loss) --- */
{
  const six = COLORS.slice(0, 6);
  let allOk = true, flatOk = true, det = [];
  for (const style of STYLES) {
    const idx = EYESORE.renderPattern(SPEC({ style, slider: 0, seed: 42 }), TW, TH, six);
    const used = new Set(idx);
    det.push(`${style}:${used.size}`);
    if (used.size !== 6) allOk = false;
    const four = EYESORE.renderPattern(SPEC({ style, slider: 0, seed: 42 }), TW, TH, COLORS.slice(0, 4));
    if (new Set(four).size < 2) flatOk = false;
  }
  check("slider 0 keeps every one of 6 colours on every style", allOk, det.join(" "));
  check("slider 0 is never full-flat with 4 colours", flatOk, det.join(" "));
}

/* --- 13: masonry styles wrap: f(x) === f(x+tw), f(y) === f(y+th) --- */
{
  const geomStyles = STYLES.filter(s => !["noise", "camo"].includes(s));
  let ok = true, det = [];
  for (const style of geomStyles) {
    for (const size of [[TW, TH], [16, 16], [48, 32], [64, 48]]) {
      const [w, h] = size;
      for (const slider of [0, 100]) {
        const f = (x, y) => EYESORE.sampleField(SPEC({ style, slider, seed: 7 }), w, h, x, y, 6);
        for (let y = 0; y < h && ok; y++)
          for (let x = 0; x < w; x++)
            if (f(x, y) !== f(x + w, y) || f(x, y) !== f(x, y + h)) { ok = false; det.push(`${style}@${w}x${h}s${slider} px${x},${y}`); break; }
      }
    }
  }
  check("masonry styles wrap: f(x) === f(x+tw), f(y) === f(y+th)", ok, det.slice(0, 6).join("; "));
}

/* --- 14: aggression — same style, slider 0 vs max produce different tiles --- */
{
  let ok = true, det = [];
  for (const style of STYLES) {
    const lo = EYESORE.renderPattern(SPEC({ style, slider: 0, seed: 5 }), TW, TH, COLORS);
    const hi = EYESORE.renderPattern(SPEC({ style, slider: 100, seed: 5 }), TW, TH, COLORS);
    if (Buffer.from(lo).equals(Buffer.from(hi))) { ok = false; det.push(style); }
  }
  check("slider changes interior aggression on every style", ok, det.join(","));
}

/* --- 15: high aggression stays valid across sizes --- */
{
  let ok = true;
  for (const style of STYLES) {
    for (const size of [[16, 16], [48, 32], [64, 48]]) {
      const [w, h] = size;
      const idx = EYESORE.renderPattern(SPEC({ style, slider: 100 }), w, h, COLORS);
      if (idx.length !== w * h) ok = false;
      for (const v of idx) if (v < 0 || v >= COLORS.length) ok = false;
    }
  }
  check("max-aggression tiles stay valid across sizes", ok);
}

/* --- 16: herringbone / basketweave contain both brick orientations --- */
{
  // A herringbone tile must have horizontal (2:1) and vertical (1:2) brick
  // runs: some row must contain a 2-px horizontal run of equal colour while
  // some column contains a 2-px vertical run of equal colour.
  const idx = EYESORE.renderPattern(SPEC({ style: "herringbone", slider: 0, seed: 3 }), TW, TH, COLORS.slice(0, 4));
  let hRun = false, vRun = false;
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW - 2; x++)
    if (idx[y * TW + x] === idx[y * TW + x + 1] && idx[y * TW + x + 1] !== idx[y * TW + x + 2]) hRun = true;
  for (let y = 0; y < TH - 2; y++) for (let x = 0; x < TW; x++)
    if (idx[y * TW + x] === idx[(y + 1) * TW + x] && idx[(y + 1) * TW + x] !== idx[(y + 2) * TW + x]) vRun = true;
  check("herringbone shows horizontal and vertical brick runs", hRun && vRun, `h=${hRun} v=${vRun}`);
}

/* --- 17: running bond offsets alternate rows (motif, not stacked) --- */
{
  const idx = EYESORE.renderPattern(SPEC({ style: "runningBond", slider: 0, seed: 3 }), TW, TH, COLORS.slice(0, 4));
  const stacked = EYESORE.renderPattern(SPEC({ style: "stackedBond", slider: 0, seed: 3 }), TW, TH, COLORS.slice(0, 4));
  check("runningBond differs from stackedBond", !Buffer.from(idx).equals(Buffer.from(stacked)));
}

process.exit(failures ? 1 : 0);
