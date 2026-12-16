/* MCTransform tests: crop -> flip -> scale -> chiseled downscale -> export.
 * Run: node test/mctransform.test.js
 */
'use strict';
const assert = require('assert');
const MT = require('../js/mctransform.js');
const S = require('../js/schematic.js');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; }
  else { fail++; console.log('  FAIL: ' + name); }
}

/* fake MCFormats result: palette of named blocks, blocks filled by fn */
function fakeParsed(sx, sy, sz, fn, names) {
  names = names || ['minecraft:stone', 'minecraft:oak_planks', 'minecraft:dirt', 'minecraft:air'];
  const blocks = new Uint32Array(sx * sy * sz);
  for (let y = 0; y < sy; y++)
    for (let z = 0; z < sz; z++)
      for (let x = 0; x < sx; x++) blocks[(y * sz + z) * sx + x] = fn(x, y, z);
  return { size: [sx, sy, sz], blocks, palette: names.map(n => ({ name: n })), counts: new Array(names.length).fill(0), airIndex: names.indexOf('minecraft:air') };
}

const MAP3 = [{ index: 0, code: 'game:A', vsColor: '#111111' }, { index: 1, code: 'game:B', vsColor: '#222222' }, { index: 2, code: 'game:C', vsColor: '#333333' }];

console.log('== resolveScale ==');
{
  ok(MT.resolveScale(1).mode === 'pass', '1 = pass');
  ok(MT.resolveScale(2).mode === 'up' && MT.resolveScale(2).f === 2, '2 = up f2');
  ok(MT.resolveScale(0.5).mode === 'down' && MT.resolveScale(0.5).f === 2, '0.5 = down f2');
  ok(MT.resolveScale(1 / 3).mode === 'down' && Math.abs(MT.resolveScale(1 / 3).f - 3) < 1e-9, '1/3 = down f3');
  ok(MT.resolveScale(1 / 16).mode === 'down' && MT.resolveScale(1 / 16).f === 16, '1/16 = down f16');
  ok(MT.resolveScale(8).mode === 'up' && MT.resolveScale(8).f === 8, '8 = up f8');
  assert.throws(() => MT.resolveScale(9), 'scale > 8 throws');
  assert.throws(() => MT.resolveScale(1 / 32), 'scale < 1/16 throws');
  pass += 2;
}

console.log('== flip (size [3,2,2], cell i = (y*2+z)*3+x, value x + 4*y) ==');
{
  const names = Array.from({ length: 8 }, (_, i) => 'minecraft:block' + i);
  const map = names.map((_, i) => ({ index: i, code: 'game:m' + i, vsColor: '#000' }));
  const p2 = fakeParsed(3, 2, 2, (x, y) => x + 4 * y, names);
  const flipY = MT.buildOutput(p2, map, { flip: { y: true } });
  ok(flipY.matIdx[6] === 0, 'new row y=1 holds old row y=0 (idx 0)');
  ok(flipY.matIdx[0] === 4, 'new row y=0 holds old row y=1 (idx 4)');
  const flipX = MT.buildOutput(p2, map, { flip: { x: true } });
  ok(flipX.matIdx[0] === 2 && flipX.matIdx[2] === 0, 'flip x mirrors columns');
  const flipZ = MT.buildOutput(fakeParsed(2, 2, 3, (x, y, z) => z, names), map, { flip: { z: true } });
  ok(flipZ.matIdx[0] === 2, 'flip z mirrors depth');
  const cf = MT.buildOutput(p2, map, { crop: { x: 1, y: 0, z: 0, sx: 2, sy: 2, sz: 2 }, flip: { x: true } });
  ok(cf.size[0] === 2 && cf.matIdx[0] === 2, 'crop->flip: flipped within the cropped region');
}

console.log('== downscale f=2: uniform stays plain ==');
{
  const p = fakeParsed(4, 4, 4, (x) => (x < 2 ? 0 : 1));
  const out = MT.buildOutput(p, MAP3, { scale: 0.5 });
  ok(out.size.join(',') === '2,2,2', `out size 2,2,2 (got ${out.size})`);
  ok(out.kind[0] === 1 && out.matIdx[0] === 0, 'uniform slab A -> plain idx0');
  ok(out.kind[1] === 1 && out.matIdx[1] === 1, 'uniform slab B -> plain idx1');
}

