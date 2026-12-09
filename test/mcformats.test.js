/* Minecraft format parser tests: real .litematic fixtures + synthetic Sponge/legacy containers.
 *
 * The two real fixtures double as the player-provided acceptance set. Volume and
 * non-air counts MUST match the file's own Metadata (TotalVolume / TotalBlocks) —
 * that is the authoritative checksum for the bit-packed BlockStates decode.
 *
 * Run: node test/mcformats.test.js
 */
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const assert = require('assert');
const MCNBT = require('../js/mcnbt.js');
const MF = require('../js/mcformats.js');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; }
  else { fail++; console.log('  FAIL: ' + name); }
}

/* ---------- minimal big-endian NBT writer (subset: ints, strings, lists, compounds, byte arrays) ---------- */
function wstr(_, s) {
  const u = Buffer.from(s, 'utf-8');
  const len = Buffer.alloc(2); len.writeUInt16BE(u.length, 0);
  return Buffer.concat([len, u]);
}
function nbtStr(name, s) { return Buffer.concat([Buffer.from([8]), wstr([], name), wstr([], s)]); }
function nbtInt(name, v) {
  const b = Buffer.alloc(4); b.writeInt32BE(v, 0);
  return Buffer.concat([Buffer.from([3]), wstr([], name), b]);
}
function nbtCompound(name, children) {
  const head = Buffer.concat([Buffer.from([10]), wstr([], name)]);
  return Buffer.concat([head, ...children, Buffer.from([0])]);
}
function nbtList(name, itemType, items) {
  const head = Buffer.concat([Buffer.from([9]), wstr([], name), Buffer.from([itemType]), (() => { const b = Buffer.alloc(4); b.writeInt32BE(items.length, 0); return b; })()]);
  return Buffer.concat([head, ...items]);
}
function nbtByteArray(name, bytes) {
  const b = Buffer.alloc(4); b.writeInt32BE(bytes.length, 0);
  return Buffer.concat([Buffer.from([7]), wstr([], name), b, Buffer.from(bytes)]);
}

/* ---------- synthetic Sponge .schem v2 ---------- */
function makeSpongeRoot() {
  const pal = ['minecraft:air', 'minecraft:stone', 'minecraft:glass', 'minecraft:dirt'];
  const paletteEntries = pal.map((n, i) => nbtInt(n, i));
  const cells = [1, 2, 3, 0, 1, 2, 3, 0];
  const offset = (() => {
    const b = Buffer.from([11]); const nm = wstr([], 'Offset'); const len = Buffer.alloc(4); len.writeInt32BE(3, 0);
    const vals = Buffer.alloc(12); vals.writeInt32BE(5, 0); vals.writeInt32BE(64, 4); vals.writeInt32BE(-7, 8);
    return Buffer.concat([b, nm, len, vals]);
  })();
  return nbtCompound('', [
    nbtCompound('Schematic', [
      nbtInt('Version', 2),
      nbtInt('DataVersion', 2586),
      nbtCompound('Metadata', [nbtStr('Name', 'test')]),
      nbtInt('Width', 2), nbtInt('Height', 2), nbtInt('Length', 2),
      offset,
      nbtCompound('Palette', paletteEntries),
      nbtByteArray('BlockData', cells),
    ]),
  ]);
}

/* ---------- synthetic legacy .schematic (MCEdit v1) ---------- */
function makeLegacyRoot() {
  const cells = []; // 2x2x2
  cells.push(1, 3, 4, 0, 1, 3, 4, 0); // ids: 1 stone, 3 dirt, 4 cobblestone, 0 air
  return nbtCompound('Schematic', [
    nbtStr('Materials', 'Alpha'),
    nbtInt('Width', 2), nbtInt('Height', 2), nbtInt('Length', 2),
    nbtByteArray('Blocks', cells),
    nbtByteArray('Data', Buffer.alloc(2)), // nibble array
  ]);
}

/* ---------- real fixtures ---------- */
const FIXTURES = [
  { path: '/home/mskof/dev/Dwarf.litematic', volume: 62930, blocks: 8029, size: [31, 58, 35] },
  { path: '/home/mskof/dev/JP-House1-from-abfielder.litematic', volume: 26418, blocks: 4188, size: [37, 21, 34] },
];

