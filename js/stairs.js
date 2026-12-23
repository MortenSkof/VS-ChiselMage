/* ChiselMage stairway designer — pure geometry + VS WorldEdit export.
 *
 * Generates parametric staircases (straight / L / U / switchback tower) as
 * real 3D voxel models:
 * chiseled half-steps (0.5 m rise = slab height, walkable in unmodded VS),
 * going selector (0.5/0.75/1.0), handrails (posts+rail / solid balustrade),
 * mid-rise landing for L/U, open or solid underside, clear/total width modes,
 * three material roles (main / railing accent / tread-nosing accent) and a
 * baked-in ascent orientation. Chunky mode = one full block per step (needs a
 * jump or a stepup mod) exported as cheap plain blocks.
 *
 * Architecture: build() produces per-block cells (16³ micro-voxel grids with
 * global material slots 0..2 / 255=air), classified as plain full blocks or
 * chiseled block entities. toSchematic() writes the proven VS WorldEdit JSON
 * container (same format as js/mcexport.js) using CMSchem primitives.
 *
 * Side-rail flags are per flight, in walk-hand terms: while ascending arm 1
 * (+X) the left hand is the -Z side; arm 2 of an L walks +Z (left hand = +X)
 * and of a U walks -X (left hand = +Z). The adjacent inner edges of a U's two
 * arms ship railless by design (the flights share a boundary; a central
 * divider rail is a follow-up).
 *
 * Exposes window.Stairs (browser) and module.exports (node tests).
 */
