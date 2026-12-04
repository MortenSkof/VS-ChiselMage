#!/usr/bin/env node
/* "Creazione di Adamo" hand, pointing down from a ceiling. v2.
 *
 *   node tools/make-finger-sculpture.js [outDir]
 *
 * v1 unioned a handful of primitives and looked like a mitten. v2 evaluates a
 * signed-distance field and blends primitives with a smooth-min, so wrist/palm/
 * fingers flow into each other, and adds the shapes that make a hand read as a
 * hand: muscle belly, thenar/hypothenar pads, knuckle bumps, finger segments with
 * joint swellings, a two-segment thumb, and per-finger curl.
 *
 * 16 x 40 x 10 blocks, rockpolished-whitemarble only. Narrow-band voxelisation:
 * cells deep inside are filled whole, cells far outside are skipped, so only the
 * surface is evaluated per voxel.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../js/schematic.js');

const argDir = process.argv.slice(2).find(a => !a.startsWith('--'));
const OUT = argDir || '/mnt/c/Users/Gordon/AppData/Roaming/VintagestoryData/WorldEdit';

const B = 16;
const W = 16, H = 40, D = 10;
const VX = W * B, VY = H * B, VZ = D * B;
const at = (vx, vy, vz) => (vy * VX + vx) * VZ + vz;

/* --------------------------------------------------------- SDF toolkit */

const prims = [];
function push(bbox, sdf, k) { prims.push({ bbox, sdf, k: k || 0 }); }

// polynomial smooth minimum: negatives (inside) blend over distance k
function smin(a, b, k) {
  if (k <= 0) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return (a < b ? a : b) - h * h * k * 0.25;
}

function capsule(a, b, r, k) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const ab2 = abx * abx + aby * aby + abz * abz || 1e-9;
  push([Math.min(a[0], b[0]) - r, Math.max(a[0], b[0]) + r,
        Math.min(a[1], b[1]) - r, Math.max(a[1], b[1]) + r,
        Math.min(a[2], b[2]) - r, Math.max(a[2], b[2]) + r],
    (x, y, z) => {
      const px = x - a[0], py = y - a[1], pz = z - a[2];
      let t = (px * abx + py * aby + pz * abz) / ab2;
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      const dx = px - abx * t, dy = py - aby * t, dz = pz - abz * t;
      return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
    }, k);
}

// vertical tapered elliptical cylinder with flat caps at y0 / y1
function taper(y0, y1, r0, r1, sx, sz, cx, cz, k) {
  const rmax = Math.max(r0, r1) * Math.max(sx, sz);
  push([cx - rmax, cx + rmax, y0, y1, cz - rmax, cz + rmax],
    (x, y, z) => {
      const t = (y - y0) / Math.max(1e-6, y1 - y0);
      const rad = r0 + (r1 - r0) * (t < 0 ? 0 : (t > 1 ? 1 : t));
      const dx = (x - cx) / sx, dz = (z - cz) / sz;
      const radial = (Math.sqrt(dx * dx + dz * dz) - rad) * Math.min(sx, sz);
      const capY = Math.max(y0 - y, y - y1);
      return Math.max(radial, capY);
    }, k);
}

function roundBox(c, half, round, k) {
  push([c[0] - half[0], c[0] + half[0], c[1] - half[1], c[1] + half[1],
        c[2] - half[2], c[2] + half[2]],
    (x, y, z) => {
      const qx = Math.abs(x - c[0]) - (half[0] - round);
      const qy = Math.abs(y - c[1]) - (half[1] - round);
      const qz = Math.abs(z - c[2]) - (half[2] - round);
      const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0, oz = qz > 0 ? qz : 0;
      const outside = Math.sqrt(ox * ox + oy * oy + oz * oz);
      const inside = Math.min(Math.max(qx, qy, qz), 0);
      return outside + inside - round;
    }, k);
}