console.log('== real .litematic fixtures ==');
for (const fx of FIXTURES) {
  ok(fs.existsSync(fx.path), 'fixture exists: ' + fx.path);
  if (!fs.existsSync(fx.path)) continue;
  const nbt = MCNBT.readNBT(zlib.gunzipSync(fs.readFileSync(fx.path)));
  const r = MF.parseLitematic(nbt);
  const total = r.counts.reduce((a, b) => a + Number(b), 0);
  ok(r.size[0] === fx.size[0] && r.size[1] === fx.size[1] && r.size[2] === fx.size[2],
    `${fx.path}: size ${r.size} == ${fx.size}`);
  ok(total === fx.volume, `${fx.path}: decoded volume ${total} == TotalVolume ${fx.volume}`);
  const air = r.airIndex >= 0 ? Number(r.counts[r.airIndex]) : 0;
  ok(total - air === fx.blocks, `${fx.path}: non-air ${total - air} == TotalBlocks ${fx.blocks}`);
  ok(r.airIndex === 0, `${fx.path}: air is palette index 0`);
  // negative-axis fold: blocks must be read, not undefined (undefined would coerce to 0 air)
  ok(r.blocks.length === fx.volume, `${fx.path}: blocks array length == volume`);
  const md = nbt.value.Metadata;
  ok(md && Number(md.TotalBlocks) === fx.blocks, `${fx.path}: fixture metadata sanity`);
}

/* ---------- synthetic sponge ---------- */
console.log('== synthetic Sponge .schem v2 ==');
{
  const root = makeSpongeRoot();
  const r = MF.parseSchem(MCNBT.readNBT(root));
  ok(r.size.join(',') === '2,2,2', 'sponge size 2,2,2');
  ok(r.origin.join(',') === '5,64,-7', 'sponge offset parsed');
  ok(r.airIndex === 0, 'sponge air index 0');
  ok(r.palette[2].name === 'minecraft:glass', 'sponge palette name lookup');
  // x fastest, z mid, y outer: cell (0,0,0)=stone(1), (1,0,0)=glass(2), (0,1,0)... index=(y*2+z)*2+x
  ok(r.blocks[0] === 1, 'sponge cell (0,0,0) = stone');
  ok(r.blocks[1] === 2, 'sponge cell (1,0,0) = glass');
  ok(r.blocks[2] === 3, 'sponge cell (0,0,1) = dirt');
  ok(r.blocks[3] === 0, 'sponge cell (1,0,1) = air');
  ok(r.blocks[7] === 0, 'sponge cell (1,1,1) = air');
  const total = r.counts.reduce((a, b) => a + Number(b), 0);
  ok(total === 8, 'sponge counts sum == volume');
}

/* ---------- synthetic legacy ---------- */
console.log('== synthetic legacy .schematic ==');
{
  const root = makeLegacyRoot();
  const r = MF.parseSchem(MCNBT.readNBT(root));
  ok(r.size.join(',') === '2,2,2', 'legacy size 2,2,2');
  ok(r.palette.length === 4, 'legacy palette = distinct ids');
  ok(r.palette[1].name === 'legacy:1', 'legacy id palette naming');
  ok(r.blocks[0] === 1, 'legacy cell (0,0,0) -> palette idx 1');
  const total = r.counts.reduce((a, b) => a + Number(b), 0);
  ok(total === 8, 'legacy counts sum == volume');
}

/* ---------- litematic negative-axis fold ---------- */
console.log('== negative axis fold ==');
{
  // Take the real Dwarf fixture; check a known asymmetric property:
  // the histogram must equal a straight linear decode (independent recomputation).
  const nbt = MCNBT.readNBT(zlib.gunzipSync(fs.readFileSync(FIXTURES[0].path)));
  const region = Object.values(nbt.value.Regions)[0];
  const packed = MF.decodePackedStates(region.BlockStates, 6, 62930);
  const r = MF.parseLitematic(nbt);
  const hist1 = {}, hist2 = {};
  packed.forEach((v) => { hist1[v] = (hist1[v] || 0) + 1; });
  r.blocks.forEach((v) => { hist2[v] = (hist2[v] || 0) + 1; });
  const same = JSON.stringify(hist1) === JSON.stringify(hist2);
  ok(same, 'fold preserves the multiset of palette indices (order remap only)');
  // and the fold must be a bijection: no cell left undefined->0 beyond packed's own air
  const airIdx = r.airIndex;
  ok(r.blocks.every((v) => v < r.palette.length), 'all cells in palette range');
  ok(airIdx >= 0, 'air index found');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
