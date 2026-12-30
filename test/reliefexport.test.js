/* Trim Kit WorldEdit export + MCView projection tests. Run from repo root. */
'use strict';
const assert = require('assert');
const S = require('../js/schematic.js');
const E = require('../js/reliefexport.js');
const AIR = 255;
let checks = 0;
function ok(value, name) { assert.ok(value, name); console.log('  ok ' + name); checks++; }
function key(x, y, z) { return x | (z << 10) | (y << 20); }
function fixture() {
  const solid = new Uint8Array(4096).fill(0);
  const relief = new Uint8Array(4096).fill(AIR);
  for (let x = 0; x < 16; x++) relief[(0 * 16 + 0) * 16 + x] = 3;
  return {
    size: [3, 1, 1], codes: ['game:stonebricks-andesite', 'game:planks-oak-ud', 'game:rockpolished-granite', 'game:plaster-white'],
    placements: [
      { x: 0, y: 0, z: 0, module: { id: 'solid', micro: solid } },
      { x: 2, y: 0, z: 0, module: { id: 'relief', micro: relief } }
    ],
    manifest: [{ slot: 0, x: 0, y: 0, z: 0 }, { slot: 1, x: 2, y: 0, z: 0 }]
  };
}
const kit = fixture();
const out = E.toSchematic(kit);
ok(out.schematic.SizeX === 3 && out.schematic.SizeY === 1 && out.schematic.SizeZ === 1, 'kit dimensions preserved');
ok(out.schematic.BlockIds[1] === 0 && out.schematic.Indices[1] === key(1, 0, 0), 'air gutter exported as air');
ok(out.schematic.BlockCodes[out.schematic.BlockIds[0]] === 'game:stonebricks-andesite', 'uniform full module becomes a plain material block');
ok(out.schematic.BlockCodes[out.schematic.BlockIds[2]] === 'game:chiseledblock', 'partial module becomes a chiseled block');
const encoded = out.schematic.BlockEntities[String(key(2, 0, 0))];
ok(typeof encoded === 'string' && encoded.length > 0, 'chiseled module has a block entity');
const tree = S.treeDict(S.readTree(S.a85decode(encoded)));
ok(tree.materials.length === 1 && out.schematic.BlockCodes[tree.materials[0]] === 'game:plaster-white', 'global material slot remapped to local material zero');
const decoded = S.decodeVoxels(tree.cuboids);
for (let x = 0; x < 16; x++) {
  ok(decoded[(0 * 16 + 0) * 16 + x] === 0, 'relief source voxel ' + x + ' preserved');
  if (x === 0) ok(decoded[(0 * 16 + 1) * 16 + x] === AIR, 'air in relief depth preserved');
}
ok(out.stats.blocks === 2 && out.stats.chiseledCells === 1 && out.stats.plainCells === 1, 'export stats count occupied modules, not air gutters');
ok(out.stats.jsonBytes === JSON.stringify(out.schematic).length, 'json byte estimate comes from actual schematic');
const pv = E.preview(kit);
ok(pv.kind[0] === 1 && pv.kind[1] === 0 && pv.kind[2] === 2, 'preview distinguishes plain, air and chiseled cells');
ok(pv.microMap.has(2) && pv.microMap.get(2)[0] === 3, 'preview uses original global material slots');
ok(pv.matIdx[2] === 3, 'preview dominant material is the actual relief material');
const duplicateMicro = new Uint8Array(4096).fill(AIR);
for (let x = 0; x < 16; x++) {
  duplicateMicro[(0 * 16 + 0) * 16 + x] = 0;
  duplicateMicro[(0 * 16 + 1) * 16 + x] = 1;
}
const duplicateKit = {size:[1,1,1],codes:['game:stonebricks-andesite','game:stonebricks-andesite'],placements:[{x:0,y:0,z:0,module:{id:'duplicates',micro:duplicateMicro}}]};
const duplicateOut = E.toSchematic(duplicateKit);
const duplicateTree = S.treeDict(S.readTree(S.a85decode(duplicateOut.schematic.BlockEntities['0'])));
ok(duplicateTree.materials.length === 1, 'same-code Base/Body roles collapse to one local material');
ok(S.decodeVoxels(duplicateTree.cuboids).every(v => v === 0 || v === AIR), 'same-code roles preserve both regions after local dedupe');
assert.throws(() => E.toSchematic({ size: [1, 1, 1], placements: [], codes: [] }), /at least one module/i);
console.log('  ok empty kits rejected'); checks++;
console.log(`\n${checks} relief-export checks passed`);
