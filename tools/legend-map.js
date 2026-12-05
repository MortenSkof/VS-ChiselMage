#!/usr/bin/env node
'use strict';
/* legend-map.js — classify artwork colors into the player's height legend and
 * emit a refined patch for one chunk.
 *
 *   node tools/legend-map.js <artwork1024.png> <row> <col> <outPatch.json> \
 *        [--existing patch.json] [--maxdist N] [--name str]
 *
 * Woods legend (player chat, 2026-12-05):
 *   light/medium green  #489848  -> 30  walkable forest floor + paths
 *   slightly darker gr. #407840  -> 34  unwalkable small cliff step
 *   brown/olive trunks  #474831  -> 36  hollow trees laid flat, crossable
 *   dark green canopy   #285f38  -> 42  tree canopy (player: 42, just under L3)
 *
 * A column is painted when its artwork color is within --maxdist of a legend
 * entry; otherwise untouched (baseline stays). A 3x3 majority filter removes
 * single-column jaggies (straightening/rounding in the player's sense).
 * Writes <outPatch> + a class-map PPM next to it for preview.
 */
const fs = require('fs');
const { execFileSync } = require('child_process');
const E = require('../editor/pure.js');

const [, , artPath, rowS, colS, outPath] = process.argv;
const row = +rowS, col = +colS;
if (!artPath || Number.isNaN(row) || !outPath) {
  console.error('usage: legend-map.js <artwork1024.rgb> <row> <col> <out.json> [--existing patch.json] [--maxdist N] [--name str]');
  process.exit(2);
}
const num = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? +process.argv[i + 1] : d; };
const str = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const MAXDIST = num('--maxdist', 60);
/* --mask x0,y0,x1,y1 in MAP coords (1024 grid): the legend palette is shared
 * with Hyrule Field (#489848 IS field grass too) and the swamp — color alone
 * cannot separate regions, so classification is restricted to the region rect */
const maskArg = str('--mask', null);
const MASK = maskArg ? maskArg.split(',').map(Number) : null;
if (maskArg && MASK.length !== 4) throw new Error('--mask needs x0,y0,x1,y1 map coords');

const LEGEND = [
  { name: 'paths',    rgb: [72, 152, 72],  h: 30, tag: 'paths' },
  { name: 'step',     rgb: [64, 120, 64],  h: 34, tag: 'step' },
  { name: 'trunks',   rgb: [71, 72, 49],   h: 36, tag: 'trunks' },
  { name: 'canopy',   rgb: [40, 98, 56],   h: 42, tag: 'canopy' },
];

/* --- artwork sample: raw RGB file (PIL-decoded, no canvas dependency) --- */
if (artPath.endsWith('.png')) throw new Error('pass the raw RGB dump (artwork-1024.rgb), not a png');
const raw = fs.readFileSync(artPath);
if (raw.length !== E.C * E.C * 3) throw new Error(`rgb dump ${raw.length} != ${E.C * E.C * 3} — regenerate with artwork-1024.rgb from artwork-1024.png`);
const px = (x, y) => { const i = (y * E.C + x) * 3; return [raw[i], raw[i + 1], raw[i + 2]]; };