console.log('== downscale f=2: mixed cube -> chiseled, 8 subvoxels per source block ==');
{
  const p = fakeParsed(4, 4, 4, (x) => (x % 2));
  const out = MT.buildOutput(p, MAP3, { scale: 0.5, wantMicro: true });
  ok(out.kind.every(k => k === 2), 'all 8 output blocks chiseled');
  const mv = out.microMap.get(0);
  ok(mv[0] === 0 && mv[7] === 0 && mv[8] === 1 && mv[15] === 1, 'x microvoxels split 8/8 between source blocks 0 and 1');
  ok(mv[16] === mv[0], 'y subvoxels follow the source');
  ok(mv.every(v => v !== MT.AIRVOX), 'no air voxels in a fully filled region');
  const out2 = MT.buildOutput(p, MAP3, { scale: 0.5, threshold: 1 });
  ok(out2.kind.every(k => k === 1), 'threshold 1 -> never chiseled');
}

console.log('== downscale: partial air fill -> chiseled with air ==');
{
  const p = fakeParsed(2, 2, 2, (x, y) => (y < 1 ? 0 : 3)); // top stone, bottom air (idx 3)
  const out = MT.buildOutput(p, MAP3, { scale: 0.5, wantMicro: true });
  ok(out.kind[0] === 2, 'half-filled cube -> chiseled');
  const mv = out.microMap.get(0);
  let airVox = 0, solidVox = 0;
  for (let i = 0; i < 4096; i++) { if (mv[i] === MT.AIRVOX) airVox++; else solidVox++; }
  ok(solidVox === 2048 && airVox === 2048, `half the micro-voxels air (${solidVox} solid / ${airVox} air)`);
}

console.log('== 17 distinct -> plain; exactly 16 -> chiseled ==');
{
  const names = Array.from({ length: 32 }, (_, i) => 'minecraft:m' + i);
  const map = names.map((_, i) => ({ index: i, code: 'game:m' + i, vsColor: '#000' }));
  const p = fakeParsed(16, 16, 16, (x, y) => x + (y >= 8 ? 16 : 0), names);
  const out = MT.buildOutput(p, map, { scale: 1 / 16, wantMicro: true });
  ok(out.size.join(',') === '1,1,1', 'f=16 -> single output block');
  ok(out.kind[0] === 1, '17 distinct materials -> plain majority');
  ok(out.matIdx[0] === 0, 'majority is the first inserted (tie)');
  const p2 = fakeParsed(16, 16, 16, (x) => Math.min(15, x), names);
  const out2 = MT.buildOutput(p2, map, { scale: 1 / 16, wantMicro: true });
  ok(out2.kind[0] === 2, '16 distinct -> chiseled');
}

console.log('== unmapped -> air voxels/cells ==');
{
  const MAP2 = MAP3.slice(0, 2); // index 2 has no mapping
  const p = fakeParsed(2, 2, 2, () => 2); // idx 2 unmapped
  const res = MT.toVSSchematic(p, MAP2, {});
  ok(res.schematic.BlockIds.every(id => id === 0), 'unmapped-only export is all air');
  ok(res.stats.unmappedCells === 8, 'unmappedCells counted per cell (8)');
  ok(res.stats.unmappedBlocks['minecraft:dirt'] === 8, 'unmapped names tallied');
  const out = MT.buildOutput(p, MAP2, { wantMicro: true, scale: 1 / 16 });
  ok(out.microMap.size === 0, 'no chiseled cells in an unmapped-only build');
  const ext = MT.extractRegion(p, null, null);
  const sc = MT.sampleCell(p, ext.region, ext.size, 16, 0, 0, 0, MT.airSetOf(p), {}, 0.05, true, true);
  ok(sc.kind === 0 && sc.micro.every(v => v === MT.AIRVOX), 'sampleCell: unmapped-only region classifies air, micro all AIRVOX');
  // mixed: 50% stone + 50% unmapped -> chiseled stone with air
  const p2 = fakeParsed(4, 4, 4, (x) => (x % 2 ? 2 : 0));
  const res2 = MT.toVSSchematic(p2, MAP2, { scale: 0.5 });
  ok(res2.stats.chiseledBlocks === 8, 'stone+unmapped -> chiseled stone with air voxels');
  const ent = S.treeDict(S.readTree(S.a85decode(res2.schematic.BlockEntities['0'])));
  const codes = ent.materials.map(id => res2.schematic.BlockCodes[String(id)]);
  ok(codes.length === 1 && codes[0] === 'game:A', 'single material in the BE');
}

