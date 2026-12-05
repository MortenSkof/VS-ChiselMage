#!/usr/bin/env node
/* make-terrain-map.js — STL terrain relief panel -> chiselled WorldEdit schematic.
 *
 *   node tools/make-terrain-map.js <panel.stl> <outDir> [--blocks N] [--vlevels V]
 *                                  [--mono] [--noparts] [--voxels] [--name str]
 *                                  [--paint <prefix>] [--heights-file bin]
 *
 * Pipeline (Zelda ALTTP 300x300mm single-panel relief, but generic over any
 * binary STL that is an open top-surface height grid on a 0.2mm lattice):
 *   1. parse binary STL, snap vertices onto the 0.05mm lattice -> node grid
 *      (expects a clean 0.2mm grid; aborts if verts fall off it)
 *   2. cell-center raster (mean of 4 node corners)
 *   3. box-filter sample to B*16 columns per axis (area-weighted mean)
 *   4. quantise to V voxel levels, whole columns filled from y=0 (solid relief)
 *   5. per 16x16x16 cell: greedy merge -> cuboids -> AttributeTree payload
 *   6. single schematic + (default) 200KB-capped same-box parts
 *
 * Column colouring (one of):
 *   --bands (default)  hypsometric bands by SOURCE level, creativeblock colors
 *   --paint <prefix>   per-column material from the aligned map artwork
 *                      (paint-<C>.bin/.json from paint-map.py); per block the
 *                      <=16-material limit is enforced by keeping the top 15
 *                      materials and remapping the rest to the nearest kept.
 *   --tags <bin>       v2.1 landform tags (apply-patches.js <out>-tags.bin,
 *                      BUILD space, 255=none): tagged columns take their
 *                      material from tools/zelda-tags.json instead of the
 *                      artwork paint. Overrides --paint per column.
 *   --mono             single material (marble)
 *
 * Geometry facts measured on the ALTTP panel (see SKILL notes):
 *   - 4,518,000 triangles = 1500x1500 cells x 2, open top-surface shell
 *   - heights quantised to 22 levels, 0.64..2.32mm in 0.08mm steps
 *   - the height field is a terrain classification of the LIGHT world map
 *     artwork (water-mask IoU 0.953 under vertical mirror, dihedral k=5)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../js/schematic.js');

const [, , stlPath, outDir] = process.argv;
const num = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const str = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const has = (name) => process.argv.includes(name);
const BLOCKS = num('--blocks', 64);
const VLEV = num('--vlevels', 32);
const MONO = has('--mono');
const PARTS = !has('--noparts');
const VOXELS = has('--voxels');
const FLIP = !has('--noflip');   // default ON: build matches GAME map orientation
                                 // (the print shop's panel is a vertical mirror
                                 // of the artwork, align k=5)
const MX = has('--mirrorx');     // OFF by default: player-confirmed in-game
                                 // (2026-12-04) that artwork-canonical reads
                                 // correctly — the cols-mirrored alt twin was
                                 // rejected. Opt-in only if a future import
                                 // needs the other chirality.
const PAINT = str('--paint', null);
const HF = str('--heights-file', null);   // pre-computed heights (build space) from apply-patches.js
const TAGS_BIN = str('--tags', null);     // v2.1 tag channel: map-wide tag grid (BUILD space, 255=none)
const TAGS_CFG = str('--tags-config', 'tools/zelda-tags.json');
const NAME = str('--name', 'terrain-map');
if ((!stlPath || !outDir) && !(HF && outDir)) {
  console.error('usage: node tools/make-terrain-map.js <panel.stl|any> <outDir> [--blocks N] [--vlevels V] [--mono] [--noparts] [--voxels] [--name str] [--paint prefix] [--heights-file bin] [--tags bin] [--tags-config json]');
  process.exit(2);
}

/* heights-file mode: heights already final in BUILD space (apply-patches.js
 * output) — skips STL parse/raster/sample/mirror entirely. Needs --paint
 * (column materials), conflicts with --refine (heights are final). */
