#!/usr/bin/env node
/* "Creazione di Adamo" hand, hanging from a ceiling and pointing down.
 *
 *   node tools/make-finger-sculpture.js [outDir]
 *
 * 16 wide x 12 deep x 41 tall blocks, rockpolished-whitemarble (marble) only.
 * The forearm cross-section at y=0 is the ceiling plane, so the arm reads as
 * coming through the ceiling. Optional variant ships a dark basalt ceiling plate.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../js/schematic.js');

const OUT = process.argv[2] ||
  '/mnt/c/Users/Gordon/AppData/Roaming/VintagestoryData/WorldEdit';

const B = 16;                 // voxels per block
const W = 16, H = 40, D = 10; // blocks (x, y down from ceiling, z)
const VX = W * B, VY = H * B, VZ = D * B;
const fill = new Uint8Array(VX * VY * VZ);
const at = (vx, vy, vz) => (vy * VX + vx) * VZ + vz;

const clampi = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);
// block coords <-> voxel coords (voxel centre sampled)
const bxOf = vx => (vx + 0.5) / B - W / 2;
const byOf = vy => (vy + 0.5) / B;
const bzOf = vz => (vz + 0.5) / B - D / 2;
const vxOf = x => Math.floor((x + W / 2) * B);
const vyOf = y => Math.floor(y * B);
const vzOf = z => Math.floor((z + D / 2) * B);

function boxVoxels(x0, x1, y0, y1, z0, z1) {
  return {
    vx0: clampi(vxOf(x0), 0, VX - 1), vx1: clampi(vxOf(x1), 0, VX - 1),
    vy0: clampi(vyOf(y0), 0, VY - 1), vy1: clampi(vyOf(y1), 0, VY - 1),
    vz0: clampi(vzOf(z0), 0, VZ - 1), vz1: clampi(vzOf(z1), 0, VZ - 1),
  };
}

/* vertical tapered elliptical cylinder: y0..y1 with radius r0..r1 */
function taperCyl(y0, y1, r0, r1, sx, sz, cx, cz) {
  const rmax = Math.max(r0, r1) * Math.max(sx, sz);
  const r = boxVoxels(cx - rmax, cx + rmax, y0, y1, cz - rmax, cz + rmax);
  for (let vy = r.vy0; vy <= r.vy1; vy++) {
    const y = byOf(vy);
    if (y < y0 || y > y1) continue;
    const t = (y - y0) / Math.max(1e-6, y1 - y0);
    const rad = r0 + (r1 - r0) * t;
    for (let vx = r.vx0; vx <= r.vx1; vx++) {
      const dx = (bxOf(vx) - cx) / sx;
      if (Math.abs(dx) > rad) continue;
      for (let vz = r.vz0; vz <= r.vz1; vz++) {
        const dz = (bzOf(vz) - cz) / sz;
        if (dx * dx + dz * dz <= rad * rad) fill[at(vx, vy, vz)] = 1;
      }
    }
  }
}

function capsule(a, b, rad) {
  const r = boxVoxels(
    Math.min(a[0], b[0]) - rad, Math.max(a[0], b[0]) + rad,
    Math.min(a[1], b[1]) - rad, Math.max(a[1], b[1]) + rad,
    Math.min(a[2], b[2]) - rad, Math.max(a[2], b[2]) + rad);
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const ab2 = abx * abx + aby * aby + abz * abz || 1e-9;
  for (let vy = r.vy0; vy <= r.vy1; vy++) {
    const py = byOf(vy);
    for (let vx = r.vx0; vx <= r.vx1; vx++) {
      const px = bxOf(vx);
      for (let vz = r.vz0; vz <= r.vz1; vz++) {
        const pz = bzOf(vz);
        const apx = px - a[0], apy = py - a[1], apz = pz - a[2];
        let t = (apx * abx + apy * aby + apz * abz) / ab2;
        t = t < 0 ? 0 : (t > 1 ? 1 : t);
        const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
        if (dx * dx + dy * dy + dz * dz <= rad * rad) fill[at(vx, vy, vz)] = 1;
      }
    }
  }
}

function roundedBox(c, half, round) {
  const r = boxVoxels(c[0] - half[0], c[0] + half[0], c[1] - half[1], c[1] + half[1],
                      c[2] - half[2], c[2] + half[2]);
  for (let vy = r.vy0; vy <= r.vy1; vy++) {
    const py = byOf(vy) - c[1];
    for (let vx = r.vx0; vx <= r.vx1; vx++) {
      const px = bxOf(vx) - c[0];
      for (let vz = r.vz0; vz <= r.vz1; vz++) {
        const pz = bzOf(vz) - c[2];
        const qx = Math.abs(px) - (half[0] - round);
        const qy = Math.abs(py) - (half[1] - round);
        const qz = Math.abs(pz) - (half[2] - round);
        const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0, oz = qz > 0 ? qz : 0;
        const outside = Math.sqrt(ox * ox + oy * oy + oz * oz);
        const inside = Math.min(Math.max(qx, qy, qz), 0);
        if (outside + inside - round <= 0) fill[at(vx, vy, vz)] = 1;
      }
    }
  }
}