console.log('== upscale ==');
{
  const p = fakeParsed(2, 2, 2, (x, y, z) => x);
  const out = MT.buildOutput(p, MAP3, { scale: 2 });
  ok(out.size.join(',') === '4,4,4', '2x doubles each axis');
  ok(out.kind.every(k => k === 1), 'upscale is plain');
  ok(out.matIdx[3] === 1 && out.matIdx[0] === 0, 'nearest replicate');
  const outF = MT.buildOutput(fakeParsed(3, 2, 2, () => 0), MAP3, { scale: 1.5 });
  ok(outF.size.join(',') === '5,3,3', `fractional upscale rounds (got ${outF.size})`);
}

console.log('== scale 1 equivalence with MCExport ==');
{
  const fs = require('fs');
  const zlib = require('zlib');
  const MCNBT = require('../js/mcnbt.js');
  const MF = require('../js/mcformats.js');
  const MCMap = require('../js/mcmap.js');
  const MCExport = require('../js/mcexport.js');
  const mcColors = JSON.parse(fs.readFileSync('mc-colors.json', 'utf8'));
  const curated = JSON.parse(fs.readFileSync('mc-vs-map.json', 'utf8')).map;
  const vsPalette = JSON.parse(fs.readFileSync('block-palette.json', 'utf8')).blocks;
  const parsed = MF.parseLitematic(MCNBT.readNBT(zlib.gunzipSync(fs.readFileSync('/home/mskof/dev/Dwarf.litematic'))));
  const mapping = MCMap.buildMapping(parsed, mcColors, curated, vsPalette);
  const a = MCExport.toVSSchematic(parsed, mapping, { allowUnmapped: true });
  const b = MT.toVSSchematic(parsed, mapping, {});
  ok(b.schematic.SizeX === a.schematic.SizeX && b.schematic.SizeY === a.schematic.SizeY && b.schematic.SizeZ === a.schematic.SizeZ, 'same size');
  const codeA = a.schematic.BlockIds.map(id => a.schematic.BlockCodes[String(id)] || 'air');
  const codeB = b.schematic.BlockIds.map(id => b.schematic.BlockCodes[String(id)] || 'air');
  ok(codeA.join('|') === codeB.join('|'), 'per-cell codes identical (ids may renumber)');
  ok(b.schematic.Indices.join(',') === a.schematic.Indices.join(','), 'indices identical');
  ok(Object.keys(b.schematic.BlockEntities).length === 0, 'no BEs at scale 1 (uniform cubes stay plain)');
  ok(b.stats.blocks === a.stats.blocks, `blocks equal (${b.stats.blocks})`);
  ok(b.stats.jsonBytes < 6 * 1024 * 1024, `scale-1 export compact (${(b.stats.jsonBytes / 1024).toFixed(0)} KiB)`);
}

