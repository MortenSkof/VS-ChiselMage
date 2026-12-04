#!/usr/bin/env node
/* Round-trip verification for terrain-map schematics.
 *
 *   node tools/verify-terrain-map.js <single.json> <partDirPrefix> <panel.stl> [paintPrefix]
 *
 * With paintPrefix (paint-<C>.bin/.json): the expected top material per column
 * is MATS[paint[k]].code (assumes no >16 color reduction in that block; blocks
 * that would reduce are detected and skipped with a warning).
 *
 * Checks:
 *  1. every BlockEntity payload decodes (a85 -> AttributeTree), pos keys match,
 *     every materials id resolves through BlockCodes, cuboid invariants
 *  2. column shape: filled voxels per column are contiguous from y=0 (relief)
 *  3. union of all parts == single file (cells, voxel volumes by resolved code)
 *  4. every part under the 200 KiB client cap
 *  5. independent STL cross-check: re-sample column heights (box-mean over the
 *     cell raster, same quantiser) -> assert per-column top voxel height and
 *     material band; plus bilinear-at-centre soft check of the sampler
 *  6. BlockCodes exist in the shipped palette (creativeblock domain check)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../js/schematic.js');

const [singlePath, partPrefix, stlPath, paintPrefix] = process.argv.slice(2);
const NOPARTS = process.argv.includes('--noparts');
const HEIGHTS = (process.argv.indexOf('--heights') > 0)
  ? process.argv[process.argv.indexOf('--heights') + 1] : null;
// HEIGHTS: generator's dumped intended height grid (build space); expected
// column heights then come from that file (needed for --refine builds, where
// the shore-ramp BFS makes per-column recomputation from the STL impossible)
const FLIP = !process.argv.includes('--noflip');   // generator default: ON
const MX = process.argv.includes('--mirrorx');      // generator default: OFF
                                                   // (player-confirmed 2026-12-04:
                                                   // artwork-canonical is correct)
let PAINT = null;
if (paintPrefix) {
  const pj = JSON.parse(fs.readFileSync(paintPrefix + '.json', 'utf8'));
  let pb = new Uint8Array(fs.readFileSync(paintPrefix + '.bin'));
  if (FLIP || MX) {
    const m = new Uint8Array(pb.length);
    for (let cy = 0; cy < pj.C; cy++) for (let cx = 0; cx < pj.C; cx++)
      m[cy * pj.C + cx] = pb[(FLIP ? pj.C - 1 - cy : cy) * pj.C + (MX ? pj.C - 1 - cx : cx)];
    pb = m;
  }
  PAINT = { C: pj.C, mats: pj.mats, bin: pb };
}

function load(p) {
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const cells = new Map();
  for (const [key, payload] of Object.entries(j.BlockEntities)) {
    const tree = S.readTree(S.a85decode(payload));
    const d = S.treeDict(tree);
    const packed = Number(key);
    const x = packed & 1023, z = (packed >> 10) & 1023, y = (packed >> 20) & 1023;
    if (d.posx !== x || d.posy !== y || d.posz !== z)
      throw new Error(`pos mismatch in ${p}: key ${key} vs ${d.posx},${d.posy},${d.posz}`);
    for (const c of d.cuboids) {
      const u = S.unpackCuboid(c);
      for (const [a, b] of [[u.x1, u.x2], [u.y1, u.y2], [u.z1, u.z2]])
        if (a < 0 || b > 15 || a > b) throw new Error(`bad cuboid ${JSON.stringify(u)} in ${p}@${key}`);
      if (u.mat >= d.materials.length) throw new Error(`slot ${u.mat} >= materials in ${p}@${key}`);
    }
    const vol = S.decodeVoxels(d.cuboids);
    const codes = d.materials.map(id => j.BlockCodes[String(id)]);
    if (codes.some(c => !c)) throw new Error(`unresolved material id in ${p}@${key}: ${d.materials}`);
    cells.set(`${x},${y},${z}`, { vol, cuboids: d.cuboids, codes });
  }
  // plain cells: fully-solid single-material blocks with no BlockEntity
  const plains = [];
  for (let i = 0; i < j.BlockIds.length; i++) {
    const id = j.BlockIds[i];
    if (id < 2) continue;
    const packed = j.Indices[i];
    const x = packed & 1023, z = (packed >> 10) & 1023, y = (packed >> 20) & 1023;
    const code = j.BlockCodes[String(id)];
    if (!code) throw new Error(`plain block id ${id} not in BlockCodes in ${p}`);
    plains.push({ x, y, z, code });
  }
  let painted = 0;
  for (const id of j.BlockIds) if (id !== 0) painted++;
  if (painted !== cells.size + plains.length) throw new Error(`${p}: ${painted} painted BlockIds vs ${cells.size} BEs + ${plains.length} plains`);
  return { schem: j, cells, plains };
}

let fail = 0;
const single = load(singlePath);
const BLOCKS = single.schem.SizeX, L = single.schem.SizeY;
console.log(`single: box ${BLOCKS}x${L}x${BLOCKS}, ${single.cells.size} cells`);

/* 6. codes vs shipped palettes (vanilla 187 + MCBC mod colors) */
const pal = new Set();
for (const f of ['block-palette.json', 'block-palette-mcbc.json'])
  for (const b of require('../' + f).blocks) pal.add(b.code.includes(':') ? b.code : 'game:' + b.code);