const C = BLOCKS * 16, L = Math.ceil(VLEV / 16);
const LV_STEP = 0.08, LV_BASE = 0.64, LV_N = 22;    // panel-specific quantisation
let heightOf, levelOf, colZ, ZMIN, ZMAX;
const tOf = (z) => Math.max(0, Math.min(1, (z - LV_BASE) / (ZMAX - LV_BASE)));
if (HF) {
  if (!PAINT) throw new Error('--heights-file needs --paint (column materials come from the artwork)');
  if (has('--refine')) throw new Error('--heights-file conflicts with --refine (heights are final)');
  heightOf = new Uint8Array(fs.readFileSync(HF));
  if (heightOf.length !== C * C) throw new Error(`heights file ${heightOf.length} != ${C * C}`);
  ZMIN = 0; ZMAX = 1;   // tOf unused in this path (no bands, no refine)
  console.log(`heights-file: ${HF} (${C}^2 build space, pre-mirrored)`);
} else {

/* ---------------------------------------------------- 1. STL -> node grid */
console.log(`parsing ${path.basename(stlPath)} ...`);
const buf = fs.readFileSync(stlPath);
const TRI = buf.readUInt32LE(80);
if (buf.length !== 84 + 50 * TRI) throw new Error(`not a binary STL: size ${buf.length} != 84+50*${TRI}`);
console.log(`  ${TRI} triangles`);

const X0 = buf.readFloatLE(84 + 12), Y0 = buf.readFloatLE(84 + 16); // first vertex
const Q = 20;                    // 0.05mm lattice units
const nodes = new Map();         // lattice u + w*65536 -> max z
let offLattice = 0;
for (let i = 0; i < TRI; i++) {
  const b = 84 + i * 50;
  for (let v = 0; v < 3; v++) {
    const o = b + 12 + v * 12;
    const u = Math.round((buf.readFloatLE(o) - X0) * Q);
    const w = Math.round((buf.readFloatLE(o + 4) - Y0) * Q);
    if (u < 0 || w < 0 || u % 4 !== 0 || w % 4 !== 0) { offLattice++; continue; }
    const k = u + w * 65536;
    const z = buf.readFloatLE(o + 8);
    const old = nodes.get(k);
    if (old === undefined || z > old) nodes.set(k, z);
  }
}
if (offLattice > 4000) throw new Error(`${offLattice} vertices off the 0.2mm lattice — not a clean height grid`);
let umin = 1e9, umax = -1e9, wmin = 1e9, wmax = -1e9;
for (const k of nodes.keys()) {
  const u = k % 65536, w = (k - u) / 65536;
  if (u < umin) umin = u; if (u > umax) umax = u;
  if (w < wmin) wmin = w; if (w > wmax) wmax = w;
}
const GX = umax / 4 + 1, GZ = wmax / 4 + 1;      // node grid dims (1501 for the panel)
if (nodes.size !== GX * GZ) throw new Error(`node grid not full: ${nodes.size} != ${GX}x${GZ}`);
console.log(`  node grid ${GX} x ${GZ}  (${(umax / Q)}mm x ${(wmax / Q)}mm), off-lattice ${offLattice}`);

const nz = new Float32Array(GX * GZ);
for (let w = 0; w < GZ; w++) for (let u = 0; u < GX; u++) {
  const z = nodes.get(u * 4 + w * 4 * 65536);
  if (z === undefined) throw new Error(`missing node at ${u},${w}`);
  nz[w * GX + u] = z;
}
ZMIN = Infinity; ZMAX = -Infinity;
for (let k = 0; k < nz.length; k++) { if (nz[k] < ZMIN) ZMIN = nz[k]; if (nz[k] > ZMAX) ZMAX = nz[k]; }
console.log(`  z range ${ZMIN.toFixed(3)}..${ZMAX.toFixed(3)}mm (base ${LV_BASE}, step ${LV_STEP}, ${LV_N} levels)`);

/* ------------------------------------------------- 2. cell-center raster */
const NCX = GX - 1, NCZ = GZ - 1;
const raster = new Float32Array(NCX * NCZ);
for (let j = 0; j < NCZ; j++) for (let i = 0; i < NCX; i++) {
  raster[j * NCX + i] = (nz[j * GX + i] + nz[j * GX + i + 1] + nz[(j + 1) * GX + i] + nz[(j + 1) * GX + i + 1]) / 4;
}

/* ------------------------------------------------------- 3. box sampling */
colZ = new Float32Array(C * C);   // mean source z per column
for (let cy = 0; cy < C; cy++) {
  const j0 = cy * NCZ / C, j1 = (cy + 1) * NCZ / C;
  const jj0 = Math.floor(j0), jj1 = Math.min(NCZ, Math.ceil(j1));
  for (let cx = 0; cx < C; cx++) {
    const i0 = cx * NCX / C, i1 = (cx + 1) * NCX / C;
    const ii0 = Math.floor(i0), ii1 = Math.min(NCX, Math.ceil(i1));
    let sw = 0, sz = 0;
    for (let j = jj0; j < jj1; j++) {
      const hy = Math.min(j + 1, j1) - Math.max(j, j0); if (hy <= 0) continue;
      for (let i = ii0; i < ii1; i++) {
        const hx = Math.min(i + 1, i1) - Math.max(i, i0); if (hx <= 0) continue;
        const w = hx * hy; sw += w; sz += w * raster[j * NCX + i];
      }
    }
    colZ[cy * C + cx] = sz / sw;
  }
}

/* --------------------------------------------- 4. quantise levels + colors */
levelOf = new Uint8Array(C * C);           // 1..22 source terrace level
heightOf = new Uint8Array(C * C);          // 1..V voxel height
for (let k = 0; k < C * C; k++) {
  const t = tOf(colZ[k]);
  levelOf[k] = Math.max(1, Math.min(LV_N, Math.round(t * (LV_N - 1)) + 1));
  heightOf[k] = Math.max(1, Math.min(VLEV, Math.round(t * (VLEV - 1)) + 1));
}
if (FLIP || MX) {
  // mirror rows (cy -> C-1-cy) and/or cols (cx -> C-1-cx) in place: heights,
  // levels and paint all mirror together, so colors keep sitting on the right
  // terrain. FLIP: build matches GAME map orientation (panel is a vertical
  // mirror of the artwork). MX: player-verified in-game fix — viewed top-down
  // from the chiseled side, left/right was still switched.
  const mir = (arr, rows, cols) => {
    const m = new Uint8Array(C * C);
    for (let cy = 0; cy < C; cy++) for (let cx = 0; cx < C; cx++)
      m[cy * C + cx] = arr[(rows ? C - 1 - cy : cy) * C + (cols ? C - 1 - cx : cx)];
    arr.set(m);
  };
  mir(levelOf, FLIP, MX); mir(heightOf, FLIP, MX);
  const cf = new Float32Array(C * C);   // colZ too: --refine re-derives heights from it
  for (let cy = 0; cy < C; cy++) for (let cx = 0; cx < C; cx++)
    cf[cy * C + cx] = colZ[(FLIP ? C - 1 - cy : cy) * C + (MX ? C - 1 - cx : cx)];
  colZ.set(cf);
  console.log(`  mirror: rows=${FLIP} cols=${MX} (--noflip / --mirrorx to change)`);
}
}   // end !HF

