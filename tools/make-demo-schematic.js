#!/usr/bin/env node
/* Builds a demo schematic that has REAL transparent pixels, to exercise the
 * game:air path (partially painted blocks + fully empty cells).
 *
 *   node tools/make-demo-schematic.js [outDir]
 *
 * Default outDir is the local WorldEdit folder so the result can be imported
 * with /we import chiselmage-demo-air-2x.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../js/schematic.js');

const OUT = process.argv[2] ||
  '/mnt/c/Users/Gordon/AppData/Roaming/VintagestoryData/WorldEdit';
const REPO = path.join(__dirname, '..');

// A plus/cross with a square hole punched through the middle, on a 4x4 block
// canvas. Chosen because it exercises BOTH air paths at once:
//   * the four corner cells never get touched  -> block id 0 ("game:air" cell)
//   * the hole lands inside four cells         -> chiselled block with missing voxels
const W = 64, H = 64;          // 4x4 blocks, 1 px = 1 voxel
const pixels = new Array(W * H).fill(null);

const BAR = 8;                 // half-width of each arm, in px
const HOLE = 4;                // half-size of the square hole, in px
const CX = W / 2, CY = H / 2;

// colours taken from the shipped palette so the import colourises correctly
const pal = JSON.parse(fs.readFileSync(path.join(REPO, 'block-palette.json'), 'utf8')).blocks;
function pickLum(brightest) {
  return pal.map(e => ({
    e, lum: parseInt(e.color.slice(1, 3), 16) * 0.3 +
            parseInt(e.color.slice(3, 5), 16) * 0.6 +
            parseInt(e.color.slice(5, 7), 16) * 0.1,
  })).filter(o => o.e.category === 'Polished Rock')
    .sort((a, b) => brightest ? b.lum - a.lum : a.lum - b.lum)[0].e;
}
const LIGHT = pickLum(true), DARK = pickLum(false);
console.log('demo colours: light=%s (%s)  dark=%s (%s)',
  LIGHT.code, LIGHT.color, DARK.code, DARK.color);

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const inV = Math.abs(x + 0.5 - CX) < BAR;
    const inH = Math.abs(y + 0.5 - CY) < BAR;
    if (!inV && !inH) continue;                                    // transparent
    const inHole = Math.abs(x + 0.5 - CX) < HOLE && Math.abs(y + 0.5 - CY) < HOLE;
    if (inHole) continue;                                          // transparent hole
    // inner third of each arm in the dark material so the demo shows two materials
    const edge = (inV ? Math.abs(y + 0.5 - CY) : Math.abs(x + 0.5 - CX));
    pixels[y * W + x] = edge < BAR / 2 ? LIGHT.code : DARK.code;
  }
}

// plan pixels are palette indices, 255 = empty
const idx = new Map();
const palette = [];
const planPixels = pixels.map(code => {
  if (!code) return 255;
  if (!idx.has(code)) { idx.set(code, palette.length); palette.push({ code, name: code }); }
  return idx.get(code);
});

const plan = { grid: { w: W, h: H, voxel: 16, blocksX: W / 16, blocksY: H / 16 }, pixels: planPixels, palette };

for (const depth of [2, 'full']) {
  const { schematic, stats } = S.planToSchematic(plan, { depth, face: 'front' });
  const tag = depth === 'full' ? 'solid' : 'd' + depth;
  const file = path.join(OUT, `chiselmage-demo-air-${tag}.json`);
  fs.writeFileSync(file, JSON.stringify(schematic));

  // ---- verify what we just wrote
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  const proj = S.schematicToPixels(back);
  const norm = c => (c == null ? null : (c.includes(':') ? c : 'game:' + c));

  const cellsX = back.SizeX, cellsY = back.SizeY;
  const perCell = new Map();
  for (const [k, pay] of Object.entries(back.BlockEntities)) {
    const t = S.treeDict(S.readTree(S.a85decode(pay)));
    const vol = S.decodeVoxels(t.cuboids);
    let painted = 0, holes = 0;
    for (let iy = 0; iy < 16; iy++)
      for (let ix = 0; ix < 16; ix++) {
        let solid = false;
        for (let z = 15; z >= 0; z--) if (vol[(iy * 16 + z) * 16 + ix] !== 255) { solid = true; break; }
        if (solid) painted++; else holes++;
      }
    perCell.set(parseInt(k, 10), { painted, holes });
  }
  const totalCells = cellsX * cellsY;
  const airCells = totalCells - Object.keys(back.BlockEntities).length;
  const holeCells = [...perCell.values()].filter(c => c.holes > 0).length;

  const airIdUsed = back.BlockIds.filter(id => id === 0).length;
  const mismatch = proj.pixels.filter((p, i) => norm(p) !== norm(pixels[i])).length;

  console.log(`\n${path.basename(file)}`);
  console.log(`  ${back.SizeX}x${back.SizeY}x${back.SizeZ} blocks, ${(fs.statSync(file).size / 1024).toFixed(1)} KiB`);
  console.log(`  BlockCodes: ${JSON.stringify(back.BlockCodes)}`);
  console.log(`  cells: ${totalCells} total, ${Object.keys(back.BlockEntities).length} chiselled, ` +
              `${airCells} fully empty (block id 0), ${holeCells} chiselled cells with holes`);
  console.log(`  air ids in BlockIds: ${airIdUsed}`);
  let maxFilled = 0, minFilled = 1e9;
  for (const [k, pay] of Object.entries(back.BlockEntities)) {
    const t = S.treeDict(S.readTree(S.a85decode(pay)));
    const vol = S.decodeVoxels(t.cuboids);
    let n = 0; for (let i = 0; i < vol.length; i++) if (vol[i] !== 255) n++;
    maxFilled = Math.max(maxFilled, n); minFilled = Math.min(minFilled, n);
  }
  console.log(`  voxels per chiselled cell: ${minFilled}..${maxFilled} (depth 2 => <=512, solid => <=4096)`);
  console.log(`  chisel ops: ${stats.chiselOps} (${stats.opsPerBlock.toFixed(1)}/block)`);
  console.log(`  re-projected: ${proj.w}x${proj.h}, face=${proj.face}, ${proj.distinct} materials, ` +
              `${proj.pixels.filter(p => p === null).length} transparent px`);
  console.log(`  round-trip pixel mismatches: ${mismatch}`);
  if (airCells === 0 || holeCells === 0 || mismatch !== 0) console.log('  !!! DEMO DOES NOT COVER BOTH AIR PATHS');
}

// ascii preview of the art
console.log('\nart:');
for (let y = 0; y < H; y += 2) {
  let row = '';
  for (let x = 0; x < W; x += 2) {
    const c = pixels[y * W + x];
    row += c === null ? '.' : (c === LIGHT.code ? '#' : '+');
  }
  console.log('  ' + row);
}
