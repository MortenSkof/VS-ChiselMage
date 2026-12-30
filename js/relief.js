/* ChiselMage relief / Trim Kit engine — pure geometry, browser + Node.
 *
 * Builds architectural relief trim (crown mouldings, cornices, friezes,
 * pilasters, cornice networks) as real chiseled blocks: every kit entry is
 * ONE backed 16³ micro-voxel heightfield (one block), material slots
 * 0 base / 1 body / 2 accent / 3 recess, 255 = air. Columns are backed —
 * solid from the mount face out to their relief depth — so nothing floats.
 *
 * Canonical frame (before the mount rotation): the module's N face
 * (z = 0) touches the wall, depth runs +Z, a horizontal run runs +X and
 * the trim's width spans Y. Mounts are the six face rotations
 * (N/E/S/W/floor/ceiling) applied as rigid voxel transforms.
 *
 * Ports: each module records the exact boundary voxel layer (256 slots)
 * of all six faces. portsMatch(a, dirA, b, dirB) is a byte-exact
 * comparison, so two run-adjacent blocks match iff their geometry truly
 * lines up. Seam columns carry the shared boundary profile so consecutive
 * cycle phases match exactly; junctions attach to phase-0 runs and their
 * outgoing legs restart at phase 0.
 *
 * Side effects: none. Exposes window.TRIM (browser) / module.exports (node).
 */