/* colour source: paint grid, hypsometric bands, or mono */
const bandOfLevel = new Uint8Array(LV_N + 1);
const BANDS = [
  { name: 'water',     lo: 1,  hi: 2,  target: '#3a6ea8' },
  { name: 'shore',     lo: 3,  hi: 3,  target: '#58a05c' },
  { name: 'grass',     lo: 4,  hi: 6,  target: '#4c9c3e' },
  { name: 'field',     lo: 7,  hi: 9,  target: '#6db526' },
  { name: 'forest',    lo: 10, hi: 12, target: '#376d2c' },
  { name: 'hills',     lo: 13, hi: 15, target: '#8a7a40' },
  { name: 'highhills', lo: 16, hi: 17, target: '#7d5c31' },
  { name: 'mountain',  lo: 18, hi: 19, target: '#6d6d6d' },
  { name: 'greypeak',  lo: 20, hi: 21, target: '#ababab' },
  { name: 'peak',      lo: 22, hi: 22, target: '#e4e4e4' },
];
const pal = require('../block-palette.json');
const hex2rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const nearestCreative = (target) => {
  const [tr, tg, tb] = hex2rgb(target);
  let best = null, bd = 1e18;
  for (const b of pal.blocks.filter(b => b.category === 'Creative Colors')) {
    const [r, g, bl] = hex2rgb(b.color);
    const d = (r - tr) ** 2 + (g - tg) ** 2 + (bl - tb) ** 2;
    if (d < bd) { bd = d; best = b; }
  }
  return best;
};
const MONO_MAT = { code: 'game:rockpolished-whitemarble', name: 'Marble', color: '#c8cdcd' };

