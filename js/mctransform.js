/* Minecraft -> Vintage Story transform pipeline: crop -> flip -> scale.
 *
 * Successor of mcexport.js for the workspace UI (mcexport stays as the
 * proven plain 1:1 write path; scale 1 must match it — tested).
 *
 * crop -> flip -> scale order is locked by design (Q11): the crop box stays
 * meaningful in original-view coordinates, the flip is an index remap on the
 * cropped region, scale sees flipped data.
 *
 * Downscale detail preservation (Q4/Q5): each output block covers an
 * f x f x f source region (f = 1/scale, any positive number). The region is
 * sampled onto the 16x16x16 micro-voxel grid of one VS chiseled block:
 *   srcIndex(outBlock b, microvoxel m) = floor((b + (m + 0.5) / 16) * f)
 * For integer f this divides 16 evenly (f=2 -> 8 sub-voxels per source block
 * per axis, f=4 -> 4, f=8 -> 2); non-integer factors nearest-sample into 16³.
 * Mixed regions (>=2 distinct materials, or partial air fill) become chiseled
 * blocks (below the user's mixedness threshold -> plain majority instead);
 * uniform regions stay cheap plain blocks. More than 16 distinct materials
 * in one block (VS multimaterial limit) falls back to the plain majority.
 * Unmapped MC materials become air voxels.
 *
 * Micro-voxel values: MC palette idx for mapped solid voxels, AIRVOX (255)
 * for air and unmapped — self-describing for export and preview.
 *
 * Exposes window.MCTransform (browser) and module.exports (node tests).
 */
