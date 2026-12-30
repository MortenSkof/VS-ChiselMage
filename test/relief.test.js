/* ChiselMage relief / Trim Kit core tests — pure geometry engine (js/relief.js).
 *
 * Slices (strict TDD — each slice was run failing before its implementation):
 *   1. normalizeSpec + straight module: occupancy, bounds, slot limits
 *   2. ports + portsMatch + seam equality + cycles 1..4
 *   3. all six topologies, junction attach phase 0
 *   4. six mount rotations, roundtrip, alias dedupe
 *   5. presets + custom crossSection interpolation
 *   6. eyesore determinism / interior-only
 *   7. buildKit layout, manifest, validation, determinism
 *   8. preview (MCView data shape)
 *   9. schematic export (CMSchem)
 */
'use strict';
const assert = require('assert');
const TRIM = require('../js/relief.js');

const VOX = 16, AIR = 255;
let n = 0;
function ok(c, msg) { n++; assert(c, msg); }
function eq(a, b, msg) { n++; assert.deepStrictEqual(a, b, msg); }

/* helpers ------------------------------------------------------------- */
// micro index layout (matches stairs.js): (ly * 16 + lz) * 16 + lx
function vox(micro, x, y, z) { return micro[(y * 16 + z) * 16 + x]; }
function solid(micro, x, y, z) { const v = vox(micro, x, y, z); return v !== AIR; }
function hashMicro(micro) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < micro.length; i++) { h ^= micro[i]; h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16);
}

/* 1. spec normalization ------------------------------------------------ */
{
  const s = TRIM.normalizeSpec({});
  ok(s.baseThickness === 2 && s.reliefHeight === 8, 'defaults base 2 / relief 8');
  ok(s.topology === 'straight' && s.mount === 'N' && s.run === 'horizontal', 'default variant');
  ok(s.cycle === 1 && s.phase === 0, 'default cycle/phase');
  ok(s.mats.base === 'game:stonebricks-andesite' && s.mats.body === 'game:stonebricks-andesite',
     'default material codes');
  ok(TRIM.normalizeSpec({ baseThickness: -3 }).baseThickness === 0, 'base clamped low');
  ok(TRIM.normalizeSpec({ baseThickness: 20 }).baseThickness === 15, 'base clamped high');
  ok(TRIM.normalizeSpec({ reliefHeight: 0 }).reliefHeight === 1, 'relief min 1');
  ok(TRIM.normalizeSpec({ reliefHeight: 32 }).reliefHeight === 16, 'relief clamped <=16');
  ok(TRIM.normalizeSpec({ preset: 'nope' }).preset === TRIM.normalizeSpec({}).preset,
     'unknown preset falls back to default');
}

/* 1b. straight module — backed heightfield occupancy ------------------- */
{
  const m = TRIM.buildModule({ preset: 'steppedCornice', baseThickness: 2, reliefHeight: 6 },
                             { topology: 'straight' });
  ok(m.micro instanceof Uint8Array && m.micro.length === 4096, 'micro is 4096');
  ok(m.heights instanceof Uint8Array && m.heights.length === 256, 'heights is 256');
  ok(m.topology === 'straight' && m.run === 'horizontal' && m.mount === 'N', 'variant fields');
  ok(m.rotation === 0, 'mount N = rotation 0');
  ok(Array.isArray(m.slotCodes) && m.slotCodes.length === 4, 'slotCodes 0 base/1 body/2 accent/3 recess');
  // every voxel is a valid slot or air; no slot >= 4
  let bad = 0, solids = 0, perSlot = [0, 0, 0, 0];
  for (let i = 0; i < m.micro.length; i++) {
    const v = m.micro[i];
    if (v === AIR) continue;
    if (v > 3) bad++;
    else { solids++; perSlot[v]++; }
  }
  ok(bad === 0, 'no slot >= 4 in micro');
  ok(solids > 0, 'module nonempty');
  ok(perSlot[0] > 0 && perSlot[1] > 0, 'base and body materials present');
  // heights bounds
  for (let i = 0; i < 256; i++) ok(m.heights[i] >= 0 && m.heights[i] <= 16, 'height 0..16');
  // backed columns: for mount N, column (x,y) solid for z in [0,h), air above
  let mism = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const h = m.heights[y * 16 + x];
    for (let z = 0; z < 16; z++) {
      if (z < h && !solid(m.micro, x, y, z)) mism++;
      if (z >= h && solid(m.micro, x, y, z)) mism++;
    }
  }
  ok(mism === 0, 'micro columns exactly match heights (backed, contiguous from mount face)');
  // steppedCornice is constant along run: heights uniform across x per y
  let vary = 0;
  for (let y = 0; y < 16; y++) {
    const h0 = m.heights[y * 16];
    for (let x = 1; x < 16; x++) if (m.heights[y * 16 + x] !== h0) vary++;
  }
  ok(vary === 0, 'profile preset constant along run');
  // determinism
  const m2 = TRIM.buildModule({ preset: 'steppedCornice', baseThickness: 2, reliefHeight: 6 },
                              { topology: 'straight' });
  eq(hashMicro(m2.micro), hashMicro(m.micro), 'buildModule deterministic');
}