// material table for the whole build; index == material id (paint grid, voxels dump)
let MATS;
if (PAINT) {
  const paintMats = JSON.parse(fs.readFileSync(PAINT + '.json', 'utf8'));
  const paintBin = new Uint8Array(fs.readFileSync(PAINT + '.bin'));
  if (paintMats.C !== C) throw new Error(`paint grid is ${paintMats.C}^2 but block grid is ${C}^2 — rerun paint-map.py with --cols ${C}`);
  MATS = paintMats.mats.map(m => ({ code: m.code, name: m.code, color: m.color, rgb: m.rgb }));
  console.log(`paint: ${PAINT} (${C}^2 cols, ${new Set(paintBin).size} materials used, k=${paintMats.k})`);
} else if (MONO) {
  MATS = [{ code: MONO_MAT.code, name: 'marble', color: MONO_MAT.color, rgb: hex2rgb(MONO_MAT.color) }];
  console.log('mono material:', MONO_MAT.code);
} else {
  MATS = BANDS.map(b => { const m = nearestCreative(b.target); return { code: 'game:' + m.code, name: b.name, color: m.color, rgb: hex2rgb(m.color) }; });
  BANDS.forEach((b, i) => { for (let l = b.lo; l <= b.hi; l++) bandOfLevel[l] = i; });
  console.log('bands:'); MATS.forEach(m => console.log(`  ${m.name.padEnd(10)} ${m.code.padEnd(22)} ${m.color}`));
}
// colMat(k): material id per column, used by cells, dump and area histogram
let paintBinRef = null;
if (PAINT) {
  paintBinRef = new Uint8Array(fs.readFileSync(PAINT + '.bin'));
  if (FLIP || MX) {   // match the height mirrors: rows/cols reversed
    const pm = new Uint8Array(paintBinRef.length);
    for (let cy = 0; cy < C; cy++) for (let cx = 0; cx < C; cx++)
      pm[cy * C + cx] = paintBinRef[(FLIP ? C - 1 - cy : cy) * C + (MX ? C - 1 - cx : cx)];
    paintBinRef = pm;
  }
}
const colMatBase = (k) => PAINT ? paintBinRef[k] : (MONO ? 0 : bandOfLevel[levelOf[k]]);

/* --tags (v2.1): landform tags from the editor / legend pass override the
 * artwork-derived material per column. The tag grid is BUILD space (written
 * by apply-patches.js next to the merged heights) so it needs NO mirror, even
 * where heights/paint get flipped. Unmapped or unknown tag ids fall back to
 * the base material with a warning count. */
const ED = require('../editor/pure.js');
let tagBinRef = null, tagMatOf = null;
if (TAGS_BIN) {
  if (!PAINT) throw new Error('--tags needs --paint (tag materials resolve against the paint palette)');
  tagBinRef = new Uint8Array(fs.readFileSync(TAGS_BIN));
  if (tagBinRef.length !== C * C) throw new Error(`tags file ${TAGS_BIN}: ${tagBinRef.length} != ${C * C}`);
  const tagCfg = JSON.parse(fs.readFileSync(TAGS_CFG, 'utf8'));
  tagMatOf = new Int16Array(ED.TAGS.length).fill(-1);
  for (const t of ED.TAGS) {
    const e = (tagCfg.tags || []).find(x => x.name === t.name);
    if (!e) { console.log(`  tags: '${t.name}' has no material in ${TAGS_CFG} — falls back to paint bin`); continue; }
    const idx = MATS.findIndex(m => m.code === e.mat);
    if (idx < 0) throw new Error(`tags config: material '${e.mat}' for tag '${t.name}' is not in the paint palette`);
    tagMatOf[t.id] = idx;
  }
  const hist = {};
  let tot = 0;
  for (const v of tagBinRef) if (v !== 255) {
    tot++;
    const t = ED.tagById(v);
    hist[t ? t.name : 'tag' + v] = (hist[t ? t.name : 'tag' + v] || 0) + 1;
  }
  console.log(`tags: ${TAGS_BIN} — ${tot} tagged columns (${(100 * tot / (C * C)).toFixed(1)}%): ` +
    Object.entries(hist).map(([n, c]) => `${n}:${c}`).join(' '));
}
const colMat = (k) => {
  if (tagBinRef) {
    const t = tagBinRef[k];
    if (t !== 255 && tagMatOf[t] >= 0) return tagMatOf[t];
  }
  return colMatBase(k);
};

/* --refine: semantic height re-model driven by artwork terrain classes.
 * The STL relief is a coarse brightness-ish classification (22 terraces,
 * forests flattened, village paths elevated) — keep it as the macro base and
 * fix the quirks per class: water sinks, forest canopies rise, tan paths drop
 * below walls, dark roofs / white castle walls rise, and the top of the range
 * (Death Mountain) is amplified. Run with --vlevels 48 for headroom. */
