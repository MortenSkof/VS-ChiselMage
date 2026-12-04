/* ChiselMage -> Vintage Story schematic writer.
 *
 * Port of tools/vs_schematic.py (which is the verified oracle; keep them in sync).
 * Format facts reverse-engineered from VS 1.22.7 WorldEdit exports and confirmed
 * by a successful in-game /we import of a file written by this codec.
 *
 * Exposes window.CMSchem (browser) and module.exports (node tests).
 */
(function (root) {
  'use strict';

  var VOX = 16;
  var AIR = 255;

  var T_INT = 0x01, T_LONG = 0x02, T_STRING = 0x05, T_BYTES = 0x08,
      T_STRARR = 0x0a, T_INTARR = 0x0b;

  /* ---------------------------------------------------------- ascii85 */

  function a85encode(bytes) {
    var out = '', i = 0, n = bytes.length;
    for (; i + 4 <= n; i += 4) {
      var v = ((bytes[i] * 256 + bytes[i + 1]) * 256 + bytes[i + 2]) * 256 + bytes[i + 3];
      if (v === 0) { out += 'z'; continue; }
      var enc = '';
      for (var j = 0; j < 5; j++) { enc = String.fromCharCode(33 + (v % 85)) + enc; v = Math.floor(v / 85); }
      out += enc;
    }
    var rem = n - i;
    if (rem > 0) {
      var b0 = bytes[i] || 0, b1 = bytes[i + 1] || 0, b2 = bytes[i + 2] || 0, b3 = bytes[i + 3] || 0;
      var w = ((b0 * 256 + b1) * 256 + b2) * 256 + b3;
      var e = '';
      for (var k = 0; k < 5; k++) { e = String.fromCharCode(33 + (w % 85)) + e; w = Math.floor(w / 85); }
      out += e.slice(0, rem + 1);
    }
    return out;
  }

  function a85decode(str) {
    var out = [], i = 0, n = str.length;
    while (i < n) {
      if (str[i] === 'z') { out.push(0, 0, 0, 0); i++; continue; }
      var cnt = Math.min(5, n - i), chunk = str.substr(i, cnt);
      i += cnt;
      var v = 0;
      for (var j = 0; j < 5; j++) v = v * 85 + ((j < cnt ? chunk.charCodeAt(j) : 117) - 33);
      var four = [Math.floor(v / 16777216) & 255, Math.floor(v / 65536) & 255, Math.floor(v / 256) & 255, v & 255];
      var use = cnt === 5 ? 4 : cnt - 1;
      for (var k2 = 0; k2 < use; k2++) out.push(four[k2]);
    }
    return new Uint8Array(out);
  }

  /* ------------------------------------------------------- tree codec */

  function utf8(str) { return new TextEncoder().encode(str); }

  function utf8Dec(bytes) { return new TextDecoder().decode(bytes); }

  function writeTree(items) {
    var parts = [], total = 1;   // + terminator
    for (var i = 0; i < items.length; i++) {
      var it = items[i], kb = utf8(it.k);
      if (kb.length > 255) throw new Error('key too long');
      parts.push(new Uint8Array([it.t, kb.length]), kb);
      if (it.t === T_INT) {
        var a = new Uint8Array(4), dv = new DataView(a.buffer);
        dv.setInt32(0, it.v | 0, true); parts.push(a);
      } else if (it.t === T_LONG) {
        var a2 = new Uint8Array(8), dv2 = new DataView(a2.buffer);
        dv2.setBigInt64(0, BigInt(it.v), true); parts.push(a2);
      } else if (it.t === T_STRING) {
        var sb = utf8(it.v);
        parts.push(new Uint8Array([sb.length]), sb);
      } else if (it.t === T_BYTES) {
        var vb = it.v instanceof Uint8Array ? it.v : new Uint8Array(it.v);
        var h = new Uint8Array(2), dvh = new DataView(h.buffer);
        dvh.setUint16(0, vb.length, true);
        parts.push(h, vb);
      } else if (it.t === T_STRARR) {
        var c = new Uint8Array(4), dvc = new DataView(c.buffer);
        dvc.setInt32(0, it.v.length, true); parts.push(c);
        for (var s = 0; s < it.v.length; s++) {
          var e = utf8(it.v[s]);
          parts.push(new Uint8Array([e.length]), e);
        }
      } else if (it.t === T_INTARR) {
        var c2 = new Uint8Array(4), dv2c = new DataView(c2.buffer);
        dv2c.setInt32(0, it.v.length, true); parts.push(c2);
        var arr = new Uint8Array(it.v.length * 4), dva = new DataView(arr.buffer);
        for (var q = 0; q < it.v.length; q++) dva.setInt32(q * 4, it.v[q] | 0, true);
        parts.push(arr);
      } else {
        throw new Error('unhandled attribute type 0x' + it.t.toString(16));
      }
    }
    parts.push(new Uint8Array([0]));
    return concat(parts);
  }

  function readTree(bytes) {
    var pos = 0, out = [];
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (pos < bytes.length) {
      var t = bytes[pos++];
      if (t === 0) break;
      var kl = bytes[pos++], key = utf8Dec(bytes.subarray(pos, pos + kl)); pos += kl;
      var v;
      if (t === T_INT) { v = dv.getInt32(pos, true); pos += 4; }
      else if (t === T_LONG) { v = Number(dv.getBigInt64(pos, true)); pos += 8; }
      else if (t === T_STRING) { var l = bytes[pos++]; v = utf8Dec(bytes.subarray(pos, pos + l)); pos += l; }
      else if (t === T_BYTES) { var l2 = dv.getUint16(pos, true); pos += 2; v = bytes.slice(pos, pos + l2); pos += l2; }
      else if (t === T_STRARR) {
        var c = dv.getInt32(pos, true); pos += 4; v = [];
        for (var i = 0; i < c; i++) { var l3 = bytes[pos++]; v.push(utf8Dec(bytes.subarray(pos, pos + l3))); pos += l3; }
      } else if (t === T_INTARR) {
        var c2 = dv.getInt32(pos, true); pos += 4; v = [];
        for (var j = 0; j < c2; j++) { v.push(dv.getInt32(pos, true)); pos += 4; }
      } else {
        throw new Error('unhandled attribute type 0x' + t.toString(16) + ' for key ' + key + ' at ' + pos);
      }
      out.push({ t: t, k: key, v: v });
    }
    return out;
  }

  function treeDict(items) {
    var o = {};
    for (var i = 0; i < items.length; i++) o[items[i].k] = items[i].v;
    return o;
  }

  function concat(list) {
    var len = 0, i;
    for (i = 0; i < list.length; i++) len += list[i].length;
    var out = new Uint8Array(len), off = 0;
    for (i = 0; i < list.length; i++) { out.set(list[i], off); off += list[i].length; }
    return out;
  }

  /* ------------------------------------------------- cuboid <-> voxels */

  function packCuboid(m, x1, y1, z1, x2, y2, z2) {
    return ((m & 255) << 24) | (x1 & 15) | ((y1 & 15) << 4) | ((z1 & 15) << 8) |
           ((x2 & 15) << 12) | ((y2 & 15) << 16) | ((z2 & 15) << 20);
  }

  function unpackCuboid(v) {
    return { mat: (v >> 24) & 255, x1: v & 15, y1: (v >> 4) & 15, z1: (v >> 8) & 15,
             x2: (v >> 12) & 15, y2: (v >> 16) & 15, z2: (v >> 20) & 15 };
  }

  function decodeVoxels(cuboids) {
    var vol = new Uint8Array(VOX * VOX * VOX).fill(AIR);
    for (var i = 0; i < cuboids.length; i++) {
      var c = unpackCuboid(cuboids[i]);
      for (var y = c.y1; y <= c.y2; y++)
        for (var z = c.z1; z <= c.z2; z++) {
          var base = (y * VOX + z) * VOX;
          for (var x = c.x1; x <= c.x2; x++) vol[base + x] = c.mat;
        }
    }
    return vol;
  }

  /* Greedy box growth. order = [outer, mid, inner] axis indices (0=x,1=y,2=z).
     Cuboid count == chisel operations, so callers try several orders. */
  function encodeVoxels(vol, order) {
    order = order || [2, 1, 0];
    var used = new Uint8Array(VOX * VOX * VOX);
    var out = [];
    var o0 = order[0], o1 = order[1], o2 = order[2];
    function at(p) { return vol[(p[1] * VOX + p[2]) * VOX + p[0]]; }
    function mark(p) { used[(p[1] * VOX + p[2]) * VOX + p[0]] = 1; }
    function taken(p) { return used[(p[1] * VOX + p[2]) * VOX + p[0]] === 1; }

    for (var a0 = 0; a0 < VOX; a0++)
      for (var a1 = 0; a1 < VOX; a1++)
        for (var a2 = 0; a2 < VOX; a2++) {
          var p = [0, 0, 0];
          p[o0] = a0; p[o1] = a1; p[o2] = a2;
          var m = at(p);
          if (m === AIR || taken(p)) continue;
          var lo = p.slice(), hi = p.slice(), q, i, ok, j, k;

          i = lo[o2] + 1;
          while (i < VOX) {
            q = lo.slice(); q[o2] = i;
            if (taken(q) || at(q) !== m) break;
            hi[o2] = i; i++;
          }
          i = lo[o1] + 1;
          while (i < VOX) {
            ok = true;
            for (j = lo[o2]; j <= hi[o2]; j++) {
              q = lo.slice(); q[o1] = i; q[o2] = j;
              if (taken(q) || at(q) !== m) { ok = false; break; }
            }
            if (!ok) break;
            hi[o1] = i; i++;
          }
          i = lo[o0] + 1;
          while (i < VOX) {
            ok = true;
            for (j = lo[o1]; j <= hi[o1] && ok; j++)
              for (k = lo[o2]; k <= hi[o2]; k++) {
                q = lo.slice(); q[o0] = i; q[o1] = j; q[o2] = k;
                if (taken(q) || at(q) !== m) { ok = false; break; }
              }
            if (!ok) break;
            hi[o0] = i; i++;
          }
          for (var yy = lo[1]; yy <= hi[1]; yy++)
            for (var zz = lo[2]; zz <= hi[2]; zz++)
              for (var xx = lo[0]; xx <= hi[0]; xx++) mark([xx, yy, zz]);
          out.push(packCuboid(m, lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]));
        }
    return out;
  }

  var ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

  function mergeBest(vol, orders) {
    orders = orders || ORDERS;
    var best = null;
    for (var i = 0; i < orders.length; i++) {
      var c = encodeVoxels(vol, orders[i]);
      if (best === null || c.length < best.length) best = c;
    }
    return best;
  }

  /* --------------------------------------------------------- payload */

  function chiselBlockEntity(x, y, z, materialIds, materialCodes, cuboids, opts) {
    opts = opts || {};
    var qty = [0];
    for (var i = 1; i < materialCodes.length; i++) qty.push(0);
    return writeTree([
      { t: T_INT, k: 'posx', v: x },
      { t: T_INT, k: 'posy', v: y },
      { t: T_INT, k: 'posz', v: z },
      { t: T_STRING, k: 'blockCode', v: 'chiseledblock' },
      { t: T_STRARR, k: 'acVoxelChiselMaterialCodes', v: materialCodes.slice() },
      { t: T_STRARR, k: 'acVoxelChiselVoxelMaterialCodes', v: materialCodes.slice() },
      { t: T_STRARR, k: 'acVoxelChiselSourceCodes', v: materialCodes.slice() },
      { t: T_INTARR, k: 'acVoxelChiselSourceClasses', v: materialCodes.map(function () { return 0; }) },
      { t: T_INTARR, k: 'acVoxelChiselSourceUnits', v: materialCodes.map(function () { return 4096; }) },
      { t: T_INTARR, k: 'materials', v: materialIds.slice() },
      { t: T_INT, k: 'decorRot', v: 0 },
      { t: T_INT, k: 'rotation', v: opts.rotation || 0 },
      { t: T_INTARR, k: 'cuboids', v: cuboids.slice() },
      { t: T_BYTES, k: 'emitSideAo', v: new Uint8Array([0x3f]) },
      { t: T_BYTES, k: 'sideSolid', v: new Uint8Array([0x3f]) },
      { t: T_BYTES, k: 'sideAlmostSolid', v: new Uint8Array([0x3f]) },
      { t: T_STRING, k: 'blockName', v: opts.blockName || 'chiseledblock' },
      { t: T_INTARR, k: 'availMaterialQuantities', v: qty },
      { t: T_INT, k: 'denseItemCount', v: 0 }
    ]);
  }

  /* ------------------------------------------------- plan -> schematic
   *
   * plan is ChiselMage's chisel-plan.json:
   *   grid: {w, h, blocksX, blocksY, voxel}
   *   pixels: int[] length w*h, 255 = empty, else index into palette
   *   palette: [{code, name, color}]
   *
   * opts: { depth: 1|2|'full' (default 2), face: 'front'|'back' }
   * Returns {schematic, stats:{chiselOps, blocks, materials, emptyBlocks}}
   */
  function planToSchematic(plan, opts) {
    opts = opts || {};
    var depth = opts.depth === undefined ? 2 : opts.depth;
    var face = opts.face || 'front';
    var g = plan.grid, w = g.w, h = g.h;
    var bx = g.blocksX, by = g.blocksY, voxel = g.voxel || 16;
    if (voxel !== VOX) throw new Error('plan voxel size must be 16');
    var pixels = plan.pixels, palette = plan.palette;

    var zs, ze;
    if (depth === 'full') { zs = 0; ze = 15; }
    else {
      depth = Math.max(1, Math.min(16, depth | 0));
      if (face === 'front') { ze = 15; zs = 16 - depth; }
      else { zs = 0; ze = depth - 1; }
    }

    var blockCodes = { '0': 'game:air', '1': 'game:chiseledblock' };
    var nextId = 2, codeToId = {};
    function idFor(code) {
      code = code.indexOf(':') < 0 ? 'game:' + code : code;
      if (codeToId[code] === undefined) {
        codeToId[code] = nextId;
        blockCodes[String(nextId)] = code;
        nextId++;
      }
      return codeToId[code];
    }

    var indices = [], blockIds = [], entities = {};
    var chiselOps = 0, filledBlocks = 0;
    var usedCodes = {};

    for (var byy = 0; byy < by; byy++) {
      for (var bxx = 0; bxx < bx; bxx++) {
        var vol = new Uint8Array(VOX * VOX * VOX).fill(AIR);
        var local = {}, localCodes = [], localIds = [], slot = 0;
        var painted = false;

        for (var iy = 0; iy < VOX; iy++) {
          for (var ix = 0; ix < VOX; ix++) {
            var px = bxx * VOX + ix;
            var gy = byy * VOX + iy;            // from bottom
            var imgY = h - 1 - gy;              // plan rows are top-down
            var pv = pixels[imgY * w + px];
            if (pv === undefined || pv === 255) continue;
            painted = true;
            // material slots are keyed by block CODE, not palette index: two
            // palette entries can share a code (texture variants of one block)
            var code = (palette[pv] && palette[pv].code) || ('Mat' + pv);
            if (code.indexOf(':') < 0) code = 'game:' + code;
            if (local[code] === undefined) {
              local[code] = slot;
              localCodes.push(code);
              usedCodes[code] = (usedCodes[code] || 0) + 1;
              slot++;
            }
            for (var z = zs; z <= ze; z++) vol[(iy * VOX + z) * VOX + ix] = local[code];
          }
        }

        var key = bxx | (0 << 10) | (byy << 20);
        if (!painted) { indices.push(key); blockIds.push(0); continue; }
        filledBlocks++;

        for (var k = 0; k < localCodes.length; k++) localIds.push(idFor(localCodes[k]));
        var cuboids = mergeBest(vol);
        chiselOps += cuboids.length;
        entities[String(key)] = a85encode(
          chiselBlockEntity(bxx, byy, 0, localIds, localCodes, cuboids)
        );
        indices.push(key);
        blockIds.push(1);
      }
    }

    var schematic = {
      GameVersion: opts.gameVersion || '1.22.7',
      SizeX: bx, SizeY: by, SizeZ: 1,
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
      stats: {
        blocks: bx * by, filledBlocks: filledBlocks, emptyBlocks: bx * by - filledBlocks,
        chiselOps: chiselOps, opsPerBlock: filledBlocks ? chiselOps / filledBlocks : 0,
        materials: Object.keys(usedCodes).length
      }
    };
  }

  /* ------------------------------------------------ schematic -> pixels
   *
   * Projects an imported schematic onto a per-pixel grid of block codes by
   * taking, for each 16x16 cell column, the first non-air voxel seen from the
   * front face (z=15 downwards). Works for relief art and for solid fills;
   * z-layers behind that face are dropped, which is what a "redo this build in
   * a different palette" workflow wants.
   */
  function projectFace(schem, fromFront) {
    var sx = schem.SizeX | 0, sy = schem.SizeY | 0;
    var w = sx * VOX, h = sy * VOX;
    var pixels = new Array(w * h).fill(null);
    var counts = {};
    var ents = schem.BlockEntities || {};
    for (var k in ents) {
      if (!Object.prototype.hasOwnProperty.call(ents, k)) continue;
      var key = parseInt(k, 10);
      var x = key & 1023, y = (key >> 20) & 1023;
      var t = treeDict(readTree(a85decode(ents[k])));
      if (!t.cuboids || !t.cuboids.length) continue;
      var vol = decodeVoxels(t.cuboids);
      var mats = t.materials || [];
      for (var iy = 0; iy < VOX; iy++) {
        for (var ix = 0; ix < VOX; ix++) {
          var m = AIR;
          for (var n = 0; n < VOX; n++) {
            var z = fromFront ? (VOX - 1 - n) : n;
            m = vol[(iy * VOX + z) * VOX + ix];
            if (m !== AIR) break;
          }
          if (m === AIR) continue;
          var code = schem.BlockCodes ? schem.BlockCodes[String(mats[m])] : null;
          if (!code) continue;
          counts[code] = (counts[code] || 0) + 1;
          var gy = y * VOX + iy;
          pixels[(h - 1 - gy) * w + (x * VOX + ix)] = code;
        }
      }
    }
    return { w: w, h: h, blocksX: sx, blocksY: sy, pixels: pixels, codes: counts,
             distinct: Object.keys(counts).length };
  }

  /* Project an imported schematic onto a per-pixel grid of block codes.
   *
   * For each 16x16 column take the first non-air voxel seen from a face. Real
   * builds put the paint either on the front face or recessed behind a solid
   * background (butchery-picture is entirely background from the front), so
   * face:"auto" projects both and keeps whichever shows more distinct
   * materials. Deeper z-layers are dropped -- this feeds the "redo this build
   * in a different palette" workflow, not a world editor.
   */
  function schematicToPixels(schem, opts) {
    var face = (opts && opts.face) || 'auto';
    if (face === 'front') return projectFace(schem, true);
    if (face === 'back') return projectFace(schem, false);
    var front = projectFace(schem, true), back = projectFace(schem, false);
    var best = back.distinct > front.distinct ? back : front;
    best.face = best === front ? 'front' : 'back';
    return best;
  }

  var API = {
    VOX: VOX, AIR: AIR, ORDERS: ORDERS,
    a85encode: a85encode, a85decode: a85decode,
    writeTree: writeTree, readTree: readTree, treeDict: treeDict,
    packCuboid: packCuboid, unpackCuboid: unpackCuboid,
    decodeVoxels: decodeVoxels, encodeVoxels: encodeVoxels, mergeBest: mergeBest,
    chiselBlockEntity: chiselBlockEntity, planToSchematic: planToSchematic,
    schematicToPixels: schematicToPixels
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.CMSchem = API;
})(typeof window !== 'undefined' ? window : globalThis);