function ellipsoid(c, rad, k) {
  const m = Math.min(rad[0], rad[1], rad[2]);
  push([c[0] - rad[0], c[0] + rad[0], c[1] - rad[1], c[1] + rad[1],
        c[2] - rad[2], c[2] + rad[2]],
    (x, y, z) => {
      const dx = (x - c[0]) / rad[0], dy = (y - c[1]) / rad[1], dz = (z - c[2]) / rad[2];
      return (Math.sqrt(dx * dx + dy * dy + dz * dz) - 1) * m;
    }, k);
}

/* ------------------------------------------------------------ anatomy
   y grows downward from the ceiling plane at y = 0.
   Thumb side is -x, the index finger is the one that points down. */

// forearm, with a muscle belly on the radial side
taper(0, 21.0, 4.30, 2.95, 1.00, 0.84, 0, 0, 0.9);
ellipsoid([0.75, 7.5, -0.45], [3.55, 8.2, 3.00], 1.6);
ellipsoid([-1.10, 14.0, 0.30], [2.70, 5.4, 2.60], 1.5);

// wrist: narrow, with the ulnar/radial styloid bumps
taper(20.5, 25.2, 2.95, 2.55, 1.00, 0.80, 0, 0, 0.45);
ellipsoid([-2.45, 24.6, 0.10], [0.85, 1.05, 0.85], 0.35);
ellipsoid([2.35, 24.5, -0.10], [0.80, 1.00, 0.80], 0.35);

// palm: two slabs — narrower at the wrist end, wider at the knuckles
roundBox([0, 27.5, 0], [4.60, 1.90, 2.05], 1.05, 1.1);
roundBox([0, 30.6, 0], [5.55, 1.75, 2.25], 1.15, 1.1);

// thenar (thumb) and hypothenar (pinky) pads
ellipsoid([-3.95, 27.4, 0.95], [2.25, 2.75, 1.85], 0.9);
ellipsoid([4.10, 27.2, 0.55], [1.80, 2.35, 1.60], 0.9);
// distal palmar pad so the knuckle row is not a straight edge
ellipsoid([0, 31.8, -0.35], [4.60, 1.30, 1.55], 0.7);

// knuckles
for (const kx of [-4.55, -1.55, 1.55, 4.60]) {
  ellipsoid([kx, 31.45, 0.05], [0.98, 0.72, 0.92], 0.30);
}

/* finger helper: segments with joint swellings, curling toward the palm (-z) */
function finger(x0, top, segs, r0, taperTo, curl) {
  let px = x0, py = top, pz = 0.20;
  let r = r0;
  for (let i = 0; i < segs.length; i++) {
    const [dy, dr, dz] = segs[i];
    const nx = px + (i > 0 ? curl * 0.10 : 0);
    const ny = py + dy, nz = pz + dz;
    capsule([px, py, pz], [nx, ny, nz], r, 0.28);
    // joint swelling at the far end of the segment
    ellipsoid([nx, ny, nz], [r * 1.12, r * 0.95, r * 1.10], 0.22);
    px = nx; py = ny; pz = nz;
    r = Math.max(taperTo, r - dr);
  }
  // fingertip / nail bed: slightly flattened cap
  ellipsoid([px, py + r * 0.25, pz], [r * 1.02, r * 1.15, r * 0.92], 0.20);
}

// index: straight and longest (the Creation-of-Adam finger)
finger(-4.55, 31.5, [[2.35, 0.04, -0.05], [2.30, 0.06, 0.02], [2.05, 0.06, 0.06]], 0.94, 0.70, 0);
// middle
finger(-1.55, 31.7, [[2.15, 0.05, -0.18], [1.85, 0.06, -0.30], [1.35, 0.06, -0.28]], 0.97, 0.72, 1);
// ring
finger(1.55, 31.6, [[2.00, 0.05, -0.22], [1.65, 0.06, -0.32], [1.05, 0.06, -0.26]], 0.93, 0.70, 1);
// pinky — shortest, most curled
finger(4.60, 31.3, [[1.75, 0.05, -0.25], [1.35, 0.06, -0.30], [0.80, 0.05, -0.22]], 0.85, 0.65, 1);