const REFINE = has('--refine');
if (REFINE) {
  if (!PAINT) throw new Error('--refine needs --paint (classes come from the artwork)');
  let classBin = new Uint8Array(fs.readFileSync(PAINT + '-classes.bin'));
  if (FLIP || MX) {
    const cm = new Uint8Array(classBin.length);
    for (let cy = 0; cy < C; cy++) for (let cx = 0; cx < C; cx++)
      cm[cy * C + cx] = classBin[(FLIP ? C - 1 - cy : cy) * C + (MX ? C - 1 - cx : cx)];
    classBin = cm;
  }
  // class: 0 grass 1 forest 2 water 3 tan/path 4 dark 5 white 6 other
  /* CANONICAL 8-TIER TERRACE MODEL (player round 6: deduced from in-game
   * collision, one-way ledges, stairs and waterfall connections; ALBW's 3D
   * translation keeps every cliff tier ~1.5-2x Link tall -> ~27 voxels/tier
   * at our scale. NO smooth slopes: flat terraces, crisp cliff steps,
   * waterfall-tiered river. Magnitudes calibrated to the 0-20 spec table.)
   *
   *   L0 deep water / sub-surface   Lake Hylia main basin, river channels
   *   L1 shallow water / swamp      Great Swamp, river shallows
   *   L2 base valley ground         Hyrule Field, Kakariko, Haunted Grove,
   *                                 eastern lowlands - no internal cliffs
   *   L3 first-tier plateaus       castle courtyard & sanctuary, Lost Woods,
   *                                 Eastern Palace terrace, lake island
   *   L4 desert basin + upper rim   Desert of Mystery (walled, S/W ledge)
   *   L5 mountain gorge             Zora's Domain, waterfall headwaters
   *   L6 lower Death Mountain       above the N border of field + woods
   *   L7 upper DM & summit          Spectacle Rock, Tower of Hera ridge
   */
  const TSTEP = Math.max(8, Math.round((VLEV - 16) / 7)), TBASE = 4;  // voxels/tier, scales with V;
  // V=205 -> 27 vx/tier (ALBW proportion); V=104 -> 13 vx/tier (half-size build)
  const ss = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
  // artwork-canonical coords under any mirror combo
  const AX = (cx) => MX ? 1 - cx / C : cx / C;
  const AY = (cy) => FLIP ? cy / C : 1 - cy / C;
  function landTier(x, y, cls) {
    if (y < 0.09 && x > 0.30) return 7;                            // summit ridge
    if (y < 0.22 && x > 0.34 && x < 0.62) return 6;                // lower Death Mountain
    if (y < 0.28 && x >= 0.62) return 5;                           // Zora's gorge
    if (x < 0.34 && y < 0.34) return 3;                            // Lost Woods plateau
    if (y < 0.34) return 3 + Math.round(2 * ss((0.34 - y) / 0.22)); // N approach steps 3->5
    if (y > 0.72 && x > 0.5) return cls === 2 ? 2 : 3;             // lake shores / island L3
    if (cls === 1 && y > 0.52) return 1;                           // Great Swamp floor
    if (cls === 3 && x < 0.38 && y > 0.58) return 4;               // desert basin
    if (x > 0.40 && x < 0.58 && y > 0.40 && y < 0.56) return 3;    // castle courtyard
    if (x > 0.72 && y > 0.30 && y < 0.48) return 3;                // Eastern Palace terrace
    return 2;                                                      // base valley
  }
  const tierFor = (x, y, cls) => {
    if (cls !== 2) return landTier(x, y, cls);
    if (y < 0.28 && x >= 0.62) return 5;      // Zora's Domain pool sits AT L5
    if (y > 0.72 && x > 0.5) return 0;        // Lake Hylia main basin: deep
    return landTier(x, y, 0) - 1;             // shallows/rivers one tier down
  };
  // local STL texture (organic wiggle within terraces)
  const tArr = new Float32Array(C * C);
  for (let k = 0; k < C * C; k++) tArr[k] = tOf(colZ[k]);
  const tMean = new Float32Array(C * C);   // 5x5 box mean
  for (let cy = 0; cy < C; cy++) for (let cx = 0; cx < C; cx++) {
    let s = 0, n = 0;
    for (let dy = -2; dy <= 2; dy++) { const ny = cy + dy; if (ny < 0 || ny >= C) continue;
      for (let dx = -2; dx <= 2; dx++) { const nx = cx + dx; if (nx < 0 || nx >= C) continue;
        s += tArr[ny * C + nx]; n++; } }
    tMean[cy * C + cx] = s / n;
  }
  const hist = new Float64Array(7);
  const tierHist = new Float64Array(9);
  for (let cy = 0; cy < C; cy++) {
    const y = AY(cy);
    for (let cx = 0; cx < C; cx++) {
      const k = cy * C + cx, x = AX(cx), cls = classBin[k];
      const tier = tierFor(x, y, cls);
      tierHist[Math.max(0, Math.min(8, tier))]++;
      hist[cls]++;
      const wig = Math.max(-3, Math.min(3, (tArr[k] - tMean[k]) * 30)); // ±3 vox organic
      let h = TBASE + TSTEP * tier + wig;
      if (cls === 4 && tier < 6) h += 4;               // roofs sit on their terrace
      else if (cls === 5 && tier < 6) h += 7;          // castle walls / white ruins pop
      else if (cls === 1 && tier >= 3 && tier < 6) h += 2;  // light canopy on high woods
      if (cls === 5 && tier === 7) h = VLEV;            // snow summit cap
      heightOf[k] = Math.max(1, Math.min(VLEV, Math.round(h)));
    }
  }
  const f = (i) => (100 * hist[i] / (C * C)).toFixed(1);
  console.log(`  refine: CANONICAL 8-tier terrace model, ${TSTEP}vx/tier, V=${VLEV}` +
    ` (grass ${f(0)}, forest ${f(1)}, water ${f(2)}, tan ${f(3)}, dark ${f(4)}, white ${f(5)}, other ${f(6)})`);
  console.log('    tier area %: ' + [0, 1, 2, 3, 4, 5, 6, 7, 8].map(t =>
    `L${t} ${(100 * tierHist[t] / (C * C)).toFixed(1)}`).join(', '));
  console.log(`    L0=${TBASE}vx L1=${TBASE + TSTEP} L2=${TBASE + 2 * TSTEP} L3=${TBASE + 3 * TSTEP}` +
    ` L4=${TBASE + 4 * TSTEP} L5=${TBASE + 5 * TSTEP} L6=${TBASE + 6 * TSTEP} L7=${TBASE + 7 * TSTEP}vx`);

  /* shore + swamp ramps REMOVED for the canonical model: one-way ledge
   * cliffs ARE the intended aesthetic (ALBW terraces) — water sits exactly
   * one tier below its surroundings, the swamp floor one tier below the
   * valley. Paths still carve flush within their terrace. */

  /* path carve: the artwork's tan (paths/dirt) got HIGH heights from the STL's
   * brightness classification, so village paths read as raised causeways above
   * the fields ("still high walls" feedback). Correct topology is
   * field == path < house. Carve every tan column that can see non-tan,
   * non-water terrain within radius CR down to that terrain's minimum — thin
   * paths become flush with the fields they cross; broad dirt regions
   * (desert interiors, big plazas) are untouched (no terrain in range). */
  const CR = 4;
  let carved = 0;
  for (let cy = 0; cy < C; cy++) {
    for (let cx = 0; cx < C; cx++) {
      const k = cy * C + cx;
      if (classBin[k] !== 3) continue;                       // tan only
      let minH = Infinity;
      for (let dy = -CR; dy <= CR; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= C) continue;
        for (let dx = -CR; dx <= CR; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= C) continue;
          const nk = ny * C + nx;
          const cls = classBin[nk];
          if (cls === 2 || cls === 3) continue;              // skip water + other tan
          if (heightOf[nk] < minH) minH = heightOf[nk];
        }
      }
      if (minH !== Infinity && heightOf[k] > minH) {
        heightOf[k] = minH;
        carved++;
      }
    }
  }
  console.log(`  path carve: ${carved} tan columns sunk to local terrain minimum (${(carved / (C * C) * 100).toFixed(1)}% of map)`);
}