pal.add('game:air'); pal.add('game:chiseledblock');
for (const code of Object.values(single.schem.BlockCodes))
  if (!pal.has(code)) { console.log(`  *** code not in palette: ${code}`); fail++; }
console.log('  palette check ok');

/* 2. column shape: contiguous fill from bottom + no stray voxel above top */
const CHISEL_IDS = new Set(); // x,z -> [h per column] reconstructed below
let badCol = 0;
const colTop = new Map(); // "x,z" (voxel coords) -> [layer] -> {h, topCode}
for (const [k, c] of single.cells) {
  const [x, y, z] = k.split(',').map(Number);
  for (let cz = 0; cz < 16; cz++) for (let cx = 0; cx < 16; cx++) {
    let h = 0, topSlot = 255;
    for (let cy = 15; cy >= 0; cy--) {
      const v = c.vol[(cy * 16 + cz) * 16 + cx];
      if (v !== 255) { h = cy + 1; topSlot = v; break; }
    }
    let holes = 0;
    for (let cy = 0; cy < h; cy++) if (c.vol[(cy * 16 + cz) * 16 + cx] === 255) holes++;
    if (holes) badCol++;
    const gx = x * 16 + cx, gz = z * 16 + cz;
    if (!colTop.has(`${gx},${gz}`)) colTop.set(`${gx},${gz}`, []);
    colTop.get(`${gx},${gz}`)[y] = { h, topCode: topSlot === 255 ? null : c.codes[topSlot] };
  }
}
// plain blocks occupy their full 16^3 cell: record them in colTop too
for (const p of single.plains) {
  for (let cz = 0; cz < 16; cz++) for (let cx = 0; cx < 16; cx++) {
    const key = `${p.x * 16 + cx},${p.z * 16 + cz}`;
    if (!colTop.has(key)) colTop.set(key, []);
    colTop.get(key)[p.y] = { h: 16, topCode: p.code };
  }
}
if (badCol) { console.log(`  *** ${badCol} columns with holes`); fail++; }
else console.log('  column fill contiguous from bottom (no holes)');