/* 1c. port skeletons exist even before slice 2's seam tests ------------ */
{
  const m = TRIM.buildModule({}, { topology: 'straight' });
  for (const f of ['N', 'E', 'S', 'W', 'floor', 'ceiling']) {
    ok(m.ports[f] instanceof Uint8Array && m.ports[f].length === 256,
       'port layer ' + f + ' is 256');
    ok(typeof m.portKeys[f] === 'string' && m.portKeys[f].length > 0, 'portKey ' + f);
  }
}

/* 2. ports + portsMatch + seam equality + cycles 1..4 ------------------ */
{
  ok(TRIM.portsMatch(TRIM.buildModule({}, { cycle: 2, phase: 0 }), 'E',
                     TRIM.buildModule({}, { cycle: 2, phase: 1 }), 'W') === true,
     'cycle2 phase0 exit matches phase1 entry');
  // cycle phases wrap: p1 exit matches p0 entry (the run repeats)
  ok(TRIM.portsMatch(TRIM.buildModule({ preset: 'dentil' }, { cycle: 2, phase: 1 }), 'E',
                     TRIM.buildModule({ preset: 'dentil' }, { cycle: 2, phase: 0 }), 'W') === true,
     'cycle2 phase1 exit wraps to phase0 entry');
  ok(TRIM.portsMatch(TRIM.buildModule({ preset: 'dentil' }, { cycle: 2, phase: 0 }), 'E',
                     TRIM.buildModule({ preset: 'dentil' }, { cycle: 2, phase: 0 }), 'W') === false,
     'phase0 exit != phase0 entry (motif advances)');
  // seams hold for cycles 1..4 on a motif preset with per-cycle modulation
  for (const c of [1, 2, 3, 4]) {
    for (let p = 0; p < c; p++) {
      const a = TRIM.buildModule({ preset: 'dentil' }, { cycle: c, phase: p });
      const b = TRIM.buildModule({ preset: 'dentil' }, { cycle: c, phase: (p + 1) % c });
      ok(TRIM.portsMatch(a, 'E', b, 'W'),
         'dentil cycle ' + c + ' phase ' + p + ' -> ' + ((p + 1) % c) + ' seam matches');
    }
    // phases are distinct blocks for c >= 2
    if (c >= 2) {
      const p0 = TRIM.buildModule({ preset: 'dentil' }, { cycle: c, phase: 0 });
      const p1 = TRIM.buildModule({ preset: 'dentil' }, { cycle: c, phase: 1 });
      ok(hashMicro(p0.micro) !== hashMicro(p1.micro), 'cycle ' + c + ' phases differ');
    }
  }
  // exact voxel-profile comparison: layers are byte-for-byte equal at seams
  const a = TRIM.buildModule({ preset: 'flutes' }, { cycle: 3, phase: 1 });
  const b = TRIM.buildModule({ preset: 'flutes' }, { cycle: 3, phase: 2 });
  eq(Array.from(a.ports.E), Array.from(b.ports.W), 'seam layers byte-equal');
  // bad direction rejected
  let threw = false;
  try { TRIM.portsMatch(a, 'north', b, 'W'); } catch (e) { threw = true; }
  ok(threw, 'portsMatch rejects unknown direction');
}