/* -------------------------------------------- 5. cells -> cuboids/payload */
console.log(`building ${BLOCKS}x${L}x${BLOCKS} box, ${C}x${C} columns, V=${VLEV} ...`);
const ORD3 = [[2, 1, 0], [0, 1, 2], [1, 2, 0]];
const cells = [];            // {x,y,z,cuboids,matIds,matCodes}
const plainCells = new Map();   // "x,y,z" -> runtime id (fully-solid single-material cells
                                // become plain blocks: no chiselled BE, ~0 payload)
let ops = 0, maxSlot = 0, remappedCols = 0, reducedBlocks = 0;
const matArea = new Float64Array(MATS.length);
const code2rgb = new Map(MATS.map(m => [m.code, m.rgb]));
const W_RGB = [0.30, 0.59, 0.11];
const rgbDist = (a, b) => W_RGB[0] * (a[0] - b[0]) ** 2 + W_RGB[1] * (a[1] - b[1]) ** 2 + W_RGB[2] * (a[2] - b[2]) ** 2;

for (let bz = 0; bz < BLOCKS; bz++) {
  for (let bx = 0; bx < BLOCKS; bx++) {
    for (let l = 0; l < L; l++) {
      // per-block-layer material counts (column-weighted)
      const cntMat = new Map();
      let any = false;
      for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
        const k = (bz * 16 + z) * C + (bx * 16 + x);
        if (heightOf[k] <= l * 16) continue;
        any = true;
        if (l === 0) matArea[colMat(k)] += 1;
        const code = MATS[colMat(k)].code;
        cntMat.set(code, (cntMat.get(code) || 0) + 1);
      }
      if (!any) continue;
      // <=16 distinct codes: keep top 15 by count, remap the rest to nearest kept
      let codes = [...cntMat.keys()];
      let remap = null;
      if (codes.length > 16) {
        reducedBlocks++;
        codes = codes.sort((a, b) => cntMat.get(b) - cntMat.get(a)).slice(0, 15);
        remap = new Map();
        const keptRgb = codes.map(c => code2rgb.get(c));
        for (const c of cntMat.keys()) {
          if (codes.includes(c)) continue;
          let best = 0, bd = 1e18;
          keptRgb.forEach((rgb, i) => { const d = rgbDist(code2rgb.get(c), rgb); if (d < bd) { bd = d; best = i; } });
          remap.set(c, codes[best]);
        }
      }
      const slotOf = new Map();
      const matIds = [], matCodes = [];
      const slotFor = (matIdx) => {
        let code = MATS[matIdx].code;
        if (remap && remap.has(code)) { remappedCols++; code = remap.get(code); }
        let s = slotOf.get(code);
        if (s === undefined) {
          s = slotOf.size; slotOf.set(code, s);
          matCodes.push(code);
          matIds.push(2 + MATS.findIndex(m => m.code === code));
        }
        return s;
      };
      const vol = new Uint8Array(4096).fill(S.AIR);
      let filled = 0;
      for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
        const k = (bz * 16 + z) * C + (bx * 16 + x);
        const h = heightOf[k];
        const g1 = Math.min(h, (l + 1) * 16), g0 = l * 16;
        const slot = g1 > g0 ? slotFor(colMat(k)) : -1;
        for (let g = g0; g < g1; g++) {
          vol[((g - l * 16) * 16 + z) * 16 + x] = slot;
          filled++;
        }
      }
      if (filled === 0) continue;
      if (filled === 4096 && slotOf.size === 1) {
        // fully-solid single-material cell -> plain block (its own runtime id)
        plainCells.set(bx + ',' + l + ',' + bz, matIds[vol[0]]);
        continue;
      }
      if (slotOf.size > 16) throw new Error(`block ${bx},${l},${bz}: ${slotOf.size} materials > 16 after reduction`);
      const cuboids = S.mergeBest(vol, ORD3);
      ops += cuboids.length;
      cells.push({ x: bx, y: l, z: bz, cuboids, matIds, matCodes });
      if (slotOf.size > maxSlot) maxSlot = slotOf.size;
    }
  }
}
console.log(`  ${cells.length} block entities, ${ops} cuboid ops (${(ops / cells.length).toFixed(1)}/BE), max ${maxSlot} materials/block` +
  (reducedBlocks ? `, ${reducedBlocks} blocks color-reduced (>16), ${remappedCols} column re-colors` : ''));