(function (root) {
  'use strict';

  var VOX = 16;
  var AIR = 255;
  var MAXMATS = 16;
  var FACES = ['N', 'E', 'S', 'W', 'floor', 'ceiling'];
  var TOPS = ['straight', 'cap', 'innerCorner', 'outerCorner', 'T', 'cross'];
  var RUNS = ['horizontal', 'vertical'];
  var INTERP = ['stepped', 'linear', 'smooth'];

  function int(v, d) { v = Math.round(+v); return isFinite(v) ? v : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function normCode(c, d) {
    c = String(c === undefined || c === null ? '' : c).trim();
    if (!c) return d;
    return c.indexOf(':') < 0 ? 'game:' + c : c;
  }

  /* Deterministic PRNG / hashing (same mulberry32 family as js/eyesore.js). */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rand01(seed, a, b) {
    var h = (seed ^ Math.imul(a | 0, 2654435761) ^ Math.imul(b | 0, 40503)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 2246822519) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function hashMicro(micro) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < micro.length; i++) {
      h ^= micro[i];
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16);
  }

  function microEquals(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  /* ------------------------------------------------- mount rotations */
  /* Rigid voxel transforms canonical -> each mount face. Each is a proper
   * rotation (det +1); the inverse of rotation r is rotation inv(r). */
  var ROT = {
    N: function (x, y, z) { return [x, y, z]; },
    E: function (x, y, z) { return [15 - z, y, x]; },
    S: function (x, y, z) { return [15 - x, y, 15 - z]; },
    W: function (x, y, z) { return [z, y, 15 - x]; },
    floor: function (x, y, z) { return [x, z, 15 - y]; },
    ceiling: function (x, y, z) { return [x, 15 - z, y]; }
  };
  var ROT_INV = { N: 'N', E: 'W', W: 'E', S: 'S', floor: 'ceiling', ceiling: 'floor' };

  function faceName(rot) {
    if (typeof rot === 'number') {
      if (!(rot >= 0 && rot <= 5 && rot === Math.floor(rot)))
        throw new Error('rotation must be 0..5 or a face name, got ' + rot);
      return FACES[rot];
    }
    if (FACES.indexOf(rot) < 0)
      throw new Error('unknown rotation face ' + rot);
    return rot;
  }

  /* orientMicro(micro, rot, inverse): apply face rotation rot (0..5 or name)
   * to a 4096-voxel grid. inverse=true applies the inverse rotation, so
   * orientMicro(orientMicro(m, r), r, true) === m for all six rotations. */
  function orientMicro(micro, rot, inverse) {
    var name = faceName(rot);
    var f = ROT[inverse ? ROT_INV[name] : name];
    var out = new Uint8Array(VOX * VOX * VOX);
    for (var y = 0; y < VOX; y++)
      for (var z = 0; z < VOX; z++)
        for (var x = 0; x < VOX; x++) {
          var p = f(x, y, z);
          out[(p[1] * VOX + p[2]) * VOX + p[0]] = micro[(y * VOX + z) * VOX + x];
        }
    return out;
  }

  /* ------------------------------------------------------- presets */
  /* A preset = { profile?: (width) -> [0,1] relief silhouette across the
   * trim width, motif: (u, width, ctx) -> {amp [0,1], slot}, modulated:
   * whether the pattern scales per cycle phase (deterministic from seed). }
   * u = global run coordinate mod (16 * cycle). Motif presets leave the
   * profile flat (1); profile presets leave the motif at full amp. */
  function steppedProfile(y) { return 1 - Math.floor(y / 4) * 0.22; }
  function coveProfile(y) { var t = y / VOX; return Math.sqrt(Math.max(0, 1 - t * t)); }
  function ogeeProfile(y) { var t = y / VOX; return 0.5 - 0.5 * Math.cos(2 * Math.PI * t); }
  function flatMotif() { return { amp: 1, slot: 1 }; }

  function greekKeyMotif(u, y) {
    var t = u % 16;
    var on =
      (t >= 1 && t <= 14 && y >= 12 && y <= 14) ||   // top bar
      (t >= 1 && t <= 3 && y >= 1 && y <= 12) ||     // left descender
      (t >= 1 && t <= 10 && y >= 1 && y <= 3) ||     // bottom bar
      (t >= 8 && t <= 10 && y >= 3 && y <= 10) ||    // inner riser
      (t >= 8 && t <= 13 && y >= 8 && y <= 10) ||    // inner return
      (t >= 11 && t <= 13 && y >= 4 && y <= 8);      // hook
    return on ? { amp: 1, slot: 2 } : { amp: 0.35, slot: 1 };
  }

  var PRESETS = {
    dentil: {
      modulated: true,
      motif: function (u) {
        return (u % 16) < 6 ? { amp: 1, slot: 2 } : { amp: 0.3, slot: 1 };
      }
    },
    flutes: {
      modulated: true,
      motif: function (u) {
        var t = u % 8;
        return (t >= 2 && t < 6) ? { amp: 0.45, slot: 3 } : { amp: 1, slot: 1 };
      }
    },
    beadReel: {
      modulated: true,
      motif: function (u, y) {
        var t = u % 16;
        if (t >= 8) return { amp: 1, slot: 1 };          // reel: flat disc
        var dx = t - 3.5, dy = y - 7.5;                   // bead: lens bump
        var r2 = (dx * dx + dy * dy) / 30.25;
        return r2 < 1 ? { amp: 1 - 0.25 * r2, slot: 2 } : { amp: 0.35, slot: 1 };
      }
    },
    rope: {
      modulated: true,
      motif: function (u, y) {                            // 45° helical strand
        var s = (((u - y) % 8) + 8) % 8;
        return s < 4 ? { amp: 1, slot: 2 } : { amp: 0.45, slot: 1 };
      }
    },
    greekKey: { modulated: true, motif: greekKeyMotif },
    chevron: {
      modulated: false,
      motif: function (u, y) {
        var s = (((u + y) % 16) + 16) % 16;
        return s < 8 ? { amp: 1, slot: 2 } : { amp: 0.4, slot: 1 };
      }
    },
    wave: {
      modulated: false,
      motif: function (u) {
        return { amp: 0.7 + 0.3 * Math.sin(2 * Math.PI * u / 16), slot: 1 };
      }
    },
    steppedCornice: { modulated: false, profile: steppedProfile, motif: flatMotif },
    cove: { modulated: false, profile: coveProfile, motif: flatMotif },
    ogee: { modulated: false, profile: ogeeProfile, motif: flatMotif }
  };
  var DEFAULT_PRESET = 'steppedCornice';

  /* crossSection: 2..16 samples in [0,1], nodes evenly spaced across the
   * width; interpolation stepped (sample-and-hold), linear or smooth
   * (smoothstep), then quantized by the height rounding. */
  function crossSectionFn(samples, interp) {
    var n = samples.length;
    return function (w) {
      var pos = w * (n - 1) / VOX;
      var i = Math.floor(pos);
      if (i >= n - 1) { i = n - 2; pos = n - 1; }
      var t = pos - i;
      var a = samples[i], b = samples[i + 1];
      if (interp === 'stepped') return a;
      if (interp === 'smooth') t = t * t * (3 - 2 * t);
      return a + (b - a) * t;
    };
  }

  /* --------------------------------------------------------- spec */
  function normalizeSpec(spec) {
    spec = spec || {};
    var m = spec.mats || {};
    var s = {
      preset: PRESETS[spec.preset] ? spec.preset : DEFAULT_PRESET,
      baseThickness: clamp(int(spec.baseThickness, 2), 0, 15),
      reliefHeight: clamp(int(spec.reliefHeight, 8), 1, 16),
      interpolation: INTERP.indexOf(spec.interpolation) >= 0 ? spec.interpolation : 'linear',
      motifSeed: int(spec.motifSeed, 0) >>> 0,
      motifScale: clamp(int(spec.motifScale, 50), 0, 100),
      eyesore: !!spec.eyesore,
      eyesoreLevel: spec.eyesoreLevel === undefined ? (spec.eyesore ? 100 : 0) : clamp(int(spec.eyesoreLevel, 0), 0, 100),
      junctionOrnament: !!spec.junctionOrnament,
      crossSection: null,
      topology: TOPS.indexOf(spec.topology) >= 0 ? spec.topology : 'straight',
      mount: FACES.indexOf(spec.mount) >= 0 ? spec.mount : 'N',
      run: RUNS.indexOf(spec.run) >= 0 ? spec.run : 'horizontal',
      cycle: clamp(int(spec.cycle, 1), 1, 4),
      phase: clamp(int(spec.phase, 0), 0, 3),
      mats: {
        base: normCode(m.base, 'game:stonebricks-andesite'),
        body: normCode(m.body, 'game:stonebricks-andesite'),
        accent: normCode(m.accent, 'game:planks-oak'),
        recess: normCode(m.recess, 'game:stonebricks-andesite')
      }
    };
    s.phase = Math.min(s.phase, s.cycle - 1);
    if (spec.crossSection) {
      if (!Array.isArray(spec.crossSection) || spec.crossSection.length < 2 ||
          spec.crossSection.length > 16)
        throw new Error('crossSection must be an array of 2..16 samples');
      s.crossSection = spec.crossSection.map(function (v) { return clamp(+v || 0, 0, 1); });
    }
    return s;
  }

  /* ------------------------------------------------------- leg plan */
  /* Per-cycle port phase: seam g values. Runs attach to junctions at
   * phase 0 (entry = the phase-0 straight's exit) and runs leaving a
   * junction restart at phase 0. */
  var ATTACH_G = 16;   // matches a phase-0 straight's exit for any cycle
  var RESTART_G = 0;   // outgoing runs restart fresh at phase 0

  function modc(g, c) {
    var p = 16 * c;
    return ((g % p) + p) % p;
  }

  function modFactor(u, ctx) {
    if (ctx.c === 1) return 1;
    var f = Math.floor(u / 16) % ctx.c;
    return 0.75 + 0.25 * rand01(ctx.seed, ctx.presetIdx * 7 + 1, f);
  }

  /* Legs, in the canonical mount-N frame. Each leg is a heightfield over
   * (r = run coord, w = width coord) extruded to depth d(r,w); place maps
   * (r, w, z) into canonical voxel coords:
   *   H      run +X, width Y, depth +Z (plain straight leg)
   *   V      run +Y, width X, depth +Z (vertical straight leg)
   *   Hrev   run -X, width Y, depth +Z (inner corner entry leg, S/W mounts)
   *   WrapE  R_E of H: wrap onto the adjacent wall through the E face
   *   WrapW  mirror of H through the W face (inner corner's wrap)
   * rampEnd/rampFrom: terminal taper for caps and closed branch ends.
   * ownEntry: the entry column is repainted (and everything behind it in
   * that face plane cleared) so the port face belongs to this leg even
   * where a crossing leg also reaches it — junction port faces are owned
   * by their run leg, with the crossing leg trimmed flush. */
  function legPlan(topology, run, cycle, phase, mount) {
    var rev = (mount === 'S' || mount === 'W');   // keep world-run positive
    var hp = rev ? 'Hrev' : 'H';
    switch (topology) {
      case 'straight':
        return [{ place: run === 'vertical' ? 'V' : hp,
                  gBase: 16 * phase, exitG: modc(16 * (phase + 1), cycle) }];
      case 'cap':         // attaches after a phase-0 straight; end ramps shut
        return [{ place: run === 'vertical' ? 'V' : hp, gBase: ATTACH_G,
                  ownEntry: true, rampEnd: 'exit', rampFrom: 12 }];
      case 'outerCorner': // run turns onto the adjacent wall via the E face
        return [{ place: 'H', gBase: ATTACH_G, ownEntry: true },
                { place: 'WrapE', gBase: 0, exitG: RESTART_G }];
      case 'innerCorner': // run turns onto the adjacent wall via the W face
        return [{ place: 'Hrev', gBase: ATTACH_G, ownEntry: true },
                { place: 'WrapW', gBase: 0, exitG: RESTART_G }];
      case 'T':           // main continues, one branch departs upward
        return [{ place: 'H', gBase: ATTACH_G, ownEntry: true, exitG: RESTART_G },
                { place: 'V', gBase: 0, ownEntry: true, exitG: RESTART_G,
                  rampEnd: 'entry', rampFrom: 3 }];
      case 'cross':       // main + branch passing through (floor in, ceiling out)
        return [{ place: 'H', gBase: ATTACH_G, ownEntry: true, exitG: RESTART_G },
                { place: 'V', gBase: ATTACH_G, ownEntry: true, exitG: RESTART_G }];
      default:
        throw new Error('unknown topology ' + topology);
    }
  }

  function placeCoords(place, r, w, z) {
    switch (place) {
      case 'H': return [r, w, z];
      case 'V': return [w, r, z];
      case 'Hrev': return [15 - r, w, z];
      case 'WrapE': return [15 - z, w, r];
      case 'WrapW': return [z, w, r];
      default: throw new Error('unknown leg place ' + place);
    }
  }

  /* -------------------------------------------------------- build */
  /* Paint one leg into the module micro. pass 'interior': union columns
   * in (first leg wins overlap slots, solid wins over air). pass 'owned':
   * the leg's owned entry/exit columns are repainted with overwrite+clear
   * so their port face plane belongs to that leg — junction port faces
   * are owned by their run leg, with crossing legs trimmed flush, and
   * owned passes run after ALL interiors so no crossing leg can re-pollute
   * an owned face. */
  function paintLeg(micro, spec, ctx, prof, leg, pass) {
    var P = PRESETS[spec.preset];

    function col(r, w, gOverride) {
      var g = gOverride === undefined ? leg.gBase + r : gOverride;
      var u = modc(g, ctx.c);
      var ramp = 1;
      if (leg.rampFrom >= 0) {
        if (leg.rampEnd === 'exit') {
          if (r >= leg.rampFrom) ramp = (VOX - r) / (VOX - leg.rampFrom);
        } else {
          if (r <= leg.rampFrom) ramp = (r + 1) / (leg.rampFrom + 1);
        }
      }
      var mu = Math.floor((u % VOX) * (0.5 + spec.motifScale / 100)) % VOX;
      var mo = P.motif(mu, w, ctx);
      var amp = mo.amp * (P.modulated ? modFactor(u, ctx) : 1);
      var pv = prof ? prof(w) : 1;
      var d = clamp(spec.baseThickness +
        Math.round(pv * amp * spec.reliefHeight * ramp), 0, VOX);
      return { d: d, slot: mo.slot };
    }

    function slotAt(z, info) {
      return z < spec.baseThickness ? 0 : info.slot;
    }

    function paintAt(r, w, info, overwrite) {
      for (var z = 0; z < VOX; z++) {
        var p = placeCoords(leg.place, r, w, z);
        var idx = (p[1] * VOX + p[2]) * VOX + p[0];
        var v = z < info.d ? slotAt(z, info) : AIR;
        if (overwrite) micro[idx] = v;
        else if (v !== AIR && micro[idx] === AIR) micro[idx] = v;
      }
    }

    if (pass !== 'owned') {
      // interior pass (union)
      for (var r = 0; r < VOX; r++)
        for (var w = 0; w < VOX; w++)
          paintAt(r, w, col(r, w), false);
      return;
    }

    // owned port-face passes (overwrite + clear behind the profile)
    if (leg.ownEntry)
      for (var w2 = 0; w2 < VOX; w2++)
        paintAt(0, w2, col(0, w2), true);
    if (leg.exitG !== undefined)
      for (var w3 = 0; w3 < VOX; w3++)
        paintAt(VOX - 1, w3, col(VOX - 1, w3, leg.exitG), true);
  }

  /* Eyesore pitting: deterministic chips in the relief surface, strictly
   * interior to the block (all six face layers and the base slab stay
   * invariant, so port structure and mount face never change). */
  function applyEyesore(micro, spec, ctx, variant) {
    var h = hashMicro(micro);
    var seed = (spec.motifSeed * 2654435761 ^
      parseInt(h.slice(0, 8), 16) ^
      ctx.phase) >>> 0;
    var rng = mulberry32(seed);
    var cands = [];
    for (var y = 1; y < 15; y++)
      for (var x = 1; x < 15; x++) {
        var zt = -1;
        for (var z = 0; z < VOX; z++)
          if (micro[(y * VOX + z) * VOX + x] !== AIR) zt = z;
        if (zt >= spec.baseThickness && zt >= 1 && zt <= 14)
          cands.push((y * VOX + zt) * VOX + x);
      }
    var count = Math.round((4 + Math.floor(rng() * 3)) * spec.eyesoreLevel / 100);
    for (var i = 0; i < count && cands.length; i++) {
      var k = cands[Math.floor(rng() * cands.length)];
      micro[k] = 3;                                       // recess chip
    }
  }

  /* Optional center ornament for T / cross junctions: an accent rosette
   * painted onto the relief surface at the block center (interior only,
   * like eyesore — faces stay invariant). */
  function applyOrnament(micro, spec) {
    for (var y = 0; y < VOX; y++)
      for (var x = 0; x < VOX; x++) {
        var dx = x - 7.5, dy = y - 7.5;
        if (dx * dx + dy * dy > 20) continue;
        var zt = -1;
        for (var z = 0; z < VOX; z++)
          if (micro[(y * VOX + z) * VOX + x] !== AIR) zt = z;
        if (zt >= spec.baseThickness && zt >= 1 && zt <= 14)
          micro[(y * VOX + zt) * VOX + x] = 2;              // accent boss
      }
  }

  /* Exact boundary voxel layer of a face: 256 slots, grid indexed
   * N/S: y*16+x, W/E: y*16+z, floor/ceiling: z*16+x. */
  function faceLayer(micro, face) {
    var a = new Uint8Array(256);
    switch (face) {
      case 'N': for (var y = 0; y < 16; y++) for (var x = 0; x < 16; x++)
        a[y * 16 + x] = micro[y * 256 + x]; break;
      case 'S': for (var y2 = 0; y2 < 16; y2++) for (var x2 = 0; x2 < 16; x2++)
        a[y2 * 16 + x2] = micro[y2 * 256 + 240 + x2]; break;
      case 'W': for (var y3 = 0; y3 < 16; y3++) for (var z = 0; z < 16; z++)
        a[y3 * 16 + z] = micro[y3 * 256 + z * 16]; break;
      case 'E': for (var y4 = 0; y4 < 16; y4++) for (var z2 = 0; z2 < 16; z2++)
        a[y4 * 16 + z2] = micro[y4 * 256 + z2 * 16 + 15]; break;
      case 'floor': for (var z3 = 0; z3 < 16; z3++) for (var x3 = 0; x3 < 16; x3++)
        a[z3 * 16 + x3] = micro[z3 * 16 + x3]; break;
      case 'ceiling': for (var z4 = 0; z4 < 16; z4++) for (var x4 = 0; x4 < 16; x4++)
        a[z4 * 16 + x4] = micro[(240 + z4) * 16 + x4]; break;
      default: throw new Error('unknown face ' + face);
    }
    return a;
  }

  function layerKey(a) {
    var s = '';
    for (var i = 0; i < 256; i++) s += (a[i] + 18).toString(36);
    return s;
  }

  function extractPorts(micro) {
    var ports = {}, keys = {};
    FACES.forEach(function (f) {
      var a = faceLayer(micro, f);
      ports[f] = a;
      keys[f] = layerKey(a);
    });
    return { ports: ports, portKeys: keys };
  }

  /* heights[i] = number of solid voxels in the depth column at mount-face
   * grid position i (== column depth for simple backed heightfields). */
  function extractHeights(micro, mount) {
    var h = new Uint8Array(256);
    function countDepth(idxOf, next) {
      return function () {
        for (var a = 0; a < 16; a++)
          for (var b = 0; b < 16; b++) {
            var c = 0;
            for (var d = 0; d < 16; d++)
              if (micro[idxOf(a, b, d)] !== AIR) c++;
            h[idxOf(a, b, 0) === undefined ? 0 : hIdx(a, b)] = c;
          }
      };
    }
    var hIdx;
    switch (mount) {
      case 'N': case 'S':
        hIdx = function (y, x) { return y * 16 + x; };
        for (var y = 0; y < 16; y++) for (var x = 0; x < 16; x++) {
          var c1 = 0;
          for (var z = 0; z < 16; z++) if (micro[(y * 16 + z) * 16 + x] !== AIR) c1++;
          h[y * 16 + x] = c1;
        }
        break;
      case 'W': case 'E':
        for (var y2 = 0; y2 < 16; y2++) for (var z2 = 0; z2 < 16; z2++) {
          var c2 = 0;
          for (var x2 = 0; x2 < 16; x2++) if (micro[(y2 * 16 + z2) * 16 + x2] !== AIR) c2++;
          h[y2 * 16 + z2] = c2;
        }
        break;
      case 'floor': case 'ceiling':
        for (var z3 = 0; z3 < 16; z3++) for (var x3 = 0; x3 < 16; x3++) {
          var c3 = 0;
          for (var y3 = 0; y3 < 16; y3++) if (micro[(y3 * 16 + z3) * 16 + x3] !== AIR) c3++;
          h[z3 * 16 + x3] = c3;
        }
        break;
    }
    return h;
  }

  function titleCase(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function buildModule(specIn, variant) {
    var spec = normalizeSpec(specIn);
    variant = variant || {};
    var topology = TOPS.indexOf(variant.topology !== undefined ? variant.topology : spec.topology) >= 0
      ? (variant.topology !== undefined ? variant.topology : spec.topology)
      : null;
    if (!topology) throw new Error('unknown topology ' + variant.topology);
    var mount = FACES.indexOf(variant.mount !== undefined ? variant.mount : spec.mount) >= 0
      ? (variant.mount !== undefined ? variant.mount : spec.mount) : null;
    if (!mount) throw new Error('unknown mount ' + variant.mount);
    var run = RUNS.indexOf(variant.run !== undefined ? variant.run : spec.run) >= 0
      ? (variant.run !== undefined ? variant.run : spec.run) : null;
    if (!run) throw new Error('unknown run ' + variant.run);
    var cycle = int(variant.cycle !== undefined ? variant.cycle : spec.cycle, 1);
    if (!(cycle >= 1 && cycle <= 4))
      throw new Error('cycle must be 1..4, got ' + cycle);
    var phase = int(variant.phase !== undefined ? variant.phase : 0, 0);
    if (!(phase >= 0 && phase < cycle))
      throw new Error('phase must be 0..' + (cycle - 1) + ' for cycle ' + cycle +
        ', got ' + phase);
    if (run === 'vertical' && (mount === 'floor' || mount === 'ceiling'))
      throw new Error('vertical run is not available on ' + mount + ' mounts');
    if (run === 'vertical' && topology !== 'straight' && topology !== 'cap')
      throw new Error(topology + ' requires a horizontal run');

    var ctx = {
      c: cycle, phase: phase, seed: spec.motifSeed,
      presetIdx: Object.keys(PRESETS).indexOf(spec.preset)
    };
    var prof = spec.crossSection
      ? crossSectionFn(spec.crossSection, spec.interpolation)
      : PRESETS[spec.preset].profile || null;

    var micro = new Uint8Array(4096).fill(AIR);
    var legs = legPlan(topology, run, cycle, phase, mount);
    legs.forEach(function (leg) { paintLeg(micro, spec, ctx, prof, leg, 'interior'); });
    // owned passes in REVERSE leg order: the through-run leg (legA) paints
    // last, so shared corner columns (where the main band's end plane meets
    // a crossing band's floor/ceiling plane) carry the main-run profile.
    for (var li = legs.length - 1; li >= 0; li--)
      paintLeg(micro, spec, ctx, prof, legs[li], 'owned');
    if (spec.eyesoreLevel > 0) applyEyesore(micro, spec, ctx, variant);
    if (spec.junctionOrnament && (topology === 'T' || topology === 'cross'))
      applyOrnament(micro, spec);

    var microF = orientMicro(micro, mount);
    var pk = extractPorts(microF);

    var slotCodes = [spec.mats.base, spec.mats.body, spec.mats.accent, spec.mats.recess];
    var id = 'relief/' + spec.preset + '/' + topology + '/' + mount + '/' +
      run + '/c' + cycle + 'p' + phase;
    var name = titleCase(spec.preset) + ' ' + topology + ' \u00b7 ' + mount +
      ' \u00b7 ' + run + ' \u00b7 Middle ' + cycle +
      (cycle > 1 ? ' \u00b7 phase ' + phase : '');
    return {
      id: id, name: name,
      topology: topology, run: run, mount: mount,
      rotation: FACES.indexOf(mount), cycle: cycle, phase: phase,
      micro: microF, heights: extractHeights(microF, mount),
      ports: pk.ports, portKeys: pk.portKeys, slotCodes: slotCodes
    };
  }

  /* portsMatch(a, dirA, b, dirB): true iff the exact boundary voxel
   * profiles of the two faces are byte-identical. */
  function portsMatch(a, dirA, b, dirB) {
    if (FACES.indexOf(dirA) < 0) throw new Error('unknown face ' + dirA);
    if (FACES.indexOf(dirB) < 0) throw new Error('unknown face ' + dirB);
    if (!a || !a.ports || !a.ports[dirA]) throw new Error('module a has no ' + dirA + ' port');
    if (!b || !b.ports || !b.ports[dirB]) throw new Error('module b has no ' + dirB + ' port');
    var la = a.ports[dirA], lb = b.ports[dirB];
    for (var i = 0; i < 256; i++) if (la[i] !== lb[i]) return false;
    return true;
  }

  /* ------------------------------------------------------- buildKit */
  var KIT_ROW = 8;   // kit blocks per row

  function desc(d) { return d.mount + ' ' + d.run + ' c' + d.cycle + 'p' + d.phase; }

  function buildKit(specIn, selection) {
    var spec = normalizeSpec(specIn);
    var sel = selection || {};
    var tops = sel.topologies || TOPS.slice();
    var mounts = sel.mounts || ['N'];
    var runs = sel.runs || ['horizontal'];
    var cycles = sel.cycles || [1];
    if (!Array.isArray(tops) || !tops.length) throw new Error('topologies must be a nonempty array');
    if (!Array.isArray(mounts) || !mounts.length) throw new Error('mounts must be a nonempty array');
    if (!Array.isArray(runs) || !runs.length) throw new Error('runs must be a nonempty array');
    if (!Array.isArray(cycles) || !cycles.length) throw new Error('cycles must be a nonempty array');
    tops.forEach(function (t) {
      if (TOPS.indexOf(t) < 0) throw new Error('unknown topology ' + t);
    });
    mounts.forEach(function (m) {
      if (FACES.indexOf(m) < 0) throw new Error('unknown mount ' + m);
    });
    runs.forEach(function (r) {
      if (RUNS.indexOf(r) < 0) throw new Error('unknown run ' + r);
    });
    cycles.forEach(function (c) {
      if (!(c >= 1 && c <= 4)) throw new Error('cycle must be 1..4, got ' + c);
    });

    // generate + validate every requested combination up front
    var entries = [];
    mounts.forEach(function (mount) {
      runs.forEach(function (run) {
        if (run === 'vertical' && (mount === 'floor' || mount === 'ceiling'))
          throw new Error('vertical run is not available on ' + mount + ' mounts');
        tops.forEach(function (topology) {
          if (run === 'vertical' && topology !== 'straight' && topology !== 'cap')
            throw new Error(topology + ' requires a horizontal run');
          cycles.forEach(function (cycle) {
            var phases = topology === 'straight'
              ? Array.apply(null, Array(cycle)).map(function (_, i) { return i; })
              : [0];
            phases.forEach(function (phase) {
              entries.push({
                mod: buildModule(spec, { topology: topology, mount: mount, run: run, cycle: cycle, phase: phase }),
                d: { topology: topology, mount: mount, run: run, cycle: cycle, phase: phase }
              });
            });
          });
        });
      });
    });

    // dedupe voxel-identical variants (aliases recorded, never dropped silently)
    var uniq = [], byHash = {};
    entries.forEach(function (e) {
      var h = hashMicro(e.mod.micro), bucket = byHash[h] || [], same = null;
      for (var bi = 0; bi < bucket.length; bi++) if (microEquals(bucket[bi].mod.micro, e.mod.micro)) { same = bucket[bi]; break; }
      if (same) { same.aliases.push(desc(e.d)); return; }
      e.aliases = [];
      bucket.push(e); byHash[h] = bucket;
      uniq.push(e);
    });

    // kit material codes (stable slot order, deduped, <= 16 enforced)
    var codes = [], codeIdx = {};
    [spec.mats.base, spec.mats.body, spec.mats.accent, spec.mats.recess]
      .forEach(function (c) {
        if (codeIdx[c] === undefined) { codeIdx[c] = codes.length; codes.push(c); }
      });
    if (codes.length > MAXMATS)
      throw new Error('kit exceeds ' + MAXMATS + ' materials');

    // deterministic row layout: 1 block per module, 1 air block gap
    var placements = [];
    uniq.forEach(function (e, i) {
      var col = i % KIT_ROW, row = Math.floor(i / KIT_ROW);
      e.x = col * 2; e.y = row * 2; e.z = 0;
      placements.push({ id: e.mod.id, x: e.x, y: e.y, z: e.z });
    });

    var size = [
      uniq.length ? (Math.min(KIT_ROW, uniq.length) - 1) * 2 + 1 : 0,
      uniq.length ? (Math.ceil(uniq.length / KIT_ROW) - 1) * 2 + 1 : 0,
      uniq.length ? 1 : 0
    ];

    var manifest = uniq.map(function (e) {
      var slots = e.mod.slotCodes.map(function (c) { return codeIdx[c]; });
      return {
        id: e.mod.id, name: e.mod.name,
        orientation: e.d.mount, rotation: FACES.indexOf(e.d.mount),
        topology: e.d.topology, run: e.d.run,
        cycle: e.d.cycle, phase: e.d.phase,
        aliases: e.aliases, slots: slots,
        x: e.x, y: e.y, z: e.z
      };
    });

    return { modules: uniq.map(function (e) { return e.mod; }),
             size: size, placements: placements, manifest: manifest, codes: codes,
             spec: spec };
  }

  /* -------------------------------------------------------- preview */
  /* MCView-shaped data: {size, blocks, kind, matIdx, microMap}.
   * blocks/matIdx carry raw material-role slots (0 base, 1 body, 2 accent,
   * 3 recess), exactly like ReliefExport.preview. kind: 0 air / 1 plain /
   * 2 chiseled, microMap: Map(cellIdx -> Uint8Array 4096). */
  function preview(model) {
    var kit = model;
    if (model && model.micro && !model.placements) {
      // single module: wrap as a 1x1x1 kit
      kit = { modules: [model], size: [1, 1, 1],
              placements: [{ id: model.id, x: 0, y: 0, z: 0 }],
              codes: model.slotCodes.filter(function (c, i, a) { return a.indexOf(c) === i; }) };
    }
    var sx = kit.size[0], sy = kit.size[1], sz = kit.size[2];
    var n = Math.max(1, sx * sy * sz);
    var blocks = new Uint32Array(n);
    var kind = new Uint8Array(n);
    var matIdx = new Uint32Array(n);
    var microMap = new Map();

    function place(x, y, z, mod) {
      var i = (y * sz + z) * sx + x;
      var tally = {}, best = 0, bestN = 0, any = false;
      var j, v;
      for (j = 0; j < 4096; j++) {
        v = mod.micro[j];
        if (v === AIR) continue;
        any = true;
        tally[v] = (tally[v] || 0) + 1;
        if (tally[v] > bestN) { bestN = tally[v]; best = v; }
      }
      if (!any) return;                                            // air cell
      var full = true, s0 = mod.micro[0];
      for (j = 0; j < 4096; j++) if (mod.micro[j] !== s0) { full = false; break; }
      if (full && s0 !== AIR) { kind[i] = 1; }
      else {
        kind[i] = 2;
        microMap.set(i, new Uint8Array(mod.micro));
      }
      blocks[i] = best;
      matIdx[i] = blocks[i];
    }

    var byId = {};
    kit.modules.forEach(function (m) { byId[m.id] = m; });
    (kit.placements || []).forEach(function (p) {
      place(p.x, p.y, p.z, byId[p.id]);
    });
    return { size: [sx, sy, sz], blocks: blocks, kind: kind, matIdx: matIdx, microMap: microMap };
  }

  /* ------------------------------------------------------ schematic */
  /* Export a kit as the proven VS WorldEdit JSON container (same format
   * as js/stairs.js), using CMSchem primitives. Requires globalThis
   * .CMSchem (loaded or injected); throws otherwise. */
  function toSchematic(kit, opts) {
    opts = opts || {};
    var CMS = root.CMSchem;
    if (!CMS) throw new Error('CMSchem not loaded');
    var sx = kit.size[0], sy = kit.size[1], sz = kit.size[2];

    var blockCodes = { '0': 'game:air' };
    var nextId = 1, codeToId = {};
    function idFor(code) {
      if (codeToId[code] === undefined) {
        codeToId[code] = nextId;
        blockCodes[String(nextId)] = code;
        nextId++;
      }
      return codeToId[code];
    }
    var chisId = idFor('game:chiseledblock');
    kit.codes.forEach(function (c) { idFor(c); });

    var indices = new Array(sx * sy * sz);
    var blockIds = new Array(sx * sy * sz);
    var entities = {};
    var byId = {};
    kit.modules.forEach(function (m) { byId[m.id] = m; });
    var cells = {};
    (kit.placements || []).forEach(function (p) {
      cells[p.x | (p.z << 10) | (p.y << 20)] = byId[p.id];
    });

    var i = 0, chiselOps = 0, plainCells = 0, chiseledCells = 0;
    for (var y = 0; y < sy; y++)
      for (var z = 0; z < sz; z++)
        for (var x = 0; x < sx; x++) {
          var k = x | (z << 10) | (y << 20);
          var mod = cells[k];
          indices[i] = k;
          if (!mod) { blockIds[i] = 0; i++; continue; }
          var seen = {}, any = false, j, v;
          for (j = 0; j < 4096; j++) {
            v = mod.micro[j];
            if (v === AIR) continue;
            any = true; seen[v] = 1;
          }
          if (!any) { blockIds[i] = 0; i++; continue; }
          var mats = Object.keys(seen).map(Number);
          if (mats.length > MAXMATS)
            throw new Error('cell has more than ' + MAXMATS + ' materials');
          var full = null;
          if (mats.length === 1) {
            var all = true;
            for (j = 0; j < 4096; j++) if (mod.micro[j] !== mats[0]) { all = false; break; }
            if (all) full = mats[0];
          }
          if (full !== null) {
            blockIds[i] = codeToId[mod.slotCodes[full]];
            plainCells++;
          } else {
            blockIds[i] = chisId;
            chiseledCells++;
            var matIds = mats.map(function (m2) { return codeToId[mod.slotCodes[m2]]; });
            var matCodes = mats.map(function (m2) { return mod.slotCodes[m2]; });
            var cuboids = CMS.mergeBest(mod.micro);
            chiselOps += cuboids.length;
            entities[String(k)] = CMS.a85encode(
              CMS.chiselBlockEntity(x, y, z, matIds, matCodes, cuboids));
          }
          i++;
        }

    var schematic = {
      GameVersion: opts.gameVersion || '1.22.7',
      SizeX: sx, SizeY: sy, SizeZ: sz,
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
        size: kit.size.slice(), blocks: plainCells + chiseledCells,
        plainCells: plainCells, chiseledCells: chiseledCells,
        chiselOps: chiselOps, materials: kit.codes.length,
        jsonBytes: JSON.stringify(schematic).length
      }
    };
  }

  var API = {
    VOX: VOX, AIR: AIR, MAXMATS: MAXMATS,
    FACES: FACES, TOPS: TOPS, RUNS: RUNS, PRESETS: PRESETS,
    normalizeSpec: normalizeSpec,
    buildModule: buildModule,
    portsMatch: portsMatch,
    orientMicro: orientMicro,
    buildKit: buildKit,
    preview: preview,
    toSchematic: toSchematic,
    hashMicro: hashMicro, microEquals: microEquals
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.TRIM = API;
})(typeof window !== 'undefined' ? window : globalThis);