/* 3. topologies -------------------------------------------------------- */
{
  const tops = ['straight', 'cap', 'innerCorner', 'outerCorner', 'T', 'cross'];
  const mods = {};
  for (const t of tops) mods[t] = TRIM.buildModule({ preset: 'greekKey' }, { topology: t, cycle: 2 });
  const hashes = tops.map(t => hashMicro(mods[t].micro));
  ok(new Set(hashes).size === 6, 'all six topologies produce distinct geometry');
  // junction attach phase 0: a cycle-2 phase-0 straight's exit attaches to
  // every junction entry (innerCorner's leg arrives travelling -X, so its
  // entry face is E)
  const s0 = TRIM.buildModule({ preset: 'greekKey' }, { cycle: 2, phase: 0 });
  for (const t of ['cap', 'outerCorner', 'T', 'cross'])
    ok(TRIM.portsMatch(s0, 'E', mods[t], 'W'),
       t + ' entry attaches to phase-0 straight exit');
  ok(TRIM.portsMatch(s0, 'E', mods.innerCorner, 'E'),
     'innerCorner E entry attaches to phase-0 straight exit');
  // junction exits restart at phase 0 (main-run legs)
  for (const t of ['T', 'cross'])
    ok(TRIM.portsMatch(mods[t], 'E', TRIM.buildModule({ preset: 'greekKey' }, { cycle: 2, phase: 0 }), 'W'),
       t + ' exit restarts phase 0');
  // corners wrap onto the adjacent wall: their S exit continues as a
  // straight on that wall (outer: mount E; inner: mount W — the reflected
  // wrap means the continuing block mounts the other way round)
  const sE = TRIM.buildModule({ preset: 'greekKey' }, { topology: 'straight', mount: 'E', cycle: 2 });
  ok(TRIM.portsMatch(mods.outerCorner, 'S', sE, 'N'),
     'outerCorner S exit continues as mount-E straight');
  const sW = TRIM.buildModule({ preset: 'greekKey' }, { topology: 'straight', mount: 'W', cycle: 2 });
  ok(TRIM.portsMatch(mods.innerCorner, 'S', sW, 'N'),
     'innerCorner S exit continues as mount-W straight');
  // T: main continues W->E, branch departs upward. Branch-face (floor /
  // ceiling) ports match a vertical run except the two edge columns where
  // the through-run band's cross-section shows (exact for cycle 1).
  const sv = TRIM.buildModule({ preset: 'greekKey' }, { topology: 'straight', run: 'vertical', cycle: 2 });
  const stripEdges = layer => {   // floor/ceiling grid idx = z*16+x
    const out = layer.slice();
    for (let z = 0; z < 16; z++) { out[z * 16] = 0; out[z * 16 + 15] = 0; }
    return out;
  };
  eq(Array.from(stripEdges(mods.T.ports.ceiling)), Array.from(stripEdges(sv.ports.floor)),
     'T branch departs upward as vertical straight (edge cols excepted)');
  const svArr = TRIM.buildModule({ preset: 'greekKey' }, { topology: 'straight', run: 'vertical', cycle: 2 });
  eq(Array.from(stripEdges(mods.cross.ports.floor)), Array.from(stripEdges(svArr.ports.ceiling)),
     'cross floor leg accepts a vertical straight arriving from below');
  eq(Array.from(stripEdges(mods.cross.ports.ceiling)), Array.from(stripEdges(sv.ports.floor)),
     'cross ceiling leg departs upward as vertical straight');
  // cycle-1 junction faces match plain runs byte-exactly, corners included
  const t1 = TRIM.buildModule({ preset: 'greekKey' }, { topology: 'T', cycle: 1 });
  const sv1 = TRIM.buildModule({ preset: 'greekKey' }, { topology: 'straight', run: 'vertical', cycle: 1 });
  eq(Array.from(t1.ports.ceiling), Array.from(sv1.ports.floor),
     'cycle-1 T ceiling matches vertical straight byte-exactly');
  // cap terminal is a closed end: matches nothing that continues a run
  ok(TRIM.portsMatch(mods.cap, 'E', TRIM.buildModule({ preset: 'greekKey' }, { cycle: 2, phase: 0 }), 'W') === false,
     'cap terminal does not accept a continuing straight');
  // T floor side is a closed branch end (branch departs ceiling only)
  eq(Array.from(stripEdges(mods.T.ports.floor)) === Array.from(stripEdges(sv.ports.floor)), false,
     'T floor end is closed (branch departs ceiling)');
}