/* 5. independent STL resample */
const buf = fs.readFileSync(stlPath);
const TRI = buf.readUInt32LE(80);
const X0 = buf.readFloatLE(84 + 12), Y0 = buf.readFloatLE(84 + 16);
const Q = 20;
const nodes = new Map();
for (let i = 0; i < TRI; i++) {
  const b = 84 + i * 50;
  for (let v = 0; v < 3; v++) {
    const o = b + 12 + v * 12;
    const u = Math.round((buf.readFloatLE(o) - X0) * Q), w = Math.round((buf.readFloatLE(o + 4) - Y0) * Q);
    if (u < 0 || w < 0 || u % 4 !== 0 || w % 4 !== 0) continue;
    const kk = u + w * 65536, z = buf.readFloatLE(o + 8);
    const old = nodes.get(kk);
    if (old === undefined || z > old) nodes.set(kk, z);
  }
}
let umin = 1e9, umax = -1e9, wmin = 1e9, wmax = -1e9;
for (const k of nodes.keys()) {
  const u = k % 65536, w = (k - u) / 65536;
  if (u < umin) umin = u; if (u > umax) umax = u;
  if (w < wmin) wmin = w; if (w > wmax) wmax = w;
}
const GX = umax / 4 + 1, GZ = wmax / 4 + 1;
const nz = new Float32Array(GX * GZ);
for (let w = 0; w < GZ; w++) for (let u = 0; u < GX; u++)
  nz[w * GX + u] = nodes.get(u * 4 + w * 4 * 65536);
const NCX = GX - 1, NCZ = GZ - 1;
const raster = new Float32Array(NCX * NCZ);
for (let j = 0; j < NCZ; j++) for (let i = 0; i < NCX; i++)
  raster[j * NCX + i] = (nz[j * GX + i] + nz[j * GX + i + 1] + nz[(j + 1) * GX + i] + nz[(j + 1) * GX + i + 1]) / 4;

const C = BLOCKS * 16, VLEV = L * 16;   // V from the schematic itself
let heightsGrid = null;
if (HEIGHTS) {
  heightsGrid = new Uint8Array(fs.readFileSync(HEIGHTS));
  if (heightsGrid.length !== C * C) throw new Error(`heights grid ${heightsGrid.length} != C^2 ${C * C}`);
}
const BANDS = [
  { lo: 1, hi: 2, code: 'game:creativeblock-51' }, { lo: 3, hi: 3, code: 'game:creativeblock-13' },
  { lo: 4, hi: 6, code: 'game:creativeblock-9' }, { lo: 7, hi: 9, code: 'game:creativeblock-40' },
  { lo: 10, hi: 12, code: 'game:creativeblock-11' }, { lo: 13, hi: 15, code: 'game:creativeblock-4' },
  { lo: 16, hi: 17, code: 'game:creativeblock-2' }, { lo: 18, hi: 19, code: 'game:creativeblock-72' },
  { lo: 20, hi: 21, code: 'game:creativeblock-76' }, { lo: 22, hi: 22, code: 'game:creativeblock-79' },
];
const bandCode = (level) => { for (const b of BANDS) if (level >= b.lo && level <= b.hi) return b.code; };
if (PAINT && PAINT.C !== C)
  throw new Error(`paint grid ${PAINT.C}^2 != schematic grid ${C}^2`);
// would the block containing column (cx,cy) trigger >16 color reduction?
// (the strict material check is only exact when no reduction applies)
const blockCodesOf = new Map();   // "bx,bz" -> Set of codes in the block (bottom layer)
function paintWouldReduce(cx, cy, zs) {
  const bx = cx >> 4, bz = cy >> 4;
  const key = bx + ',' + bz;
  if (blockCodesOf.has(key)) return blockCodesOf.get(key).size > 16;
  const set = new Set();
  for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    const k = (bz * 16 + z) * C + (bx * 16 + x);
    set.add(PAINT.mats[PAINT.bin[k]].code);
  }
  blockCodesOf.set(key, set);
  return set.size > 16;
}