function ellipsoid(c, rad) {
  const r = boxVoxels(c[0] - rad[0], c[0] + rad[0], c[1] - rad[1], c[1] + rad[1],
                      c[2] - rad[2], c[2] + rad[2]);
  for (let vy = r.vy0; vy <= r.vy1; vy++) {
    const dy = (byOf(vy) - c[1]) / rad[1];
    for (let vx = r.vx0; vx <= r.vx1; vx++) {
      const dx = (bxOf(vx) - c[0]) / rad[0];
      for (let vz = r.vz0; vz <= r.vz1; vz++) {
        const dz = (bzOf(vz) - c[2]) / rad[2];
        if (dx * dx + dy * dy + dz * dz <= 1) fill[at(vx, vy, vz)] = 1;
      }
    }
  }
}

/* ------------------------------- anatomy, y grows downward from the ceiling */

// forearm: comes through the ceiling plane at y=0, tapers to the wrist
taperCyl(0, 20.5, 4.35, 3.15, 1.0, 0.85, 0, 0);
// wrist / carpus — narrower, so the hand reads as a hand
taperCyl(20.5, 25.0, 3.15, 2.95, 1.0, 0.80, 0, 0);
// palm: one slab, wider than the wrist, rounded on the knuckle end
roundedBox([0, 28.5, 0], [5.9, 3.3, 2.3], 1.0);
// thenar pad on the thumb side
ellipsoid([-4.0, 28.2, 0.9], [2.4, 2.9, 2.0]);

// fingers, thumb-side on the left: thumb, index, middle, ring, pinky.
// The index is the extended one that points down (Creation of Adam), the rest
// are progressively shorter and curl slightly toward the palm (-z).
capsule([-4.55, 31.2, 0.25], [-4.55, 38.30, 0.05], 0.90);  // index — straight, longest
capsule([-1.55, 31.5, 0.20], [-1.55, 36.40, -0.50], 0.95); // middle
capsule([1.55, 31.5, 0.20], [1.55, 35.90, -0.70], 0.90);   // ring
capsule([4.60, 31.2, 0.25], [4.60, 34.90, -0.80], 0.85);   // pinky — shortest
capsule([-5.20, 26.5, 1.30], [-6.30, 31.00, 0.10], 1.15);  // thumb, hangs beside the palm

/* ------------------------------------------------------ voxels -> cells */

const MARBLE = 2, CHISEL = 1, AIR = 0;
const cellList = [];
let voxelCount = 0;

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
            if (fill[at(cx * B + ix, vy, vz)]) {
              vol[base + ix] = 0;      // material slot 0
              any = true;
            }
          }
        }
      }
      if (!any) continue;
      voxelCount += vol.reduce((n, v) => n + (v !== 255 ? 1 : 0), 0);
      const cuboids = S.mergeBest(vol, [[2, 1, 0], [0, 1, 2], [1, 2, 0]]);
      cellList.push({ x: cx, y: cy, z: cz, cuboids });
    }
  }
}

function writeSchematic(cells, sx, sy, sz, blockCodes, outFile, extraCells) {
  const entities = {}, blockIds = [], indices = [];
  const codes = blockCodes;
  const chiselId = Object.keys(codes).find(k => codes[k] === 'game:chiseledblock') | 0;

  const all = extraCells ? cells.concat(extraCells) : cells;
  const byPos = new Map(all.map(c => [c.x + ',' + c.y + ',' + c.z, c]));

  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const key = x | (z << 10) | (y << 20);
        indices.push(key);
        const cell = byPos.get(x + ',' + y + ',' + z);
        if (!cell) { blockIds.push(0); continue; }
        blockIds.push(chiselId);
        const mats = cell.materials || [MARBLE];
        const matCodes = cell.materialCodes || ['game:rockpolished-whitemarble'];
        entities[String(key)] = S.a85encode(
          S.chiselBlockEntity(x, y, z, mats, matCodes, cell.cuboids));
      }
    }
  }

  const schem = {
    GameVersion: '1.22.7', SizeX: sx, SizeY: sy, SizeZ: sz,
    BlockCodes: codes, ItemCodes: {}, Indices: blockIds.length ? indices : [],
    BlockIds: blockIds, DecorIndices: [], DecorIds: [],
    BlockEntities: entities, Entities: [],
    ReplaceMode: 2, EntranceRotation: -1,
    OriginalPos: { X: 0, Z: 0, InternalY: 0 },
  };
  fs.writeFileSync(outFile, JSON.stringify(schem));
  return schem;
}