/* --------------------------------------------------- 6. schematic writing */
const CODES = { '0': 'game:air', '1': 'game:chiseledblock' };
const usedIds = new Set();
for (const c of cells) for (const id of c.matIds) usedIds.add(id);
for (const id of usedIds) CODES[String(id)] = MATS[id - 2].code;

/* plain payload mode: strip the acVoxelChisel* bookkeeping string arrays
 * (3 x #materials x ~42 chars dominate every BE at ~1.75 KB). The plain
 * schema (pos/materials/cuboids/AO flags) matches half of all real game
 * chiseled-block exports per the codec notes. Untested in-game write variant:
 * shipped alongside, not instead of, the proven acVoxel format. */
const PLAIN = has('--plain');
const plainA85 = (fullA85) => {
  const tree = S.readTree(S.a85decode(fullA85));
  const trimmed = tree.filter(e => !String(e.k).startsWith('acVoxelChisel'));
  return S.a85encode(S.writeTree(trimmed));
};
const bePayload = (x, y, z, matIds, matCodes, cuboids) => {
  const full = S.a85encode(S.chiselBlockEntity(x, y, z, matIds, matCodes, cuboids));
  return PLAIN ? plainA85(full) : full;
};

function buildSchematic(subset, plainMap) {
  const entities = {}, blockIds = [], indices = [];
  const byPos = new Map(subset.map(c => [c.x + ',' + c.y + ',' + c.z, c]));
  for (let y = 0; y < L; y++) for (let z = 0; z < BLOCKS; z++) for (let x = 0; x < BLOCKS; x++) {
    const key = x | (z << 10) | (y << 20);
    indices.push(key);
    const pkey = x + ',' + y + ',' + z;
    const pid = plainMap.get(pkey);
    if (pid !== undefined) { blockIds.push(pid); continue; }
    const cell = byPos.get(pkey);
    if (!cell) { blockIds.push(0); continue; }
    blockIds.push(1);
    entities[String(key)] = bePayload(x, y, z, cell.matIds, cell.matCodes, cell.cuboids);
  }
  return {
    GameVersion: '1.22.7', SizeX: BLOCKS, SizeY: L, SizeZ: BLOCKS,
    BlockCodes: CODES, ItemCodes: {}, Indices: indices, BlockIds: blockIds,
    DecorIndices: [], DecorIds: [], BlockEntities: entities, Entities: [],
    ReplaceMode: 2, EntranceRotation: -1, OriginalPos: { X: 0, Z: 0, InternalY: 0 },
  };
}
if (PARTS && plainCells.size) throw new Error('parts mode cannot carry plain cells — rebuild with --noparts');

