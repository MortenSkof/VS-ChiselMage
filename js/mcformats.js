/* Minecraft schematic import: .litematic (Litematica) + .schem/.schematic (Sponge v1-v3, MCEdit legacy).
 *
 * Both parsers produce the same intermediate:
 *   {
 *     size: [sx, sy, sz]           // positive, absolute
 *     origin: [ox, oy, oz],        // region Position (litematic) / Offset (sponge)
 *     palette: [ { name, props? } ],  // blockstate strings, air = index airIndex
 *     airIndex: number,
 *     blocks: Uint32Array          // palette index per cell, order x fastest, z mid, y outer
 *     counts: Uint32Array          // per palette index
 *     totalBlocks, totalVolume, meta: {...}
 *   }
 *
 * Index order convention (both formats + VS WorldEdit): i = (y*sz + z)*sx + x.
 * Litematica negative size components encode direction; they are folded to a
 * positive box by reversing that axis when reading (verified against real files).
 * Litematica BlockStates are bit-packed with NO long-boundary alignment
 * (verified: pure packing filled exactly 62930/62930; aligned packing did not).
 *
 * Exposes window.MCFormats (browser) and module.exports (node tests).
 */
(function (root) {
  'use strict';

  var AIR_NAMES = { 'minecraft:air': 1, 'minecraft:void_air': 1, 'minecraft:cave_air': 1 };

  /* ---- shared ---- */

  function makeResult(size, origin, palette, blocks, counts, meta, airIndex) {
    return {
      size: size, origin: origin, palette: palette, blocks: blocks,
      counts: counts, meta: meta || {}, airIndex: airIndex
    };
  }

  function paletteIndexAir(palette) {
    for (var i = 0; i < palette.length; i++) {
      if (AIR_NAMES[palette[i].name]) return i;
    }
    return -1;
  }

  /* ---- .litematic ---- */

  // Decode `nBits`-wide indices from a BigInt64Array, pure bit-stream (straddles longs).
  function decodePackedStates(longs, nBits, count) {
    var out = new Uint32Array(count);
    var mask = ((1 << nBits) - 1) >>> 0;
    var li = 0, bit = 0, cur = 0n, curBits = 0;
    for (var i = 0; i < count; i++) {
      while (curBits < nBits) {
        cur = cur | (BigInt.asUintN(64, longs[li]) << BigInt(curBits));
        curBits += 64 - bit;
        li++; bit = 0;
      }
      out[i] = Number(cur & BigInt(mask));
      cur = cur >> BigInt(nBits);
      curBits -= nBits;
    }
    return out;
  }

  function parseLitematic(nbt) {
    if (!nbt.value || !nbt.value.Regions) throw new Error('Not a .litematic file (no Regions)');
    var root = nbt.value;
    var regions = root.Regions;
    var names = Object.keys(regions);
    if (names.length === 0) throw new Error('Empty .litematic (no regions)');

    // Single region -> that region. Multi-region -> union bounding box of all.
    var results = [];
    for (var r = 0; r < names.length; r++) results.push(parseRegion(regions[names[r]], names[r]));

    if (results.length === 1) return results[0];
    return mergeRegions(results, root);
  }

  function parseRegion(region, rname) {
    var s = region.Size || {};
    var sx = Math.abs(Number(s.x)), sy = Math.abs(Number(s.y)), sz = Math.abs(Number(s.z));
    if (!sx || !sy || !sz) throw new Error('Region "' + rname + '" has a zero size axis');
    var pos = region.Position || {};
    var origin = [Number(pos.x) || 0, Number(pos.y) || 0, Number(pos.z) || 0];

    var paletteRaw = region.BlockStatePalette.items;
    var palette = paletteRaw.map(function (st) {
      var out = { name: st.Name };
      if (st.Properties && Object.keys(st.Properties).length) out.props = st.Properties;
      return out;
    });
    var airIndex = paletteIndexAir(palette);

    var volume = sx * sy * sz;
    var nBits = Math.max(1, Math.ceil(Math.log2(Math.max(2, paletteRaw.length))));
    var packed = decodePackedStates(region.BlockStates, nBits, volume);

    // Direction fold: a stored axis position p (0..len-1) maps to box coord t
    // as t = p when the size is positive, t = len-1-p when negative.
    var mapX = axisMap(Number(s.x)), mapY = axisMap(Number(s.y)), mapZ = axisMap(Number(s.z));

    var blocks = new Uint32Array(volume);
    var counts = new Uint32Array(paletteRaw.length);
    for (var y = 0; y < sy; y++) {
      var py = mapY[y], pzBase = py * sx * sz;
      for (var z = 0; z < sz; z++) {
        var pz = mapZ[z], rowBase = pzBase + pz * sx;
        var outBase = (y * sz + z) * sx;
        for (var x = 0; x < sx; x++) {
          var idx = packed[rowBase + mapX[x]];
          blocks[outBase + x] = idx;
          counts[idx]++;
        }
      }
    }

    var meta = root_meta(region, rname);
    return makeResult([sx, sy, sz], origin, palette, blocks, counts, meta, airIndex);
  }

  function root_meta(region, rname) {
    return { region: rname };
  }

  function axisMap(sizeSigned) {
    var len = Math.abs(sizeSigned);
    var map = new Int32Array(len);
    if (sizeSigned >= 0) { for (var i = 0; i < len; i++) map[i] = i; }
    else { for (var j = 0; j < len; j++) map[j] = len - 1 - j; }
    return map;
  }

  function mergeRegions(results, root) {
    // Union bbox in absolute coords, all cells outside a region = air (extra palette entry).
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    results.forEach(function (r) {
      for (var a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], r.origin[a]);
        max[a] = Math.max(max[a], r.origin[a] + r.size[a] - 1);
      }
    });
    var size = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
    var volume = size[0] * size[1] * size[2];
    var palette = [{ name: 'minecraft:air' }].concat(results[0].palette.slice());
    var remap = results.map(function (r) { return r.palette.map(function (_, i) { return i + 1; }); });
    var blocks = new Uint32Array(volume);
    var counts = new Uint32Array(palette.length);
    counts[0] = volume; // then subtract as regions fill
    var airIndex = 0;
    results.forEach(function (r, ri) {
      for (var y = 0; y < r.size[1]; y++) {
        for (var z = 0; z < r.size[2]; z++) {
          var inRow = (y + r.origin[1] - min[1]) * size[2] + (z + r.origin[2] - min[2]);
          var outBase = inRow * size[0] + (r.origin[0] - min[0]);
          var inBase = y * r.size[2] * r.size[0] + z * r.size[0];
          for (var x = 0; x < r.size[0]; x++) {
            var src = r.blocks[inBase + x];
            var dst = outBase + x;
            counts[blocks[dst]]--; // overcount correction handled below via pre-pass
            blocks[dst] = remap[ri][src];
          }
        }
      }
    });
    // counts were decremented from air prefill; rebuild exactly instead.
    counts = new Uint32Array(palette.length);
    for (var i = 0; i < blocks.length; i++) counts[blocks[i]]++;
    var meta = { regions: results.length, name: (root.Metadata && root.Metadata.Name) || 'multi-region' };
    return makeResult(size, min, palette, blocks, counts, meta, airIndex);
  }

  /* ---- .schem / .schematic ---- */

  function parseSchem(nbt) {
    var v = nbt.value;
    // Sponge v2+ wraps everything in a child compound also named "Schematic".
    if (v.Schematic && typeof v.Schematic === 'object' && !Array.isArray(v.Schematic)) v = v.Schematic;
    if (v.BlockData) return parseSponge(v);
    if (v.Blocks) return parseLegacy(v);
    throw new Error('Unrecognised schematic container (neither Sponge nor legacy keys)');
  }

  function parseSponge(v) {
    var sx = Number(v.Width);
    var sy = Number(v.Height);
    var sz = Number(v.Length);
    if (!sx || !sy || !sz) throw new Error('.schem with a zero size axis');
    var off = v.Offset;
    var origin = off ? [Number(off[0]), Number(off[1]), Number(off[2])] : [0, 0, 0];

    // Palette: v2 = compound {name: id}; v3 may nest under Palette.Data? (rare) — handle flat only.
    var palEntries = [];
    var maxId = 0;
    for (var name in v.Palette) {
      var id = Number(v.Palette[name]);
      if (id > maxId) maxId = id;
    }
    for (var i = 0; i <= maxId; i++) palEntries.push({ name: 'minecraft:air' });
    for (var name2 in v.Palette) {
      var id2 = Number(v.Palette[name2]);
      var parts = name2.split('[');
      var entry = { name: parts[0] };
      if (parts.length > 1) {
        var props = {};
        parts[1].replace(/]$/, '').split(',').forEach(function (kv) {
          var p2 = kv.split('=');
          if (p2.length === 2) props[p2[0]] = p2[1];
        });
        if (Object.keys(props).length) entry.props = props;
      }
      palEntries[id2] = entry;
    }
    var airIndex = paletteIndexAir(palEntries);

    var volume = sx * sy * sz;
    var data = v.BlockData;
    var blocks = new Uint32Array(volume);
    var counts = new Uint32Array(palEntries.length);
    var p = 0, i3 = 0;
    while (i3 < volume && p < data.length) {
      var val = 0, shift = 0, b;
      do { b = data[p++]; val |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
      blocks[i3++] = val;
      if (val < counts.length) counts[val]++;
    }
    if (i3 !== volume) throw new Error('.schem BlockData has ' + i3 + ' entries, expected ' + volume);

    var meta = {};
    if (v.Metadata) {
      for (var mk in v.Metadata) {
        var mv = v.Metadata[mk];
        meta[mk] = (typeof mv === 'bigint') ? mv.toString() : mv;
      }
    }
    return makeResult([sx, sy, sz], origin, palEntries, blocks, counts, meta, airIndex);
  }

  function parseLegacy(v) {
    var sx = Number(v.Width), sy = Number(v.Height), sz = Number(v.Length);
    if (!sx || !sy || !sz) throw new Error('.schematic with a zero size axis');
    var volume = sx * sy * sz;
    var raw = v.Blocks;
    if (raw.length !== volume) throw new Error('.schematic Blocks length ' + raw.length + ' != ' + volume);

    // Legacy block ids (pre-flattening). Build a palette from the ids used;
    // block names come from the legacy id map in mcmap (filled at mapping time).
    var idSet = {};
    for (var i = 0; i < volume; i++) idSet[raw[i]] = 1;
    var ids = Object.keys(idSet).map(Number).sort(function (a, b) { return a - b; });
    var idToPal = {};
    var palette = ids.map(function (id) { return { name: 'legacy:' + id }; });
    ids.forEach(function (id, k) { idToPal[id] = k; });
    var blocks = new Uint32Array(volume);
    var counts = new Uint32Array(palette.length);
    for (var j = 0; j < volume; j++) {
      blocks[j] = idToPal[raw[j]];
      counts[blocks[j]]++;
    }
    return makeResult([sx, sy, sz], [0, 0, 0], palette, blocks, counts, { legacy: true }, -1);
  }

  /* ---- extract one palette index as a state string ---- */

  function stateString(entry) {
    if (!entry.props) return entry.name;
    var props = Object.keys(entry.props).sort().map(function (k) { return k + '=' + entry.props[k]; });
    return entry.name + '[' + props.join(',') + ']';
  }

  var API = {
    parseLitematic: parseLitematic,
    parseSchem: parseSchem,
    stateString: stateString,
    decodePackedStates: decodePackedStates
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.MCFormats = API;
})(typeof window !== 'undefined' ? window : globalThis);