(function (root) {
  'use strict';

  var VOX = 16;
  var VOX3 = VOX * VOX * VOX;
  var AIRVOX = 255;              // micro-voxel value for air / unmapped
  var MAX_AXIS = 1024;           // VS WorldEdit 10-bit position packing

  function packPos(x, y, z) { return x | (z << 10) | (y << 20); }

  /* ---------- air set ---------- */

  function airSetOf(mcParsed) {
    var set = new Set();
    if (mcParsed.airIndex >= 0) set.add(mcParsed.airIndex);
    mcParsed.palette.forEach(function (p, i) {
      if (/^minecraft:(void_)?air$/.test(p.name) || p.name === 'minecraft:cave_air') set.add(i);
    });
    return set;
  }

  /* ---------- crop + flip: extract the working region ---------- */

  function extractRegion(mcParsed, crop, flip) {
    var size = mcParsed.size;
    var c = clampCrop(mcParsed, crop);
    var rx = c.sx, ry = c.sy, rz = c.sz;
    var region = new Uint32Array(rx * ry * rz);
    var blocks = mcParsed.blocks;
    var rIdx = function (x, y, z) { return (y * rz + z) * rx + x; };
    for (var y = 0; y < ry; y++)
      for (var z = 0; z < rz; z++)
        for (var x = 0; x < rx; x++)
          region[rIdx(x, y, z)] = blocks[((c.y + y) * size[2] + (c.z + z)) * size[0] + (c.x + x)];

    if (flip && (flip.x || flip.y || flip.z)) {
      var fl = new Uint32Array(rx * ry * rz);
      for (y = 0; y < ry; y++)
        for (z = 0; z < rz; z++)
          for (x = 0; x < rx; x++) {
            var nx = flip.x ? rx - 1 - x : x;
            var ny = flip.y ? ry - 1 - y : y;
            var nz = flip.z ? rz - 1 - z : z;
            fl[(ny * rz + nz) * rx + nx] = region[rIdx(x, y, z)];
          }
      region = fl;
    }
    return { region: region, size: [rx, ry, rz], crop: c };
  }

  function clampCrop(mcParsed, crop) {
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
    return c;
  }

  /* ---------- scale resolution ---------- */

  function resolveScale(scale) {
    var s = scale === undefined || scale === null || isNaN(scale) ? 1 : Number(scale);
    if (s === 1) return { mode: 'pass', f: 1, s: 1 };
    if (s < 1 / 16 || s > 8) throw new Error('scale must be between 1/16 and 8');
    if (s > 1) return { mode: 'up', f: s, s: s };
    return { mode: 'down', f: 1 / s, s: s };
  }

  function outAxis(len, mode, f) {
    if (mode === 'up') return Math.max(1, Math.round(len * f));
    return Math.max(1, Math.floor(len / f));
  }

  /* ---------- per-cell classification + micro sampling ---------- */

  /* One output block at output coords (bx, by, bz): sample the f³ source
   * region into the 16³ micro-voxel grid, classify. Returns
   * {kind: 0|1|2, majority: MC idx, micro: Uint8Array|null (VOX³)}.
   * kind: 0 air, 1 plain, 2 chiseled. micro only when wantMicro. */
  function sampleCell(mcParsed, region, rsize, f, bx, by, bz, air, mapped, thresh, chiselOn, wantMicro) {
    var micro = wantMicro ? new Uint8Array(VOX3) : null;
    for (var i = 0; i < VOX3; i++) if (wantMicro) micro[i] = AIRVOX;
    var tally = {}, airN = 0, mi = 0, total = VOX3;
    for (var my = 0; my < VOX; my++) {
      var sy = Math.min(rsize[1] - 1, Math.floor((by + (my + 0.5) / VOX) * f));
      for (var mz = 0; mz < VOX; mz++) {
        var sz = Math.min(rsize[2] - 1, Math.floor((bz + (mz + 0.5) / VOX) * f));
        for (var mx = 0; mx < VOX; mx++, mi++) {
          var sx = Math.min(rsize[0] - 1, Math.floor((bx + (mx + 0.5) / VOX) * f));
          var v = region[(sy * rsize[2] + sz) * rsize[0] + sx];
          var isAir = air.has(v);
          var code = isAir ? null : mapped[v];
          if (wantMicro) micro[mi] = (isAir || !code) ? AIRVOX : v;
          if (isAir || !code) { airN++; continue; }
          tally[v] = (tally[v] || 0) + 1;
        }
      }
    }
    var best = -1, bestN = 0;
    for (var k in tally) {
      if (tally[k] > bestN) { bestN = tally[k]; best = +k; }
    }
    var distinct = Object.keys(tally).length;
    if (distinct === 0) return { kind: 0, majority: 0, micro: micro };
    // mixedness: share of micro-voxels NOT the dominant material (air counts)
    var mixedness = 1 - bestN / total;
    var chis = chiselOn && (distinct > 1 || airN > 0) && mixedness >= thresh && distinct <= 16;
    if (chis) return { kind: 2, majority: best, micro: micro };
    return { kind: 1, majority: best, micro: null };
  }

  /* MC palette idx -> VS code ('domain:...' or null). */
  function mappedIdx(mapping) {
    var out = {};
    if (mapping && mapping.forEach) {
      mapping.forEach(function (e) { if (e.code) out[e.index] = e.code; });
    } else {
      for (var k in mapping) out[k] = mapping[k];
    }
    return out;
  }

  /* ---------- buildOutput: classification only (no export) ---------- */

  /* opts: { crop, flip, scale, chisel, threshold, wantMicro, allowUnmapped }
   * Returns { size, kind, matIdx, microMap: Map|null (cellIdx -> VOX³),
   *           scale, crop, flip }.
   * kind: 0 air, 1 plain (may be unmapped — matIdx has no code), 2 chiseled. */
  function buildOutput(mcParsed, mapping, opts) {
    opts = opts || {};
    var ext = extractRegion(mcParsed, opts.crop, opts.flip);
    var region = ext.region, rsize = ext.size;
    var air = airSetOf(mcParsed);
    var mapped = mappedIdx(mapping);
    var allowUnmapped = opts.allowUnmapped !== false;
    var s = resolveScale(opts.scale);
    var outSize, kind, matIdx, microMap = opts.wantMicro ? new Map() : null;

    var per = function (bx, by, bz) { return sampleCell(mcParsed, region, rsize, s.f, bx, by, bz, air, mapped, opts.threshold === undefined ? 0.05 : opts.threshold, opts.chisel !== false, !!opts.wantMicro); };

    if (s.mode === 'pass') {
      outSize = rsize;
      var vol = outSize[0] * outSize[1] * outSize[2];
      kind = new Uint8Array(vol);
      matIdx = new Uint32Array(vol);
      for (var i = 0; i < vol; i++) {
        var v = region[i];
        if (air.has(v) || (!allowUnmapped && !mapped[v])) continue;
        kind[i] = 1;
        matIdx[i] = v;
      }
    } else if (s.mode === 'up') {
      var ox = outAxis(rsize[0], 'up', s.f), oy = outAxis(rsize[1], 'up', s.f), oz = outAxis(rsize[2], 'up', s.f);
      outSize = [ox, oy, oz];
      vol = ox * oy * oz;
      kind = new Uint8Array(vol);
      matIdx = new Uint32Array(vol);
      var srcX = function (o, len) { return Math.min(len - 1, Math.floor((o + 0.5) / s.f)); };
      for (var y = 0; y < oy; y++) {
        var sy = srcX(y, rsize[1]);
        for (var z = 0; z < oz; z++) {
          var sz = srcX(z, rsize[2]);
          for (var x = 0; x < ox; x++) {
            var sx = srcX(x, rsize[0]);
            var vv = region[(sy * rsize[2] + sz) * rsize[0] + sx];
            var ii = (y * oz + z) * ox + x;
            if (air.has(vv) || (!allowUnmapped && !mapped[vv])) continue;
            kind[ii] = 1;
            matIdx[ii] = vv;
          }
        }
      }
    } else {
      var dox = outAxis(rsize[0], 'down', s.f), doy = outAxis(rsize[1], 'down', s.f), doz = outAxis(rsize[2], 'down', s.f);
      outSize = [dox, doy, doz];
      vol = dox * doy * doz;
      kind = new Uint8Array(vol);
      matIdx = new Uint32Array(vol);
      var ci = 0;
      for (var by = 0; by < doy; by++)
        for (var bz = 0; bz < doz; bz++)
          for (var bx = 0; bx < dox; bx++, ci++) {
            var r = per(bx, by, bz);
            kind[ci] = r.kind;
            matIdx[ci] = r.majority;
            if (r.kind === 2 && microMap) microMap.set(ci, r.micro);
          }
    }
    return { size: outSize, kind: kind, matIdx: matIdx, microMap: microMap, scale: s, crop: ext.crop, flip: opts.flip || {} };
  }

  /* ---------- export ---------- */

  /* Build the VS WorldEdit .json: plain blocks + chiseled blocks with
   * BlockEntities. Requires CMSchem (schematic.js) for the BE codec.
   * opts: { crop, flip, scale, chisel, threshold, allowUnmapped, gameVersion,
   *         microCap }  — microCap: max micro-voxels kept for preview
   *       (default 2M; older entries are dropped first).
   * Returns {schematic, output, stats} — output: {size, kind, matIdx,
   * microMap, scale, crop, flip}. */
  function toVSSchematic(mcParsed, mapping, opts) {
    opts = opts || {};
    var S = typeof CMSchem !== 'undefined' ? CMSchem : root.CMSchem;
    if (!S) throw new Error('CMSchem (schematic.js) must be loaded for export');
    var ext = extractRegion(mcParsed, opts.crop, opts.flip);
    var region = ext.region, rsize = ext.size;
    var air = airSetOf(mcParsed);
    var mapped = mappedIdx(mapping);
    var allowUnmapped = opts.allowUnmapped !== false;
    var s = resolveScale(opts.scale);
    var thresh = opts.threshold === undefined ? 0.05 : opts.threshold;
    var chiselOn = opts.chisel !== false;
    // Preview micro detail kept in RAM: 4096 B per chiseled cell. 8M voxels
    // (8 MB) ≈ 2000 chiseled cells fully detailed; larger builds keep the
    // LOWEST cells detailed (y-major order) and mcimport.js reports the cap.
    var microCap = opts.microCap === undefined ? 8 * 1024 * 1024 : opts.microCap;
    var microMap = new Map(), microUsed = 0;

    var outSize, classify;
    if (s.mode === 'pass') {
      outSize = rsize;
      classify = function (bx, by, bz) {
        var v = region[(by * rsize[2] + bz) * rsize[0] + bx];
        if (air.has(v) || (!allowUnmapped && !mapped[v])) return { kind: 0, majority: 0, micro: null };
        return { kind: 1, majority: v, micro: null };
      };
    } else if (s.mode === 'up') {
      var ox = outAxis(rsize[0], 'up', s.f), oy = outAxis(rsize[1], 'up', s.f), oz = outAxis(rsize[2], 'up', s.f);
      outSize = [ox, oy, oz];
      classify = function (bx, by, bz) {
        var sx = Math.min(rsize[0] - 1, Math.floor((bx + 0.5) / s.f));
        var sy = Math.min(rsize[1] - 1, Math.floor((by + 0.5) / s.f));
        var sz = Math.min(rsize[2] - 1, Math.floor((bz + 0.5) / s.f));
        var v = region[(sy * rsize[2] + sz) * rsize[0] + sx];
        if (air.has(v) || (!allowUnmapped && !mapped[v])) return { kind: 0, majority: 0, micro: null };
        return { kind: 1, majority: v, micro: null };
      };
    } else {
      var dox = outAxis(rsize[0], 'down', s.f), doy = outAxis(rsize[1], 'down', s.f), doz = outAxis(rsize[2], 'down', s.f);
      outSize = [dox, doy, doz];
      classify = function (bx, by, bz) {
        return sampleCell(mcParsed, region, rsize, s.f, bx, by, bz, air, mapped, thresh, chiselOn, true);
      };
    }

    var size = outSize, volume = size[0] * size[1] * size[2];
    if (size[0] > MAX_AXIS || size[1] > MAX_AXIS || size[2] > MAX_AXIS) {
      throw new Error('output size ' + size.join('x') + ' exceeds the ' + MAX_AXIS + ' position-packing limit');
    }

    var blockCodes = { '0': 'game:air', '1': 'game:chiseledblock' };
    var nextId = 2, codeToId = { 'game:chiseledblock': 1 };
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
    var entities = {};
    var counts = {};
    var plainBlocks = 0, chiseledBlocks = 0, chiselOps = 0, unmappedCells = 0;
    var unmappedNames = {};
    var outKind = new Uint8Array(volume);      // 0 air, 1 plain, 2 chiseled (preview)
    var outMat = new Uint32Array(volume);      // MC palette idx of the majority (preview)

    for (var ci = 0; ci < volume; ci++) {
      var x = ci % size[0], zr = Math.floor(ci / size[0]) % size[2], yr = Math.floor(ci / (size[0] * size[2]));
      var key = packPos(x, yr, zr);
      indices[ci] = key;
      var cls = classify(x, yr, zr);
      outKind[ci] = cls.kind;
      outMat[ci] = cls.majority;
      if (cls.kind === 0) { blockIds[ci] = 0; continue; }
      var code = mapped[cls.majority];
      if (!code) {
        blockIds[ci] = 0;
        unmappedCells++;
        var nm = mcParsed.palette[cls.majority] ? mcParsed.palette[cls.majority].name : String(cls.majority);
        unmappedNames[nm] = (unmappedNames[nm] || 0) + 1;
        continue;
      }
      if (cls.kind === 1 || !cls.micro) {
        var id = idFor(code);
        blockIds[ci] = id;
        counts[code] = (counts[code] || 0) + 1;
        plainBlocks++;
        continue;
      }
      // chiseled block: 16³ slot volume from the micro data
      var local = {}, localCodes = [], localIds = [], slot = 0;
      var volArr = new Uint8Array(VOX3).fill(AIRVOX);
      for (var v = 0; v < VOX3; v++) {
        var m = cls.micro[v];
        if (m === AIRVOX) continue;
        var c2 = mapped[m];
        if (!c2) continue;
        if (local[c2] === undefined) { local[c2] = slot; localCodes.push(c2); slot++; }
        volArr[v] = local[c2];
      }
      for (var lc = 0; lc < localCodes.length; lc++) localIds.push(idFor(localCodes[lc]));
      if (!localCodes.length) {
        // Micro data existed but no voxel mapped to a material: never emit an
        // empty/partially-assigned chiseled BE (slot 0 cuboid with no material).
        // Fall through as a plain majority block instead.
        var idFallback = idFor(code);
        blockIds[ci] = idFallback;
        counts[code] = (counts[code] || 0) + 1;
        plainBlocks++;
        continue;
      }
      var cuboids = S.mergeBest(volArr);
      chiselOps += cuboids.length;
      entities[String(key)] = S.a85encode(S.chiselBlockEntity(x, yr, zr, localIds, localCodes, cuboids));
      blockIds[ci] = codeToId['game:chiseledblock'];
      chiseledBlocks++;
      if (microUsed + VOX3 <= microCap) { microMap.set(ci, cls.micro); microUsed += VOX3; }
    }

    var schematic = {
      GameVersion: opts.gameVersion || '1.22.7',
      SizeX: size[0], SizeY: size[1], SizeZ: size[2],
      BlockCodes: blockCodes,
      ItemCodes: {},
      Indices: indices,
      BlockIds: blockIds,
      DecorIndices: [], DecorIds: [],
      BlockEntities: entities,
      Entities: [],
      ReplaceMode: 2,
      EntranceRotation: -1,
      OriginalPos: { X: 0, Z: 0, InternalY: 0 }
    };

    return {
      schematic: schematic,
      output: { size: size, kind: outKind, matIdx: outMat, microMap: microMap, scale: s, crop: ext.crop, flip: opts.flip || {} },
      stats: {
        volume: volume, blocks: volume - countZero(blockIds),
        plainBlocks: plainBlocks, chiseledBlocks: chiseledBlocks, chiselOps: chiselOps,
        materials: Object.keys(counts).length,
        unmappedCells: unmappedCells, unmappedBlocks: unmappedNames,
        perCode: counts, crop: ext.crop, scale: s.s, flip: opts.flip || {},
        jsonBytes: JSON.stringify(schematic).length
      }
    };
  }

  function countZero(ids) {
    var n = 0;
    for (var i = 0; i < ids.length; i++) if (ids[i] === 0) n++;
    return n;
  }

  var API = {
    VOX: VOX, VOX3: VOX3, AIRVOX: AIRVOX, MAX_AXIS: MAX_AXIS,
    airSetOf: airSetOf, extractRegion: extractRegion, buildOutput: buildOutput,
    toVSSchematic: toVSSchematic, sampleCell: sampleCell,
    resolveScale: resolveScale, clampCrop: clampCrop, packPos: packPos
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.MCTransform = API;
})(typeof window !== 'undefined' ? window : globalThis);
