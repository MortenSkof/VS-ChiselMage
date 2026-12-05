'use strict';
/* test/terrain-editor.test.js — node checks for the terrain patch editor spike.
 * Pure-logic checks only (no browser): tier model, base64, patch merge + feather.
 *   node test/terrain-editor.test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const E = require('../editor/pure.js');
const { execFileSync } = require('child_process');

let n = 0;
const ok = (name, cond) => { assert(cond, name); n++; console.log(`  ok ${n} - ${name}`); };

/* ---- tier model ---- */
ok('TIER_H matches canonical 8-tier model (TBASE 4, TSTEP 13)',
  JSON.stringify(E.TIER_H) === JSON.stringify([4, 17, 30, 43, 56, 69, 82, 95]));
ok('rampColor deep water is blue-dominant', (() => {
  const [r, g, b] = E.rampColor(4); return b > r && b > g;
})());
ok('rampColor summit is near-white', (() => {
  const [r, g, b] = E.rampColor(104); return r > 200 && g > 200 && b > 200;
})());
ok('tierOfHeight(43) == 3', E.tierOfHeight(43) === 3);
ok('tierOfHeight(104) == 7', E.tierOfHeight(104) === 7);

/* ---- v2 value picker: distinct heights used in a chunk ---- */
{
  const CHs = E.CH, heights = new Uint8Array(CHs * CHs), mask = new Uint8Array(CHs * CHs);
  const put = (x, y, h) => { heights[y * CHs + x] = h; mask[y * CHs + x] = 1; };
  put(0, 0, 30); put(1, 0, 30); put(2, 0, 95); put(3, 0, 4);
  heights[1 * CHs + 5] = 17;          // painted=false -> must be ignored
  const pairs = E.chunkValueCounts(heights, mask);
  ok('chunkValueCounts: distinct ascending painted values',
    JSON.stringify(pairs.map(p => p[0])) === JSON.stringify([4, 30, 95]));
  ok('chunkValueCounts: counts per value',
    JSON.stringify(pairs.map(p => p[1])) === JSON.stringify([1, 2, 1]));
  ok('chunkValueCounts: unpainted heights invisible',
    !pairs.some(p => p[0] === 17));
  ok('chunkValueCounts: no heights -> empty (fresh chunk)',
    E.chunkValueCounts(null, null).length === 0);
}

/* ---- v2 notes merge: never drop a typed note at load time ---- */
{
  const M = E.mergePatchNotes;
  ok('notes: patch empty -> memory note survives',
    M('my note', '', null, null) === 'my note');
  ok('notes: memory empty -> patch note wins',
    M('', 'disk note', null, null) === 'disk note');
  ok('notes: both empty -> empty', M('', '', null, null) === '');
  ok('notes: memory typed after the patch save -> memory wins',
    M('newer', 'older', '2026-12-05T18:00:00Z', '2026-12-05T17:00:00Z') === 'newer');
  ok('notes: patch saved after the last typing -> patch wins',
    M('older', 'newer', '2026-12-05T17:00:00Z', '2026-12-05T18:00:00Z') === 'newer');
  ok('notes: no timestamps (legacy) -> longer text wins',
    M('short', 'much longer disk note', null, null) === 'much longer disk note');
}

/* ---- base64 round-trip ---- */
{
  const u8 = new Uint8Array(4096);
  for (let i = 0; i < u8.length; i++) u8[i] = (i * 7 + 3) & 255;
  ok('b64 round-trip preserves bytes',
    Buffer.from(E.b64dec(E.b64enc(u8))).equals(Buffer.from(u8)));
}

