"use strict";
/* =========================================================
   EYESORE — repeating pattern generator (v3.3)
   Pure and DOM-free (Node-testable, same pattern as CM in core.js).

   A pattern is fully described by a spec:
     { slider 0..100,          // colour clash + interior aggression ONLY
       materialCount 2..16,    // palette richness, independent of the slider
       style: noise|checker|stripes|camo|
              runningBond|stackedBond|herringbone|basketweave|
              diamond|chevron|waves|framed,
       symmetry: none|x|y|xy, seed }
   and rendered against a concrete colour list (the active palette's
   exact block colours). Output is one palette index per pixel at the
   tile's own resolution (1 px = 1 voxel), so the exported tile repeats
   pixel-perfect in game by construction. renderPattern uses the explicit
   count via colors.length — the slider never collapses the palette.

   Low eyesore guarantees: with >= 4 colours the tile is never full-flat,
   and every selected colour appears (colour lattices are seeded
   permutations of an even spread). Raising the slider shrinks/loosens the
   cells and blends the lattice toward raw noise — aggression, not erasure.

   pickMaterials(pool, rng, s01, count, harmony) places hue targets by a
   harmony strategy — monochrome | analogous | complementary | triadic —
   while the slider drives lightness/chroma clash and chaos.

   Tile modes: symmetry "none" is a seamless wrap — every style is
   periodic in the tile by construction (all cell sizes divide the tile
   span), so opposite edges continue each other. "x"/"y"/"xy" mirror the
   left/top half — symmetric by construction and edge-continuous.
   EYESORE.sampleField(spec, tw, th, x, y, count?) evaluates any point
   (also outside the tile): noise/camo return the raw field value,
   masonry styles return the colour index — the headless tests use it to
   prove the wrap. ========================================================= */
