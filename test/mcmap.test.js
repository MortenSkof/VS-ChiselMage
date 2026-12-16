/* Mapping tests: real fixtures through curated map + fallbacks, data integrity.
 * Run: node test/mcmap.test.js
 */
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const assert = require('assert');
const MCNBT = require('../js/mcnbt.js');
const MF = require('../js/mcformats.js');
const MCMap = require('../js/mcmap.js');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; }
  else { fail++; console.log('  FAIL: ' + name); }
}

const mcColors = JSON.parse(fs.readFileSync('mc-colors.json', 'utf8'));
const curated = JSON.parse(fs.readFileSync('mc-vs-map.json', 'utf8')).map;
const vsPalette = JSON.parse(fs.readFileSync('block-palette.json', 'utf8')).blocks;

/* ---------- data integrity ---------- */
console.log('== shipped data ==');
{
  ok(Object.keys(curated).length >= 50, 'curated map has >= 50 entries');
  const reg = JSON.parse(fs.readFileSync(process.env.HOME + '/VS-RegistryDump/out/block-registry-assets-finalize.json', 'utf8'));
  const codes = new Set(reg.blocks.map((b) => b.code));
  const bad = Object.values(curated).filter((e) => !codes.has(e.code));
  ok(bad.length === 0, `every curated code resolves in the runtime registry (bad: ${bad.map((b) => b.code)})`);
  const noColor = Object.values(curated).filter((e) => !/^#[0-9a-f]{6}$/.test(e.color));
  ok(noColor.length === 0, 'every curated entry has a hex color');
  const woolExpectations = {
    'minecraft:white_wool': 'game:creativeblock-79',
    'minecraft:brown_wool': 'game:planks-acacia-ud',
    'minecraft:black_wool': 'game:cobblestone-obsidian'
  };
  for (const [mc, code] of Object.entries(woolExpectations)) {
    const entry = curated[mc];
    const block = entry && reg.blocks.find((b) => b.code === entry.code);
    ok(entry && entry.code === code && block && block.type === 'Block', `${mc} maps to a full solid block, not a face coating`);
  }
  ok(mcColors['minecraft:stone'] && mcColors['minecraft:oak_planks'] && mcColors['minecraft:glass'], 'key MC colors present');
}

/* ---------- derived-name normalisation ---------- */
console.log('== normalisation ==');
{
  ok(MCMap.baseName('spruce_stairs').expansions.includes('spruce_planks'), 'spruce_stairs -> spruce_planks');
  ok(MCMap.baseName('stone_brick_stairs').expansions.includes('stone_bricks'), 'stone_brick_stairs -> stone_bricks');
  ok(MCMap.baseName('deepslate_tile_slab').expansions.includes('deepslate_tiles'), 'deepslate_tile_slab -> deepslate_tiles');
  ok(MCMap.baseName('stripped_spruce_log').expansions.includes('spruce_log'), 'stripped_spruce_log -> spruce_log');
  ok(MCMap.baseName('dark_oak_slab').expansions.includes('dark_oak_planks'), 'dark_oak_slab -> dark_oak_planks');
  ok(MCMap.baseName('red_carpet').expansions.includes('red_wool'), 'red_carpet -> red_wool');
  ok(MCMap.baseName('cobblestone_wall').expansions.includes('cobblestone'), 'cobblestone_wall -> cobblestone');
  ok(MCMap.baseName('glass_pane').expansions.includes('glass'), 'glass_pane -> glass');
}

/* ---------- real fixture mapping ---------- */
function mapFixture(path) {
  const nbt = MCNBT.readNBT(zlib.gunzipSync(fs.readFileSync(path)));
  return { parsed: MF.parseLitematic(nbt), mapping: null };
}

console.log('== Dwarf.litematic ==');
{
  const { parsed } = mapFixture('/home/mskof/dev/Dwarf.litematic');
  const mapping = MCMap.buildMapping(parsed, mcColors, curated, vsPalette);
  const byMc = {};
  mapping.forEach((e) => { byMc[e.mc] = e; });
  ok(byMc['minecraft:andesite'] && byMc['minecraft:andesite'].code === 'game:rock-andesite', 'andesite -> rock-andesite (curated)');
  ok(byMc['minecraft:cobblestone'] && byMc['minecraft:cobblestone'].code === 'game:cobblestone-andesite', 'cobblestone -> cobblestone-andesite (curated)');
  const stairs = Object.values(byMc).find((e) => /stone_brick_stairs/.test(e.mc));
  ok(stairs && stairs.code === 'game:stonebricks-andesite', `stone_brick_stairs -> stonebricks-andesite (curated), got ${stairs && stairs.code}`);
  ok(byMc['minecraft:bedrock'] && byMc['minecraft:bedrock'].code === 'game:rock-basalt', 'bedrock -> rock-basalt (curated)');
  ok(Object.values(byMc).every((e) => e.method === 'curated' || e.code), 'no Dwarf block left fully unmapped (nearest fallback works)');
  const totals = MCMap.codeSummary(mapping);
  const andesiteTotal = totals.find((t) => t.code === 'game:rock-andesite');
  ok(andesiteTotal && andesiteTotal.blocks >= 3000, `rock-andesite totals raw andesite (got ${andesiteTotal && andesiteTotal.blocks})`);
  const pol = Object.values(byMc).find((e) => e.mc.startsWith('minecraft:polished_andesite ')) || Object.values(byMc).find((e) => /polished_andesite[^_s]|polished_andesite$/.test(e.mc));
  ok(pol && pol.code === 'game:rockpolished-andesite', `polished_andesite (full cube) -> rockpolished-andesite, got ${pol && pol.code}`);
}

console.log('== JP-House1 ==');
{
  const { parsed } = mapFixture('/home/mskof/dev/JP-House1-from-abfielder.litematic');
  const mapping = MCMap.buildMapping(parsed, mcColors, curated, vsPalette);
  const byMc = {};
  mapping.forEach((e) => { byMc[e.mc] = e; });
  ok(byMc['minecraft:deepslate_tiles'] && byMc['minecraft:deepslate_tiles'].code === 'game:rockpolished-shale', 'deepslate_tiles -> rockpolished-shale');
  const slab = Object.values(byMc).find((e) => e.mc.startsWith('minecraft:deepslate_tile_slab'));
  ok(slab && slab.code === 'game:rockpolished-shale', `deepslate_tile_slab flattens to deepslate_tiles, got ${slab && slab.code}`);
  const stripped = Object.values(byMc).find((e) => e.mc === 'minecraft:stripped_spruce_log[axis=y]' || e.mc.startsWith('minecraft:stripped_spruce_log'));
  ok(stripped && stripped.code === 'game:log-placed-pine-ud', `stripped_spruce_log -> log-placed-pine-ud, got ${stripped && stripped.code}`);
  const darkSlab = Object.values(byMc).find((e) => e.mc.startsWith('minecraft:dark_oak_slab'));
  ok(darkSlab && darkSlab.code === 'game:planks-ebony-ud', `dark_oak_slab -> planks-ebony-ud, got ${darkSlab && darkSlab.code}`);
}

/* ---------- fallback + overrides ---------- */
console.log('== fallbacks and overrides ==');
{
  const fakeParsed = {
    palette: [
      { name: 'minecraft:air' },
      { name: 'minecraft:red_wool' },                  // nearest-fallback by colour
      { name: 'minecraft:totally_unknown_modded_block' }, // no colour, no curated -> unmapped
    ],
    counts: [0, 10, 20], airIndex: 0
  };
  const mapping = MCMap.buildMapping(fakeParsed, mcColors, curated, vsPalette);
  const byMc = {};
  mapping.forEach((e) => { byMc[e.mc] = e; });
  ok(byMc['minecraft:red_wool'] && byMc['minecraft:red_wool'].method === 'nearest', 'red_wool falls back to nearest palette colour');
  ok(byMc['minecraft:red_wool'].code && /^#/.test(byMc['minecraft:red_wool'].vsColor), 'nearest fallback yields code+color');
  const un = byMc['minecraft:totally_unknown_modded_block'];
  ok(un && un.method === 'unmapped' && un.code === null && un.vsColor === '#ff00ff', 'colourless unknown block -> unmapped magenta');

  const overridden = MCMap.applyOverrides(mapping, { 2: { code: 'game:plaster-plain', vsColor: '#c1c0b9' } });
  ok(overridden.find((e) => e.mc === 'minecraft:totally_unknown_modded_block').code === 'game:plaster-plain', 'user override replaces unmapped entry');
  ok(overridden.find((e) => e.mc === 'minecraft:red_wool').method === 'nearest', 'override leaves other entries alone');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