(function (root) {
  'use strict';

  var VOX = 16;          // micro-voxels per meter/block
  var HALF = 8;          // 0.5 m in voxels
  var AIRVOX = 255;      // air marker inside micro grids
  var MAXMATS = 16;      // VS per-block material limit
  var MAX_AXIS = 1024;   // 10-bit position packing
  var MAX_CELLS = 262144;// bbox cell guard (64³) for the browser

  function int(v, d) { v = Math.round(+v); return isFinite(v) ? v : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function normCode(c, d) {
    c = String(c === undefined || c === null ? '' : c).trim();
    if (!c) return d;
    return c.indexOf(':') < 0 ? 'game:' + c : c;
  }

  /* ------------------------------------------------------------ spec */
  function normalizeSpec(spec) {
    spec = spec || {};
    var m = spec.mats || {};
    var s = {
      shape: ['straight', 'L', 'U', 'switchback'].indexOf(spec.shape) >= 0
        ? spec.shape : 'straight',
      headroom: clamp(int(spec.headroom, 4), 3, 5),   // switchback clearance, blocks
      width: clamp(int(spec.width, 5), 1, 7),
      rise: clamp(int(spec.rise, 6), 1, 255),
      going: [0.5, 0.75, 1].indexOf(+spec.going) >= 0 ? +spec.going : 0.5,
      chunky: !!spec.chunky,
      railStyle: ['posts', 'balustrade', 'none'].indexOf(spec.railStyle) >= 0
        ? spec.railStyle : 'posts',
      railLeft: spec.railLeft !== false,
      railRight: spec.railRight !== false,
      underside: spec.underside === 'solid' ? 'solid'
        : spec.underside === 'open' ? 'open' : 'rims',
      nosing: spec.nosing !== false,
      widthMode: spec.widthMode === 'total' ? 'total' : 'clear',
      orientation: ['N', 'E', 'S', 'W'].indexOf(spec.orientation) >= 0
        ? spec.orientation : 'N',
      mats: {
        main: normCode(m.main, 'game:stonebricks-andesite'),
        rail: normCode(m.rail, 'game:planks-oak'),
        tread: normCode(m.tread, 'game:planks-oak')
      }
    };
    if (s.chunky) s.going = 1;
    var d = int(spec.landingDepth, 0);
    s.landingDepth = clamp(d || s.width, 1, 8);
    return s;
  }

  /* -------------------------------------------------------- primitives */
  /* Every solid is an axis-aligned box in ABSOLUTE voxel coordinates
   * (1 voxel = 1/16 m). slot: 0 main / 1 railing / 2 tread accent.
   * role: step | landing | underside | rail | nosing. Overlaps resolve
   * last-writer-wins during rasterization. */
  function makeBuilder() {
    var prims = [];
    function box(x0, y0, z0, x1, y1, z1, slot, role) {
      if (x1 > x0 && y1 > y0 && z1 > z0)
        prims.push({ x0: x0, y0: y0, z0: z0, x1: x1, y1: y1, z1: z1, slot: slot, role: role });
    }
    return { prims: prims, box: box };
  }

  /* Flight context carried in cfg: goV (going in voxels), rsV (rise in
   * voxels), bandMinv (min across offset), bandWv (across width in voxels),
   * sideMin/sideMax (rail flags per geometric side), railStyle, chunky. */

  /* Emit one flight of steps. dir: {ax:'x'|'z', sg:+1|-1}; (ox,oz) is the
   * walk-band origin (min corner of the across band, walk start); start =
   * steps already climbed before this flight; K = steps in this flight. */
  function addFlight(B, s, cfg, dir, ox, oz, start, K) {
    var goV = cfg.goV, rsV = cfg.rsV, bandW = cfg.bandWv, yBase = start * rsV;
    var i, u0, u1, y0, y1, top, ri;
    for (i = 0; i < K; i++) {
      u0 = i * goV; u1 = (i + 1) * goV;
      y0 = yBase + i * rsV; y1 = y0 + rsV; top = y1;
      boxUV(B, dir, ox, oz, u0, u1, 0, bandW, y0, y1, 0, 'step');           // tread
      // underside: solid = full-width column fill from the flight's own base
      // line up to the tread bottom line (a flat angled surface; never below
      // the flight base so switchback crossings keep their headroom);
      // rims = stringer BEAMS in evenly spaced 1-block slices across the
      // width (edges first), each rsV thick hugging the tread-bottom line —
      // exactly filling the under-tread notch at the beam slice while staying
      // open and airy underneath everywhere else
      if (s.underside === 'solid' && y0 > yBase)
        boxUV(B, dir, ox, oz, u0, u1, 0, bandW, yBase, y0, 0, 'underside');
      else if (s.underside === 'rims' && y0 > 0)
        for (ri = 0; ri < cfg.rims.length; ri++)
          boxUV(B, dir, ox, oz, u0, u1, cfg.rims[ri][0], cfg.rims[ri][1],
                Math.max(yBase, y0 - cfg.rimT), y0, 0, 'underside');
      if (cfg.nosing && u1 - u0 >= 2)
        boxUV(B, dir, ox, oz, u0, u0 + 2, 0, bandW, y1 - 2, y1, cfg.slotTread, 'nosing');
      if (cfg.rail) {
        if (i % 2 === 0) railPost(B, cfg, dir, ox, oz, u0, top);
        railBeam(B, cfg, dir, ox, oz, u0, u1, top);
        if (i < K - 1 && rsV < VOX)
          railJoint(B, cfg, dir, ox, oz, u1, top, top + rsV);
      }
    }
  }

  /* Map flight-local (u = along walk with sign, v = across from band min)
   * to absolute boxes. */
  function boxUV(B, dir, ox, oz, u0, u1, v0, v1, y0, y1, slot, role) {
    if (dir.ax === 'x' && dir.sg > 0) B.box(ox + u0, y0, oz + v0, ox + u1, y1, oz + v1, slot, role);
    else if (dir.ax === 'x') B.box(ox - u1, y0, oz + v0, ox - u0, y1, oz + v1, slot, role);
    else if (dir.sg > 0) B.box(ox + v0, y0, oz + u0, ox + v1, y1, oz + u1, slot, role);
    else B.box(ox + v0, y0, oz - u1, ox + v1, y1, oz - u0, slot, role);
  }

  /* v extent of a rail plane. Clear mode: the dedicated block column just
   * outside the walk band. Total (rails-inclusive) mode: the outer 2 voxels
   * OF the walk band's own edge blocks — the rail shares the cell with the
   * stair tread (R+W combined block), so the footprint stays `width` wide. */
  function railV(cfg, side) {
    if (cfg.railInside)
      return side < 0 ? [0, 2] : [cfg.bandWv - 2, cfg.bandWv];
    return side < 0 ? [-VOX, 0] : [cfg.bandWv, cfg.bandWv + VOX];
  }

  function railSides(B, cfg, dir, ox, oz, fn) {
    /* rail planes are band-relative (boxUV adds oz = bandMinv itself) */
    if (cfg.sideMin) { var a = railV(cfg, -1); fn(a[0], a[1], -1); }
    if (cfg.sideMax) { var b = railV(cfg, +1); fn(b[0], b[1], +1); }
  }

  function railBeam(B, cfg, dir, ox, oz, u0, u1, top) {
    railSides(B, cfg, dir, ox, oz, function (v0, v1, side) {
      if (cfg.chunky) {
        boxUV(B, dir, ox, oz, u0, u1, v0, v1, top + VOX, top + 2 * VOX, cfg.slotRail, 'rail');
      } else {
        // flush against the walking band: the 2 voxels just outside it
        var f0 = side < 0 ? v1 - 2 : v0, f1 = side < 0 ? v1 : v0 + 2;
        if (cfg.railStyle === 'balustrade')
          boxUV(B, dir, ox, oz, u0, u1, f0, f1, top, top + VOX, cfg.slotRail, 'rail');
        else
          boxUV(B, dir, ox, oz, u0, u1, f0, f1, top + VOX - 2, top + VOX, cfg.slotRail, 'rail');
      }
    });
  }

  /* Diagonal joint between consecutive beams (chiseled posts style only). */
  function railJoint(B, cfg, dir, ox, oz, uAt, prevTop, nextTop) {
    railSides(B, cfg, dir, ox, oz, function (v0, v1, side) {
      var f0 = side < 0 ? v1 - 2 : v0, f1 = side < 0 ? v1 : v0 + 2;
      boxUV(B, dir, ox, oz, uAt - 2, uAt + 2, f0, f1,
            prevTop + VOX - 2, nextTop + VOX, cfg.slotRail, 'rail');
    });
  }

  function railPost(B, cfg, dir, ox, oz, u0, top) {
    railSides(B, cfg, dir, ox, oz, function (v0, v1, side) {
      if (cfg.chunky) {
        boxUV(B, dir, ox, oz, u0, u0 + VOX, v0, v1, top, top + VOX, cfg.slotRail, 'rail');
      } else if (cfg.railStyle === 'balustrade') {
        // walls are continuous — no posts
      } else {
        var f0 = side < 0 ? v1 - 2 : v0, f1 = side < 0 ? v1 : v0 + 2;
        boxUV(B, dir, ox, oz, u0, u0 + 2, f0, f1, top, top + VOX, cfg.slotRail, 'rail');
      }
    });
  }

  /* Landing rails. edges: [{axis:'x'|'z' (run direction), b0, b1 (the rail
   * BLOCK's perpendicular extent — same 16-wide column the flights rail in),
   * from, to (range along the run axis), face:'min'|'max' (walk-side face)}].
   * Geometry matches the flight rails exactly so beams line up at corners:
   * everything hugs the walk-side face of the block (the voxels just outside
   * the walking surface) — posts style = 2-voxel beam at +1 m + posts every
   * 2 blocks; balustrade = full 1 m wall; chunky = full block. */
  function landingRails(B, cfg, top, edges) {
    edges.forEach(function (e) {
      var len = e.to - e.from;
      if (len <= 0) return;
      var f0 = e.face === 'min' ? e.b0 : e.b1 - 2; // flush walk-side plane
      var f1 = e.face === 'min' ? e.b0 + 2 : e.b1;
      function seg(u0, u1, q0, q1, y0, y1) {
        if (e.axis === 'x') B.box(u0, y0, q0, u1, y1, q1, cfg.slotRail, 'rail');
        else B.box(q0, y0, u0, q1, y1, u1, cfg.slotRail, 'rail');
      }
      if (cfg.chunky) {
        seg(e.from, e.to, e.b0, e.b1, top, top + VOX);
      } else if (cfg.railStyle === 'balustrade') {
        seg(e.from, e.to, f0, f1, top, top + VOX);
      } else {
        seg(e.from, e.to, f0, f1, top + VOX - 2, top + VOX);
        for (var u = e.from; u < e.to; u += 2 * VOX)
          seg(u, Math.min(u + 2, e.to), f0, f1, top, top + VOX);
      }
    });
  }

  /* ------------------------------------------------------------- build */
  function build(specIn) {
    var s = normalizeSpec(specIn);
    // resolve material slots up front: steps/underside/landing use main (0),
    // rails use the railing code's slot, nosing the tread accent's slot
    var codes0 = [s.mats.main];
    if (codes0.indexOf(s.mats.rail) < 0) codes0.push(s.mats.rail);
    if (codes0.indexOf(s.mats.tread) < 0) codes0.push(s.mats.tread);
    var slotOf0 = {};
    codes0.forEach(function (c, i) { slotOf0[c] = i; });
    var cfg = {
      goV: Math.round(s.going * VOX),
      rsV: s.chunky ? VOX : HALF,
      chunky: s.chunky,
      nosing: s.nosing && !s.chunky,
      rail: s.railStyle !== 'none',
      railStyle: s.railStyle,
      slotRail: slotOf0[s.mats.rail],
      slotTread: slotOf0[s.mats.tread]
    };
    // width modes: 'clear' = rails get their own block columns just outside
    // the walk band (footprint = width + rails: R W W W R); 'total' = rails
    // inclusive — they sit ON the outer walkway blocks' outer 2 voxels
    // (R+W combined cells, footprint = width: R+WWW+R)
    var railInside = s.widthMode === 'total';
    var perL = !railInside && cfg.rail && s.railLeft ? 1 : 0;
    var perR = !railInside && cfg.rail && s.railRight ? 1 : 0;
    var walkW = s.width;
    var bandWv = walkW * VOX;
    var z0v = perL * VOX;
    cfg.railInside = railInside;
    // underside rims: stringer beams, one per ~3 blocks of walking width,
    // evenly spread across the band (edges first — flush under the rails),
    // each 1 block wide and rsV (0.5 m) thick hugging the tread-bottom line
    if (s.chunky && s.underside === 'rims') s.underside = 'solid';
    var rimCount = Math.max(1, Math.ceil(walkW / 3));
    var rims = [];
    if (s.underside === 'rims')
      for (var ri2 = 0; ri2 < rimCount; ri2++) {
        var rc = rimCount > 1
          ? Math.round(ri2 * (bandWv - 16) / (rimCount - 1))
          : Math.round((bandWv - 16) / 2);
        rims.push([rc, rc + 16]);
      }
    cfg.rims = rims; cfg.rimT = cfg.rsV;
    var N = Math.max(1, Math.round(s.rise * VOX / cfg.rsV));

    var hasLanding = s.shape === 'L' || s.shape === 'U';
    if (hasLanding && N < 4) { hasLanding = false; s.shape = 'straight'; }
    var K1 = hasLanding ? Math.floor(N / 2) : N;
    var K2 = N - K1;

    var B = makeBuilder();
    cfg.bandWv = bandWv;

    /* Exposed-edge specs of a landing spanning x [lx0, lx1], z [z0v, z0v+landZw):
     * the far end (away from the flights) plus both z edges. railInside
     * (width mode "total") puts the rail ON the landing's own outer blocks;
     * clear mode uses the dedicated rail blocks one column out. rightFrom
     * trims the max-z edge where an arm departs (L shape). */
    function landEdges(lx0, lx1, farX, landZw, rightFrom) {
      var rf = rightFrom === undefined ? lx0 : rightFrom;
      if (cfg.railInside) return [
        { axis: 'z', b0: farX - VOX, b1: farX, face: 'max', from: z0v, to: z0v + landZw },
        { axis: 'x', b0: z0v, b1: z0v + VOX, face: 'min', from: lx0, to: lx1 },
        { axis: 'x', b0: z0v + landZw - VOX, b1: z0v + landZw, face: 'max', from: rf, to: lx1 }
      ];
      return [
        { axis: 'z', b0: farX, b1: farX + VOX, face: 'min', from: z0v, to: z0v + landZw },
        { axis: 'x', b0: z0v - VOX, b1: z0v, face: 'max', from: lx0, to: lx1 },
        { axis: 'x', b0: z0v + landZw, b1: z0v + landZw + VOX, face: 'min', from: rf, to: lx1 }
      ];
    }

    if (s.shape === 'switchback') {
      /* Repeating U-turn tower: segments of segSteps steps, alternating
       * walk direction and band, all stacking in the same 2-band footprint
       * so the tower climbs with minimal groundspace. Headroom H blocks
       * between stacked same-band flights: segSteps = H+1 half-steps
       * (chiseled) gives a clear gap of (2*segSteps-1)*rsV = H+0.5 m;
       * chunky uses segSteps = H full blocks (gap 2H-1 m). Landings sit at
       * alternating ends, flush with the next flight's first tread. */
      var H = s.headroom;
      var segSteps = s.chunky ? H : H + 1;
      var numSeg = Math.max(1, Math.ceil(N / segSteps));
      var L = segSteps * cfg.goV;
      var Dv = s.landingDepth * VOX;
      for (var m = 0; m < numSeg; m++) {
        var Km = Math.min(segSteps, N - m * segSteps);
        var odd = (m % 2) === 1;
        cfg.bandMinv = odd ? z0v + bandWv : z0v;
        cfg.sideMin = cfg.rail && s.railLeft && !odd;  // outer edge of band A
        cfg.sideMax = cfg.rail && s.railLeft && odd;   // outer edge of band B
        addFlight(B, s, cfg, { ax: 'x', sg: odd ? -1 : 1 }, odd ? L : 0,
                  odd ? z0v + bandWv : z0v, m * segSteps, Km);
        if (m < numSeg - 1) {
          var lx0 = odd ? -Dv : L;
          var lx1 = lx0 + Dv;
          var ltop = (m + 1) * segSteps * cfg.rsV;
          // solid underside fills down only to the previous same-end
          // landing's top (or ground), preserving headroom at crossings
          var lbase = (s.underside === 'solid' && m >= 2)
            ? (m - 1) * segSteps * cfg.rsV : 0;
          B.box(lx0, s.underside === 'solid' ? lbase : Math.max(0, ltop - VOX),
                z0v, lx1, ltop, z0v + 2 * bandWv, 0, 'landing');
          if (cfg.rail)
            landingRails(B, cfg, ltop, landEdges(lx0, lx1, odd ? lx0 : lx1, 2 * bandWv));
        }
      }
    } else {
      // arm 1: +X walk, band z [z0v, z0v+bandWv); left hand = -Z (min side)
      cfg.bandMinv = z0v;
      cfg.sideMin = cfg.rail && s.railLeft;
      cfg.sideMax = cfg.rail && s.railRight && s.shape !== 'U';
      addFlight(B, s, cfg, { ax: 'x', sg: 1 }, 0, z0v, 0, K1);

      var landX0 = K1 * cfg.goV, top;
      if (hasLanding) {
        var Dv2 = s.landingDepth * VOX;
        var landX1 = landX0 + Dv2;
        top = K1 * cfg.rsV;
        var landZw = s.shape === 'U' ? 2 * bandWv : bandWv;
        // landing platform: 1 m thick (chiseled) or solid to ground
        B.box(landX0, s.underside === 'solid' ? 0 : Math.max(0, top - VOX),
              z0v, landX1, top, z0v + landZw, 0, 'landing');

        if (s.shape === 'L') {
          // arm 2: +Z walk, band x [landX0, landX0+bandWv); left hand = +X (max)
          cfg.bandMinv = landX0;
          cfg.sideMin = cfg.rail && s.railRight;
          cfg.sideMax = cfg.rail && s.railLeft;
          addFlight(B, s, cfg, { ax: 'z', sg: 1 }, landX0, z0v + bandWv, K1, K2);
          if (cfg.rail) landingRails(B, cfg, top,
            landEdges(landX0, landX1, landX1, bandWv, landX0 + bandWv));
        } else {
          // arm 2: -X walk, band z [z0v+bandWv, z0v+2*bandWv); left hand = +Z.
          // Both flights span x [0, landX0) side by side; the landing platform
          // [landX0, landX1) sits disjoint at the far end. The flight starts
          // flush at the platform's near corner (its first tread occupies
          // [landX0-goV, landX0)) — no overlap with the platform surface.
          cfg.bandMinv = z0v + bandWv;
          cfg.sideMin = false;                 // inner edge ships railless
          cfg.sideMax = cfg.rail && s.railLeft;
          addFlight(B, s, cfg, { ax: 'x', sg: -1 }, landX0, z0v + bandWv, K1, K2);
          if (cfg.rail)
            landingRails(B, cfg, top, landEdges(landX0, landX1, landX1, 2 * bandWv));
        }
      }
    }

    // orientation: 90° steps around Y, then shift into the positive octant
    var k = ['N', 'E', 'S', 'W'].indexOf(s.orientation);
    var prims = B.prims, pi, p, bi;
    for (bi = 0; bi < k; bi++) {
      for (pi = 0; pi < prims.length; pi++) {
        p = prims[pi];
        var nx0 = -p.z1, nx1 = -p.z0, nz0 = p.x0, nz1 = p.x1;
        p.x0 = nx0; p.x1 = nx1; p.z0 = nz0; p.z1 = nz1;
      }
    }
    var mn = bbox(prims);
    // shift by a whole number of blocks (round the bbox min DOWN to the block
    // grid) so the designed block columns stay on the cell grid while every
    // prim lands at x/y/z >= 0 — an exact-min-face shift would cut boundaries.
    function gridShift(v) { return Math.floor(v / VOX) * VOX; }
    var shx = gridShift(mn.x0), shy = gridShift(mn.y0), shz = gridShift(mn.z0);
    for (bi = 0; bi < prims.length; bi++) {
      p = prims[bi];
      p.x0 -= shx; p.x1 -= shx; p.y0 -= shy; p.y1 -= shy;
      p.z0 -= shz; p.z1 -= shz;
    }
    var bb = bbox(prims);
    var size = [Math.ceil(bb.x1 / VOX), Math.ceil(bb.y1 / VOX), Math.ceil(bb.z1 / VOX)];
    if (size[0] > MAX_AXIS || size[1] > MAX_AXIS || size[2] > MAX_AXIS)
      throw new Error('staircase exceeds the ' + MAX_AXIS + ' block axis limit');
    if (size[0] * size[1] * size[2] > MAX_CELLS)
      throw new Error('staircase bbox ' + size.join('x') + ' is over the ' +
        MAX_CELLS + ' cell guard — reduce rise or width');

    // global material slots (max 3 distinct codes)
    var codes = [s.mats.main];
    if (codes.indexOf(s.mats.rail) < 0) codes.push(s.mats.rail);
    if (codes.indexOf(s.mats.tread) < 0) codes.push(s.mats.tread);
    var slotOf = {};
    codes.forEach(function (c, i) { slotOf[c] = i; });

    var model = {
      spec: s, size: size, codes: codes, slotOf: slotOf,
      prims: prims, cells: new Map(), rimCount: rimCount, rimT: cfg.rsV,
    };
    rasterize(model, prims);
    classify(model);
    model.stats = computeStats(model, prims);
    return model;
  }

  function bbox(prims) {
    var b = { x0: Infinity, y0: Infinity, z0: Infinity, x1: -Infinity, y1: -Infinity, z1: -Infinity };
    for (var i = 0; i < prims.length; i++) {
      var p = prims[i];
      if (p.x0 < b.x0) b.x0 = p.x0; if (p.y0 < b.y0) b.y0 = p.y0; if (p.z0 < b.z0) b.z0 = p.z0;
      if (p.x1 > b.x1) b.x1 = p.x1; if (p.y1 > b.y1) b.y1 = p.y1; if (p.z1 > b.z1) b.z1 = p.z1;
    }
    return b;
  }

  function key(x, y, z) { return x | (z << 10) | (y << 20); }

  function rasterize(model, prims) {
    for (var i = 0; i < prims.length; i++) {
      var p = prims[i];
      var cx0 = p.x0 >> 4, cx1 = (p.x1 - 1) >> 4;
      var cy0 = p.y0 >> 4, cy1 = (p.y1 - 1) >> 4;
      var cz0 = p.z0 >> 4, cz1 = (p.z1 - 1) >> 4;
      for (var cy = cy0; cy <= cy1; cy++)
        for (var cz = cz0; cz <= cz1; cz++)
          for (var cx = cx0; cx <= cx1; cx++) {
            var k = key(cx, cy, cz);
            var cell = model.cells.get(k);
            if (!cell) {
              cell = { x: cx, y: cy, z: cz, vox: new Uint8Array(VOX * VOX * VOX).fill(AIRVOX) };
              model.cells.set(k, cell);
            }
            var lx0 = Math.max(p.x0, cx * VOX) - cx * VOX, lx1 = Math.min(p.x1, (cx + 1) * VOX) - cx * VOX;
            var ly0 = Math.max(p.y0, cy * VOX) - cy * VOX, ly1 = Math.min(p.y1, (cy + 1) * VOX) - cy * VOX;
            var lz0 = Math.max(p.z0, cz * VOX) - cz * VOX, lz1 = Math.min(p.z1, (cz + 1) * VOX) - cz * VOX;
            for (var ly = ly0; ly < ly1; ly++)
              for (var lz = lz0; lz < lz1; lz++) {
                var base = (ly * VOX + lz) * VOX;
                for (var lx = lx0; lx < lx1; lx++) cell.vox[base + lx] = p.slot;
              }
          }
    }
  }

  function classify(model) {
    model.plainCells = 0; model.chiseledCells = 0;
    var drop = [];
    model.cells.forEach(function (cell, k) {
      var seen = {}, i, v, any = false;
      for (i = 0; i < cell.vox.length; i++) {
        v = cell.vox[i];
        if (v === AIRVOX) continue;
        any = true; seen[v] = 1;
      }
      if (!any) { drop.push(k); return; }
      var mats = Object.keys(seen).map(Number);
      if (mats.length > MAXMATS)
        throw new Error('cell has more than ' + MAXMATS + ' materials — VS per-block limit');
      var full = null;
      if (mats.length === 1) {
        var m0 = mats[0], all = true;
        for (i = 0; i < cell.vox.length; i++) if (cell.vox[i] !== m0) { all = false; break; }
        if (all) full = m0;
      }
      if (full !== null) { cell.plain = true; cell.code = model.codes[full]; model.plainCells++; }
      else { cell.plain = false; cell.mats = mats; model.chiseledCells++; }
    });
    drop.forEach(function (k) { model.cells.delete(k); });
  }

  function computeStats(model, prims) {
    var perRole = {}, perSlot = [0, 0, 0];
    prims.forEach(function (p) {
      var v = (p.x1 - p.x0) * (p.y1 - p.y0) * (p.z1 - p.z0);
      perRole[p.role] = (perRole[p.role] || 0) + v;
      perSlot[p.slot] += v;
    });
    return {
      size: model.size.slice(),
      cells: model.cells.size,
      plainCells: model.plainCells,
      chiseledCells: model.chiseledCells,
      blocks: model.plainCells + model.chiseledCells,
      perRole: perRole,           // voxel sums per role (pre-overlap, approximate)
      perSlot: perSlot,           // voxel sums per material slot
      materials: model.codes.length
    };
  }

  /* ------------------------------------------------------------ export */
  function toSchematic(model, opts) {
    opts = opts || {};
    var CMS = root.CMSchem;
    if (!CMS) throw new Error('CMSchem not loaded');
    var sx = model.size[0], sy = model.size[1], sz = model.size[2];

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
    model.codes.forEach(function (c) { idFor(c); });

    var indices = new Array(sx * sy * sz);
    var blockIds = new Array(sx * sy * sz);
    var entities = {};
    var i = 0, chiselOps = 0;
    for (var y = 0; y < sy; y++)
      for (var z = 0; z < sz; z++)
        for (var x = 0; x < sx; x++) {
          var k = key(x, y, z);
          var cell = model.cells.get(k);
          indices[i] = k;
          if (!cell) { blockIds[i] = 0; i++; continue; }
          if (cell.plain) { blockIds[i] = codeToId[cell.code]; i++; continue; }
          blockIds[i] = chisId;
          var matCodes = cell.mats.map(function (m2) { return model.codes[m2]; });
          var matIds = matCodes.map(function (c) { return codeToId[c]; });
          var vol = new Uint8Array(VOX * VOX * VOX);
          for (var v = 0; v < vol.length; v++) vol[v] = cell.vox[v];
          var cuboids = CMS.mergeBest(vol);
          chiselOps += cuboids.length;
          entities[String(k)] = CMS.a85encode(
            CMS.chiselBlockEntity(x, y, z, matIds, matCodes, cuboids));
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
        size: model.size, blocks: model.plainCells + model.chiseledCells,
        plainCells: model.plainCells, chiseledCells: model.chiseledCells,
        chiselOps: chiselOps, materials: model.codes.length,
        jsonBytes: JSON.stringify(schematic).length
      }
    };
  }

  /* ----------------------------------------------------------- preview */
  /* mcview-ready: {size, blocks, kind, matIdx, microMap} + colors from caller */
  function preview(model) {
    var sx = model.size[0], sy = model.size[1], sz = model.size[2];
    var n = sx * sy * sz;
    var blocks = new Uint32Array(n);
    var kind = new Uint8Array(n);
    var micro = new Map();
    model.cells.forEach(function (cell) {
      var i = (cell.y * sz + cell.z) * sx + cell.x;
      if (cell.plain) {
        kind[i] = 1; blocks[i] = model.slotOf[cell.code];
        return;
      }
      kind[i] = 2;
      var tally = {}, best = 0, bestN = 0, v;
      var mv = new Uint8Array(VOX * VOX * VOX);
      for (var j = 0; j < cell.vox.length; j++) {
        v = cell.vox[j];
        mv[j] = v;                    // AIRVOX=255 stays the air marker
        if (v === AIRVOX) continue;
        tally[v] = (tally[v] || 0) + 1;
        if (tally[v] > bestN) { bestN = tally[v]; best = v; }
      }
      blocks[i] = best;
      micro.set(i, mv);
    });
    return { size: model.size.slice(), blocks: blocks, kind: kind, matIdx: blocks, microMap: micro };
  }

  /* ------------------------------------------------------------- recap */
  /* Per-slot block counts (dominant material per cell) for the
   * material-replace confirm dialog. Returns [slot0, slot1, slot2] — map a
   * role to its slot via model.slotOf[model.spec.mats[role]]. */
  function roleRecap(model) {
    var out = [0, 0, 0];
    model.cells.forEach(function (cell) {
      if (cell.plain) { out[model.slotOf[cell.code]]++; return; }
      var tally = {}, bn = 0, dom = 0;
      for (var i = 0; i < cell.vox.length; i++) {
        var v = cell.vox[i];
        if (v === AIRVOX) continue;
        tally[v] = (tally[v] || 0) + 1;
        if (tally[v] > bn) { bn = tally[v]; dom = v; }
      }
      out[dom]++;
    });
    return out;
  }

  var API = {
    VOX: VOX, AIRVOX: AIRVOX, MAXMATS: MAXMATS, HALF: HALF,
    normalizeSpec: normalizeSpec, build: build,
    toSchematic: toSchematic, preview: preview, roleRecap: roleRecap
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.Stairs = API;
})(typeof window !== 'undefined' ? window : globalThis);