(async () => {
  const CH = E.CH, oy = row * CH, ox = col * CH;
  const cls = new Int16Array(CH * CH).fill(-1);   // legend index or -1
  let classified = 0;
  for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
    const mx = ox + x, my = oy + y;
    if (MASK && (mx < MASK[0] || my < MASK[1] || mx >= MASK[2] || my >= MASK[3])) continue;
    const [r, g, b] = px(mx, my);
    let bi = -1, bd = MAXDIST * MAXDIST;
    for (let i = 0; i < LEGEND.length; i++) {
      const L = LEGEND[i].rgb;
      const dd = (r - L[0]) ** 2 + (g - L[1]) ** 2 + (b - L[2]) ** 2;
      if (dd < bd) { bd = dd; bi = i; }
    }
    if (bi >= 0) { cls[y * CH + x] = bi; classified++; }
  }

  /* 3x3 majority cleanup: a classified column whose >=6 of 8 neighbors agree
   * on a DIFFERENT class is switched (straightens edges, rounds corners,
   * kills single-column speckle). Unclassified columns with >=6 agreeing
   * classified neighbors join them (fills pinholes). */
  const cls2 = Int16Array.from(cls);
  for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
    const k = y * CH + x;
    const nb = {};
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dy && !dx) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= CH || ny >= CH) continue;
      const c = cls[ny * CH + nx]; n++;
      if (c >= 0) nb[c] = (nb[c] || 0) + 1;
    }
    const top = Object.entries(nb).sort((a, b) => b[1] - a[1])[0];
    if (!top) continue;
    const [ci, cnt] = [+top[0], top[1]];
    if (cls[k] === ci) continue;
    if (cnt >= 6) cls2[k] = ci;
  }
  cls.set(cls2);

  /* heights + mask + v2.1 tag channel: every classified column also carries
   * its landform TAG (material choice decouples from the height numbers) */
  const heights = new Uint8Array(CH * CH), mask = new Uint8Array(CH * CH);
  const tags = new Uint8Array(CH * CH).fill(E.SENTINEL), tagMask = new Uint8Array(CH * CH);
  let kept = 0;
  for (let k = 0; k < CH * CH; k++) {
    if (cls[k] < 0) continue;
    heights[k] = LEGEND[cls[k]].h; mask[k] = 1;
    const t = E.tagByName(LEGEND[cls[k]].tag);
    if (t) { tags[k] = t.id; tagMask[k] = 1; }
    kept++;
  }

  /* merge an existing patch: the player's own strokes win on ties */
  const exPath = str('--existing', null);
  let mergedFrom = null;
  if (exPath) {
    const ex = JSON.parse(fs.readFileSync(exPath, 'utf8'));
    const eh = E.b64dec(ex.heights), em = E.b64dec(ex.mask);
    const etm = ex.tagMask ? E.b64dec(ex.tagMask) : null;
    const etg = ex.tags ? E.b64dec(ex.tags) : null;
    let agree = 0, over = 0, keptPlayerTags = 0;
    for (let k = 0; k < CH * CH; k++) {
      if (!em[k]) continue;
      if (!mask[k]) { heights[k] = eh[k]; mask[k] = 1; over++; }        // his stroke, no legend class -> keep
      else if (Math.abs(heights[k] - eh[k]) <= 2) { heights[k] = eh[k]; agree++; } // agreement -> keep his
      else over++;                                                     // disagreement -> legend wins (reported)
      // tags: keep the player's tag wherever he has one the legend doesn't;
      // legend tags win disagreements (same rule as heights)
      if (etm && etm[k] && !tagMask[k]) { tags[k] = etg[k]; tagMask[k] = 1; keptPlayerTags++; }
    }
    mergedFrom = { agree, overriddenByLegend: over, keptPlayerTags };
  }

  /* class-map PPM preview: legend colors, untouched = dimmed baseline ramp */
  const base = new Uint8Array(fs.readFileSync('out/zelda-map/zelda-alttp-map-64-heights.bin'));
  const ppm = Buffer.alloc(15 + CH * CH * 3);
  ppm.write(`P6\n${CH} ${CH}\n255\n`);
  const dim = v => Math.round(v * 0.5);
  for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
    const k = y * CH + x, o = 15 + k * 3;
    let r, g, b;
    if (cls[k] >= 0) { [r, g, b] = LEGEND[cls[k]].rgb; }
    else { const rc = E.rampColor(base[(oy + y) * E.C + ox + x]); r = dim(rc[0]); g = dim(rc[1]); b = dim(rc[2]); }
    ppm[o] = r; ppm[o + 1] = g; ppm[o + 2] = b;
  }
  const ppmPath = outPath.replace(/\.json$/, '-classes.ppm');
  fs.writeFileSync(ppmPath, ppm);

  /* counts */
  const counts = {};
  for (let k = 0; k < CH * CH; k++) if (cls[k] >= 0) counts[LEGEND[cls[k]].name] = (counts[LEGEND[cls[k]].name] || 0) + 1;

  const patch = {
    version: 1, row, col, C: CH, VMAX: E.VMAX,
    state: 'painting',
    notes: str('--name', null) || `legend-refined: ${Object.entries(counts).map(([k, n]) => k + '=' + n).join(', ')}`,
    savedAt: new Date().toISOString(),
    paintedColumns: kept,
    heights: E.b64enc(heights), mask: E.b64enc(mask),
    taggedColumns: tagMask.reduce((n, v) => n + (v ? 1 : 0), 0),
    tags: E.b64enc(tags), tagMask: E.b64enc(tagMask),
  };
  fs.writeFileSync(outPath, JSON.stringify(patch));
  console.log(`classified ${classified} cols (${(100 * classified / (CH * CH)).toFixed(1)}% of chunk), kept ${kept} after cleanup`);
  console.log('counts:', JSON.stringify(counts));
  if (mergedFrom) console.log('merged existing:', JSON.stringify(mergedFrom));
  console.log('wrote', outPath, '+', ppmPath);
})().catch(e => { console.error(e); process.exit(1); });
