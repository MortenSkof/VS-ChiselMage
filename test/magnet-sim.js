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

/* oversized overlay (the 4096x4352 original): the C*C map is embedded 4x-ish,
 * with junk edge pixels OUTSIDE the map region — a scaled snap must never
 * return map coords >= C or land on the junk strip */
{
  const EW = 4352, EH = 4096, SX = EW / C, SY = EH / C;
  /* the browser edge-detects at the overlay's OWN resolution — so sample the
   * luminance up to EWxEH first, then edge-detect (per-px density stays ~2%) */
  const lum2 = new Uint8Array(EW * EH);
  for (let y = 0; y < EH; y++) for (let x = 0; x < EW; x++)
    lum2[y * EW + x] = lum[(Math.min(C - 1, y / SY | 0)) * C + Math.min(C - 1, x / SX | 0)];
  const m2 = new Uint8Array(EW * EH);
  for (let y = 0; y < EH; y++) for (let x = 0; x < EW; x++) {
    const i = y * EW + x;
    if ((x && Math.abs(lum2[i] - lum2[i - 1]) > TH) || (y && Math.abs(lum2[i] - lum2[i - EW]) > TH)) m2[i] = 1;
  }
  for (let y = 700; y < 900; y += 2) m2[y * EW + 4200] = 1;   // legend-strip edges (map x ~988)
  function snapScaled(fmx, fmy, excludeMap, viewScale) {
    const sx = SX, sy = SY;
    const radMap = Math.max(1, Math.round(10 / viewScale));
    const ix = fmx * sx, iy = fmy * sy;
    const irad = Math.max(1, Math.round(radMap * sx));
    const exImg = excludeMap ? excludeMap.map(p => [p[0] * sx, p[1] * sy]) : null;
    let best = null, bd = irad * irad;
    const x0 = Math.max(0, Math.floor(ix - irad)), x1 = Math.min(EW - 1, Math.ceil(ix + irad));
    const y0 = Math.max(0, Math.floor(iy - irad)), y1 = Math.min(EH - 1, Math.ceil(iy + irad));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!m2[y * EW + x]) continue;
      if (exImg && exImg.some(p => Math.abs(p[0] - x) < 2 * sx && Math.abs(p[1] - y) < 2 * sy)) continue;
      const d = (x - ix) * (x - ix) + (y - iy) * (y - iy);
      if (d <= bd) { bd = d; best = [x, y]; }   // <= : edge at exactly the radius counts
    }
    return best ? [best[0] / sx, best[1] / sy] : null;
  }
  const pts = [];
  let bad = 0;
  const radMap = Math.max(1, Math.round(10 / 3));
  for (const [cx, cy] of [[440, 800], [450, 801], [460, 800]]) {
    const exclude = pts.map(p => [p[0], p[1]]);   // full-map already
    const s = snapScaled(cx, cy, exclude, 3);
    // regression property: null (free click) is fine; a snap must stay in the
    // map AND within the snap radius of the cursor — never teleport
    const ok = !s || (s[0] >= 0 && s[0] < C && s[1] >= 0 && s[1] < C &&
                      Math.hypot(s[0] - cx, s[1] - cy) <= radMap + 1e-9);
    if (!ok) bad++;
    if (s && ok && !pts.some(p => p[0] === Math.round(s[0]) && p[1] === Math.round(s[1]))) pts.push(s.map(Math.round));
    console.log(`oversized overlay: click(${cx},${cy}) -> snap=${s ? s.map(v => v.toFixed(1)).join(',') : 'null (free click)'} -> ` +
      (ok ? 'ok' : 'TELEPORTED (BUG)'));
  }
  console.log('oversized overlay: ' + (bad === 0 ? 'PASS — no teleporting, free clicks where no edge is near' : 'FAIL'));
}
