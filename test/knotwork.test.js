/* Headless test of the knotwork pattern generator (v2.14).
   Loads js/knotwork.js (pure, DOM-free) and exercises the guarantees the
   feature depends on. Run: node test/knotwork.test.js

   Model (locked design): band skeleton → crossing lattice on unit grid →
   seeded pairings (density) → strand trace → alternating weave breaks.
   Render returns a Uint8Array (tw*th), 0 = background, 1 = strand. */
"use strict";
const fs = require("fs");
const path = require("path");

const repo = path.join(__dirname, "..");
const knSrc = fs.readFileSync(path.join(repo, "js", "knotwork.js"), "utf8");
const KNOT = eval(`${knSrc}; KNOT;`);

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok  ${name}`);
  else { failures++; console.error(`FAIL  ${name} — ${detail}`); }
}

/* ---------------------------------------------------------------
   canonical(): spec normalisation — the single source of defaults,
   shared by UI wiring and JSON export. */
{
  const c = KNOT.canonical({});
  check("canonical: defaults filled", c.seed === 1 && c.density === 50 &&
    c.detail === "medium" && c.bandWidth === 3 && c.template === "band" &&
    c.junctionNode === "medallion" && c.weave === "alternate" &&
    c.border === "cord" && c.symmetry === "none" && Array.isArray(c.junctions) &&
    c.junctions.length === 0, JSON.stringify(c));

  const c2 = KNOT.canonical({ density: 250, bandWidth: 99, seed: 7.7, junctions: [{ u: 3.2, dir: "n" }] });
  check("canonical: clamps + integer seed", c2.density === 100 && c2.bandWidth === 8 &&
    c2.seed === 7, JSON.stringify(c2));
}

/* ---------------------------------------------------------------
   render(): basic contract */
{
  const spec = KNOT.canonical({ seed: 42 });
  const tw = 256, th = 512;   // 16×32 blocks
  const a = KNOT.render(spec, tw, th);
  let ok = a instanceof Uint8Array && a.length === tw * th;
  let valsOk = true;
  for (let i = 0; i < a.length; i++) if (a[i] !== 0 && a[i] !== 1) { valsOk = false; break; }
  check("render: tw*th Uint8Array of 0/1", ok && valsOk, `len=${a && a.length}`);

  const b = KNOT.render(spec, tw, th);
  let same = true;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { same = false; break; }
  check("render: deterministic — same seed, identical output", same,
    "two renders of seed 42 differ");

  let diff = 0;
  const c = KNOT.render(KNOT.canonical({ seed: 43 }), tw, th);
  for (let i = 0; i < a.length; i++) if (a[i] !== c[i]) diff++;
  check("render: different seed, different pattern", diff > 500, `diff cells=${diff}`);

  let strand = 0;
  for (let i = 0; i < a.length; i++) strand += a[i];
  const frac = strand / a.length;
  check("render: strand coverage in plausible interlace range",
    frac > 0.08 && frac < 0.75, `strand fraction ${frac.toFixed(3)}`);
}

/* ---------------------------------------------------------------
   skeleton: band template — a centered band with border cords */
{
  const spec = KNOT.canonical({ seed: 5, template: "band", bandWidth: 3 });
  const tw = 256, th = 512;              // vertical band: 16×32 blocks
  const a = KNOT.render(spec, tw, th);

  // Cords run along the band edges. Band = 3 units wide centered on a
  // 16-unit-wide panel → unit cols 6..9, cords on the col-6 and col-9 lines.
  // With u=16 the col-6 line sits at x = 6*16 = 96 (+ sx scaling jitter).
  const specNone = KNOT.canonical({ seed: 5, template: "band", bandWidth: 3, border: "none" });
  const an = KNOT.render(specNone, tw, th);
  // Robust discriminator: the cord spans the full band height, so some column
  // near the band edge is strand on (nearly) every row in cord mode; strand
  // ends in none mode cover at most about half the rows of any column.
  const colFill = (a, x) => {
    let n = 0;
    for (let y = 0; y < th; y++) n += a[y * tw + x];
    return n / th;
  };
  // A cord column is (nearly) full in cord mode and at most ~half in none
  // mode (only strand ends cross it). Interior strand columns are full in
  // both modes, so the difference isolates the cords.
  let cordCols = 0, worstNone = 0;
  for (let x = 0; x < tw; x++) {
    const fc = colFill(a, x), fn = colFill(an, x);
    if (fc > 0.95 && fc - fn > 0.5) { cordCols++; worstNone = Math.max(worstNone, fn); }
  }
  check("band: cord border draws the band edge line", cordCols >= 2,
    `cord-only columns = ${cordCols}`);
  check("band: border none removes the cord line", worstNone < 0.9,
    `max none-mode fill at cord columns = ${worstNone.toFixed(3)}`);

  // Background outside a band narrower than the panel must exist.
  let outside = 0;
  for (let y = Math.floor(th / 2); y < Math.floor(th / 2) + 50; y++)
    for (let x = 0; x < 40; x++) outside += a[y * tw + x];
  check("band: area outside the band is background", outside < 5, `strand px outside=${outside}`);
}

/* ===============================================================
   BATCH 2 — weave, symmetry, junctions, medallion, cross, fuzz */
{
  const tw = 256, th = 512;
  const strandCount = a => { let n = 0; for (let i = 0; i < a.length; i++) n += a[i]; return n; };

  const flatSpec = KNOT.canonical({ seed: 11, weave: "flat" });
  const altSpec = KNOT.canonical({ seed: 11, weave: "alternate" });
  const flat = strandCount(KNOT.render(flatSpec, tw, th));
  const alt = strandCount(KNOT.render(altSpec, tw, th));
  check("weave: flat covers more than alternating (breaks exist)", flat > alt,
    `flat=${flat} alt=${alt}`);
  check("weave: alternating breaks are a visible fraction",
    (flat - alt) / flat > 0.01, `broken fraction ${(flat - alt) / flat}`);

  const mSpec = KNOT.canonical({ seed: 9, symmetry: "mirror", junctions: [{ u: 20, dir: "p" }] });
  const m = KNOT.render(mSpec, tw, th);
  let symOk = true;
  for (let y = 0; y < th && symOk; y++)
    for (let x = 0; x < tw / 2; x++)
      if (m[y * tw + x] !== m[y * tw + (tw - 1 - x)]) { symOk = false; break; }
  check("symmetry: mirror is exact left-right", symOk, "bitmap not mirror-symmetric");

  // junction fan-out: without a junction the left strip is empty; with one it fills
  const strip = a => {
    let n = 0, tot = 0;
    for (let y = 144; y < 192; y++) for (let x = 0; x < 80; x++) { tot++; n += a[y * tw + x]; }
    return n / tot;
  };
  const noJ = KNOT.render(KNOT.canonical({ seed: 3, detail: "fine", template: "band" }), tw, th);
  const withJ = KNOT.render(KNOT.canonical({ seed: 3, detail: "fine", template: "band",
    junctions: [{ u: 10, dir: "n" }] }), tw, th);
  check("junction: branch absent by default", strip(noJ) < 0.02, `strip fill ${strip(noJ).toFixed(3)}`);
  check("junction: branch fans out to the panel edge", strip(withJ) > 0.3,
    `strip fill ${strip(withJ).toFixed(3)}`);

  // medallion node: centre of the junction hole stays open, diamond is drawn
  const med = KNOT.render(KNOT.canonical({ seed: 3, detail: "fine", template: "band",
    junctions: [{ u: 10, dir: "n" }] }), tw, th);   // junctionNode medallion default
  // hole: bw=3 → hw=2 units, pushed toward the branch: unit cols [6,8),
  // rows [9,11) → centre voxel ≈ (112, 160)
  let centreEmpty = true;
  for (let y = 158; y <= 162; y++) for (let x = 110; x <= 114; x++)
    if (med[y * tw + x]) centreEmpty = false;
  check("medallion: junction centre stays open", centreEmpty, "strand at hole centre");
  let ring = 0;
  for (let y = 140; y < 180; y++) for (let x = 95; x < 130; x++) ring += med[y * tw + x];
  check("medallion: diamond motif is drawn", ring > 60, `strand px around hole = ${ring}`);

  // cross template fills both band directions of a square panel
  const sq = KNOT.render(KNOT.canonical({ seed: 8, template: "cross", detail: "fine" }), 256, 256);
  const rowFill = (a, y0, y1, x0, x1) => {
    let n = 0, tot = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { tot++; n += a[y * 256 + x]; }
    return n / tot;
  };
  check("cross: horizontal band present", rowFill(sq, 100, 140, 0, 80) > 0.3,
    `h fill ${rowFill(sq, 100, 140, 0, 80).toFixed(3)}`);
  check("cross: vertical band present", rowFill(sq, 32, 80, 100, 140) > 0.3,
    `v fill ${rowFill(sq, 32, 80, 100, 140).toFixed(3)}`);

  // panel template: dense fill with a cord frame
  const pn = KNOT.render(KNOT.canonical({ seed: 8, template: "panel", detail: "fine" }), 256, 256);
  const pnFrac = rowFill(pn, 0, 256, 0, 256);
  check("panel: dense overall fill", pnFrac > 0.25 && pnFrac < 0.85, `fill ${pnFrac.toFixed(3)}`);
  let leftCord = 0;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 8; x++) leftCord += pn[y * 256 + x];
  // the left cord stroke is 12px wide centred on x=0, so clipping leaves 6 of
  // the 8 sampled columns solid — expect ≥ 0.6, not a full frame
  check("panel: cord frame on the edges", leftCord > 0.6 * (8 * 256),
    `left frame fill ${(leftCord / (8 * 256)).toFixed(3)}`);

  // fuzz: every template/density/seed/size combo renders without throwing
  let fuzzOk = true, fuzzDetail = "";
  const sizes = [[256, 512], [512, 256], [256, 256], [64, 64]];
  outer:
  for (const template of ["band", "panel", "tsection", "cross"])
    for (const density of [0, 25, 50, 75, 100])
      for (const seed of [1, 7, 12345])
        for (const [fw, fh] of sizes) {
          try {
            const f = KNOT.render(KNOT.canonical({ seed, density, template, detail: "fine",
              junctions: [{ u: 5, dir: "p" }] }), fw, fh);
            if (f.length !== fw * fh) { fuzzOk = false; fuzzDetail = `size ${fw}x${fh}`; break outer; }
            for (let i = 0; i < f.length; i++)
              if (f[i] !== 0 && f[i] !== 1) { fuzzOk = false; fuzzDetail = "value"; break outer; }
          } catch (e) { fuzzOk = false; fuzzDetail = `${template}/${density}/${seed}/${fw}x${fh}: ${e.message}`; break outer; }
        }
  check("fuzz: 240 renders, no crashes, valid output", fuzzOk, fuzzDetail);

  const d1 = KNOT.render(KNOT.canonical({ seed: 77, template: "tsection", junctions: [{ u: 5, dir: "p" }] }), 256, 512);
  const d2 = KNOT.render(KNOT.canonical({ seed: 77, template: "tsection", junctions: [{ u: 5, dir: "p" }] }), 256, 512);
  let dSame = true;
  for (let i = 0; i < d1.length; i++) if (d1[i] !== d2[i]) { dSame = false; break; }
  check("fuzz: junction+medallion renders stay deterministic", dSame, "differs between runs");
}

console.log(failures ? `\n${failures} FAILURE(S)` : "\nall knotwork checks pass");
process.exit(failures ? 1 : 0);
