/* Export tests: fixture -> mapping -> VS WorldEdit .json -> structural checks.
 * Run: node test/mcexport.test.js
 */
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const assert = require('assert');
const MCNBT = require('../js/mcnbt.js');
const MF = require('../js/mcformats.js');
const MCMap = require('../js/mcmap.js');
const MCExport = require('../js/mcexport.js');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; }
  else { fail++; console.log('  FAIL: ' + name); }
}

const mcColors = JSON.parse(fs.readFileSync('mc-colors.json', 'utf8'));
const curated = JSON.parse(fs.readFileSync('mc-vs-map.json', 'utf8')).map;
const vsPalette = JSON.parse(fs.readFileSync('block-palette.json', 'utf8')).blocks;

function loadParsed(path) {
  const nbt = MCNBT.readNBT(zlib.gunzipSync(fs.readFileSync(path)));
  return MF.parseLitematic(nbt);
}

console.log('== full pipeline: Dwarf.litematic ==');
{
  const parsed = loadParsed('/home/mskof/dev/Dwarf.litematic');
  const mapping = MCMap.buildMapping(parsed, mcColors, curated, vsPalette);
  const res = MCExport.toVSSchematic(parsed, mapping, { allowUnmapped: true });
  const s = res.schematic;
  const [sx, sy, sz] = [s.SizeX, s.SizeY, s.SizeZ];
  ok(sx === 31 && sy === 58 && sz === 35, `full-crop sizes ${sx}x${sy}x${sz} == source`);
  ok(s.GameVersion === '1.22.7', 'GameVersion 1.22.7');
  ok(s.BlockCodes['0'] === 'game:air', 'BlockCodes[0] = game:air');
  // packing invariant from the verified format reference
  const expected = new Set();
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) expected.add(x | (z << 10) | (y << 20));
  ok(s.Indices.length === expected.size, `Indices count ${s.Indices.length} == box volume`);
  ok(expected.size === new Set(s.Indices).size, 'Indices are unique');
  ok(s.Indices.every((p) => expected.has(p)), 'every packed position belongs to the box');
  ok(s.BlockIds.length === s.Indices.length, 'BlockIds parallel to Indices');
  ok(s.BlockIds.every((id) => id >= 0 && id < Object.keys(s.BlockCodes).length), 'every BlockIds value has a BlockCodes entry');
  ok(Object.keys(s.BlockEntities).length === 0, 'plain export has no block entities');
  ok(s.DecorIndices.length === 0 && s.Entities.length === 0, 'decor/entities empty');
  // per-code counts match mapping expectations
  const codeOf = {};
  Object.entries(s.BlockCodes).forEach(([id, c]) => { codeOf[id] = c; });
  const counts = {};
  s.BlockIds.forEach((id) => { if (id !== 0) counts[codeOf[id]] = (counts[codeOf[id]] || 0) + 1; });
  const expectedCounts = {};
  mapping.forEach((e) => { if (e.code) expectedCounts[e.code] = (expectedCounts[e.code] || 0) + e.count; });
  const kA = Object.keys(counts), kB = Object.keys(expectedCounts);
  ok(kA.length === kB.length, `distinct placed codes ${kA.length} == mapped codes ${kB.length}`);
  const mismatch = kA.filter((c) => counts[c] !== expectedCounts[c]);
  ok(mismatch.length === 0, `per-code cell counts match the mapping (mismatch: ${mismatch.slice(0, 3)})`);
  ok(res.stats.blocks === 8029 - (res.stats.unmappedCells || 0) || res.stats.blocks <= 8029, `non-air placed ${res.stats.blocks} <= source TotalBlocks 8029`);
  ok(res.stats.jsonBytes < 5 * 1024 * 1024, `31x58x35 export is compact (${(res.stats.jsonBytes / 1024).toFixed(0)} KiB)`);
}