function boxMeanZ(cx, cy) {                    // same sampler as the generator
  const i0 = cx * NCX / C, i1 = (cx + 1) * NCX / C;
  const j0 = cy * NCZ / C, j1 = (cy + 1) * NCZ / C;
  const ii0 = Math.floor(i0), ii1 = Math.min(NCX, Math.ceil(i1));
  const jj0 = Math.floor(j0), jj1 = Math.min(NCZ, Math.ceil(j1));
  let sw = 0, sz = 0;
  for (let j = jj0; j < jj1; j++) {
    const hy = Math.min(j + 1, j1) - Math.max(j, j0); if (hy <= 0) continue;
    for (let i = ii0; i < ii1; i++) {
      const hx = Math.min(i + 1, i1) - Math.max(i, i0); if (hx <= 0) continue;
      const w = hx * hy; sw += w; sz += w * raster[j * NCX + i];
    }
  }
  return sz / sw;
}
function bilinearZ(cx, cy) {                   // independent soft check
  const fx = (cx + 0.5) / C * NCX - 0.5, fy = (cy + 0.5) / C * NCZ - 0.5;
  const i0 = Math.max(0, Math.min(NCX - 1, Math.floor(fx))), j0 = Math.max(0, Math.min(NCZ - 1, Math.floor(fy)));
  const tx = Math.max(0, Math.min(1, fx - i0)), ty = Math.max(0, Math.min(1, fy - j0));
  const z00 = raster[j0 * NCX + i0], z10 = raster[j0 * NCX + Math.min(NCX - 1, i0 + 1)];
  const z01 = raster[Math.min(NCZ - 1, j0 + 1) * NCX + i0], z11 = raster[Math.min(NCZ - 1, j0 + 1) * NCX + Math.min(NCX - 1, i0 + 1)];
  return (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
}
const ZMIN = 0.64, ZMAX = 2.32;
const tOf = (z) => Math.max(0, Math.min(1, (z - ZMIN) / (ZMAX - ZMIN)));
const HOf = (z) => Math.max(1, Math.min(VLEV, Math.round(tOf(z) * (VLEV - 1)) + 1));
const lvOf = (z) => Math.max(1, Math.min(22, Math.round(tOf(z) * 21) + 1));

/* --refine: replicate the generator's semantic height model */
const REFINE = process.argv.includes('--refine');
let classBin = null;
if (REFINE) {
  if (!PAINT) throw new Error('--refine needs the paintPrefix argument');
  classBin = new Uint8Array(fs.readFileSync(paintPrefix + '-classes.bin'));
  if (FLIP || MX) {
    const cm = new Uint8Array(classBin.length);
    for (let cy = 0; cy < PAINT.C; cy++) for (let cx = 0; cx < PAINT.C; cx++)
      cm[cy * PAINT.C + cx] = classBin[(FLIP ? PAINT.C - 1 - cy : cy) * PAINT.C + (MX ? PAINT.C - 1 - cx : cx)];
    classBin = cm;
  }
}
const refineT = (t, cls) =>
  cls === 2 ? t * 0.30 :
  cls === 3 ? Math.max(0, t * 0.72 - 0.02) :
  cls === 1 ? Math.min(1, t + 0.15) :
  cls === 4 ? Math.min(1, t * 1.10 + 0.02) :
  cls === 5 ? Math.min(1, t * 1.10 + 0.06) :
  t;
const drama = (t) => Math.min(1, t + Math.max(0, t - 0.55) * 1.3);
const HOfR = (z, cls) => Math.max(1, Math.min(VLEV, Math.round(drama(refineT(tOf(z), cls)) * (VLEV - 1)) + 1));

let strictMiss = 0, bandMiss = 0, softMiss = 0, checked = 0, skippedReduced = 0;
const RND = 12345;
for (let n = 0; n < 600; n++) {
  // pseudo-random spread columns
  const cx = ((n * 197 + 13) % 65521) % C, cy = ((n * 331 + 77) % 65519) % C;
  const key = `${cx},${cy}`;
  const layers = colTop.get(key);
  if (!layers) { strictMiss++; continue; }
  checked++;
  const my = FLIP ? C - 1 - cy : cy;         // generator mirrors panel rows/cols
  const mxc = MX ? C - 1 - cx : cx;          // for the build; sample source there
  const zs = boxMeanZ(mxc, my);
  const expH = HEIGHTS ? heightsGrid[cy * C + cx]
    : (REFINE ? HOfR(zs, classBin[cy * C + cx]) : HOf(zs));
  let expBand = bandCode(lvOf(zs));
  if (PAINT) {
    if (paintWouldReduce(cx, cy)) { expBand = null; skippedReduced++; }
    else expBand = PAINT.mats[PAINT.bin[cy * C + cx]].code;
  }
  let gotH = 0, topCode = null;
  for (let l = 0; l < L; l++) {           // layers fill contiguously from y=0
    const e = layers[l];
    if (!e || e.h === 0) continue;
    gotH += e.h;
    topCode = e.topCode;                   // last non-empty layer owns the surface
  }
  if (gotH !== expH) strictMiss++;
  else if (expBand !== null && topCode !== expBand) bandMiss++;
  if (!HEIGHTS) {   // soft bilinear sanity only meaningful when re-deriving from the STL
    const softZ = bilinearZ(mxc, my);
    const softH = REFINE ? HOfR(softZ, classBin[cy * C + cx]) : HOf(softZ);
    if (Math.abs(softH - expH) > 1) softMiss++;
  }
}
const checkedStr = checked;
console.log(`  STL cross-check: ${checkedStr} columns sampled, strict H mismatch: ${strictMiss} (${(100 * strictMiss / Math.max(1, checkedStr)).toFixed(2)}%), material mismatch on matched: ${bandMiss}, soft(bilinear) off-by->1: ${softMiss}${PAINT ? `, color-reduced blocks skipped: ${skippedReduced}` : ''}`);
if (strictMiss > 0.02 * checkedStr) { console.log('  *** strict mismatch > 2%'); fail++; }
if (bandMiss > 0.05 * checkedStr) { console.log('  *** band mismatch > 5% of matched'); fail++; }

/* 3+4. parts */
if (NOPARTS) {
  console.log('parts: skipped (--noparts)');
} else {
const partDir = path.dirname(partPrefix);
const partFiles = fs.readdirSync(partDir)
  .filter(f => f.startsWith(path.basename(partPrefix)) && f.endsWith('.json')).sort();
if (!partFiles.length) { console.log('no part files found'); process.exit(1); }
const union = new Map();
let maxSize = 0;
for (const f of partFiles) {
  const p = path.join(partDir, f);
  const bytes = fs.statSync(p).size; maxSize = Math.max(maxSize, bytes);
  if (bytes > 200 * 1024) { console.log(`  *** ${f} OVER 200 KiB`); fail++; }
  const part = load(p);
  if (part.schem.SizeX !== BLOCKS || part.schem.SizeY !== L) { console.log(`  *** ${f} box differs`); fail++; }
  for (const [k, c] of part.cells) {
    if (union.has(k)) { console.log(`  *** cell ${k} in two parts`); fail++; }
    union.set(k, c);
  }
}
console.log(`parts: ${partFiles.length} files, largest ${(maxSize / 1024).toFixed(0)} KiB, union ${union.size} cells`);
if (union.size !== single.cells.size) { console.log(`  *** cell count mismatch ${union.size} vs ${single.cells.size}`); fail++; }
let voxMismatch = 0, cubMismatch = 0;
for (const [k, c] of single.cells) {
  const u = union.get(k);
  if (!u) { console.log(`  *** missing in union: ${k}`); fail++; continue; }
  if (c.cuboids.length !== u.cuboids.length) { cubMismatch++; continue; }
  for (let i = 0; i < 4096; i++) {
    const a = c.vol[i] === 255 ? 255 : c.codes[c.vol[i]];
    const b = u.vol[i] === 255 ? 255 : u.codes[u.vol[i]];
    if (a !== b) { voxMismatch++; break; }
  }
}
if (cubMismatch) { console.log(`  *** ${cubMismatch} cells differ in cuboid count`); fail++; }
if (voxMismatch) { console.log(`  *** ${voxMismatch} cells differ voxel-wise (resolved codes)`); fail++; }
if (!fail) console.log('LOSSLESS: part union reproduces the single-file model exactly (resolved codes)');
else { console.log(`${fail} FAILURES`); process.exit(1); }
}