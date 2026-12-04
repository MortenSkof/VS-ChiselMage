#!/usr/bin/env node
'use strict';
/* extract-chunk-voxels.js — slice one 256x256-column chunk out of a full-map
 * voxels.bin dump for cheap preview renders.
 *   node tools/extract-chunk-voxels.js <map-voxels.bin> <header.json> <row> <col> <outPrefix>
 * voxels.bin layout (make-terrain-map.js): dump[(g*C+cx)*C+cz], C=1024.
 */
const fs = require('fs');
const [, , binPath, hdrPath, row, col, outPrefix] = process.argv;
const hdr = JSON.parse(fs.readFileSync(hdrPath, 'utf8'));
const C = hdr.VX;                       // 1024 full-map columns
const VY = hdr.VY, palette = hdr.palette;
if (!binPath || row === undefined) { console.error('usage: extract-chunk-voxels.js <voxels.bin> <header.json> <row> <col> <outPrefix>'); process.exit(2); }
const CH = 256, ox = col * CH, oy = row * CH;
const vox = new Uint8Array(fs.readFileSync(binPath));
const out = new Uint8Array(CH * VY * CH);
for (let g = 0; g < VY; g++) for (let x = 0; x < CH; x++) for (let z = 0; z < CH; z++) {
  const v = vox[(g * C + ox + x) * C + oy + z];
  if (v) out[(g * CH + x) * CH + z] = v;
}
fs.writeFileSync(outPrefix + '.bin', Buffer.from(out));
fs.writeFileSync(outPrefix + '.json', JSON.stringify({ VX: CH, VY, VZ: CH, palette }));
console.log(`${outPrefix}.bin ${CH}x${VY}x${CH}`);