console.log('== chiseled export: BE roundtrip matches micro data ==');
{
  const p = fakeParsed(4, 4, 4, (x) => (x % 2));
  const res = MT.toVSSchematic(p, MAP3, { scale: 0.5 });
  const s = res.schematic;
  ok(s.SizeX === 2 && s.SizeY === 2 && s.SizeZ === 2, 'downscaled size');
  ok(s.BlockCodes['1'] === 'game:chiseledblock', 'id 1 is chiseledblock');
  ok(Object.keys(s.BlockEntities).length === 8, '8 chiseled BEs');
  const ent = S.treeDict(S.readTree(S.a85decode(s.BlockEntities['0'])));
  ok(ent.blockCode === 'chiseledblock', 'BE blockCode');
  const vol = S.decodeVoxels(ent.cuboids);
  const codes = ent.materials.map(id => s.BlockCodes[String(id)]);
  ok(vol[0] === codes.indexOf('game:A'), 'microvoxel 0 = slot of game:A');
  ok(vol[8] === codes.indexOf('game:B'), 'microvoxel 8 = slot of game:B');
  ok(vol[4095] === codes.indexOf('game:B'), 'last microvoxel = slot of game:B');
  ok(ent.acVoxelChiselMaterialCodes.join('|') === codes.join('|'), 'material codes carried');
  ok(res.stats.chiseledBlocks === 8, `stats chiseledBlocks (${res.stats.chiseledBlocks})`);
  ok(res.stats.chiselOps > 0, 'chisel ops counted');
  ok(res.stats.jsonBytes > 8 * 100, 'chiseled export heavier than plain');
  // flip y on the same fixture: exported BE must mirror
  const resF = MT.toVSSchematic(p, MAP3, { scale: 0.5, flip: { y: true } });
  const entF = S.treeDict(S.readTree(S.a85decode(resF.schematic.BlockEntities['0'])));
  ok(entF.cuboids.join(',') === ent.cuboids.join(','), 'y-flip of a y-uniform fixture is cuboid-identical');
}

console.log('== serialized chiseled payload preserves source air ==');
{
  const p = fakeParsed(2, 2, 2, (x, y) => (y === 0 ? 0 : 3)); // lower half stone, upper half air
  const res = MT.toVSSchematic(p, MAP3, { scale: 0.5 });
  const t = S.treeDict(S.readTree(S.a85decode(res.schematic.BlockEntities['0'])));
  const vol = S.decodeVoxels(t.cuboids);
  let solid = 0, air = 0;
  for (const v of vol) { if (v === S.AIR) air++; else solid++; }
  ok(res.stats.chiseledBlocks === 1, 'mixed occupied/air output cell is chiseled');
  ok(solid === 2048 && air === 2048, `serialized voxel volume preserves half-air shape (${solid} solid / ${air} air)`);
}

console.log('== fractional downscale f=1.5 ==');
{
  const p = fakeParsed(3, 3, 3, (x) => x % 2);
  const out = MT.buildOutput(p, MAP3, { scale: 1 / 1.5, wantMicro: true });
  ok(out.size.join(',') === '2,2,2', `floor(3/1.5)=2 (got ${out.size})`);
  ok(out.kind.every(k => k === 2), 'mixed fractional regions chiseled');
  let bad = 0;
  out.microMap.forEach(mv => { for (let i = 0; i < mv.length; i++) { const v = mv[i]; if (v !== MT.AIRVOX && v > 1) bad++; } });
  ok(bad === 0, 'nearest sampling never leaves the region');
}

console.log('== crop volume + 1024 packing guard ==');
{
  const p = fakeParsed(200, 200, 200, () => 0);
  assert.throws(() => MT.toVSSchematic(p, MAP3, { crop: { x: 0, y: 0, z: 0, sx: 201, sy: 1, sz: 1 } }), 'crop beyond bounds throws');
  assert.throws(() => MT.toVSSchematic(p, MAP3, { crop: { x: 0, y: 0, z: 0, sx: 1, sy: 1, sz: 0 } }), 'non-positive crop throws');
  assert.throws(() => MT.toVSSchematic(p, MAP3, { scale: 8 }), 'upscale beyond the packing limit throws');
  pass += 3;
}