// thumb: two segments, hanging beside the palm, wrapping slightly forward
capsule([-4.35, 26.2, 0.95], [-5.60, 27.9, 1.35], 1.22, 0.8);
ellipsoid([-5.60, 27.9, 1.35], [1.30, 1.05, 1.20], 0.45);   // knuckle
capsule([-5.60, 27.9, 1.35], [-6.35, 30.4, 1.05], 1.10, 0.35);
ellipsoid([-6.35, 30.4, 1.05], [1.15, 1.05, 1.05], 0.30);   // thumb tip

/* --------------------------------------------------- narrow-band voxels */

const fill = new Uint8Array(VX * VY * VZ);
const bxOf = vx => (vx + 0.5) / B - W / 2;
const byOf = vy => (vy + 0.5) / B;
const bzOf = vz => (vz + 0.5) / B - D / 2;

function fieldAt(x, y, z) {
  let d = 1e9;
  for (let i = 0; i < prims.length; i++) {
    const p = prims[i], bb = p.bbox, m = p.k;
    if (x < bb[0] - m || x > bb[1] + m || y < bb[2] - m || y > bb[3] + m ||
        z < bb[4] - m || z > bb[5] + m) continue;
    d = smin(d, p.sdf(x, y, z), p.k);
  }
  return d;
}

let fine = 0, solid = 0;
for (let cy = 0; cy < H; cy++) {
  for (let cz = 0; cz < D; cz++) {
    for (let cx = 0; cx < W; cx++) {
      const cxm = cx - W / 2 + 0.5, cym = cy + 0.5, czm = cz - D / 2 + 0.5;
      const dc = fieldAt(cxm, cym, czm);
      if (dc > 2.2) continue;                       // cell entirely outside
      const whole = dc < -2.2;                      // cell entirely inside
      if (whole) solid++;
      for (let iy = 0; iy < B; iy++) {
        const y = byOf(cy * B + iy);
        for (let iz = 0; iz < B; iz++) {
          const z = bzOf(cz * B + iz);
          for (let ix = 0; ix < B; ix++) {
            const vx = cx * B + ix;
            const idx = at(vx, cy * B + iy, cz * B + iz);
            if (whole) { fill[idx] = 1; fine++; continue; }
            if (fieldAt(bxOf(vx), y, z) <= 0) fill[idx] = 1;
          }
        }
      }
      if (!whole) fine += 4096;
    }
  }
}
console.error(`narrow band: ${solid} interior cells filled whole, ${fine} voxels evaluated`);

/* ------------------------------------------------------ voxels -> cells */

const MARBLE = 2, CHISEL = 1;
const cellList = [];
for (let cy = 0; cy < H; cy++) {
  for (let cz = 0; cz < D; cz++) {
    for (let cx = 0; cx < W; cx++) {
      let any = false;
      const vol = new Uint8Array(4096).fill(255);
      for (let iy = 0; iy < B; iy++) {
        for (let iz = 0; iz < B; iz++) {
          const base = (iy * B + iz) * B;
          const vy = cy * B + iy, vz = cz * B + iz;
          for (let ix = 0; ix < B; ix++) {
            if (fill[at(cx * B + ix, vy, vz)]) { vol[base + ix] = 0; any = true; }
          }
        }
      }
      if (!any) continue;
      cellList.push({ x: cx, y: cy, z: cz,
                      cuboids: S.mergeBest(vol, [[2, 1, 0], [0, 1, 2], [1, 2, 0]]) });
    }
  }
}

const CODES = { '0': 'game:air', '1': 'game:chiseledblock',
                '2': 'game:rockpolished-whitemarble', '3': 'game:rockpolished-basalt' };