console.log('== full pipeline: JP-House1 ==');
{
  const parsed = loadParsed('/home/mskof/dev/JP-House1-from-abfielder.litematic');
  const mapping = MCMap.buildMapping(parsed, mcColors, curated, vsPalette);
  const res = MCExport.toVSSchematic(parsed, mapping, { allowUnmapped: true });
  const s = res.schematic;
  ok(s.SizeX === 37 && s.SizeY === 21 && s.SizeZ === 34, 'sizes carried over');
  const expected = new Set();
  for (let y = 0; y < s.SizeY; y++) for (let z = 0; z < s.SizeZ; z++) for (let x = 0; x < s.SizeX; x++) expected.add(x | (z << 10) | (y << 20));
  ok(s.Indices.every((p) => expected.has(p)) && new Set(s.Indices).size === expected.size, 'packing invariant holds');
  ok(res.stats.jsonBytes < 2 * 1024 * 1024, `37x21x34 export compact (${(res.stats.jsonBytes / 1024).toFixed(0)} KiB)`);
}

console.log('== crop + scale ==');
{
  const parsed = loadParsed('/home/mskof/dev/Dwarf.litematic');
  const mapping = MCMap.buildMapping(parsed, mcColors, curated, vsPalette);
  const cropped = MCExport.toVSSchematic(parsed, mapping, { crop: { x: 4, y: 10, z: 5, sx: 16, sy: 24, sz: 12 }, allowUnmapped: true });
  ok(cropped.schematic.SizeX === 16 && cropped.schematic.SizeY === 24 && cropped.schematic.SizeZ === 12, 'crop sizes');
  ok(cropped.schematic.Indices.length === 16 * 24 * 12, 'crop volume');
  // crop contents must equal the corresponding slice of the full export
  const full = MCExport.toVSSchematic(parsed, mapping, { allowUnmapped: true });
  const cellOf = {};
  full.schematic.Indices.forEach((p, i) => { cellOf[p] = full.schematic.BlockIds[i]; });
  // compare by RESOLVED code, never by symbolic id (ids are assigned by first
  // encounter order and legitimately differ between two exports)
  const codeOfFull = {}, codeOfCrop = {};
  Object.entries(full.schematic.BlockCodes).forEach(([id, c]) => { codeOfFull[id] = c; });
  Object.entries(cropped.schematic.BlockCodes).forEach(([id, c]) => { codeOfCrop[id] = c; });
  let same = 0, diff = 0;
  for (let y = 0; y < 24; y++) for (let z = 0; z < 12; z++) for (let x = 0; x < 16; x++) {
    const p = (x + 4) | ((z + 5) << 10) | ((y + 10) << 20);
    const pc = x | (z << 10) | (y << 20);
    const i = cropped.schematic.Indices.indexOf(pc);
    if ((codeOfFull[cellOf[p]] || 'game:air') === (codeOfCrop[cropped.schematic.BlockIds[i]] || 'game:air')) same++; else diff++;
  }
  ok(diff === 0, `cropped cells match the full export slice by resolved code (diff ${diff})`);

  const down = MCExport.toVSSchematic(parsed, mapping, { crop: { sx: 16, sy: 16, sz: 16 }, scale: 0.5, allowUnmapped: true });
  ok(down.schematic.SizeX === 8 && down.schematic.SizeY === 8 && down.schematic.SizeZ === 8, 'half-scale sizes');
  const up = MCExport.toVSSchematic(parsed, mapping, { crop: { sx: 4, sy: 4, sz: 4 }, scale: 2, allowUnmapped: true });
  ok(up.schematic.SizeX === 8 && up.schematic.SizeY === 8 && up.schematic.SizeZ === 8, '2x-scale sizes');
}

console.log('== unmapped guard ==');
{
  const parsed = {
    size: [2, 1, 2],
    palette: [{ name: 'minecraft:air' }, { name: 'minecraft:totally_modded_block' }],
    blocks: new Uint32Array([1, 1, 1, 1]), counts: new Uint32Array([0, 4]), airIndex: 0
  };
  const mapping = [{ index: 1, count: 4, method: 'unmapped', code: null, vsColor: '#ff00ff' }];
  let threw = false;
  try { MCExport.toVSSchematic(parsed, mapping); } catch (e) { threw = true; }
  ok(threw, 'export refuses unmapped blocks without allowUnmapped');
  const res = MCExport.toVSSchematic(parsed, mapping, { allowUnmapped: true });
  ok(res.schematic.BlockIds.every((id) => id === 0), 'allowUnmapped places air for unmapped cells');
  ok(res.stats.unmappedCells === 4, 'unmapped cells counted');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
