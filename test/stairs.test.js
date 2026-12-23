/* Stairs designer core tests — geometry, walkability, export, recap. */
'use strict';
const assert = require('assert');
const Stairs = require('../js/stairs.js');
require('../js/schematic.js');           // sets globalThis.CMSchem
const CMS = globalThis.CMSchem;

const VOX = 16, HALF = 8, AIR = 255;
let n = 0;
function ok(c, msg) { n++; assert(c, msg); }

/* helpers ------------------------------------------------------------- */
function airish(v) { return v === null || v === 255; }
function voxAt(model, bx, by, bz, mx, my, mz) {
  const k = bx | (bz << 10) | (by << 20);
  const cell = model.cells.get(k);
  if (!cell) return null;
  return cell.vox[(my * 16 + mz) * 16 + mx];
}
function countSlotVoxels(model, slot) {
  let c = 0;
  model.cells.forEach(cell => {
    for (let i = 0; i < cell.vox.length; i++) if (cell.vox[i] === slot) c++;
  });
  return c;
}

/* 1. spec normalization ------------------------------------------------ */
{
  const s = Stairs.normalizeSpec({});
  ok(s.shape === 'straight' && s.width === 5 && s.rise === 6, 'defaults');
  ok(s.going === 0.5 && !s.chunky && s.railStyle === 'posts', 'default step/rail');
  ok(s.mats.main === 'game:stonebricks-andesite', 'default main material');
  ok(Stairs.normalizeSpec({ going: 3 }).going === 0.5, 'bad going clamped');
  ok(Stairs.normalizeSpec({ chunky: true }).going === 1, 'chunky forces going 1');
}

/* 2. straight chiseled — footprint + walkable half-steps ---------------- */
{
  const m = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none' });
  // N=8 half-steps, going 0.5 -> run 4 blocks; width 2; height 4
  ok(m.size[0] === 4 && m.size[1] === 4 && m.size[2] === 2, 'straight bbox 4x4x2, got ' + m.size);
  ok(m.chiseledCells > 0 && m.plainCells === 0, 'all chiseled when open+thin');
  // step 0: tread top at 0.5 -> cell(0,0,0) micro y0..8 x0..8 solid main
  // (x0..2 is nosing accent, sample beyond it)
  ok(voxAt(m, 0, 0, 0, 5, 7, 0) === 0, 'step0 tread solid at y=7,x=5');
  ok(voxAt(m, 0, 0, 0, 15, 7, 0) === null || voxAt(m, 0, 0, 0, 15, 7, 0) === 255,
     'no solid below later treads (open underside)');
  // step 1: tread top at 1.0 -> y8..16, x8..16 (x8..10 nosing, sample x13)
  ok(voxAt(m, 0, 0, 0, 13, 15, 0) === 0, 'step1 tread at y=15,x=13');
  ok(voxAt(m, 0, 0, 0, 0, 15, 0) === 255, 'x=0,y=15 is air (step1 only on far half)');
  // last step top = 4 blocks: cell x=3 (u 48..64 -> steps 6,7)
  ok(voxAt(m, 3, 3, 0, 13, 15, 0) === 0, 'top step reaches full rise');
}

/* 3. chunky mode — plain full blocks, 1 m rise -------------------------- */
{
  const m = Stairs.build({ shape: 'straight', width: 2, rise: 4, chunky: true, railStyle: 'none', underside: 'open' });
  ok(m.plainCells === 8 && m.chiseledCells === 0, 'chunky = 8 plain blocks, got ' +
     m.plainCells + '/' + m.chiseledCells);
  ok(m.size[0] === 4 && m.size[1] === 4, 'chunky bbox 4 long, 4 high');
  const k = 0 | (0 << 10) | (0 << 20);
  ok(m.cells.get(k).code === 'game:stonebricks-andesite', 'chunky cell carries main code');
}

/* 4. solid underside fills below treads -------------------------------- */
{
  const m = Stairs.build({ shape: 'straight', width: 2, rise: 4, underside: 'solid', railStyle: 'none' });
  ok(voxAt(m, 0, 0, 0, 15, 7, 0) === 0, 'solid underside fills below step1');
  ok(m.plainCells > 0, 'solid underside produces plain full blocks');
}

