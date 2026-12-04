/* Differential test: js/schematic.js against real VS 1.22.7 WorldEdit exports.
 *
 *   node test/schematic.test.js [worldEditDir]
 *
 * Covers: Ascii85 codec, AttributeTree codec (byte-identical), cuboid packing,
 * voxel merge round-trip, and a full plan -> schematic -> decode pipeline check
 * against the in-game data.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../js/schematic.js');

const DIR = process.argv[2] ||
  '/mnt/c/Users/Gordon/AppData/Roaming/VintagestoryData/WorldEdit';

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) pass++;
  else { fail++; fails.push(name + (detail ? ' :: ' + detail : '')); }
}

function readPlan(file) {
  return JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
}

// plan (ChiselMage) built from a decoded export, so we can push the whole
// pipeline through planToSchematic and compare against the game's own data.
function planFromExport(schem) {
  const sx = schem.SizeX, sy = schem.SizeY, sz = schem.SizeZ;
  if (sz !== 1) return null;
  const w = sx * 16, h = sy * 16;
  const pixels = new Array(w * h).fill(255);
  const palette = [];
  const codeIdx = {};
  const volumes = {};
  const refCodes = {};

  for (const [k, pay] of Object.entries(schem.BlockEntities)) {
    const key = parseInt(k, 10);
    const x = key & 1023, y = (key >> 20) & 1023;
    const t = S.treeDict(S.readTree(S.a85decode(pay)));
    const vol = S.decodeVoxels(t.cuboids);
    volumes[x + ',' + y] = vol;
    refCodes[x + ',' + y] = t.materials.map(id => schem.BlockCodes[String(id)]);
    for (let iy = 0; iy < 16; iy++) {
      for (let ix = 0; ix < 16; ix++) {
        const m = vol[(iy * 16 + 15) * 16 + ix];
        if (m === 255) continue;
        const code = schem.BlockCodes[String(t.materials[m])];
        if (codeIdx[code] === undefined) {
          codeIdx[code] = palette.length;
          palette.push({ code: code, name: code });
        }
        const gy = y * 16 + iy;
        pixels[(h - 1 - gy) * w + (x * 16 + ix)] = codeIdx[code];
      }
    }
  }
  return { plan: { grid: { w, h, blocksX: sx, blocksY: sy, voxel: 16 }, pixels, palette }, volumes, refCodes };
}

const files = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).sort();
let totalBe = 0, totalBytesIdentical = 0, totalCuboids = 0, totalVoxelExact = 0;
let pipelineBlocks = 0, pipelineExact = 0, cleanSlab = 0;

for (const f of files) {
  const schem = readPlan(f);
  if (!schem.BlockEntities) continue;

  for (const [k, pay] of Object.entries(schem.BlockEntities)) {
    totalBe++;
    const raw = S.a85decode(pay);
    const items = S.readTree(raw);
    const re = S.a85encode(S.writeTree(items));
    if (re === pay) totalBytesIdentical++;
    else check('byte-identical ' + f + ' ' + k, false);

    const t = S.treeDict(items);
    if (!t.cuboids || !t.cuboids.length) continue;

    const vol = S.decodeVoxels(t.cuboids);
    const best = S.mergeBest(vol);
    totalCuboids += best.length;
    if (S.decodeVoxels(best).every((v, i) => v === vol[i])) totalVoxelExact++;
    else check('voxel exact ' + f + ' ' + k, false);
  }

  // ---- full pipeline on single-layer arts
  const built = planFromExport(schem);
  if (built) {
    const { schematic, stats } = S.planToSchematic(built.plan, { depth: 2, face: 'front' });

    // container invariants
    check(f + ' size', schematic.SizeX === schem.SizeX && schematic.SizeY === schem.SizeY);
    check(f + ' indices count', schematic.Indices.length === schem.SizeX * schem.SizeY);
    check(f + ' ids aligned', schematic.BlockIds.length === schematic.Indices.length);
    check(f + ' indices set', JSON.stringify(schematic.Indices.slice().sort((a, b) => a - b)) ===
      JSON.stringify(schem.Indices.slice().sort((a, b) => a - b)));
    check(f + ' codes symbolic',
      Object.keys(schematic.BlockCodes).every(id => schematic.BlockCodes[id] === 'game:air' ||
        schematic.BlockCodes[id] === 'game:chiseledblock' || schematic.BlockCodes[id].includes(':')));

    for (const [k, pay] of Object.entries(schematic.BlockEntities)) {
      const key = parseInt(k, 10);
      const x = key & 1023, y = (key >> 20) & 1023;
      const t = S.treeDict(S.readTree(S.a85decode(pay)));
      const vol = S.decodeVoxels(t.cuboids);
      const ref = built.volumes[x + ',' + y];
      if (!ref) continue;
      pipelineBlocks++;
      // is the source a clean extruded slab at z=14..15?
      let slab = true;
      for (let iy = 0; iy < 16 && slab; iy++)
        for (let ix = 0; ix < 16 && slab; ix++) {
          const a = ref[(iy * 16 + 14) * 16 + ix], b = ref[(iy * 16 + 15) * 16 + ix];
          if (a !== b) slab = false;
          for (let z = 0; z < 14; z++) if (ref[(iy * 16 + z) * 16 + ix] !== 255) slab = false;
        }
      if (!slab) continue;
      cleanSlab++;
      // compare resolved block codes per voxel; material slot order is free
      const refCodes = built.refCodes[x + ',' + y];
      const mineCodes = t.materials.map(id => schematic.BlockCodes[String(id)]);
      let same = true;
      for (let i = 0; i < vol.length && same; i++) {
        const a = vol[i] === 255 ? null : mineCodes[vol[i]];
        const b = ref[i] === 255 ? null : refCodes[ref[i]];
        if (a !== b) same = false;
      }
      if (same) pipelineExact++;
      else check('pipeline ' + f + ' ' + k, false);
    }
  }
}

check('all payloads byte-identical (' + totalBytesIdentical + '/' + totalBe + ')',
  totalBytesIdentical === totalBe);
check('all merges voxel-exact (' + totalVoxelExact + '/' + totalBe + ')', totalVoxelExact === totalBe);
check('merge total cuboids == 10068, got ' + totalCuboids, totalCuboids === 10068);
check('pipeline reproduced game volumes (' + pipelineExact + '/' + cleanSlab + ')',
  cleanSlab > 0 && pipelineExact === cleanSlab);

// ---- schematicToPixels: import projection
{
  let checked = 0;
  for (const f of files) {
    const schem = readPlan(f);
    if (!schem.BlockEntities) continue;
    const proj = S.schematicToPixels(schem);
    check('project ' + f + ' dimensions',
      proj.w === schem.SizeX * 16 && proj.h === schem.SizeY * 16,
      proj.w + 'x' + proj.h);
    check('project ' + f + ' has materials', proj.distinct > 0, String(proj.distinct));
    check('project ' + f + ' every pixel resolves',
      proj.pixels.every(c => c === null || typeof c === 'string'));
    checked++;
  }
  check('projection covered all ' + checked + ' exports', checked === files.length);
}

console.log(`files ${files.length}  payloads ${totalBe}  cuboids ${totalCuboids}`);
console.log(`byte-identical ${totalBytesIdentical}/${totalBe}   voxel-exact merges ${totalVoxelExact}/${totalBe}`);
console.log(`plan->schematic->decode reproduced ${pipelineExact}/${cleanSlab} extruded game blocks`);
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} checks passed, ${fail} failed`);
fails.slice(0, 10).forEach(x => console.log('  ✗ ' + x));
process.exit(fail === 0 ? 0 : 1);