const EYESORE = (function () {

  const DEFAULT_MATERIAL_COUNT = 6;
  const MATERIAL_MIN = 2, MATERIAL_MAX = 16;
  const STYLES = ["noise", "checker", "stripes", "camo",
    "runningBond", "stackedBond", "herringbone", "basketweave",
    "diamond", "chevron", "waves", "framed"];
  const HARMONIES = ["monochrome", "analogous", "complementary", "triadic"];

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }

  /* Deterministic PRNG — the same seed must always give the same pattern. */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Palette richness: explicit spec.materialCount wins (clamped to the VS
     cap 2..16); without one the default is 6. The slider no longer drives
     the count — s01 is kept in the signature for call-site compatibility. */
  function materialCount(s01, explicitCount) {
    if (typeof explicitCount === "number" && isFinite(explicitCount)) {
      return Math.max(MATERIAL_MIN, Math.min(MATERIAL_MAX, Math.round(explicitCount)));
    }
    return DEFAULT_MATERIAL_COUNT;
  }

  /* ---------- colour picking: harmony strategy + slider clash ----------
     Hue targets come from the harmony strategy; the slider spreads
     lightness/chroma and injects chaos. Near-neutral blocks (marble,
     plaster, ashlar…) carry almost no hue, so they match any family and
     keep even calm schemes from being monochrome. */
  function pickMaterials(pool, rng, s01, count, harmony) {
    const items = pool.map(b => {
      const rgb = CM.hexToRgb(b.color);
      const o = CM.rgbToOklab(rgb[0], rgb[1], rgb[2]);
      return { block: b, hue: Math.atan2(o[2], o[1]), chroma: Math.hypot(o[1], o[2]), L: o[0] };
    });
    if (!items.length) return [];
    const s = clamp01(s01);
    const n = Math.max(1, Math.min(
      count == null ? DEFAULT_MATERIAL_COUNT : Math.round(count),
      items.length, MATERIAL_MAX));
    const h = HARMONIES.includes(harmony) ? harmony : "analogous";

    const Ls = items.map(it => it.L).sort((a, b) => a - b);
    const Lmed = Ls[Math.floor(Ls.length / 2)];
    const baseHue = rng() * Math.PI * 2;
    const poles = h === "complementary" ? 2 : h === "triadic" ? 3 : 1;
    const hueWidth = h === "analogous" ? 0.30 + s * 0.25 : 0.02;
    const lSpread = 0.06 + s * 0.34;                    // tight band → extremes
    const jitter = s * (h === "monochrome" ? 0.3 : 1.3); // radians of chaos
    // At calm levels a neutral is expensive (saturated blocks of the family
    // beat it); at max eyesore it is nearly free — chaos accepts anything.
    const neutralPenalty = 0.4 - s * 0.34;
    const noiseAmp = s * 2.0;
    const Ct = 0.06 + s * 0.14;

    const chosen = [];
    const used = new Set();
    for (let i = 0; i < n; i++) {
      let hueT, LT;
      if (poles === 1) {
        // monochrome/analogous: one family, hue and lightness fan out
        const t = n === 1 ? 0.5 : i / (n - 1);
        hueT = baseHue + (t - 0.5) * 2 * hueWidth;
        LT = Math.max(0.04, Math.min(0.97, Lmed + (t - 0.5) * 2 * lSpread));
      } else {
        // complementary/triadic: picks alternate between fixed hue poles,
        // lightness fanning out within each pole group
        const slots = Math.ceil(n / poles);
        const q = slots > 1 ? Math.floor(i / poles) / (slots - 1) : 0.5;
        hueT = baseHue + (i % poles) * (Math.PI * 2 / poles);
        LT = Math.max(0.04, Math.min(0.97, Lmed + (q - 0.5) * 2 * lSpread));
      }
      const hueJ = (rng() - 0.5) * 2 * jitter;
      const rnd = (rng() - 0.5) * 2 * noiseAmp;
      let best = -1, bestScore = Infinity;
      for (let k = 0; k < items.length; k++) {
        if (used.has(k)) continue;
        const it = items[k];
        const hw = Math.min(1, it.chroma / 0.03);   // hue only matters for chroma-bearing blocks
        const score = angDist(it.hue, hueT + hueJ) * hw * 2
          + (it.L - LT) ** 2 * 1.5
          + (1 - hw) * neutralPenalty
          + (it.chroma - Ct) ** 2
          + rnd;
        if (score < bestScore) { bestScore = score; best = k; }
      }
      if (best < 0) break;
      used.add(best);
      chosen.push(items[best].block);
    }
    return chosen;
  }

  function angDist(a, b) {
    let d = Math.abs(a - b) % (Math.PI * 2);
    return d > Math.PI ? Math.PI * 2 - d : d;
  }

  /* ---------- periodic value noise ----------
     Lattice of G×G random values, bilinearly interpolated with smoothstep.
     Sampling wraps because the tile spans exactly G lattice cells —
     field(x + tw, y) === field(x, y), which is what makes "none" seamless.
     The base octave is a seeded permutation of an even 0..1 spread at low
     aggression (so every colour appears), blending toward raw noise as the
     slider rises; detail octaves fade in with the slider. */
  function shuffledSpread(rng, n, s) {
    const order = new Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = order[i]; order[i] = order[j]; order[j] = t;
    }
    const lat = new Float32Array(n);
    for (let i = 0; i < n; i++) lat[i] = lerp(order[i] / n, rng(), s);
    return lat;
  }

  function makeField(rng, Gx, Gy, octaves, s) {
    const lats = [];
    for (let k = 0; k < octaves; k++) {
      const lx = Gx << k, ly = Gy << k;
      const lat = k === 0
        ? shuffledSpread(rng, lx * ly, s)
        : (() => { const a = new Float32Array(lx * ly); for (let i = 0; i < a.length; i++) a[i] = rng(); return a; })();
      lats.push({ lx, ly, lat, amp: Math.pow(0.5 * s, k) });
    }
    return function (x, y, tw, th) {
      let v = 0, total = 0;
      for (const l of lats) {
        v += l.amp * bilin(l.lat, l.lx, l.ly, x / tw * l.lx, y / th * l.ly);
        total += l.amp;
      }
      return v / total;
    };
  }

  function bilin(lat, lx, ly, u, w) {
    const x0 = Math.floor(u), y0 = Math.floor(w);
    const fx = u - x0, fy = w - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const i0 = ((x0 % lx) + lx) % lx, i1 = (i0 + 1) % lx;
    const j0 = ((y0 % ly) + ly) % ly, j1 = (j0 + 1) % ly;
    const a = lat[j0 * lx + i0], b = lat[j0 * lx + i1];
    const c = lat[j1 * lx + i0], d = lat[j1 * lx + i1];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  }

  /* Divisor of `base` nearest the slider-lerped target; ties → smaller. */
  function pickDivisorEx(base, low, high, s, allowOne) {
    const divs = [];
    for (let d = allowOne ? 1 : 2; d <= base; d++) if (base % d === 0) divs.push(d);
    if (!divs.length) return 1;
    const t = lerp(low, high, s);
    let best = divs[0], bestDiff = Infinity;
    for (const d of divs) {
      const diff = Math.abs(d - t);
      if (diff < bestDiff || (diff === bestDiff && d < best)) { bestDiff = diff; best = d; }
    }
    return best;
  }

  /* Smallest divisor of `base` that is >= min (falls back to base). */
  function pickDivisorMin(base, min) {
    for (let d = Math.max(2, min); d <= base; d++) if (base % d === 0) return d;
    return base;
  }

  function band(v, count) {
    return Math.max(0, Math.min(count - 1, Math.floor(v * count)));
  }

  /* ---------- colour lattices ----------
     A lattice of band indices for a style's cells. At low aggression the
     values are a seeded permutation of an even spread, so with n cells
     >= count EVERY colour appears; raising the slider blends toward raw
     noise. Cells always divide the tile span, so the field is periodic
     in the tile by construction (seamless "none" symmetry). */
  function makeBandLattice(rng, n, count, s) {
    const lat = shuffledSpread(rng, n, s);
    for (let i = 0; i < n; i++) lat[i] = band(lat[i], count);
    return lat;
  }

  /* ---------- per-style renderer ----------
     buildRenderer returns at(x, y): noise/camo → raw field value (0..1),
     every masonry style → the colour band index. The function is periodic
     in (tw, th), which the tests prove via sampleField. */
  function buildRenderer(spec, tw, th, count, s, rng) {
    const style = spec.style || "noise";
    const g = gcd(tw, th);

    if (style === "noise" || style === "camo") {
      const camo = style === "camo";
      const G0 = count <= 4 ? 2 : 4;
      const Gx = Math.max(1, Math.min(tw, Math.round(lerp(G0, Math.max(G0, Math.round(tw / 4) * (camo ? 0.7 : 1)), s))));
      const Gy = Math.max(1, Math.min(th, Math.round(lerp(G0, Math.max(G0, Math.round(th / 4) * (camo ? 0.7 : 1)), s))));
      const field = makeField(rng, Gx, Gy, camo ? 3 : 2, s);
      return (x, y) => field(x, y, tw, th);
    }

    if (style === "checker") {
      const cx = pickDivisorEx(tw, tw / 4, 2, s, true);
      const cy = pickDivisorEx(th, th / 4, 2, s, true);
      const nx = Math.max(1, tw / cx), ny = Math.max(1, th / cy);
      const lat = makeBandLattice(rng, nx * ny, count, s);
      return (x, y) => {
        const ci = Math.floor(x / cx) % nx, cj = Math.floor(y / cy) % ny;
        return lat[((cj % ny) + ny) % ny * nx + ((ci % nx) + nx) % nx];
      };
    }

    if (style === "stripes") {
      const dir = Math.floor(rng() * 3);   // 0 horizontal, 1 vertical, 2 diagonal
      const dim = dir === 0 ? th : dir === 1 ? tw : g;
      const D = pickDivisorMin(dim, count);
      const p = pickDivisorEx(dim / D, dim / D, 1, s, true);
      const lat = makeBandLattice(rng, D, count, s);
      const wob = makeField(rng, Math.max(2, g), Math.max(2, g), 1, s);
      return (x, y) => {
        const base = dir === 0 ? y : dir === 1 ? x : x + y;
        const phase = base / p + (wob(x, y, tw, th) - 0.5) * s * 2;
        const sidx = Math.floor(phase);
        return lat[((sidx % D) + D) % D];
      };
    }

    if (style === "runningBond" || style === "stackedBond") {
      const bw = pickDivisorEx(tw, tw / 4, 2, s, true);
      const bh = pickDivisorEx(th, th / 4, 1, s, true);
      const nx = Math.max(1, tw / bw), ny = Math.max(1, th / bh);
      const lat = makeBandLattice(rng, nx * ny, count, s);
      const bondOff = style === "runningBond" && bw % 2 === 0 ? bw / 2 : 0;
      return (x, y) => {
        const row = ((Math.floor(y / bh) % ny) + ny) % ny;
        const off = (row & 1) * bondOff;
        const col = Math.floor(((((x + off) % tw) + tw) % tw) / bw) % nx;
        return lat[row * nx + col];
      };
    }

    if (style === "herringbone") {
      // 2:1 bricks woven diagonally; unit cell a, weave period 4 cells.
      // Lattice span kxMod grows to 8 when the palette needs > 8 colours.
      const kxMod = count <= 8 ? 4 : 8;
      let a = 1;
      for (const cand of (kxMod === 4 ? [4, 2, 1] : [2, 1]))
        if (g % (kxMod * cand) === 0) { a = cand; break; }
      const slots = 2 * kxMod;
      const lat = makeBandLattice(rng, slots, count, s);
      return (x, y) => {
        const X = Math.floor(x / a), Y = Math.floor(y / a);
        const r = (((X + Y) % 4) + 4) % 4;
        // r0: horizontal brick starts here; r1: its left half;
        // r2: vertical brick starts here; r3: its lower half.
        const slot = r < 2
          ? (((X - (r === 1 ? 1 : 0)) % kxMod) + kxMod) % kxMod
          : kxMod + (((X % kxMod) + kxMod) % kxMod);
        return lat[slot];
      };
    }

    if (style === "basketweave") {
      // Super-tile of 4a px: two horizontal bricks stacked beside two
      // vertical bricks side by side; a=2 fits every 16-multiple tile.
      const a = (tw % 16 === 0 && th % 16 === 0) ? 2 : 1;
      const lat = makeBandLattice(rng, 16, count, s);
      return (x, y) => {
        const bx = Math.floor(x / (2 * a)), by = Math.floor(y / a);
        const vx = Math.floor(x / a), vy = Math.floor(y / (2 * a));
        const isH = ((bx & 1) + (vy & 1)) % 2 === 0;
        if (isH) {
          const kx = ((bx % 4) + 4) % 4, ky = ((by % 4) + 4) % 4;
          return lat[(kx * 2 + (ky & 1)) % 8];
        }
        const kx = ((vx % 4) + 4) % 4, ky = ((vy % 4) + 4) % 4;
        return lat[8 + (kx * 2 + ((ky >> 1) & 1)) % 8];
      };
    }

    if (style === "diamond") {
      // Checkerboard cut diagonally: diamond cells of half-diagonal a.
      const a = pickDivisorEx(g, g / 4, 1, s, true);
      const D = Math.max(1, g / a);
      const lat = makeBandLattice(rng, D * D, count, s);
      return (x, y) => {
        const d1 = Math.floor((x + y) / a);
        const d2 = Math.floor((x - y) / a);
        const k1 = ((d1 % D) + D) % D, k2 = ((d2 % D) + D) % D;
        return lat[k2 * D + k1];
      };
    }

    if (style === "chevron" || style === "waves") {
      const waves = style === "waves";
      const D = pickDivisorMin(th, count);
      const h = pickDivisorEx(th / D, th / D, 1, s, true);
      const lat = makeBandLattice(rng, D, count, s);
      // tooth half-width from fixed candidates so 2w divides any 16-multiple
      const wT = lerp(8, 2, s);
      let w = 8;
      for (const c of [8, 4, 2, 1]) if (Math.abs(c - wT) < Math.abs(w - wT)) w = c;
      const amp = Math.max(1, Math.round(lerp(2, w * 0.6, s)));
      return (x, y) => {
        let off;
        if (waves) {
          off = Math.round(Math.sin(Math.PI * 2 * x / (2 * w)) * amp);
        } else {
          const cx = ((x % (2 * w)) + 2 * w) % (2 * w);
          off = cx <= w ? cx : 2 * w - cx;
        }
        const b = Math.floor((y + off) / h);
        return lat[((b % D) + D) % D];
      };
    }

    if (style === "framed") {
      // Panels with a 1 px frame line; fill and frame colour lattices differ.
      const pw = pickDivisorEx(tw, tw / 4, 4, s, false);
      const ph = pickDivisorEx(th, th / 4, 2, s, false);
      const nx = Math.max(1, tw / pw), ny = Math.max(1, th / ph);
      const fill = makeBandLattice(rng, nx * ny, count, s);
      const frame = makeBandLattice(rng, nx * ny, count, s);
      return (x, y) => {
        const pi = ((Math.floor(x / pw) % nx) + nx) % nx;
        const pj = ((Math.floor(y / ph) % ny) + ny) % ny;
        return (x % pw === 0 || y % ph === 0)
          ? frame[pj * nx + pi]
          : fill[pj * nx + pi];
      };
    }

    // unknown style → noise
    return buildRenderer({ ...spec, style: "noise" }, tw, th, count, s, rng);
  }

  /* ---------- renderer ----------
     Returns a Uint8Array (tw*th) of colour indices into `colors`.
     The explicit count comes via colors.length — the slider never
     collapses the palette. */
  function renderPattern(spec, tw, th, colors) {
    const s = clamp01((spec.slider || 0) / 100);
    const count = Math.max(1, Math.min(colors.length, MATERIAL_MAX));
    const rng = mulberry32((spec.seed >>> 0) || 1);
    const style = spec.style || "noise";
    const fieldLike = style === "noise" || style === "camo";
    const at = buildRenderer(spec, tw, th, count, s, rng);
    const idx = new Uint8Array(tw * th);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const v = at(x, y);
      idx[y * tw + x] = fieldLike ? band(v, count) : v;
    }

    const sym = spec.symmetry || "none";
    if (sym === "x" || sym === "xy") mirrorX(idx, tw, th);
    if (sym === "y" || sym === "xy") mirrorY(idx, tw, th);
    return idx;
  }

  function mirrorX(idx, tw, th) {
    for (let y = 0; y < th; y++)
      for (let x = 0; x < tw / 2; x++)
        idx[y * tw + (tw - 1 - x)] = idx[y * tw + x];
  }
  function mirrorY(idx, tw, th) {
    for (let y = 0; y < th / 2; y++)
      for (let x = 0; x < tw; x++)
        idx[(th - 1 - y) * tw + x] = idx[y * tw + x];
  }

  /* Test hook: evaluate any (possibly out-of-tile) point exactly as
     renderPattern would build it — noise/camo return the raw field value,
     masonry styles return the colour index. Lets the headless tests prove
     the wrap: f(x, y) === f(x + tw, y). count defaults to the material
     default (6) for the styles whose geometry depends on it. */
  function sampleField(spec, tw, th, x, y, count) {
    const s = clamp01((spec.slider || 0) / 100);
    const c = count == null
      ? DEFAULT_MATERIAL_COUNT
      : Math.max(1, Math.min(Math.round(count), MATERIAL_MAX));
    const rng = mulberry32((spec.seed >>> 0) || 1);
    return buildRenderer(spec, tw, th, c, s, rng)(x, y);
  }

  return {
    mulberry32, materialCount, pickMaterials, renderPattern, sampleField,
    STYLES, HARMONIES, DEFAULT_MATERIAL_COUNT, MATERIAL_MIN, MATERIAL_MAX,
  };
})();