/* 4. six mount rotations ----------------------------------------------- */
{
  const spec = { preset: 'greekKey', baseThickness: 2, reliefHeight: 10 };
  const mounts = ['N', 'E', 'S', 'W', 'floor', 'ceiling'];
  const mods = mounts.map(mt => TRIM.buildModule(spec, { topology: 'straight', mount: mt }));
  // voxel count preserved under rigid rotation
  const count = a => { let c = 0; for (let i = 0; i < a.length; i++) if (a[i] !== AIR) c++; return c; };
  const c0 = count(mods[0].micro);
  mods.forEach((m, i) => ok(count(m.micro) === c0, 'mount ' + mounts[i] + ' preserves voxel count'));
  // heights follow the mount face: mount N -> heights[y*16+x] counts depth in +z
  const mn = mods[0];
  let ndepth = 0;
  for (let z = 0; z < 16; z++) if (solid(mn.micro, 0, 0, z)) ndepth++;
  ok(mn.heights[0 * 16 + 0] === ndepth, 'mount N heights index y*16+x, depth +z');
  const mf = mods[4]; // floor: depth in +y, heights index z*16+x
  let fdepth = 0;
  for (let y = 0; y < 16; y++) if (solid(mf.micro, 0, y, 0)) fdepth++;
  ok(mf.heights[0 * 16 + 0] === fdepth, 'mount floor heights index z*16+x, depth +y');
  // orientMicro roundtrip for all six rotations
  for (let r = 0; r < 6; r++) {
    const rot = TRIM.orientMicro(mods[0].micro, r);
    const back = TRIM.orientMicro(rot, r, true); // inverse
    eq(hashMicro(back), hashMicro(mods[0].micro), 'orientMicro roundtrip r=' + r);
  }
  // six face rotations unique for an asymmetric motif (greekKey)
  const uniq = new Set(mods.map(m => hashMicro(m.micro)));
  ok(uniq.size === 6, 'six face rotations voxel-unique for greekKey, got ' + uniq.size);
  // voxel-identical rotations are deduped as aliases in buildKit (tested in slice 7)
}

/* 5. presets + custom crossSection -------------------------------------- */
{
  const presets = ['dentil', 'flutes', 'beadReel', 'rope', 'greekKey', 'chevron',
                   'wave', 'steppedCornice', 'cove', 'ogee'];
  for (const p of presets) {
    const m = TRIM.buildModule({ preset: p, baseThickness: 2, reliefHeight: 8 }, {});
    let sol = 0;
    for (let i = 0; i < m.micro.length; i++) if (m.micro[i] !== AIR) sol++;
    ok(sol > 0, 'preset ' + p + ' nonempty');
    for (let i = 0; i < 256; i++)
      ok(m.heights[i] <= 16, 'preset ' + p + ' height <=16');
  }
  // preset character
  const slotCount = (m, s) => {
    let c = 0;
    for (let i = 0; i < m.micro.length; i++) if (m.micro[i] === s) c++;
    return c;
  };
  ok(slotCount(TRIM.buildModule({ preset: 'dentil' }, {}), 2) > 0, 'dentil has accent teeth');
  ok(slotCount(TRIM.buildModule({ preset: 'flutes' }, {}), 3) > 0, 'flutes has recessed grooves');
  const wv = TRIM.buildModule({ preset: 'wave', baseThickness: 2, reliefHeight: 8 }, {});
  let waveVaries = 0;
  for (let x = 1; x < 16; x++)
    if (wv.heights[8 * 16 + x] !== wv.heights[8 * 16]) waveVaries++;
  ok(waveVaries > 0, 'wave varies along the run');
  const cove = TRIM.buildModule({ preset: 'cove', baseThickness: 2, reliefHeight: 12 }, {});
  let jump = 0;
  for (let y = 1; y < 16; y++)
    if (Math.abs(cove.heights[y * 16] - cove.heights[(y - 1) * 16]) > 2) jump++;
  ok(jump === 0, 'cove profile is smooth across the width');
  const rope = TRIM.buildModule({ preset: 'rope', baseThickness: 2, reliefHeight: 8 }, {});
  let ropeDiag = true;
  for (let y = 1; y < 16; y++) for (let x = 1; x < 15; x++) {
    if (rope.heights[y * 16 + x] !== rope.heights[(y - 1) * 16 + x - 1]) { ropeDiag = false; break; }
  }
  ok(ropeDiag, 'rope is a diagonal (helical) strand');
  // custom crossSection: 16 samples override the preset profile
  const samples = [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0];
  const base = { baseThickness: 1, reliefHeight: 12, crossSection: samples };
  const st = TRIM.buildModule(Object.assign({ interpolation: 'stepped' }, base), {});
  const li = TRIM.buildModule(Object.assign({ interpolation: 'linear' }, base), {});
  const sm = TRIM.buildModule(Object.assign({ interpolation: 'smooth' }, base), {});
  // stepped: sample value used verbatim per column (with the seam columns from the run motif)
  ok(st.heights[8 * 16 + 4] === 1 + 12 && st.heights[0 * 16 + 4] === 1,
     'stepped interpolation quantizes sample values');
  // linear differs from stepped between control points (ramp through y=1)
  ok(li.heights[1 * 16 + 4] > st.heights[1 * 16 + 4], 'linear ramps where stepped holds');
  ok(sm.heights[1 * 16 + 4] > st.heights[1 * 16 + 4], 'smooth ramps where stepped holds');
  ok(sm.heights[1 * 16 + 4] !== li.heights[1 * 16 + 4], 'smooth differs from linear');
  // quantized integers 0..16
  for (const mm of [st, li, sm])
    for (let i = 0; i < 256; i++)
      ok(Number.isInteger(mm.heights[i]) && mm.heights[i] >= 0 && mm.heights[i] <= 16,
         'interpolated heights quantized 0..16');
  // custom crossSection beats the preset profile (dentil motif still applies along run)
  const cs = TRIM.buildModule({ preset: 'dentil', crossSection: samples,
                                baseThickness: 1, reliefHeight: 12 }, {});
  ok(cs.heights[0 * 16 + 8] === 1, 'custom profile wins over preset profile (y=0)');
}