/* 4b. rims — solid stringer wedges under the treads --------------------- */
{
  const m = Stairs.build({ shape: 'straight', width: 3, rise: 4, railStyle: 'none', underside: 'rims' });
  // walkW=3 -> 1 rim centred at z [16,32); under step 1 (x 8..16, wedge y [0,8))
  ok(voxAt(m, 0, 0, 1, 12, 3, 20) === 0, 'rim under step 1');
  ok(voxAt(m, 1, 1, 1, 12, 3, 20) === 0, 'rim follows the slope under step 3');
  // wedge is solid down to the bottom line — no under-tread slit
  ok(voxAt(m, 0, 0, 1, 12, 1, 20) === 0, 'no slit under the tread joint inside the rim');
  // no rim outside the stringer slice
  ok(airish(voxAt(m, 0, 0, 0, 12, 3, 5)), 'rim is a stringer, not full width');
  // rim top sits exactly on the tread-bottom line: the region below step 2's
  // overhang outside the rim slice stays open
  ok(airish(voxAt(m, 1, 0, 0, 4, 5, 5)), 'open only between stringers');
  // w5 -> 2 rims
  const m5 = Stairs.build({ shape: 'straight', width: 5, rise: 4, railStyle: 'none', underside: 'rims' });
  const zSlices = new Set();
  m5.cells.forEach(c => {
    for (let mz = 0; mz < 16; mz++) for (let my = 0; my < 16; my++) for (let mx = 0; mx < 16; mx++)
      if (c.vox[(my * 16 + mz) * 16 + mx] !== 255 && c.y === 0 && c.x === 0) zSlices.add(c.z);
  });
  ok(m5.rimCount === 2, 'w5 yields 2 rims, got ' + m5.rimCount);
  // chunky + rims falls back to solid
  const mc = Stairs.build({ shape: 'straight', width: 3, rise: 4, chunky: true, underside: 'rims', railStyle: 'none' });
  ok(mc.spec.underside === 'solid' && mc.plainCells === 30, 'chunky+rims falls back to solid, got ' + mc.plainCells);
}

/* 5. rails -------------------------------------------------------------- */
{
  const m = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'posts' });
  ok(m.size[2] === 4, 'clear-width rails add 1 block per side, got z=' + m.size[2]);
  ok(countSlotVoxels(m, 1) > 0, 'railing material present');
  const mn = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none',
                            mats: { main: 'game:stonebricks-andesite', rail: 'game:planks-oak',
                                    tread: 'game:planks-larch' } });
  ok(countSlotVoxels(mn, 1) === 0, 'railStyle none -> no railing voxels');
  ok(mn.size[2] === 2, 'no rails -> footprint = width');
  // one-sided rail
  const one = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'posts',
                             railLeft: true, railRight: false });
  ok(one.size[2] === 3, 'one rail adds one block, got z=' + one.size[2]);
  // balustrade is solid wall over each tread
  const bal = Stairs.build({ shape: 'straight', width: 2, rise: 2, railStyle: 'balustrade' });
  ok(countSlotVoxels(bal, 1) > countSlotVoxels(m, 1) / 4, 'balustrade has more rail voxels than posts');
}

/* 6. total width mode --------------------------------------------------- */
{
  const total = Stairs.build({ shape: 'straight', width: 4, rise: 4, widthMode: 'total', railStyle: 'posts' });
  ok(total.size[2] === 4, 'total mode keeps footprint = width');
  const clear = Stairs.build({ shape: 'straight', width: 4, rise: 4, widthMode: 'clear', railStyle: 'posts' });
  ok(clear.size[2] === 6, 'clear mode adds rails outside, got z=' + clear.size[2]);
}

/* 7. L shape — 90° turn, mid-rise landing ------------------------------- */
{
  const m = Stairs.build({ shape: 'L', width: 2, rise: 6, landingDepth: 2, railStyle: 'none' });
  ok(m.size[1] === 6, 'L keeps total rise');
  // arm1 run = K1*going = 3 blocks; landing 2; arm2 run 3 -> x = 5, z = 2 + 3 = 5
  ok(m.size[0] === 5 && m.size[2] === 5, 'L bbox 5x5 in plan, got ' + m.size[0] + 'x' + m.size[2]);
  // landing top at 3 blocks: solid 1m slab at y [32,48) voxels over landing x [48,80)
  ok(voxAt(m, 3, 2, 0, 0, 15, 0) === 0, 'landing slab top surface at 3 blocks');
  // arm2's first step rises 0.5 above the landing: tread top 3.5 blocks
  // arm2 walks +Z from z = 2 blocks; j=0 tread at z 32..40 voxels, block z=2
  ok(voxAt(m, 3, 3, 2, 5, 7, 5) === 0, 'arm2 first tread just above landing');
}

