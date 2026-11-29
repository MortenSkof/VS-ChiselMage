"use strict";
/* =========================================================
   EYESORE — repeating pattern generator (v2.7)
   Pure and DOM-free (Node-testable, same pattern as CM in core.js).

   A pattern is fully described by a spec:
     { slider 0..100, style: noise|checker|stripes|camo,
       symmetry: none|x|y|xy, seed }
   and rendered against a concrete colour list (the active palette's
   exact block colours). Output is one palette index per pixel at the
   tile's own resolution (1 px = 1 voxel), so the exported tile repeats
   pixel-perfect in game by construction.

   Tile modes: symmetry "none" is a seamless wrap — the noise field is
   periodic in the tile, so opposite edges continue each other and the
   floor never shows its tile grid. "x"/"y"/"xy" generate the left/top
   half (or quarter) and mirror it — symmetric by construction, and the
   mirror guarantees edge continuity, so these tiles also repeat cleanly
   (with visible mirror seams, which is the look).
   ========================================================= */
const EYESORE = (function () {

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

  /* Material count driven by the eyesore slider: 2 (tasteful) → 16 (VS cap). */
  function materialCount(s01) {
    return 2 + Math.round(clamp01(s01) * 14);
  }

  /* ---------- colour picking: harmony → clash ----------
     Ranks every usable block by Oklab hue and lightness. At low eyesore the
     targets sit in one narrow hue family with a tight lightness band (the
     pattern's colours fit together); at high eyesore the targets spread over
     the whole hue wheel and the full lightness range, with a growing dose of
     pure randomness — the colours stop fitting together. Near-neutral blocks
     (marble, plaster, ashlar…) carry almost no hue, so they match any family
     and keep even calm schemes from being monochrome. */
  function pickMaterials(pool, rng, s01, count) {
    const items = pool.map(b => {
      const rgb = CM.hexToRgb(b.color);
      const o = CM.rgbToOklab(rgb[0], rgb[1], rgb[2]);
      return { block: b, hue: Math.atan2(o[2], o[1]), chroma: Math.hypot(o[1], o[2]), L: o[0] };
    });
    if (!items.length) return [];
    const s = clamp01(s01);
    count = Math.max(1, Math.min(count, items.length, 16));

    const Ls = items.map(it => it.L).sort((a, b) => a - b);
    const Lmed = Ls[Math.floor(Ls.length / 2)];
    const baseHue = rng() * Math.PI * 2;
    const spread = 0.30 + s * (Math.PI - 0.30);        // hue family → full wheel
    const lSpread = 0.06 + s * 0.34;                    // tight band → extremes
    const jitter = s * 1.3;                             // radians of pure chaos
    // Near-neutral blocks (marble, plaster, ashlar…) have no hue and would
    // otherwise match every target and flood the palette with greys. At calm
    // levels a neutral is expensive (saturated blocks of the hue family beat
    // it); at max eyesore it is nearly free — chaos accepts anything.
    const neutralPenalty = 0.4 - s * 0.34;
    // Pure randomness grows with the slider, so max eyesore approaches
    // uniform random picks over the whole pool instead of a scored ranking.
    const noiseAmp = s * 2.0;
    // Target chroma rises with the slider: tasteful schemes live in the
    // muted natural range, max eyesore is a clash of loud saturated colours.
    const Ct = 0.06 + s * 0.14;

    const chosen = [];
    const used = new Set();
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0.5 : i / (count - 1);
      const hueT = baseHue + (t - 0.5) * 2 * spread;
      const LT = Math.max(0.04, Math.min(0.97, Lmed + (t - 0.5) * 2 * lSpread));
      const hueJ = (rng() - 0.5) * 2 * jitter;
      const rnd = (rng() - 0.5) * 2 * noiseAmp;
      let best = -1, bestScore = Infinity;
      for (let k = 0; k < items.length; k++) {
        if (used.has(k)) continue;
        const it = items[k];
        const hw = Math.min(1, it.chroma / 0.03);   // hue only matters for chroma-bearing blocks
        const score = angDist(it.hue, hueT + hueJ) * hw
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
     field(x + tw, y) === field(x, y), which is what makes "none" seamless. */
  function makeField(rng, Gx, Gy, octaves) {
    const lats = [];
    for (let k = 0; k < octaves; k++) {
      const lx = Gx << k, ly = Gy << k;
      const lat = new Float32Array(lx * ly);
      for (let i = 0; i < lat.length; i++) lat[i] = rng();
      lats.push({ lx, ly, lat });
    }
    return function (x, y, tw, th) {
      let v = 0, amp = 1, total = 0;
      for (const l of lats) {
        v += amp * bilin(l.lat, l.lx, l.ly, x / tw * l.lx, y / th * l.ly);
        total += amp; amp *= 0.5;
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

  /* Divisor-based cell/period sizes: tw and th are whole blocks (multiples of
     16), so a period that divides gcd(tw, th) wraps the tile exactly. */
  function pickDivisor(g, target) {
    const divs = [];
    for (let d = 2; d <= g; d++) if (g % d === 0) divs.push(d);
    if (!divs.length) return g;
    let best = divs[0], bestDiff = Infinity;
    for (const d of divs) {
      const diff = Math.abs(d - target);
      if (diff < bestDiff || (diff === bestDiff && d < best)) { bestDiff = diff; best = d; }
    }
    return best;
  }

  function band(v, count) {
    return Math.max(0, Math.min(count - 1, Math.floor(v * count)));
  }

  /* ---------- renderer ----------
     Returns a Uint8Array (tw*th) of colour indices into `colors`. */
  function renderPattern(spec, tw, th, colors) {
    const s = clamp01((spec.slider || 0) / 100);
    const count = Math.max(1, Math.min(colors.length, 16));
    const rng = mulberry32((spec.seed >>> 0) || 1);
    const style = spec.style || "noise";
    const idx = new Uint8Array(tw * th);

    if (style === "checker") {
      const cell = pickDivisor(gcd(tw, th), lerp(tw / 2, 3, s));
      const nx = Math.max(1, Math.round(tw / cell)), ny = Math.max(1, Math.round(th / cell));
      const lat = new Float32Array(nx * ny);
      for (let i = 0; i < lat.length; i++) lat[i] = rng();
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
        const ci = ((Math.floor(x / cell) % nx) + nx) % nx;
        const cj = ((Math.floor(y / cell) % ny) + ny) % ny;
        idx[y * tw + x] = band(lat[cj * nx + ci], count);
      }
    } else if (style === "stripes") {
      const g = gcd(tw, th);
      const period = pickDivisor(g, lerp(tw / 2, 4, s));
      const dir = Math.floor(rng() * 3);   // 0 horizontal, 1 vertical, 2 diagonal
      const wobble = makeField(rng, Math.max(2, g), Math.max(2, g), 1);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
        const base = dir === 0 ? y : (dir === 1 ? x : x + y);
        let phase = base / period;
        if (s > 0.15) phase += (wobble(x, y, tw, th) - 0.5) * s * 0.5;
        idx[y * tw + x] = band(((phase % 1) + 1) % 1, count);
      }
    } else {
      // noise blobs (2 octaves) and camo (3 octaves, larger patches)
      const camo = style === "camo";
      const Gx = Math.max(2, Math.round(lerp(2.2, Math.max(2, tw / 4), s) * (camo ? 0.6 : 1)));
      const Gy = Math.max(2, Math.round(lerp(2.2, Math.max(2, th / 4), s) * (camo ? 0.6 : 1)));
      const field = makeField(rng, Math.min(Gx, tw), Math.min(Gy, th), camo ? 3 : 2);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
        idx[y * tw + x] = band(field(x, y, tw, th), count);
      }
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

  /* Test hook: evaluate the noise field at any (possibly out-of-tile) point,
     exactly as renderPattern would build it. Lets the headless tests prove
     the wrap: field(x, y) === field(x + tw, y). */
  function sampleField(spec, tw, th, x, y) {
    const s = clamp01((spec.slider || 0) / 100);
    const rng = mulberry32((spec.seed >>> 0) || 1);
    const camo = (spec.style || "noise") === "camo";
    const oct = (spec.style || "noise") === "checker" ? 1 : (camo ? 3 : 2);
    const Gx = Math.max(2, Math.round(lerp(2.2, Math.max(2, tw / 4), s) * (camo ? 0.6 : 1)));
    const Gy = Math.max(2, Math.round(lerp(2.2, Math.max(2, th / 4), s) * (camo ? 0.6 : 1)));
    const field = makeField(rng, Math.min(Gx, tw), Math.min(Gy, th), oct);
    return field(x, y, tw, th);
  }

  return { mulberry32, materialCount, pickMaterials, renderPattern, sampleField };
})();
