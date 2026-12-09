/* Minecraft -> Vintage Story WorldEdit .json export (PLAIN blocks, 1:1).
 *
 * Every MC cell becomes one real VS block via the material mapping (mcmap.js).
 * No chiselled block entities: this is the proven plain-schema write path
 * (~8 B/block, multi-MB builds fine via server-side /we import).
 *
 * Coordinate convention: VS WorldEdit Indices enumerate `for y for z for x`
 * (x fastest), packed as x | z<<10 | y<<20, y = 0 at the bottom. MC y=0 is
 * also the bottom, so y carries over unchanged; z mirrors x.
 *
 * Exposes window.MCExport (browser) and module.exports (node tests).
 */
(function (root) {
  'use strict';

  var MAX_AXIS = 1024; // 10-bit packed positions

  function packPos(x, y, z) { return x | (z << 10) | (y << 20); }

  /* Crop + optional integer scale on a parsed schematic.
   * crop: {x,y,z,sx,sy,sz} in source voxel coords (all optional -> full box).
   * scale: 1 | 2 | 4 (upsample) or 1/2 | 1/4 (downsample, majority vote). */
  function cropAndScale(mcParsed, crop, scale) {
    var size = mcParsed.size;
    var c = {
      x: crop && crop.x !== undefined ? crop.x : 0,
      y: crop && crop.y !== undefined ? crop.y : 0,
      z: crop && crop.z !== undefined ? crop.z : 0,
      sx: crop && crop.sx !== undefined ? crop.sx : size[0],
      sy: crop && crop.sy !== undefined ? crop.sy : size[1],
      sz: crop && crop.sz !== undefined ? crop.sz : size[2]
    };
    if (c.sx <= 0 || c.sy <= 0 || c.sz <= 0) throw new Error('crop has a non-positive size');
    if (c.x + c.sx > size[0] || c.y + c.sy > size[1] || c.z + c.sz > size[2]) {
      throw new Error('crop exceeds schematic bounds ' + size.join('x'));
    }
    var s;
    if (scale === undefined || scale === 1) s = 1;
    else if (scale === 0.5) s = -2;
    else if (scale === 0.25) s = -4;
    else if (scale === 2) s = 2;
    else if (scale === 4) s = 4;
    else throw new Error('scale must be 1, 2, 4, 0.5 or 0.25');

    var blocks = mcParsed.blocks;
    var idx = function (x, y, z) { return (y * size[2] + z) * size[0] + x; };

    var outSize, get;
    if (s === 1) {
      outSize = [c.sx, c.sy, c.sz];
      get = function (ox, oy, oz) { return blocks[idx(c.x + ox, c.y + oy, c.z + oz)]; };
    } else if (s > 1) {
      outSize = [c.sx * s, c.sy * s, c.sz * s];
      get = function (ox, oy, oz) { return blocks[idx(c.x + Math.floor(ox / s), c.y + Math.floor(oy / s), c.z + Math.floor(oz / s))]; };
    } else {
      var f = -s;
      outSize = [Math.floor(c.sx / f), Math.floor(c.sy / f), Math.floor(c.sz / f)];
      // majority vote per f x f x f cube (mode of the palette indices)
      get = function (ox, oy, oz) {
        var tally = {};
        var best = -1, bestN = 0;
        for (var dy = 0; dy < f; dy++) {
          for (var dz = 0; dz < f; dz++) {
            for (var dx = 0; dx < f; dx++) {
              var v = blocks[idx(c.x + ox * f + dx, c.y + oy * f + dy, c.z + oz * f + dz)];
              if (v === mcParsed.airIndex) continue;
              tally[v] = (tally[v] || 0) + 1;
              if (tally[v] > bestN) { bestN = tally[v]; best = v; }
            }
          }
        }
        return bestN === 0 ? mcParsed.airIndex : best;
      };
    }

    var out = new Uint32Array(outSize[0] * outSize[1] * outSize[2]);
    var i = 0;
    for (var y = 0; y < outSize[1]; y++) {
      for (var z = 0; z < outSize[2]; z++) {
        for (var x = 0; x < outSize[0]; x++) {
          out[i++] = get(x, y, z);
        }
      }
    }
    return { size: outSize, blocks: out, scale: s, crop: c };
  }

  /* Build the VS WorldEdit .json container.
   *
   * mcParsed: MCFormats result
   * mapping:  MCMap.buildMapping(...) result (override-applied)
   * opts: { crop, scale, gameVersion, allowUnmapped }
   *
   * Throws when unmapped blocks are present unless opts.allowUnmapped, in
   * which case those cells become air and are counted in stats.
   */
  function toVSSchematic(mcParsed, mapping, opts) {
    opts = opts || {};
    var cs = cropAndScale(mcParsed, opts.crop, opts.scale);
    var size = cs.size, volume = size[0] * size[1] * size[2];
    if (size[0] > MAX_AXIS || size[1] > MAX_AXIS || size[2] > MAX_AXIS) {
      throw new Error('cropped size ' + size.join('x') + ' exceeds the ' + MAX_AXIS + ' position-packing limit');
    }

    var codeByIndex = {};
    var unmapped = {};
    mapping.forEach(function (e) {
      if (e.code) codeByIndex[e.index] = e.code;
      else unmapped[e.index] = e.mc;
    });

    var airIdx = mcParsed.airIndex;
    var airSet = {};
    if (airIdx >= 0) airSet[airIdx] = 1;
    if (mcParsed.palette.forEach) {
      mcParsed.palette.forEach(function (p, i) { if (p.name === 'minecraft:air') airSet[i] = 1; });
    }

    var unmappedCells = 0;
    for (var vi = 0; vi < volume; vi++) {
      var v = cs.blocks[vi];
      if (airSet[v]) continue;
      if (!codeByIndex[v]) {
        unmappedCells++;
        if (unmapped[v] === undefined) unmapped[v] = (mcParsed.palette[v] && mcParsed.palette[v].name) || String(v);
      }
    }
    if (unmappedCells > 0 && !opts.allowUnmapped) {
      var names = Object.keys(unmapped).slice(0, 8).map(function (k) { return unmapped[k]; }).join(', ');
      throw new Error(unmappedCells + ' cells use unmapped blocks (' + names + (Object.keys(unmapped).length > 8 ? ', ...' : '') + ') — resolve them in the picker or pass allowUnmapped');
    }

    var blockCodes = { '0': 'game:air' };
    var nextId = 1, codeToId = {};
    function idFor(code) {
      code = code.indexOf(':') < 0 ? 'game:' + code : code;
      if (codeToId[code] === undefined) {
        codeToId[code] = nextId;
        blockCodes[String(nextId)] = code;
        nextId++;
      }
      return codeToId[code];
    }

    var indices = new Array(volume);
    var blockIds = new Array(volume);
    var counts = {};
    var i2 = 0;
    for (var y = 0; y < size[1]; y++) {
      for (var z = 0; z < size[2]; z++) {
        for (var x = 0; x < size[0]; x++) {
          var v2 = cs.blocks[i2];
          indices[i2] = packPos(x, y, z);
          var code = airSet[v2] ? null : codeByIndex[v2];
          var id = code ? idFor(code) : 0;
          blockIds[i2] = id;
          if (id !== 0) counts[code] = (counts[code] || 0) + 1;
          i2++;
        }
      }
    }

    var schematic = {
      GameVersion: opts.gameVersion || '1.22.7',
      SizeX: size[0], SizeY: size[1], SizeZ: size[2],
      BlockCodes: blockCodes,
      ItemCodes: {},
      Indices: indices,
      BlockIds: blockIds,
      DecorIndices: [], DecorIds: [],
      BlockEntities: {},
      Entities: [],
      ReplaceMode: 2,
      EntranceRotation: -1,
      OriginalPos: { X: 0, Z: 0, InternalY: 0 }
    };

    return {
      schematic: schematic,
      stats: {
        volume: volume, blocks: volume - countAir(blockIds),
        unmappedCells: unmappedCells, unmappedBlocks: unmapped,
        materials: Object.keys(counts).length,
        perCode: counts,
        crop: cs.crop, scale: cs.scale,
        jsonBytes: JSON.stringify(schematic).length
      }
    };
  }

  function countAir(ids) {
    var n = 0;
    for (var i = 0; i < ids.length; i++) if (ids[i] === 0) n++;
    return n;
  }

  var API = { cropAndScale: cropAndScale, toVSSchematic: toVSSchematic, packPos: packPos };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.MCExport = API;
})(typeof window !== 'undefined' ? window : globalThis);