/* 7b. U shape — flight flush at the platform's near corner, disjoint ---- */
{
  const m = Stairs.build({ shape: 'U', width: 2, rise: 6, landingDepth: 2, railStyle: 'none' });
  // landX0 = K1*goV = 48 vox (block 3), landX1 = 48+32 = 80 (block 5)
  // arm2 walks -X from landX0: first tread x [40,48) top 3.5 blocks
  ok(voxAt(m, 2, 3, 2, 13, 7, 5) === 0, 'U arm2 first tread flush at platform near corner');
  // nothing of arm2 sits over the platform surface (x 48..80, above y 48)
  ok(airish(voxAt(m, 3, 3, 2, 5, 7, 5)), 'no arm2 steps over the platform');
  ok(airish(voxAt(m, 4, 3, 3, 5, 7, 5)), 'no arm2 steps over the platform (far half)');
  // landing still intact over its full extent
  ok(voxAt(m, 3, 2, 0, 0, 15, 0) === 0 && voxAt(m, 4, 2, 3, 15, 15, 15) === 0,
     'landing slab intact under both bands');
  // the platform's far edge is exposed (flight no longer reaches it)
  ok(airish(voxAt(m, 4, 3, 0, 5, 7, 5)), 'platform far edge stays flat');
}

/* 7c. U rails — flush against the walking band, lined up at corners ------ */
{
  // w2 rise4 D2, posts rails, clear mode: z0v=16; rail blocks z0 and z5,
  // arm bands z1-2 / z3-4; landX0 = 32 vox (block 2), landX1 = 64 (block 4)
  const m = Stairs.build({ shape: 'U', width: 2, rise: 4, landingDepth: 2, railStyle: 'posts' });
  // left rail block z [0,16), walk face 'max' -> beam hugs z micro 14..15
  ok(voxAt(m, 2, 2, 0, 5, 15, 15) === 1, 'landing left beam flush at walk edge');
  ok(voxAt(m, 1, 2, 0, 10, 15, 15) === 1, 'arm1 last beam continues flush into the landing rail');
  // right rail block z [80,96), walk face 'min' -> beam hugs z micro 0..1
  ok(voxAt(m, 2, 2, 5, 5, 15, 0) === 1, 'landing right beam flush at walk edge');
  ok(voxAt(m, 1, 3, 5, 10, 7, 0) === 1, 'arm2 first beam flush in the same plane');
  // far-edge rail: block x [64,80), walk face 'min' -> beam x micro 0..1
  ok(voxAt(m, 4, 2, 2, 0, 15, 5) === 1, 'far-edge rail wraps the platform end flush');
  // the old centred (floating) plane is empty now
  ok(airish(voxAt(m, 2, 2, 0, 5, 15, 8)), 'no floating centred beam on the left');
  ok(airish(voxAt(m, 2, 2, 5, 5, 15, 8)), 'no floating centred beam on the right');
}

/* 8. U shape — arms parallel, walkability continuity --------------------- */{
  const m = Stairs.build({ shape: 'U', width: 2, rise: 6, landingDepth: 2, railStyle: 'none' });
  ok(m.size[1] === 6, 'U total rise');
  ok(m.size[2] === 4, 'U plan depth = 2 arms of 2, got z=' + m.size[2]);
  // walkability: every half-step tread top from 0.5 to 6.0 exists somewhere.
  // arm1 steps 0..5 (tops 0.5..3.0), landing top 3.0, arm2 steps 6..11 (tops 3.5..6.0)
  let tops = new Set();
  m.cells.forEach(cell => {
    if (cell.plain) return;
    // detect tread top layers: for each micro column find highest solid y
    for (let mz = 0; mz < 16; mz += 5) for (let mx = 0; mx < 16; mx += 5) {
      let top = -1;
      for (let my = 15; my >= 0; my--) {
        if (cell.vox[(my * 16 + mz) * 16 + mx] !== 255) { top = my; break; }
      }
      if (top >= 0) tops.add(cell.y * 16 + top + 1);
    }
  });
  // expected tread tops in voxels: 8,16,...,96 (each step top)
  const missing = [];
  for (let h = 8; h <= 96; h += 8) if (!tops.has(h)) missing.push(h / 8 + ' blocks');
  ok(missing.length === 0, 'U walkable: every half-step top present; missing: ' + missing.join(','));
}

/* 9. orientation rotation ------------------------------------------------ */
{
  const m = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none', orientation: 'E' });
  ok(m.size[0] === 2 && m.size[2] === 4, 'E rotation turns ascent 90°, got ' + m.size);
  const m2 = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none', orientation: 'S' });
  ok(m2.size[0] === 4 && m2.size[2] === 2, 'S rotation keeps ascent on X, flipped');
  ok(m2.size[1] === 4, 'rotation preserves height');
}

/* 10. nosing accent ------------------------------------------------------ */
{
  const m = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none',
                           mats: { main: 'game:stonebricks-andesite', rail: 'game:planks-oak',
                                   tread: 'game:planks-larch' } });
  ok(countSlotVoxels(m, 2) > 0, 'nosing accent voxels present');
  ok(m.codes.length === 3, 'three distinct codes');
  const same = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none',
                              mats: { main: 'game:stonebricks-andesite', rail: 'game:stonebricks-andesite',
                                      tread: 'game:stonebricks-andesite' } });
  ok(same.codes.length === 1, 'identical codes collapse to one slot');
}

