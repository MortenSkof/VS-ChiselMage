/* Trim Kit model -> Vintage Story WorldEdit and MCView payloads.
 * Input: {size:[sx,sy,sz], codes:[blockCode...], placements:[{x,y,z,module}]}
 * where module.micro is a 16^3 Uint8Array of global material slots / 255 air.
 * DOM-free, browser + Node. Uses the proven CMSchem block-entity primitives.
 */
(function (root) {
  'use strict';
  var VOX = 16, AIR = 255;
  function key(x, y, z) { return x | (z << 10) | (y << 20); }
  function classify(kit) {
    if (!kit || !Array.isArray(kit.size) || !Array.isArray(kit.placements) || !kit.placements.length)
      throw new Error('Trim Kit needs at least one module');
    var sx = kit.size[0] | 0, sy = kit.size[1] | 0, sz = kit.size[2] | 0;
    if (sx < 1 || sy < 1 || sz < 1 || sx > 1024 || sy > 1024 || sz > 1024)
      throw new Error('Invalid Trim Kit dimensions');
    var cells = new Map(), plainCells = 0, chiseledCells = 0;
    kit.placements.forEach(function (p) {
      var micro = p.module && p.module.micro;
      if (!micro || micro.length !== 4096) throw new Error('Module ' + (p.module && p.module.id || '?') + ' has no 16³ micro grid');
      var x = p.x | 0, y = p.y | 0, z = p.z | 0;
      if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) throw new Error('Module outside kit bounds');
      var k = key(x, y, z);
      if (cells.has(k)) throw new Error('Two Trim Kit modules occupy one cell');
      var counts = {}, used = [], any = false, dominant = 0, dominantN = 0;
      for (var i = 0; i < 4096; i++) {
        var v = micro[i];
        if (v === AIR) continue;
        if (v >= kit.codes.length) throw new Error('Module uses an unmapped material slot');
        any = true;
        if (counts[v] === undefined) { counts[v] = 0; used.push(v); }
        counts[v]++;
        if (counts[v] > dominantN) { dominantN = counts[v]; dominant = v; }
      }
      if (!any) return; // empty modules are omitted; the kit cell remains a useful air gutter
      if (used.length > 16) throw new Error('Module exceeds Vintage Story\'s 16-material limit');
      var full = used.length === 1;
      if (full) for (var j = 0; j < 4096; j++) if (micro[j] !== used[0]) { full = false; break; }
      var cell = { x: x, y: y, z: z, micro: micro, mats: used, dominant: dominant, plain: full };
      if (full) plainCells++; else chiseledCells++;
      cells.set(k, cell);
    });
    return { cells: cells, plainCells: plainCells, chiseledCells: chiseledCells };
  }
  function toSchematic(kit, opts) {
    opts = opts || {};
    var CMS = root.CMSchem;
    if (!CMS) throw new Error('CMSchem not loaded');
    var c = classify(kit), sx = kit.size[0] | 0, sy = kit.size[1] | 0, sz = kit.size[2] | 0;
    var blockCodes = { '0': 'game:air' }, nextId = 1, codeToId = {};
    function idFor(code) {
      code = code.indexOf(':') < 0 ? 'game:' + code : code;
      if (codeToId[code] === undefined) { codeToId[code] = nextId; blockCodes[String(nextId)] = code; nextId++; }
      return codeToId[code];
    }
    var chisId = idFor('game:chiseledblock');
    kit.codes.forEach(idFor);
    var n = sx * sy * sz, indices = new Array(n), blockIds = new Array(n), entities = {};
    var chiselOps = 0, i = 0;
    for (var y = 0; y < sy; y++) for (var z = 0; z < sz; z++) for (var x = 0; x < sx; x++, i++) {
      var k = key(x, y, z), cell = c.cells.get(k);
      indices[i] = k;
      if (!cell) { blockIds[i] = 0; continue; }
      if (cell.plain) { blockIds[i] = idFor(kit.codes[cell.mats[0]]); continue; }
      blockIds[i] = chisId;
      var localOf = {}, codes = [], localOfCode = {};
      cell.mats.forEach(function (slot) {
        var code = kit.codes[slot];
        if (localOfCode[code] === undefined) { localOfCode[code] = codes.length; codes.push(code); }
        localOf[slot] = localOfCode[code];
      });
      var local = new Uint8Array(4096);
      for (var v = 0; v < 4096; v++) local[v] = cell.micro[v] === AIR ? AIR : localOf[cell.micro[v]];
      var cuboids = CMS.mergeBest(local);
      chiselOps += cuboids.length;
      var ids = codes.map(idFor);
      entities[String(k)] = CMS.a85encode(CMS.chiselBlockEntity(x, y, z, ids, codes, cuboids));
    }
    var schematic = {
      GameVersion: opts.gameVersion || '1.22.7', SizeX: sx, SizeY: sy, SizeZ: sz,
      BlockCodes: blockCodes, ItemCodes: {}, Indices: indices, BlockIds: blockIds,
      DecorIndices: [], DecorIds: [], BlockEntities: entities, Entities: [],
      ReplaceMode: 2, EntranceRotation: -1, OriginalPos: { X: 0, Z: 0, InternalY: 0 }
    };
    return { schematic: schematic, stats: {
      size: kit.size.slice(), blocks: c.cells.size, modules: kit.placements.length,
      plainCells: c.plainCells, chiseledCells: c.chiseledCells, chiselOps: chiselOps,
      materials: kit.codes.length, jsonBytes: JSON.stringify(schematic).length
    } };
  }
  function preview(kit) {
    var c = classify(kit), sx = kit.size[0] | 0, sy = kit.size[1] | 0, sz = kit.size[2] | 0;
    var n = sx * sy * sz, blocks = new Uint32Array(n), kind = new Uint8Array(n), microMap = new Map();
    c.cells.forEach(function (cell, k) {
      var i = (cell.y * sz + cell.z) * sx + cell.x;
      blocks[i] = cell.dominant; kind[i] = cell.plain ? 1 : 2;
      if (!cell.plain) microMap.set(i, cell.micro);
    });
    return { size: kit.size.slice(), blocks: blocks, kind: kind, matIdx: blocks, microMap: microMap };
  }
  var API = { VOX: VOX, AIRVOX: AIR, toSchematic: toSchematic, preview: preview, classify: classify };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.ReliefExport = API;
})(typeof window !== 'undefined' ? window : globalThis);