function writeSchematic(cells, sx, sy, sz, outFile, extra) {
  const entities = {}, blockIds = [], indices = [];
  const all = extra ? cells.concat(extra) : cells;
  const byPos = new Map(all.map(c => [c.x + ',' + c.y + ',' + c.z, c]));
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const key = x | (z << 10) | (y << 20);
        indices.push(key);
        const cell = byPos.get(x + ',' + y + ',' + z);
        if (!cell) { blockIds.push(0); continue; }
        blockIds.push(CHISEL);
        const mats = cell.materials || [MARBLE];
        const matCodes = cell.materialCodes || ['game:rockpolished-whitemarble'];
        entities[String(key)] = S.a85encode(
          S.chiselBlockEntity(x, y, z, mats, matCodes, cell.cuboids));
      }
    }
  }
  const schem = {
    GameVersion: '1.22.7', SizeX: sx, SizeY: sy, SizeZ: sz,
    BlockCodes: CODES, ItemCodes: {}, Indices: indices, BlockIds: blockIds,
    DecorIndices: [], DecorIds: [], BlockEntities: entities, Entities: [],
    ReplaceMode: 2, EntranceRotation: -1, OriginalPos: { X: 0, Z: 0, InternalY: 0 },
  };
  fs.writeFileSync(outFile, JSON.stringify(schem));
  const ops = all.reduce((n, c) => n + c.cuboids.length, 0);
  console.log(`  ${path.basename(outFile)}: ${sx}x${sy}x${sz}, ${all.length} chiselled, ` +
    `${ops} ops (${(ops / all.length).toFixed(1)}/block), ` +
    `${(fs.statSync(outFile).size / 1048576).toFixed(2)} MiB`);
  return schem;
}

/* ------------------------------------------------- split for the 200 KB cap
   The client's schematic upload path caps at ~200 KB; the same file imports fine
   through WorldEdit. For the client path, emit parts that all share the FULL
   bounding box and carry only their own cells, so every part is imported at the
   same anchor point and they line up exactly. */

const OVERHEAD = (() => {                       // size of an all-air box, in bytes
  const empty = { GameVersion: '1.22.7', SizeX: W, SizeY: H, SizeZ: D, BlockCodes: CODES,
    ItemCodes: {}, Indices: [], BlockIds: [], DecorIndices: [], DecorIds: [],
    BlockEntities: {}, Entities: [], ReplaceMode: 2, EntranceRotation: -1,
    OriginalPos: { X: 0, Z: 0, InternalY: 0 } };
  for (let y = 0; y < H; y++) for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
    empty.Indices.push(x | (z << 10) | (y << 20));
    empty.BlockIds.push(0);
  }
  return JSON.stringify(empty).length;
})();

function writeParts(cells, targetBytes, baseName) {
  const payloads = cells.map(c => S.a85encode(
    S.chiselBlockEntity(c.x, c.y, c.z, [MARBLE], ['game:rockpolished-whitemarble'], c.cuboids)));
  const order = cells.map((c, i) => i).sort((a, b) =>
    cells[a].y - cells[b].y || cells[a].z - cells[b].z || cells[a].x - cells[b].x);

  const groups = [];
  let cur = [], bytes = OVERHEAD;
  for (const i of order) {
    const add = payloads[i].length + String(cells[i].x | (cells[i].z << 10) | (cells[i].y << 20)).length + 6;
    if (cur.length && bytes + add > targetBytes) { groups.push(cur); cur = []; bytes = OVERHEAD; }
    cur.push(i); bytes += add;
  }
  if (cur.length) groups.push(cur);

  const written = [];
  groups.forEach((g, gi) => {
    const entities = {}, indices = [], blockIds = [];
    const set = new Set(g);
    for (let y = 0; y < H; y++) for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
      const key = x | (z << 10) | (y << 20);
      indices.push(key);
      const idx = cells.findIndex((c, i) => c.x === x && c.y === y && c.z === z);
      if (idx < 0 || !set.has(idx)) { blockIds.push(0); continue; }
      blockIds.push(CHISEL);
      entities[String(key)] = payloads[idx];
    }
    const schem = { GameVersion: '1.22.7', SizeX: W, SizeY: H, SizeZ: D, BlockCodes: CODES,
      ItemCodes: {}, Indices: indices, BlockIds: blockIds, DecorIndices: [], DecorIds: [],
      BlockEntities: entities, Entities: [], ReplaceMode: 2, EntranceRotation: -1,
      OriginalPos: { X: 0, Z: 0, InternalY: 0 } };
    const file = path.join(OUT, `${baseName}-part${String(gi + 1).padStart(2, '0')}of${String(groups.length).padStart(2, '0')}.json`);
    fs.writeFileSync(file, JSON.stringify(schem));
    written.push({ file, bytes: fs.statSync(file).size, cells: g.length });
  });

  console.log(`\nsplit for the 200 KB client limit (target ${(targetBytes / 1024).toFixed(0)} KiB, ` +
    `fixed box overhead ${(OVERHEAD / 1024).toFixed(0)} KiB per part):`);
  for (const w of written) {
    console.log(`  ${path.basename(w.file)}: ${w.cells} cells, ${(w.bytes / 1024).toFixed(0)} KiB` +
      (w.bytes > 200 * 1024 ? '   *** OVER THE 200 KiB CLIENT CAP ***' : ''));
  }
  console.log('  import every part at the same anchor point — each carries the full 16x40x10 box,');
  console.log('  so they stack without any offset maths.');
  return written;
}