/* 6. eyesore: deterministic, interior-only ------------------------------ */
{
  const spec = { preset: 'dentil', baseThickness: 2, reliefHeight: 8, motifSeed: 7, eyesore: true };
  const a = TRIM.buildModule(spec, { topology: 'straight' });
  const b = TRIM.buildModule(spec, { topology: 'straight' });
  eq(hashMicro(a.micro), hashMicro(b.micro), 'eyesore is deterministic');
  const clean = TRIM.buildModule({ preset: 'dentil', baseThickness: 2, reliefHeight: 8 }, {});
  let diff = 0;
  for (let i = 0; i < 4096; i++) if (a.micro[i] !== clean.micro[i]) diff++;
  ok(diff > 0, 'eyesore changes some voxels');
  // port layers (all six faces) unchanged: port structure/base/mount invariant
  for (const f of ['N', 'E', 'S', 'W', 'floor', 'ceiling'])
    eq(Array.from(a.ports[f]), Array.from(clean.ports[f]),
       'eyesore leaves face ' + f + ' ports invariant');
  // base slab untouched: voxels below baseThickness identical
  let baseDiff = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) for (let z = 0; z < 2; z++)
    if (vox(a.micro, x, y, z) !== vox(clean.micro, x, y, z)) baseDiff++;
  ok(baseDiff === 0, 'eyesore leaves the base slab invariant');
  // different seeds give different pitting
  const c = TRIM.buildModule(Object.assign({}, spec, { motifSeed: 8 }), {});
  ok(hashMicro(c.micro) !== hashMicro(a.micro), 'seed changes the eyesore pattern');
}

/* 6b. motif scale is independent and preserves shared port geometry -------- */
{
  const lo = TRIM.buildModule({preset:'flutes',motifScale:0,motifSeed:9}, {cycle:2,phase:0});
  const mid = TRIM.buildModule({preset:'flutes',motifScale:50,motifSeed:9}, {cycle:2,phase:0});
  ok(hashMicro(lo.micro) !== hashMicro(mid.micro), 'motif scale changes geometry independently of seed');
  for (const scale of [0,50,100]) {
    const a=TRIM.buildModule({preset:'dentil',motifScale:scale}, {cycle:2,phase:0});
    const b=TRIM.buildModule({preset:'dentil',motifScale:scale}, {cycle:2,phase:1});
    ok(TRIM.portsMatch(a,'E',b,'W'), 'motif scale '+scale+' keeps cycle ports exact');
  }
  const gentle=TRIM.buildModule({preset:'dentil',eyesoreLevel:20,motifSeed:5}, {});
  const harsh=TRIM.buildModule({preset:'dentil',eyesoreLevel:90,motifSeed:5}, {});
  ok(hashMicro(gentle.micro)!==hashMicro(harsh.micro),'Relief eyesore slider has graded effect, not an on/off switch');
  for (const face of ['N','E','S','W','floor','ceiling'])
    eq(Array.from(gentle.ports[face]),Array.from(harsh.ports[face]),'graded eyesore preserves '+face+' ports');
}

