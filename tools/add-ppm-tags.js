#!/usr/bin/env node
'use strict';
/* add-ppm-tags.js — one-shot migration: inject v2.1 landform TAGS into an
 * existing legend-map.js patch by reading its class-map PPM (the legend RGB
 * colors ARE the class encoding). Patches written after 2026-12-05 already
 * carry tags; this is for the four woods chunks classified before the tag
 * channel existed.
 *
 *   node tools/add-ppm-tags.js <patch.json> <classes.ppm>
 *
 * Verifies the resulting tag counts against the patch notes' "canopy=30699,…"
 * summary so a stale/mismatched PPM cannot silently tag the wrong columns.
 */
const fs = require('fs');
const E = require('../editor/pure.js');

const [, , patchPath, ppmPath] = process.argv;
if (!patchPath || !ppmPath) {
  console.error('usage: node tools/add-ppm-tags.js <patch.json> <classes.ppm>');
  process.exit(2);
}

/* The PPM encodes classes via the legend-map.js LEGEND artwork colors, NOT
 * the TAGS chip colors. Keep in sync with tools/legend-map.js LEGEND — drift
 * is caught by the notes cross-check below, so a mismatch fails loudly. */
const LEGEND_RGB = [
  ['paths',  [72, 152, 72]],
  ['step',   [64, 120, 64]],
  ['trunks', [71, 72, 49]],
  ['canopy', [40, 98, 56]],
];
const BY_RGB = new Map(LEGEND_RGB.map(([name, rgb]) =>
  [rgb.join(','), E.tagByName(name).id]));   // string keys: arrays won't compare

const ppm = fs.readFileSync(ppmPath);
const m = /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(ppm.toString('latin1'));
if (!m) throw new Error(`${ppmPath}: not a P6 ppm`);
const W = +m[1], H = +m[2], off = m[0].length;
if (W !== E.CH || H !== E.CH) throw new Error(`${ppmPath}: ${W}x${H} != ${E.CH}x${E.CH}`);
if (ppm.length !== off + W * H * 3) throw new Error(`${ppmPath}: payload ${ppm.length - off} != ${W * H * 3}`);

const p = JSON.parse(fs.readFileSync(patchPath, 'utf8'));
if (p.version !== 1) throw new Error(`${patchPath}: version ${p.version}`);
if (p.tags && p.tagMask && p.taggedColumns > 0) {
  console.log(`${patchPath}: already tagged (${p.taggedColumns} cols) — nothing to do`);
  process.exit(0);
}
const mask = E.b64dec(p.mask);
const CH = E.CH;
const tags = new Uint8Array(CH * CH).fill(E.SENTINEL), tagMask = new Uint8Array(CH * CH);
const counts = {};
for (let k = 0; k < CH * CH; k++) {
  const o = off + k * 3;
  const id = BY_RGB.get(ppm[o] + ',' + ppm[o + 1] + ',' + ppm[o + 2]);
  if (id === undefined) continue;      // dimmed baseline background = unclassified
  tags[k] = id; tagMask[k] = 1;
  const name = E.tagById(id).name;
  counts[name] = (counts[name] || 0) + 1;
}
/* cross-check against the notes summary legend-map.js wrote */
const noteCounts = {};
for (const mm of (p.notes || '').matchAll(/(\w+)=(-?\d+)/g)) noteCounts[mm[1]] = +mm[2];
for (const [name, n] of Object.entries(noteCounts)) {
  if (E.tagByName(name) && counts[name] !== n)
    throw new Error(`${patchPath}: PPM says ${name}=${counts[name]} but notes say ${name}=${n} — refusing (stale/mismatched PPM?)`);
}
const tagged = tagMask.reduce((n, v) => n + (v ? 1 : 0), 0);
p.taggedColumns = tagged;
p.tags = E.b64enc(tags);
p.tagMask = E.b64enc(tagMask);
fs.writeFileSync(patchPath, JSON.stringify(p));
console.log(`${patchPath}: tagged ${tagged} columns — ` +
  Object.entries(counts).map(([n, c]) => `${n}=${c}`).join(', '));