/* 11. export — schema shape + lossless chiseled roundtrip ---------------- */
{
  const m = Stairs.build({ shape: 'L', width: 2, rise: 4, railStyle: 'posts' });
  const { schematic, stats } = Stairs.toSchematic(m);
  const vol = schematic.SizeX * schematic.SizeY * schematic.SizeZ;
  ok(schematic.Indices.length === vol && schematic.BlockIds.length === vol, 'indices cover bbox');
  ok(schematic.BlockCodes['0'] === 'game:air', 'air code');
  ok(Object.values(schematic.BlockCodes).indexOf('game:chiseledblock') >= 0, 'chiseledblock code');
  let plainOK = true, entCount = 0;
  const ents = schematic.BlockEntities;
  for (let i = 0; i < schematic.BlockIds.length; i++) {
    const id = schematic.BlockIds[i];
    if (id === 0) continue;
    const code = schematic.BlockCodes[String(id)];
    if (!code) { plainOK = false; break; }
    if (code === 'game:chiseledblock') {
      entCount++;
      const key = schematic.Indices[i];
      if (!ents[String(key)]) { plainOK = false; break; }
      const t = CMS.treeDict(CMS.readTree(CMS.a85decode(ents[String(key)])));
      if (!t.cuboids || !t.cuboids.length) { plainOK = false; break; }
      if (t.materials.length > 16) { plainOK = false; break; }
      // lossless: decoded voxels == source cell vox (AIR stays 255)
      const cellKey = (key & 1023) | (((key >> 10) & 1023) << 10) | (((key >> 20) & 1023) << 20);
      const cell = m.cells.get(cellKey);
      const dv = CMS.decodeVoxels(t.cuboids);
      let same = dv.length === cell.vox.length;
      if (same) for (let j = 0; j < dv.length; j++) {
        if (dv[j] !== cell.vox[j] && !(cell.vox[j] === 255 && dv[j] === 255)) { same = false; break; }
      }
      if (!same) { plainOK = false; break; }
    }
  }
  ok(plainOK, 'every BE decodes losslessly with <=16 materials');
  ok(entCount === m.chiseledCells, 'BE count matches chiseled cells');
  ok(stats.blocks === m.plainCells + m.chiseledCells, 'stats blocks');
  ok(stats.jsonBytes > 0 && stats.jsonBytes < 50 * 1024 * 1024, 'sane payload size');
}

/* 12. material replace — geometry invariant, codes change ---------------- */
{
  const a = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none' });
  const b = Stairs.build({ shape: 'straight', width: 2, rise: 4, railStyle: 'none',
                           mats: { main: 'game:stonebricks-granite', rail: 'game:planks-oak',
                                   tread: 'game:planks-oak' } });
  ok(a.size[0] === b.size[0] && a.size[1] === b.size[1] && a.size[2] === b.size[2],
     'replace keeps geometry');
  ok(a.plainCells === b.plainCells && a.chiseledCells === b.chiseledCells, 'replace keeps classification');
  ok(b.codes.indexOf('game:stonebricks-granite') === 0, 'granite is the main slot');
  const ra = Stairs.roleRecap(a);
  ok(ra[0] === a.plainCells + a.chiseledCells, 'recap counts every block for single-material main');
}

/* 13. test scenario — U, w5 clear, rise 40, posts rails, open ------------ */
{
  const t0 = Date.now();
  const m = Stairs.build({ shape: 'U', width: 5, rise: 40, landingDepth: 5, railStyle: 'posts' });
  const dt = Date.now() - t0;
  ok(m.size[1] === 41, 'scenario height 40 + 1m top guard rail, got ' + m.size[1]);
  ok(m.chiseledCells > 0, 'scenario has chiseled step cells');
  const { schematic, stats } = Stairs.toSchematic(m);
  ok(dt < 10000, 'scenario builds in ' + dt + 'ms');
  ok(stats.jsonBytes < 20 * 1024 * 1024, 'scenario payload ' + (stats.jsonBytes / 1024 / 1024).toFixed(1) + ' MiB < 20');
  console.log('   scenario: cells=' + m.cells.size + ' plain=' + m.plainCells +
              ' chiseled=' + m.chiseledCells + ' ops=' + stats.chiselOps +
              ' size=' + m.size.join('x') + ' json=' + (stats.jsonBytes / 1024).toFixed(0) + ' KiB, ' + dt + 'ms');
}

/* 14. guard rails -------------------------------------------------------- */
{
  let threw = false;
  try { Stairs.build({ shape: 'straight', width: 7, rise: 255, railStyle: 'posts' }); }
  catch (e) { threw = /cell guard|axis limit/.test(e.message); }
  ok(threw, 'oversized build throws a clear error');
}

console.log('stairs.test.js: ' + n + ' checks passed');