const CODES = { '0': 'game:air', '1': 'game:chiseledblock', '2': 'game:rockpolished-whitemarble',
                '3': 'game:rockpolished-basalt' };

function report(file, schem, cells) {
  const ops = cells.reduce((n, c) => n + c.cuboids.length, 0);
  const solid = {};
  for (const c of cells) {
    const t = c.cuboids.length;
    solid[t] = (solid[t] || 0) + 1;
  }
  const filled = Object.keys(schem.BlockEntities).length;
  const total = schem.SizeX * schem.SizeY * schem.SizeZ;
  console.log(`\n${path.basename(file)}`);
  console.log(`  ${schem.SizeX}x${schem.SizeY}x${schem.SizeZ} = ${total} cells, ${filled} chiselled, ${total - filled} air`);
  console.log(`  chisel ops ${ops} (${(ops / filled).toFixed(1)}/block), ${(fs.statSync(file).size / 1048576).toFixed(2)} MiB`);
  const counts = Object.entries(schem.BlockCodes).map(([k, v]) => `${k}=${v}`).join(' ');
  console.log(`  codes: ${counts}`);
  return ops;
}

/* ------------------------------------------------------------ outputs */

const base = path.join(OUT, 'chiselmage-finger-adam-d2.json');
const s1 = writeSchematic(cellList, W, H, D, CODES, base);
report(base, s1, cellList);

// with a dark ceiling plate: shift the model down one block, slab on top
const shifted = cellList.map(c => ({ ...c, y: c.y + 1 }));
const plate = [];
for (let z = 0; z < D; z++) {
  for (let x = 0; x < W; x++) {
    const cub = [S.packCuboid(0, 0, 0, 0, 15, 15, 15)];
    plate.push({ x: x, y: 0, z: z, cuboids: cub, materials: [3],
                 materialCodes: ['game:rockpolished-basalt'] });
  }
}
// the plate cells need the basalt block id in BlockCodes (3) and their own slot 0
const ceiled = path.join(OUT, 'chiselmage-finger-adam-ceiling.json');
const s2 = writeSchematic(shifted, W, H + 1, D, CODES, ceiled, plate);
report(ceiled, s2, shifted.concat(plate));

/* ------------------------------------------------------------- preview */

function preview(title) {
  const S2 = 2;                       // sub-cells per block (half-block resolution)
  const VSUB = VX / (W * S2);
  console.log(`\n${title} (front view, 1 char = half a block, y down)`);
  for (let sy = 0; sy < H * S2; sy++) {
    let row = '';
    for (let sx = 0; sx < W * S2; sx++) {
      let any = false;
      for (let vy = sy * VSUB; vy < (sy + 1) * VSUB && !any; vy++)
        for (let vx = sx * VSUB; vx < (sx + 1) * VSUB && !any; vx++)
          for (let vz = 0; vz < VZ; vz++) if (fill[at(vx, vy, vz)]) { any = true; break; }
      row += any ? '#' : '.';
    }
    console.log('  ' + row);
  }
  console.log('\nside view (z across, y down)');
  const VSUBS = VZ / (D * S2);
  for (let sy = 0; sy < H * S2; sy++) {
    let row = '';
    for (let sz = 0; sz < D * S2; sz++) {
      let any = false;
      for (let vy = sy * VSUB; vy < (sy + 1) * VSUB && !any; vy++)
        for (let vz = sz * VSUBS; vz < (sz + 1) * VSUBS && !any; vz++)
          for (let vx = 0; vx < VX; vx++) if (fill[at(vx, vy, vz)]) { any = true; break; }
      row += any ? '#' : '.';
    }
    console.log('  ' + row);
  }
}
// ---- separation report: count distinct solid runs across x at several heights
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
  const blocks = runs.map(([a, b]) => `${a.toFixed(1)}..${b.toFixed(1)}`);
  return { count: runs.length, runs: blocks, gapPx: runs.length > 1
    ? Math.round((runs[1][0] - runs[0][1]) * B) : null };
}
console.log('\nseparation across the hand (y in blocks from the ceiling):');
for (const y of [5, 15, 23, 28, 30, 32, 34, 36, 38]) {
  const r = runsAt(y);
  console.log(`  y=${String(y).padStart(2)}  ${r.count} solid run(s): ${r.runs.join(' | ')}` +
    (r.gapPx !== null ? `   (first gap ${r.gapPx} voxels)` : ''));
}

preview('silhouette');