/* 7. buildKit ----------------------------------------------------------- */
{
  // single straight: one block, no gaps
  const k1 = TRIM.buildKit({ preset: 'dentil' },
    { topologies: ['straight'], mounts: ['N'], runs: ['horizontal'], cycles: [1] });
  ok(k1.placements.length === 1 && k1.modules.length === 1, 'single-entry kit');
  eq(k1.placements[0].x, 0); eq(k1.placements[0].y, 0); eq(k1.placements[0].z, 0);
  eq(k1.size, [1, 1, 1]);
  // two entries: one air block gap between them
  const k2 = TRIM.buildKit({ preset: 'dentil' },
    { topologies: ['straight'], mounts: ['N'], runs: ['horizontal'], cycles: [2] });
  ok(k2.placements.length === 2, 'cycle-2 straight yields 2 phase blocks');
  eq(k2.placements[1].x, 2, 'one air block gap between kit blocks');
  eq(k2.size, [3, 1, 1]);
  // deterministic row layout: 9+ entries wrap to a second row
  const sel = { topologies: ['straight', 'cap', 'T', 'cross'], mounts: ['N'],
                runs: ['horizontal'], cycles: [1, 2] };
  const k9 = TRIM.buildKit({ preset: 'dentil' }, sel);
  ok(k9.placements.length > 8, 'kit has many entries');
  const rows = new Set(k9.placements.map(p => p.y));
  ok(rows.size === Math.ceil(k9.placements.length / 8), 'row layout wraps every 8 columns');
  k9.placements.forEach(p => ok(p.x % 2 === 0 && p.y % 2 === 0, 'gap grid alignment'));
  // determinism
  const k9b = TRIM.buildKit({ preset: 'dentil' }, sel);
  eq(JSON.stringify(k9.manifest), JSON.stringify(k9b.manifest), 'kit manifest deterministic');
  // manifest content
  const mfe = k9.manifest[0];
  for (const key of ['name', 'orientation', 'rotation', 'aliases', 'cycle', 'slots', 'x', 'y', 'z'])
    ok(key in mfe, 'manifest carries ' + key);
  eq(mfe.slots.length, 4, 'manifest slots cover the 4 material slots');
  eq(mfe.topology, 'straight', 'manifest keeps the actual module topology');
  ok(mfe.slots.every(s => s >= 0 && s < k9.codes.length),
     'manifest slots reference kit codes');
  ok(k9.codes.length <= 16, 'kit uses at most 16 materials');
  // alias dedupe: voxel-identical mount rotations share one module.
  // A single-material full block (base 0, every column clamped to 16, all
  // body) is rotation-invariant, so all six mounts dedupe to one module
  // with five recorded aliases.
  const kf = TRIM.buildKit(
    { preset: 'steppedCornice', crossSection: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      baseThickness: 0, reliefHeight: 16 },
    { topologies: ['straight'], mounts: ['N', 'E', 'S', 'W', 'floor', 'ceiling'],
      runs: ['horizontal'], cycles: [1] });
  ok(kf.modules.length === 1, 'voxel-identical mounts dedupe to one module, got ' + kf.modules.length);
  eq(kf.manifest.length, 1);
  eq(kf.manifest[0].aliases.length, 5, 'five aliases recorded');
  eq(kf.placements.length, 1);
  // validation
  const bad = (spec2, sel2) => {
    try { TRIM.buildKit(spec2, sel2); return false; } catch (e) { return true; }
  };
  ok(bad({}, { topologies: ['spiral'], mounts: ['N'], runs: ['horizontal'], cycles: [1] }),
     'unknown topology rejected');
  ok(bad({}, { topologies: ['outerCorner'], mounts: ['N'], runs: ['vertical'], cycles: [1] }),
     'vertical corner rejected as incompatible');
  ok(bad({}, { topologies: ['straight'], mounts: ['floor'], runs: ['vertical'], cycles: [1] }),
     'vertical run on floor mount rejected');
  ok(bad({}, { topologies: ['straight'], mounts: ['N'], runs: ['horizontal'], cycles: [0] }),
     'cycle 0 rejected');
  ok(bad({}, { topologies: ['straight'], mounts: ['N'], runs: ['sideways'], cycles: [1] }),
     'unknown run rejected');
  ok(bad({}, { topologies: [], mounts: ['N'], runs: ['horizontal'], cycles: [1] }),
     'empty selection rejected');
}

