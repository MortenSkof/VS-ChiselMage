/* Minecraft -> Vintage Story material mapping.
 *
 * Pipeline per MC palette entry (full-cube v1: block states are flattened by
 * name before lookup):
 *   1. curated map (mc-vs-map.json; codes validated against the runtime registry)
 *   2. nearest-colour fallback in Oklab between the MC block colour
 *      (mc-colors.json) and the active VS palette (block-palette[-mcbc].json)
 *   3. unmapped -> magenta + report, never silently substituted
 *
 * Depends on core.js (rgbToOklab) when loaded in the browser/node.
 * Exposes window.MCMap (browser) and module.exports (node tests).
 */
(function (root) {
  'use strict';

  /* ---------- derived-name normalisation (full-cube v1) ---------- */

  var SUFFIXES = ['_stairs', '_slab', '_wall', '_fence_gate', '_fence',
    '_pressure_plate', '_button', '_trapdoor', '_door', '_sign', '_carpet'];

  // canonical pairs: derived base -> full-cube canonical
  var RENAMES = {
    'stone_brick': 'stone_bricks',
    'deepslate_tile': 'deepslate_tiles',
    'cobblestone_wall': 'cobblestone',
    'glass_pane': 'glass',
    'cut_sandstone': 'sandstone', 'cut_red_sandstone': 'red_sandstone',
    'chiseled_sandstone': 'sandstone', 'chiseled_red_sandstone': 'red_sandstone',
    'smooth_sandstone': 'sandstone', 'smooth_red_sandstone': 'red_sandstone',
    'smooth_stone': 'stone',
    'smooth_quartz': 'quartz_block'
  };

  function baseName(name) {
    // name: "spruce_stairs" etc. WITHOUT the "minecraft:" prefix.
    var n = name.replace(/^minecraft:/, '');
    var orig = n;
    // stripped logs/wood -> plain log
    n = n.replace(/^stripped_/, '');
    n = n.replace(/_wood$/, '_log');
    // one suffix strip
    for (var i = 0; i < SUFFIXES.length; i++) {
      if (n.endsWith(SUFFIXES[i])) { n = n.slice(0, -SUFFIXES[i].length); break; }
    }
    if (RENAMES[n]) n = RENAMES[n];
    // Species-like bases (spruce, dark_oak) only exist as full blocks with a
    // family suffix; extra lookups are harmless (they just miss).
    return { base: n, expansions: [n, n + '_planks', n + '_log', n + '_wool'] };
  }

  /* ---------- legacy (MCEdit 1.12) id -> modern name ---------- */

  var LEGACY = {
    0: 'minecraft:air', 1: 'minecraft:stone', 2: 'minecraft:grass_block',
    3: 'minecraft:dirt', 4: 'minecraft:cobblestone', 5: 'minecraft:oak_planks',
    7: 'minecraft:bedrock', 12: 'minecraft:sand', 13: 'minecraft:gravel',
    17: 'minecraft:oak_log', 18: 'minecraft:oak_leaves', 20: 'minecraft:glass',
    24: 'minecraft:sandstone', 35: 'minecraft:white_wool',
    41: 'minecraft:gold_block', 42: 'minecraft:iron_block', 45: 'minecraft:bricks',
    48: 'minecraft:mossy_cobblestone', 49: 'minecraft:obsidian',
    89: 'minecraft:glowstone', 98: 'minecraft:stone_bricks',
    101: 'minecraft:iron_bars', 102: 'minecraft:glass_pane',
    112: 'minecraft:nether_bricks', 123: 'minecraft:redstone_lamp',
    155: 'minecraft:quartz_block', 159: 'minecraft:terracotta',
    172: 'minecraft:terracotta'
  };

  /* ---------- mapping core ---------- */

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return null;
    return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  }

  // Runtime codes in VS WorldEdit schematics are always "domain:code"; the
  // shipped palettes store bare codes, so normalize here — everything
  // downstream (export, UI, tests) must see the same code string.
  function fullCode(code) {
    return code.indexOf(':') < 0 ? 'game:' + code : code;
  }

  function labOf(rgb) {
    if (root.rgbToOklab) return root.rgbToOklab(rgb[0], rgb[1], rgb[2]);
    return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255]; // degrade to plain rgb
  }

  function nearestPaletteColor(rgb, palette) {
    var p = labOf(rgb);
    var best = -1, bestD = Infinity;
    for (var i = 0; i < palette.length; i++) {
      var c = hexToRgb(palette[i].color);
      if (!c) continue;
      var q = labOf(c);
      var d = (p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1]) + (p[2] - q[2]) * (p[2] - q[2]);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best < 0 ? null : { entry: palette[best], dist: Math.sqrt(bestD) };
  }

  /* Build the mapping for one parsed schematic.
   *
   * mcParsed: output of MCFormats (palette, counts, airIndex...)
   * mcColors: {"minecraft:stone": [r,g,b], ...}
   * curated:  {"minecraft:stone": {"code": "game:...", "color": "#..."}, ...}
   * vsPalette: [{name, code, color:"#hex"}, ...]  (the ACTIVE VS palette)
   *
   * Returns { entries: [ { index, mc, count, method, code, vsName, vsColor, mcColor } ] }
   * method: 'curated' | 'nearest' | 'unmapped'
   */
  function buildMapping(mcParsed, mcColors, curated, vsPalette) {
    var out = [];
    for (var i = 0; i < mcParsed.palette.length; i++) {
      if (i === mcParsed.airIndex) continue;
      var entry = mcParsed.palette[i];
      var count = Number(mcParsed.counts[i]);
      var name = entry.name;
      var canon = null;
      var expansions = [name];
      if (entry.name.startsWith('legacy:')) {
        var id = Number(entry.name.slice(7));
        canon = LEGACY[id] || null;
        expansions = canon ? [canon] : [];
      }
      if (!canon) {
        var b = baseName(name);
        expansions = b.expansions.map(function (x) { return 'minecraft:' + x; });
        if (name.startsWith('minecraft:')) expansions.unshift(name);
      } else {
        expansions.unshift(canon);
      }

      // 1. curated
      var hit = null;
      for (var e = 0; e < expansions.length && !hit; e++) {
        hit = (curated[expansions[e]] || null);
      }
      if (hit) {
        var rgb = hexToRgb(hit.color);
        out.push({ index: i, mc: name, count: count, method: 'curated', code: fullCode(hit.code), vsColor: hit.color, mcColor: mcColors[name] || null });
        continue;
      }
      // 2. nearest by MC colour; if the MC colour itself is unknown, nearest
      //    by the curated colour of nothing -> unmapped.
      var mcRgb = mcColors[name] || null;
      if (mcRgb) {
        var near = nearestPaletteColor(mcRgb, vsPalette);
        if (near) {
          out.push({ index: i, mc: name, count: count, method: 'nearest', code: fullCode(near.entry.code), vsName: near.entry.name, vsColor: near.entry.color, mcColor: mcRgb });
          continue;
        }
      }
      out.push({ index: i, mc: name, count: count, method: 'unmapped', code: null, vsColor: '#ff00ff', mcColor: mcRgb });
    }
    out.sort(function (a, b) { return b.count - a.count; });
    return out;
  }

  /* Apply user overrides: overrides = { "<paletteIndex>": {"code","vsColor"} }
   * Returns a new entries array (does not mutate). */
  function applyOverrides(mapping, overrides) {
    return mapping.map(function (e) {
      var o = overrides[e.index];
      if (!o) return e;
      return Object.assign({}, e, { method: 'override', code: o.code, vsColor: o.vsColor || e.vsColor });
    });
  }

  /* Distinct VS codes actually used after mapping, with totals. */
  function codeSummary(mapping) {
    var byCode = {};
    mapping.forEach(function (e) {
      if (!e.code) return;
      var k = e.code;
      if (!byCode[k]) byCode[k] = { code: k, vsColor: e.vsColor, blocks: 0, mcBlocks: [] };
      byCode[k].blocks += e.count;
      byCode[k].mcBlocks.push(e.mc);
    });
    return Object.values(byCode).sort(function (a, b) { return b.blocks - a.blocks; });
  }

  var API = {
    baseName: baseName,
    buildMapping: buildMapping,
    applyOverrides: applyOverrides,
    codeSummary: codeSummary,
    nearestPaletteColor: nearestPaletteColor,
    hexToRgb: hexToRgb,
    LEGACY: LEGACY
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.MCMap = API;
})(typeof window !== 'undefined' ? window : globalThis);