if (process.argv.includes('--split')) {
  writeParts(cellList, 165 * 1024, 'chiselmage-finger-adam-v2');
}

const f1 = path.join(OUT, 'chiselmage-finger-adam-v2.json');
const f2 = path.join(OUT, 'chiselmage-finger-adam-v2-ceiling.json');
console.log('writing:');
writeSchematic(cellList, W, H, D, f1);

const shifted = cellList.map(c => ({ ...c, y: c.y + 1 }));
const plate = [];
for (let z = 0; z < D; z++) {
  for (let x = 0; x < W; x++) {
    plate.push({ x: x, y: 0, z: z, cuboids: [S.packCuboid(0, 0, 0, 0, 15, 15, 15)],
                 materials: [3], materialCodes: ['game:rockpolished-basalt'] });
  }
}
writeSchematic(shifted, W, H + 1, D, f2, plate);

/* --------------------------------------------------------- diagnostics */

function runsAt(yBlock) {
  const vy = Math.floor(yBlock * B);
  const runs = [];
  let start = null;
  for (let vx = 0; vx < VX; vx++) {
    let any = false;
    for (let vz = 0; vz < VZ && !any; vz++) if (fill[at(vx, vy, vz)]) any = true;
    if (any && start === null) start = vx;
    if (!any && start !== null) { runs.push([start / B - W / 2, (vx - 1) / B - W / 2]); start = null; }
  }
  if (start !== null) runs.push([start / B - W / 2, (VX - 1) / B - W / 2]);
  return runs;
}
console.log('\nseparation (y from ceiling):');
for (const y of [3, 12, 20, 24, 28, 30, 32, 34, 35, 36, 37, 38, 39]) {
  const r = runsAt(y);
  const desc = r.map(([a, b]) => `${a.toFixed(1)}..${b.toFixed(1)}`).join(' | ');
  const gap = r.length > 1 ? Math.round((r[1][0] - r[0][1]) * B) : null;
  console.log(`  y=${String(y).padStart(2)}  ${r.length} run(s)  ${desc}` +
    (gap !== null ? `   gap ${gap}vx` : ''));
}

// sub-block silhouette of the hand only
console.log('\nhand, 1 char = half a block:');
const SUB = B / 2;
for (let sy = 24 * 2; sy < H * 2; sy++) {
  let row = '';
  for (let sx = 0; sx < W * 2; sx++) {
    let any = false;
    for (let vy = sy * SUB; vy < (sy + 1) * SUB && !any; vy++)
      for (let vx = sx * SUB; vx < (sx + 1) * SUB && !any; vx++)
        for (let vz = 0; vz < VZ; vz++) if (fill[at(vx, vy, vz)]) { any = true; break; }
    row += any ? '#' : '.';
  }
  console.log('  ' + row);
}
