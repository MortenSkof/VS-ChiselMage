#!/usr/bin/env node
'use strict';
/* make-demo-patch.js — synthesize a lake-chunk patch to smoke-test the full
 * patched-heights loop (apply-patches -> make-terrain-map --heights-file).
 * Writes out/zelda-map/patches/chunk-2-2.json + status.json.
 * DELETE before real sessions, or let Morten's edits overwrite it.
 */
const fs = require('fs');
const path = require('path');
const E = require('../editor/editor.js');

const CH = E.CH;
const outDir = path.join(__dirname, '..', 'out', 'zelda-map', 'patches');
fs.mkdirSync(outDir, { recursive: true });

// chunk 2,2 = build rows 512..767, cols 512..767 (Lake Hylia area)
const r = 2, c = 2;
const heights = new Uint8Array(CH * CH);
const mask = new Uint8Array(CH * CH);
// plateau: quarter of the chunk lifted to L3 terrace, rest shallow L1
for (let y = 60; y < 190; y++) for (let x = 60; x < 190; x++) {
  const k = y * CH + x;
  heights[k] = x + y < 250 ? E.TIER_H[3] : E.TIER_H[1];
  mask[k] = 1;
}
const patch = {
  version: 1, row: r, col: c, C: CH, VMAX: 104,
  state: 'awaiting-render',
  notes: 'DEMO PATCH (make-demo-patch.js): synthetic lake plateau. Replace with real painting.',
  savedAt: new Date().toISOString(),
  paintedColumns: [...mask].reduce((n, v) => n + (v ? 1 : 0), 0),
  heights: E.b64enc(heights), mask: E.b64enc(mask),
};
fs.writeFileSync(path.join(outDir, `chunk-${r}-${c}.json`), JSON.stringify(patch));
fs.writeFileSync(path.join(outDir, 'status.json'), JSON.stringify({
  version: 1, savedAt: new Date().toISOString(),
  chunks: { [`${r},${c}`]: { state: 'awaiting-render', notes: patch.notes } },
}, null, 1));
console.log(`demo patch written: ${outDir}/chunk-${r}-${c}.json (${patch.paintedColumns} cols)`);
