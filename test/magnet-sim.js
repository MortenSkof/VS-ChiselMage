'use strict';
/* magnet-sim.js — reproduce the editor's poly+magnet click flow in node.
 * Builds the edge map exactly like computeEdgeMap() (threshold 60), then
 * simulates clicks like the fixed pointerdown handler: screen-constant snap
 * radius, exclusion in FULL-MAP coords.
 */
const fs = require('fs');
const C = 1024, CH = 256;
const lum = fs.readFileSync('/tmp/artwork-lum.bin');
const TH = 60;

const m = new Uint8Array(C * C);
for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) {
  const i = y * C + x;
  if ((x && Math.abs(lum[i] - lum[i - 1]) > TH) || (y && Math.abs(lum[i] - lum[i - C]) > TH)) m[i] = 1;
}
let dense = 0;
for (const v of m) dense += v;
console.log('edge density @' + TH + ': ' + (100 * dense / (C * C)).toFixed(1) + '%');

function magnetSnap(fx, fy, exclude, viewScale) {
  const rad = Math.max(1, Math.round(10 / viewScale));
  let best = null, bd = rad * rad;
  const x0 = Math.max(0, Math.floor(fx - rad)), x1 = Math.min(C - 1, Math.ceil(fx + rad));
  const y0 = Math.max(0, Math.floor(fy - rad)), y1 = Math.min(C - 1, Math.ceil(fy + rad));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!m[y * C + x]) continue;
    if (exclude && exclude.some(p => Math.abs(p[0] - x) < 2 && Math.abs(p[1] - y) < 2)) continue;
    const d = (x - fx) * (x - fx) + (y - fy) * (y - fy);
    if (d < bd) { bd = d; best = [x, y]; }
  }
  return best;
}

function simulate(label, ox, oy, viewScale, clicks) {
  const pts = [];   // chunk-local, like S.poly.pts
  const log = [];
  let closes = 0, dups = 0;
  for (const [cx, cy] of clicks) {
    const x0 = cx - ox, y0 = cy - oy;
    const exclude = pts.length ? pts.map(p => [p[0] + ox, p[1] + oy]) : null;
    const snap = magnetSnap(cx, cy, exclude, viewScale);
    let x = x0, y = y0;
    if (snap) { x = snap[0] - ox; y = snap[1] - oy; }
    const drift = Math.hypot(x - x0, y - y0);
    let action;
    if (!pts.length) { pts.push([x, y]); action = 'vertex1'; }
    else {
      const [fx, fy] = pts[0];
      const closeHit = pts.length >= 3 && Math.hypot(x - fx, y - fy) * viewScale < 6;
      if (closeHit) { action = 'CLOSE'; closes++; pts.length = 0; }
      else {
        const dup = pts.some(p => p[0] === x && p[1] === y);
        if (dup) { action = 'DUPLICATE'; dups++; }
        else { pts.push([x, y]); action = 'vertex' + pts.length; }
      }
    }
    log.push(`click(${cx},${cy}) -> ${snap ? 'snap ' + snap.join(',') : 'free'} drift=${drift.toFixed(0)} -> ${action}`);
  }
  console.log(`\n== ${label} (viewScale ${viewScale}) — vertices: ${pts.length}, closes: ${closes}, dup clicks: ${dups}`);
  for (const l of log) console.log('  ' + l);
}

const sim = (a, b) => [a, b];
simulate('trace a shoreline at fit zoom (3x)', 0, 768, 3, [
  sim(440, 800), sim(450, 801), sim(460, 800), sim(470, 799), sim(480, 800), sim(440, 800),
]);
simulate('trace at 8x zoom', 0, 768, 8, [
  sim(440, 800), sim(444, 801), sim(448, 800), sim(452, 801), sim(456, 800),
]);
simulate('interior feature at fit zoom (3x)', 0, 768, 3, [
  sim(500, 850), sim(510, 852), sim(520, 850), sim(515, 858),
]);