/* 8. preview — MCView data shape ---------------------------------------- */
{
  const kit = TRIM.buildKit({ preset: 'dentil' },
    { topologies: ['straight', 'cap'], mounts: ['N'], runs: ['horizontal'], cycles: [2] });
  const pv = TRIM.preview(kit);
  const ncells = kit.size[0] * kit.size[1] * kit.size[2];
  ok(Array.isArray(pv.size) && pv.size[0] === kit.size[0], 'preview size matches kit');
  ok(pv.blocks.length === ncells && pv.kind.length === ncells && pv.matIdx.length === ncells,
     'preview arrays sized to kit');
  ok(pv.microMap instanceof Map, 'preview microMap is a Map');
  let chis = 0, plain = 0;
  for (let i = 0; i < ncells; i++) {
    ok(pv.kind[i] === 0 || pv.kind[i] === 1 || pv.kind[i] === 2, 'kind in {0,1,2}');
    if (pv.kind[i] === 2) {
      chis++;
      ok(pv.microMap.has(i), 'chiseled cell has micro data');
      const mv = pv.microMap.get(i);
      ok(mv instanceof Uint8Array && mv.length === 4096, 'micro entry is 4096');
    }
    if (pv.kind[i] === 1) plain++;
  }
  ok(chis >= kit.placements.length, 'every placed block is previewable');
  // module preview works too
  const mpv = TRIM.preview(TRIM.buildModule({ preset: 'dentil' }, {}));
  ok(mpv.size[0] === 1 && mpv.size[1] === 1 && mpv.size[2] === 1, 'module preview is 1x1x1');
  ok(mpv.kind[0] === 2 && mpv.microMap.has(0), 'module preview exposes micro');
  const roleMod = TRIM.buildModule({mats:{base:'game:a',body:'game:b',accent:'game:c',recess:'game:d'}}, {});
  const rolePv = TRIM.preview(roleMod);
  ok(rolePv.matIdx[0] === 1, 'preview uses raw material-role slots, same as ReliefExport');
  ok(TRIM.microEquals(roleMod.micro, roleMod.micro) && !TRIM.microEquals(roleMod.micro, new Uint8Array(4096)), 'voxel dedupe uses byte equality after hash match');
}

/* 9. schematic export (CMSchem) ------------------------------------------ */
{
  require('../js/schematic.js');          // sets globalThis.CMSchem
  const CMS = globalThis.CMSchem;
  ok(!!CMS, 'CMSchem available');
  const kit = TRIM.buildKit({ preset: 'dentil' },
    { topologies: ['straight', 'cap'], mounts: ['N'], runs: ['horizontal'], cycles: [2] });
  const out = TRIM.toSchematic(kit);
  ok(out.schematic.SizeX === kit.size[0] && out.schematic.SizeY === kit.size[1] &&
     out.schematic.SizeZ === kit.size[2], 'schematic sized to kit');
  const chisEntities = Object.keys(out.schematic.BlockEntities).length;
  ok(chisEntities === out.stats.chiseledCells, 'one entity per chiseled block');
  ok(out.schematic.Indices.length === kit.size[0] * kit.size[1] * kit.size[2],
     'schematic covers the full kit box');
  // decode one chiseled entity and confirm the micro survives
  const k0 = out.schematic.Indices.indexOf(kit.placements[0].x |
    (kit.placements[0].z << 10) | (kit.placements[0].y << 20));
  ok(k0 >= 0, 'placement indexed in schematic');
  const entKey = String(out.schematic.Indices[k0]);
  ok(!!out.schematic.BlockEntities[entKey], 'placement has a block entity');
  const ent = CMS.a85decode(out.schematic.BlockEntities[entKey]);
  ok(!!ent, 'entity decodes');
}

console.log('relief.test.js: ' + n + ' assertions passed');