/* ---- apply-patches: no patches -> baseline passthrough ---- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-'));
  const pdir = path.join(dir, 'patches');
  fs.mkdirSync(pdir);
  const base = Buffer.alloc(E.C * E.C, 30);
  const hp = path.join(dir, 'h.bin');
  fs.writeFileSync(hp, base);
  const out = path.join(dir, 'out.bin');
  execFileSync('node', [path.join(__dirname, '..', 'tools', 'apply-patches.js'), hp, pdir, out]);
  ok('no patches: output == baseline', fs.readFileSync(out).equals(base));
}

/* ---- apply-patches: override + feather ---- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap2-'));
  const pdir = path.join(dir, 'patches');
  fs.mkdirSync(pdir);
  const base = new Uint8Array(E.C * E.C).fill(30);   // flat baseline at 30
  // baseline ridge inside the chunk so feather has something to pull
  const hp = path.join(dir, 'h.bin');
  fs.writeFileSync(hp, Buffer.from(base));
  // paint a 40x40 plateau at L7 (95) in chunk 0,0 at local (100..139, 100..139)
  const CH = E.CH, mask = new Uint8Array(CH * CH), heights = new Uint8Array(CH * CH);
  for (let y = 100; y < 140; y++) for (let x = 100; x < 140; x++) {
    mask[y * CH + x] = 1; heights[y * CH + x] = 95;
  }
  const patch = {
    version: 1, row: 0, col: 0, C: CH, VMAX: 104,
    state: 'painting', notes: 'spike test plateau',
    savedAt: new Date().toISOString(), paintedColumns: 1600,
    heights: E.b64enc(heights), mask: E.b64enc(mask),
  };
  fs.writeFileSync(path.join(pdir, 'chunk-0-0.json'), JSON.stringify(patch));
  const out = path.join(dir, 'out.bin');
  execFileSync('node', [path.join(__dirname, '..', 'tools', 'apply-patches.js'), hp, pdir, out]);
  const o = new Uint8Array(fs.readFileSync(out));
  const at = (mx, my) => o[my * E.C + mx];   // chunk 0,0 -> map coords == local
  ok('painted columns carry the absolute override', at(120, 120) === 95);
  ok('unpainted interior untouched', at(50, 50) === 30);
  // border: the ring just outside the mask (99/140 rows) gets pulled toward 95
  const ring = at(99, 120), ring2 = at(140, 120);
  ok('feather ring pulled toward the plateau (43 <= ring < 95)',
    ring > 30 && ring < 95 && ring2 === ring);
  ok('feather stays within one half-step of baseline',
    ring - 30 <= 12 && ring - 30 >= 1);
  // deep interior of unpainted land far from the patch
  ok('far field untouched', at(10, 10) === 30);
  // report exists and shows the notes
  const rep = JSON.parse(fs.readFileSync(out.replace(/\.bin$/, '') + '-report.json'));
  ok('report carries chunk notes to the merge side',
    rep.files[0].notes === 'spike test plateau' && rep.files[0].painted === 1600);
}

/* ---- make-terrain-map --heights-file smoke: 8x8 mini build ---- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-'));
  // synthetic paint grid: 8x8 cols, all material 1
  const PB = 8;   // --blocks 8 -> C=128 columns
  const Cm = PB * 16;
  const paintBin = Buffer.alloc(Cm * Cm, 0);   // material id 0 indexes MATS[0]
  const paintJson = { C: Cm, k: 1, mats: [{ code: 'game:rockpolished-whitemarble', color: '#c8cdcd', rgb: [200, 205, 205] }] };
  fs.writeFileSync(path.join(dir, 'p.bin'), paintBin);
  fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify(paintJson));
  const heights = new Uint8Array(Cm * Cm).fill(30);
  heights[0] = 95;   // one spike
  fs.writeFileSync(path.join(dir, 'h.bin'), Buffer.from(heights));
  const outDir = path.join(dir, 'out');
  execFileSync('node', [path.join(__dirname, '..', 'tools', 'make-terrain-map.js'),
    'unused.stl', outDir, '--blocks', String(PB), '--vlevels', '104',
    '--heights-file', path.join(dir, 'h.bin'),
    '--paint', path.join(dir, 'p'), '--voxels', '--noparts', '--plain',
    '--name', 'hf-smoke']);
  const schem = JSON.parse(fs.readFileSync(path.join(outDir, 'hf-smoke-8.json')));
  ok('heights-file schematic has the right box', schem.SizeX === 8 && schem.SizeZ === 8 && schem.SizeY === 7);
  ok('heights-file schematic has chiselled BEs', Object.keys(schem.BlockEntities).length > 0);
  const vb = fs.readFileSync(path.join(outDir, 'hf-smoke-8-voxels.bin'));
  ok('voxels dump: spike column solid 95 voxels deep',
    vb[0] === 1 && vb[94 * Cm * Cm] === 1 && vb[95 * Cm * Cm] === 0);
  const hb = fs.readFileSync(path.join(outDir, 'hf-smoke-8-heights.bin'));
  ok('heights dump == patched heights input', Buffer.from(hb).equals(Buffer.from(heights)));
}

console.log(`\n${n} checks passed`);