console.log('== world fixture: Dwarf.litematic halved with chisel ==');
{
  const fs = require('fs');
  const zlib = require('zlib');
  const MCNBT = require('../js/mcnbt.js');
  const MF = require('../js/mcformats.js');
  const MCMap = require('../js/mcmap.js');
  const mcColors = JSON.parse(fs.readFileSync('mc-colors.json', 'utf8'));
  const curated = JSON.parse(fs.readFileSync('mc-vs-map.json', 'utf8')).map;
  const vsPalette = JSON.parse(fs.readFileSync('block-palette.json', 'utf8')).blocks;
  const parsed = MF.parseLitematic(MCNBT.readNBT(zlib.gunzipSync(fs.readFileSync('/home/mskof/dev/Dwarf.litematic'))));
  const mapping = MCMap.buildMapping(parsed, mcColors, curated, vsPalette);
  const t0 = Date.now();
  const res = MT.toVSSchematic(parsed, mapping, { scale: 0.5 });
  const ms = Date.now() - t0;
  const s = res.schematic;
  ok(s.SizeX === 15 && s.SizeY === 29 && s.SizeZ === 17, `halved size (got ${s.SizeX}x${s.SizeY}x${s.SizeZ})`);
  ok(res.stats.chiseledBlocks > 0 && res.stats.plainBlocks > 0, `mixed mode: ${res.stats.plainBlocks} plain + ${res.stats.chiseledBlocks} chiseled`);
  ok(res.stats.jsonBytes < 1024 * 1024, `halved Dwarf export compact (${(res.stats.jsonBytes / 1024).toFixed(0)} KiB)`);
  console.log(`  (f=2 pipeline: ${ms} ms, ${(res.stats.jsonBytes / 1024).toFixed(0)} KiB, ${res.stats.chiselOps} chisel ops)`);
  // f=4 quarter-size must also hold together
  const q = MT.toVSSchematic(parsed, mapping, { scale: 0.25 });
  ok(q.schematic.SizeX === 7 && q.schematic.SizeY === 14 && q.schematic.SizeZ === 8, `quartered size (got ${q.schematic.SizeX}x${q.schematic.SizeY}x${q.schematic.SizeZ})`);
}

console.log('== regression: chiseled cells never serialize as null (server NRE 2026-12-16) ==');
{
  // codeToId['game:chiseledblock'] must be seeded: chiseled BlockIds went
  // `undefined` -> JSON null -> server's Newtonsoft threw on List<int> ->
  // ImportTool previewed a NULL schematic -> "Object reference not set".
  const p = fakeParsed(4, 4, 4, (x) => (x % 2));
  const res = MT.toVSSchematic(p, MAP3, { scale: 0.5 });
  const json = JSON.stringify(res.schematic);
  ok(!/"BlockIds":\[[^\]]*null/.test(json), 'no null in serialized BlockIds');
  ok(res.schematic.BlockIds.every(id => typeof id === 'number'), 'every BlockIds entry is a number');
  const chId = Object.keys(res.schematic.BlockCodes).find(k => res.schematic.BlockCodes[k] === 'game:chiseledblock');
  ok(res.schematic.BlockIds.filter(id => id === Number(chId)).length === 8, 'all 8 chiseled cells carry the chiseledblock id');
  // and the WorldEdit reader round-trips what it needs: BE keys == chiseled positions
  const beKeys = new Set(Object.keys(res.schematic.BlockEntities).map(Number));
  const chCells = new Set(res.schematic.Indices.filter((_, i) => res.schematic.BlockIds[i] === Number(chId)));
  ok(beKeys.size === chCells.size && [...beKeys].every(k => chCells.has(k)), 'BE positions == chiseled positions');
  // empty-material chiseled cell falls back to a plain block, never a broken BE
  const MAP2 = MAP3.slice(0, 2);
  const p2 = fakeParsed(2, 2, 2, (x, y) => (x % 2 ? 2 : 0)); // half unmapped micro
  const res2 = MT.toVSSchematic(p2, MAP2, { scale: 0.5 });
  const e = S.treeDict(S.readTree(S.a85decode(res2.schematic.BlockEntities['0'])));
  ok((e.materials || []).length > 0 || res2.schematic.BlockEntities['0'] === undefined, 'no material-less chiseled BE');
  const matsOk = Object.keys(res2.schematic.BlockEntities).every(k => {
    const t = S.treeDict(S.readTree(S.a85decode(res2.schematic.BlockEntities[k])));
    return (t.materials || []).length > 0 && (t.cuboids || []).length > 0;
  });
  ok(matsOk, 'every emitted BE has materials and cuboids');
}

console.log(`\nmctransform: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