fs.mkdirSync(outDir, { recursive: true });
const singlePath = path.join(outDir, `${NAME}-${BLOCKS}.json`);
fs.writeFileSync(singlePath, JSON.stringify(buildSchematic(cells, plainCells)));
console.log(`  ${path.basename(singlePath)}: ${cells.length} chiselled + ${plainCells.size} plain BEs, ${(fs.statSync(singlePath).size / 1048576).toFixed(2)} MiB`);

/* parts: same full box per part, ordered y,z,x, budget 165 KiB payload */
if (PARTS) {
  const payload = cells.map(c => S.a85encode(
    S.chiselBlockEntity(c.x, c.y, c.z, c.matIds, c.matCodes, c.cuboids)));
  let overhead = 210;
  for (let y = 0; y < L; y++) for (let z = 0; z < BLOCKS; z++) for (let x = 0; x < BLOCKS; x++)
    overhead += String(x | (z << 10) | (y << 20)).length + 3;
  const BUDGET = 165 * 1024 - overhead;
  if (BUDGET < 20 * 1024) console.log(`  ! box overhead ${(overhead / 1024).toFixed(0)}KiB leaves only ${(BUDGET / 1024).toFixed(0)}KiB payload per part — parts get inefficient at this box size`);
  const order = cells.map((c, i) => i).sort((a, b) =>
    cells[a].y - cells[b].y || cells[a].z - cells[b].z || cells[a].x - cells[b].x);
  const groups = []; let cur = [], bytes = 0;
  for (const i of order) {
    const add = payload[i].length + String(cells[i].x | (cells[i].z << 10) | (cells[i].y << 20)).length + 6;
    if (cur.length && bytes + add > BUDGET) { groups.push(cur); cur = []; bytes = 0; }
    cur.push(i); bytes += add;
  }
  if (cur.length) groups.push(cur);
  let over = 0;
  groups.forEach((g, gi) => {
    const set = new Set(g);
    const part = buildSchematic(cells.filter((c, i) => set.has(i)));
    const file = path.join(outDir, `${NAME}-${BLOCKS}-part${String(gi + 1).padStart(2, '0')}of${String(groups.length).padStart(2, '0')}.json`);
    fs.writeFileSync(file, JSON.stringify(part));
    const sz = fs.statSync(file).size;
    if (sz > 200 * 1024) over++;
    console.log(`  ${path.basename(file)}: ${g.length} BEs, ${(sz / 1024).toFixed(0)} KiB${sz > 200 * 1024 ? '  *** OVER 200KiB CLIENT CAP ***' : ''}`);
  });
  if (over) console.log(`  *** ${over} parts over the cap`);
}

/* ------------------------------------------------------------- 7. extras */
if (VOXELS) {
  // global material id + 1 per voxel, 0 = air; layout (vy*VX+vx)*VZ+vz
  const dump = new Uint8Array(C * VLEV * C);
  for (let cz = 0; cz < C; cz++) for (let cx = 0; cx < C; cx++) {
    const k = cz * C + cx, m = colMat(k), h = heightOf[k];
    for (let g = 0; g < h; g++) dump[(g * C + cx) * C + cz] = m + 1;
  }
  const bin = path.join(outDir, `${NAME}-${BLOCKS}-voxels.bin`);
  const palette = {};
  MATS.forEach((m, i) => { palette[i + 1] = m.rgb; });
  fs.writeFileSync(bin, Buffer.from(dump));
  fs.writeFileSync(bin.replace('.bin', '.json'), JSON.stringify({ VX: C, VY: VLEV, VZ: C, palette }));
  // final intended per-column heights (build space) — verification ground truth
  const hbin = path.join(outDir, `${NAME}-${BLOCKS}-heights.bin`);
  fs.writeFileSync(hbin, Buffer.from(heightOf));
  console.log(`  ${path.basename(bin)} + header + ${path.basename(hbin)}`);
}
console.log('  material area share (bottom layer):');
const shares = MATS.map((m, i) => [m, matArea[i]]).sort((a, b) => b[1] - a[1]);
for (const [m, a] of shares) if (a > 0) console.log(`    ${m.code.padEnd(48)} ${m.color}  ${(100 * a / (C * C)).toFixed(1)}%`);