#!/usr/bin/env node
'use strict';
/* apply-patches.js — merge editor patches over the baseline heights.
 *
 *   node tools/apply-patches.js <heights.bin> <patchesDir> <out.bin> [--nofeather]
 *
 * Patch format (editor/terrain-editor.html writes these):
 *   { version:1, row, col, C:256, heights: b64(256*256), mask: b64(256*256),
 *     notes, state, paintedColumns,
 *     tags: b64(256*256), tagMask: b64(256*256), taggedColumns }   // v2.1, optional
 * mask[k]=1 -> absolute override; mask=0 -> keep baseline byte.
 * tagMask[k]=1 -> landform tag (TAGS id, 255=none) at that column; tags drive
 * MATERIAL choice at render (make-terrain-map --tags). Written next to the
 * heights as <out>-tags.bin (same grid, 255 = untagged).
 *
 * Feather (default on): a column just OUTSIDE the painted mask that borders an
 * override gets at most one TSTEP=13 half-step pulled toward the override —
 * softens cliff seams where a painted plateau meets untouched relief without
 * ever touching columns the user did not paint. --nofeather keeps borders hard.
 */
const fs = require('fs');
const path = require('path');
const E = require('../editor/pure.js');   // shared TAGS vocabulary (names for the report)

const [, , heightsPath, patchesDir, outPath] = process.argv;
const FEATHER = !process.argv.includes('--nofeather');
const C = 1024, CH = 256, NCHUNK = 4;
const TSTEP = 13;
if (!heightsPath || !patchesDir || !outPath) {
  console.error('usage: node tools/apply-patches.js <heights.bin> <patchesDir> <out.bin> [--nofeather]');
  process.exit(2);
}
const b64dec = (str) => {
  const s = Buffer.from(str, 'base64');
  return new Uint8Array(s.buffer, s.byteOffset, s.byteLength);
};

const base = new Uint8Array(fs.readFileSync(heightsPath));
if (base.length !== C * C) throw new Error(`heights ${base.length} != ${C * C}`);
const out = base.slice();
const tagOut = new Uint8Array(C * C).fill(255);   // v2.1 tag channel (255 = none)
let anyTags = false;

const files = fs.readdirSync(patchesDir).filter(f => /^chunk-\d+-\d+\.json$/.test(f));
if (!files.length) { console.log('no patches found — output == baseline'); }
const report = [];
for (const f of files.sort()) {
  const p = JSON.parse(fs.readFileSync(path.join(patchesDir, f), 'utf8'));
  if (p.version !== 1) throw new Error(`${f}: version ${p.version}`);
  const { row, col } = p;
  const heights = b64dec(p.heights), mask = b64dec(p.mask);
  if (heights.length !== CH * CH || mask.length !== CH * CH)
    throw new Error(`${f}: payload ${heights.length}/${mask.length} != ${CH * CH}`);
  const oy = row * CH, ox = col * CH;
  let painted = 0, changed = 0, dmin = 0, dmax = 0;
  for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
    const k = y * CH + x;
    if (!mask[k]) continue;
    const g = (oy + y) * C + ox + x;
    if (out[g] !== heights[k]) {
      const d = heights[k] - out[g];
      dmin = Math.min(dmin, d); dmax = Math.max(dmax, d);
      out[g] = heights[k]; changed++;
    }
    painted++;
  }
  // v2.1 tag channel: merge tagged columns into the map-wide tag grid
  let tagged = 0;
  const tagHist = {};
  if (p.tagMask) {
    const tm = b64dec(p.tagMask), tg = b64dec(p.tags);
    if (tm.length !== CH * CH || tg.length !== CH * CH)
      throw new Error(`${f}: tag payload ${tm.length}/${tg.length} != ${CH * CH}`);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
      const k = y * CH + x;
      if (!tm[k]) continue;
      tagOut[(oy + y) * C + ox + x] = tg[k];
      const name = E.tagById(tg[k]) ? E.tagById(tg[k]).name : 'tag' + tg[k];
      tagHist[name] = (tagHist[name] || 0) + 1;
      tagged++; anyTags = true;
    }
  }
  report.push({ file: f, chunk: `${row},${col}`, painted, changed,
                tagged, tags: tagHist,
                state: p.state, notes: (p.notes || '').trim(),
                notesLen: (p.notes || '').trim().length });
  console.log(`${f}: chunk ${row},${col} painted=${painted} changed=${changed}` +
    (changed ? ` delta ${dmin}..${dmax} vox` : ' (no-op)') +
    (tagged ? ` tagged=${tagged} (${Object.entries(tagHist).map(([n, c]) => n + ':' + c).join(' ')})` : '') +
    (p.notes && p.notes.trim() ? `\n  notes: ${p.notes.trim()}` : ''));
}

/* border feather: outside columns adjacent to overrides, pull one half-step */
if (FEATHER) {
  let feathered = 0;
  // painted mask over the whole map, from the patches
  const pm = new Uint8Array(C * C);
  for (const f of files) {
    const p = JSON.parse(fs.readFileSync(path.join(patchesDir, f), 'utf8'));
    const mask = b64dec(p.mask), oy = p.row * CH, ox = p.col * CH;
    for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++)
      if (mask[y * CH + x]) pm[(oy + y) * C + ox + x] = 1;
  }
  const PULL = TSTEP - 1;   // never re-create a full tier step as feather
  const res = out.slice();
  for (let z = 0; z < C; z++) for (let x = 0; x < C; x++) {
    const k = z * C + x;
    if (pm[k]) continue;
    let hasNb = false, toward = 0;
    for (const [dz, dx] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const nz = z + dz, nx = x + dx;
      if (nz < 0 || nx < 0 || nz >= C || nx >= C) continue;
      const nk = nz * C + nx;
      if (!pm[nk]) continue;
      hasNb = true;
      const d = out[nk] - out[k];
      if (Math.abs(d) > toward) toward = d;   // strongest pull wins
    }
    if (!hasNb || Math.abs(toward) <= TSTEP) continue;
    res[k] = Math.max(1, Math.min(104, out[k] + Math.sign(toward) * PULL));
    feathered++;
  }
  out.set(res);
  console.log(`feather: ${feathered} border columns pulled one half-step toward painted terrain`);
} else console.log('feather: off (--nofeather)');

fs.writeFileSync(outPath, Buffer.from(out));
if (anyTags) {
  const tagPath = outPath.replace(/\.bin$/, '') + '-tags.bin';
  fs.writeFileSync(tagPath, Buffer.from(tagOut));
  const tagCols = tagOut.reduce((n, v) => n + (v !== 255 ? 1 : 0), 0);
  console.log(`tags: ${tagCols} tagged columns -> ${path.basename(tagPath)}`);
}
const diff = out.reduce((n, v, i) => n + (v !== base[i] ? 1 : 0), 0);
console.log(`${path.basename(outPath)}: ${diff} columns differ from baseline ` +
  `(${(100 * diff / (C * C)).toFixed(2)}%)`);
fs.writeFileSync(outPath.replace(/\.bin$/, '') + '-report.json',
  JSON.stringify({ files: report, feathered: FEATHER, diffColumns: diff }, null, 1));
