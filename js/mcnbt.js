/* Minecraft NBT reader (big-endian, uncompressed input).
 *
 * Pure, no DOM: works in the browser and in node tests. Callers gunzip first
 * (browser: DecompressionStream('gzip'); node tests: zlib.gunzipSync).
 *
 * Value conventions:
 *   Byte  -> number, Short/Int/Float/Double -> number
 *   Long  -> BigInt
 *   ByteArray -> Uint8Array, IntArray -> Int32Array
 *   LongArray -> BigInt64Array
 *   List  -> { type: tagId, items: [...] }
 *
 * Exposes window.MCNBT (browser) and module.exports (node tests).
 */
(function (root) {
  'use strict';

  var T_END = 0, T_BYTE = 1, T_SHORT = 2, T_INT = 3, T_LONG = 4,
      T_FLOAT = 5, T_DOUBLE = 6, T_BYTEARR = 7, T_STRING = 8,
      T_LIST = 9, T_COMPOUND = 10, T_INTARR = 11, T_LONGARR = 12;

  function Parser(bytes) {
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.p = 0;
  }

  Parser.prototype.u8 = function () { return this.b[this.p++]; };
  Parser.prototype.i8 = function () { var v = this.dv.getInt8(this.p); this.p += 1; return v; };
  Parser.prototype.i16 = function () { var v = this.dv.getInt16(this.p); this.p += 2; return v; };
  Parser.prototype.u16 = function () { var v = this.dv.getUint16(this.p); this.p += 2; return v; };
  Parser.prototype.i32 = function () { var v = this.dv.getInt32(this.p); this.p += 4; return v; };
  Parser.prototype.i64 = function () { var v = this.dv.getBigInt64(this.p); this.p += 8; return v; };
  Parser.prototype.f32 = function () { var v = this.dv.getFloat32(this.p); this.p += 4; return v; };
  Parser.prototype.f64 = function () { var v = this.dv.getFloat64(this.p); this.p += 8; return v; };

  Parser.prototype.string = function () {
    var len = this.u16();
    var slice = this.b.subarray(this.p, this.p + len);
    this.p += len;
    return new TextDecoder('utf-8').decode(slice);
  };

  Parser.prototype.payload = function (type) {
    switch (type) {
      case T_BYTE: return this.i8();
      case T_SHORT: return this.i16();
      case T_INT: return this.i32();
      case T_LONG: return this.i64();
      case T_FLOAT: return this.f32();
      case T_DOUBLE: return this.f64();
      case T_BYTEARR: {
        var n = this.i32();
        var arr = this.b.slice(this.p, this.p + n);
        this.p += n;
        return new Uint8Array(arr);
      }
      case T_STRING: return this.string();
      case T_LIST: {
        var it = this.u8();
        var count = this.i32();
        var items = [];
        // Note: TAG_End lists (type 0) carry no payload per item.
        for (var i = 0; i < count; i++) items.push(it === T_END ? null : this.payload(it));
        return { type: it, items: items };
      }
      case T_COMPOUND: {
        var obj = {};
        for (;;) {
          var t = this.u8();
          if (t === T_END) break;
          var name = this.string();
          obj[name] = this.payload(t);
        }
        return obj;
      }
      case T_INTARR: {
        var n2 = this.i32();
        var out = new Int32Array(n2);
        for (var j = 0; j < n2; j++) out[j] = this.i32();
        return out;
      }
      case T_LONGARR: {
        var n3 = this.i32();
        var out3 = new BigInt64Array(n3);
        for (var k = 0; k < n3; k++) out3[k] = this.i64();
        return out3;
      }
      default:
        throw new Error('Unknown NBT tag type ' + type + ' at byte ' + this.p);
    }
  };

  /* Read one named root tag. bytes: Uint8Array, gunzipped if the file is gzipped. */
  function readNBT(bytes) {
    var p = new Parser(bytes);
    var type = p.u8();
    if (type !== T_COMPOUND) throw new Error('NBT root is not a compound (type ' + type + ')');
    var name = p.string();
    return { name: name, value: p.payload(T_COMPOUND) };
  }

  /* Sniff gzip magic; gunzip via DecompressionStream when present. */
  function isGzip(bytes) {
    return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  }

  function gunzip(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream unavailable; gunzip the file before calling readNBT');
    }
    var ds = new DecompressionStream('gzip');
    // bytes may be a Buffer in node; normalize to a plain ArrayBuffer view.
    var ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    var stream = new Blob([ab]).stream().pipeThrough(ds);
    return new Response(stream).arrayBuffer().then(function (ab2) {
      return new Uint8Array(ab2);
    });
  }

  function loadAsync(bytes) {
    if (!isGzip(bytes)) return Promise.resolve(readNBT(bytes));
    return gunzip(bytes).then(readNBT);
  }

  var API = {
    readNBT: readNBT,
    gunzip: gunzip,
    loadAsync: loadAsync,
    isGzip: isGzip,
    TAGS: {
      END: T_END, BYTE: T_BYTE, SHORT: T_SHORT, INT: T_INT, LONG: T_LONG,
      FLOAT: T_FLOAT, DOUBLE: T_DOUBLE, BYTEARR: T_BYTEARR, STRING: T_STRING,
      LIST: T_LIST, COMPOUND: T_COMPOUND, INTARR: T_INTARR, LONGARR: T_LONGARR
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.MCNBT = API;
})(typeof window !== 'undefined' ? window : globalThis);
