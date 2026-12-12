"use strict";
/* =========================================================
   KNOTWORK — dwarven knotwork pattern generator (v2.14)
   Pure and DOM-free (Node-testable), same contract as EYESORE.

   A pattern is fully described by a spec:
     { seed, density 0..100, detail coarse|medium|fine,
       bandWidth 2..8 (units across the band),
       template band|panel|tsection|cross,
       junctions [{u, dir:'n'|'p'}]  (user-placed branch points),
       junctionNode medallion|flow,
       weave alternate|flat, border cord|line|none,
       symmetry none|mirror }
   render() returns a Uint8Array (tw*th), 0 = background, 1 = strand,
   generated straight at the grid's own resolution (1 px = 1 voxel).

   Model: the skeleton (band + optional branch rects, minus medallion
   holes) is a union of unit cells. Strands run along the unit grid
   LINES inside the union; every lattice vertex where 4 segments are
   open is a crossing/turn decided by the seeded RNG (density =
   how often strands turn instead of crossing). Tracing the pairings
   yields the strands; closed loops and open strands whose ends tuck
   under the border cord (or end plain at a band cut). The weave is
   shown by breaking the under strand at each straight crossing.
   ========================================================= */
const KNOT = (function () {

  const VERSION = "2.14";
  const DEFAULTS = {
    seed: 1, density: 50, detail: "medium", bandWidth: 3,
    template: "band", junctions: [], junctionNode: "medallion",
    weave: "alternate", border: "cord", symmetry: "none",
  };
  const UNIT = { coarse: 32, medium: 24, fine: 16 };
  const TEMPLATES = ["band", "panel", "tsection", "cross"];
  const DETAILS = ["coarse", "medium", "fine"];
  const DIRS = { U: [0, -1], D: [0, 1], L: [-1, 0], R: [1, 0] };
  const OPP = { U: "D", D: "U", L: "R", R: "L" };
  const ALLDIRS = ["U", "D", "L", "R"];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------- spec normalisation (single source of defaults) ---------- */
  function canonical(spec) {
    const s = spec || {};
    const num = (v, dflt) => (v == null || v === "" || isNaN(Number(v))) ? dflt : Number(v);
    const out = {};
    out.seed = Math.max(0, Math.floor(num(s.seed, DEFAULTS.seed))) >>> 0;
    out.density = Math.round(Math.min(100, Math.max(0, num(s.density, DEFAULTS.density))));
    out.detail = DETAILS.includes(s.detail) ? s.detail : DEFAULTS.detail;
    out.bandWidth = Math.round(Math.min(8, Math.max(2, num(s.bandWidth, DEFAULTS.bandWidth))));
    out.template = TEMPLATES.includes(s.template) ? s.template : DEFAULTS.template;
    out.junctions = Array.isArray(s.junctions)
      ? s.junctions.filter(j => j && isFinite(Number(j.u))).map(j => ({
          u: Math.max(0, Math.round(Number(j.u))),
          dir: j.dir === "p" ? "p" : "n",
        }))
      : [];
    out.junctionNode = s.junctionNode === "flow" ? "flow" : DEFAULTS.junctionNode;
    out.weave = s.weave === "flat" ? "flat" : DEFAULTS.weave;
    out.border = ["cord", "line", "none"].includes(s.border) ? s.border : DEFAULTS.border;
    out.symmetry = s.symmetry === "mirror" ? "mirror" : DEFAULTS.symmetry;
    return out;
  }

  /* ---------- render ---------- */
  function render(specIn, tw, th) {
    const spec = canonical(specIn);
    tw = Math.max(1, Math.floor(Number(tw) || 1));
    th = Math.max(1, Math.floor(Number(th) || 1));

    const u = UNIT[spec.detail];
    const nu = Math.max(2, Math.round(tw / u));   // unit columns
    const nv = Math.max(2, Math.round(th / u));   // unit rows
    const sx = tw / nu, sy = th / nv;             // voxels per unit (fractional ok)
    const bw = spec.bandWidth;
    const X = k => Math.round(k * sx);
    const Y = j => Math.round(j * sy);

    const rng = mulberry32(spec.seed || 1);
    const vertical = th >= tw;                    // band runs along the long axis
    const L = vertical ? nv : nu;                 // band length in units
    const c0 = Math.max(0, Math.floor((nu - bw) / 2));   // vertical band start col
    const r0 = Math.max(0, Math.floor((nv - bw) / 2));   // horizontal band start row

    /* ---- skeleton: junction list (template defaults + user + mirrored) ---- */
    const juncs = [];
    const pushJ = (ju, dir) => { if (ju >= 0 && ju <= L - 1) juncs.push({ u: ju, dir }); };
    if (spec.template === "tsection")
      pushJ(vertical ? Math.floor(nv / 2) : Math.floor(nu / 2), vertical ? "p" : "n");
    if (spec.template === "band" || spec.template === "tsection")
      spec.junctions.forEach(j => pushJ(j.u, j.dir));
    if (spec.symmetry === "mirror") {
      const add = [];
      for (const j of juncs) {
        // Left-right symmetry flips the perpendicular coordinate: for a
        // vertical band that is the branch side (dir n<->p, u kept); for a
        // horizontal band it is the anchor column (u -> L-1-u, dir kept).
        const mu = vertical ? j.u : L - 1 - j.u;
        const md = vertical ? (j.dir === "n" ? "p" : "n") : j.dir;
        if (mu !== j.u || md !== j.dir) {
          if (!juncs.some(x => x.u === mu && x.dir === md) &&
              !add.some(x => x.u === mu && x.dir === md)) add.push({ u: mu, dir: md });
        }
      }
      juncs.push(...add);
    }

    /* ---- skeleton rects + medallion holes (unit cells, end-exclusive) ---- */
    const rects = [], holes = [];
    if (spec.template === "panel") rects.push({ i0: 0, j0: 0, i1: nu, j1: nv });
    else if (vertical) rects.push({ i0: c0, j0: 0, i1: c0 + bw, j1: nv });
    else rects.push({ i0: 0, j0: r0, i1: nu, j1: r0 + bw });

    if (spec.template === "cross") {
      if (vertical) { const q = Math.max(0, Math.floor((nv - bw) / 2)); rects.push({ i0: 0, j0: q, i1: nu, j1: q + bw }); }
      else { const q = Math.max(0, Math.floor((nu - bw) / 2)); rects.push({ i0: q, j0: 0, i1: q + bw, j1: nv }); }
    }
    for (const j of juncs) {
      const b0 = j.u - (bw >> 1), b1 = b0 + bw;          // branch width = bw, centered on j.u
      if (vertical) {
        if (j.dir === "n") rects.push({ i0: 0, j0: b0, i1: c0 + 1, j1: b1 });
        else rects.push({ i0: c0 + bw - 1, j0: b0, i1: nu, j1: b1 });
      } else {
        if (j.dir === "n") rects.push({ i0: b0, j0: 0, i1: b1, j1: r0 + 1 });
        else rects.push({ i0: b0, j0: r0 + bw - 1, i1: b1, j1: nv });
      }
    }
    if (spec.junctionNode === "medallion") {
      // hole is one unit smaller than the band and pushed toward the branch,
      // so band material stays connected around every medallion
      const hw = Math.max(2, bw - 1);
      const alongOff = (bw - hw) >> 1;
      for (const j of juncs) {
        const b0 = j.u - (bw >> 1);
        const a0 = b0 + alongOff;                     // hole span along the band axis
        if (vertical) {
          const i0 = j.dir === "n" ? c0
            : j.dir === "p" ? c0 + bw - hw
            : c0 + ((bw - hw) >> 1);
          holes.push({ i0, j0: a0, i1: i0 + hw, j1: a0 + hw });
        } else {
          const j0 = j.dir === "n" ? r0
            : j.dir === "p" ? r0 + bw - hw
            : r0 + ((bw - hw) >> 1);
          holes.push({ i0: a0, j0, i1: a0 + hw, j1: j0 + hw });
        }
      }
      if (spec.template === "cross") {
        const hwC = Math.max(2, bw - 1);
        if (vertical) {
          const q = Math.max(0, Math.floor((nv - bw) / 2));
          holes.push({ i0: c0, j0: q, i1: c0 + hwC, j1: q + hwC });
        } else {
          const q = Math.max(0, Math.floor((nu - bw) / 2));
          holes.push({ i0: q, j0: r0, i1: q + hwC, j1: r0 + hwC });
        }
      } else if (spec.template === "panel") {
        const hwC = Math.max(2, bw - 1);
        holes.push({
          i0: Math.max(0, Math.floor((nu - bw) / 2)) + ((bw - hwC) >> 1),
          i1: Math.max(0, Math.floor((nu - bw) / 2)) + ((bw - hwC) >> 1) + hwC,
          j0: Math.max(0, Math.floor((nv - bw) / 2)) + ((bw - hwC) >> 1),
          j1: Math.max(0, Math.floor((nv - bw) / 2)) + ((bw - hwC) >> 1) + hwC,
        });
      }
    }
    const inRect = (r, i, j) => i >= r.i0 && i < r.i1 && j >= r.j0 && j < r.j1;
    const cellIn = (i, j) =>
      i >= 0 && i < nu && j >= 0 && j < nv &&
      rects.some(r => inRect(r, i, j)) && !holes.some(r => inRect(r, i, j));
    const cellHole = (i, j) => holes.some(r => inRect(r, i, j));

    /* ---- segment grid: 0 closed, 1 open (carries strands), 2 cord (boundary) ---- */
    const vseg = new Uint8Array((nu + 1) * nv);   // V(k,j): line k, y in [j, j+1)
    const hseg = new Uint8Array(nu * (nv + 1));   // H(k,j): line j, x in [k, k+1)
    const vi = (k, j) => k * nv + j;
    const hi = (k, j) => j * nu + k;
    for (let k = 0; k <= nu; k++) for (let j = 0; j < nv; j++) {
      const a = cellIn(k - 1, j), b = cellIn(k, j);
      vseg[vi(k, j)] = a && b ? 1 : (a !== b ? 2 : 0);
    }
    for (let k = 0; k < nu; k++) for (let j = 0; j <= nv; j++) {
      const a = cellIn(k, j - 1), b = cellIn(k, j);
      hseg[hi(k, j)] = a && b ? 1 : (a !== b ? 2 : 0);
    }

    /* ---- vertices ----
       open half-edges: U=V(k,j-1), D=V(k,j), L=H(k-1,j), R=H(k,j).
       |O|==4 interior -> RNG pairing; |O|==2 -> forced pair; |O|==1 -> end. */
    const vkey = (k, j) => j * (nu + 1) + k;
    const verts = new Map();
    for (let j = 0; j <= nv; j++) for (let k = 0; k <= nu; k++) {
      const o = {};
      let n = 0;
      for (const d of ALLDIRS) {
        let seg;
        if (d === "U") seg = j > 0 ? vseg[vi(k, j - 1)] : 0;
        else if (d === "D") seg = j < nv ? vseg[vi(k, j)] : 0;
        else if (d === "L") seg = k > 0 ? hseg[hi(k - 1, j)] : 0;
        else seg = k < nu ? hseg[hi(k, j)] : 0;
        if (seg === 1) { o[d] = true; n++; }
      }
      if (n >= 1) verts.set(vkey(k, j), { k, j, open: o, n, pairing: null, straight: false });
    }

    /* ---- pairings (RNG in scan order; mirror copies left half) ----
       straight: U-D, L-R. turnA: U-R, D-L. turnB: U-L, D-R. */
    const pTurn = 0.15 + 0.007 * spec.density;
    const mirror = spec.symmetry === "mirror";
    for (const v of verts.values()) {
      if (v.n !== 4) {
        if (v.n === 2) {
          const ds = ALLDIRS.filter(d => v.open[d]);
          v.pairing = { [ds[0]]: ds[1], [ds[1]]: ds[0] };
        }
        continue;
      }
      if (mirror && v.k > nu / 2) {
        const m = verts.get(vkey(nu - v.k, v.j));
        if (m && m.pairing) {
          v.pairing = mirrorPairing(m.pairing);
          v.straight = m.straight;
          continue;
        }
      }
      if (mirror && v.k === nu / 2) {           // self-mirrored column: force straight
        v.pairing = { U: "D", D: "U", L: "R", R: "L" };
        v.straight = true;
        continue;
      }
      if (rng() >= pTurn) {
        v.pairing = { U: "D", D: "U", L: "R", R: "L" };
        v.straight = true;
      } else if (rng() < 0.5) {
        v.pairing = { U: "R", R: "U", D: "L", L: "D" };   // turnA
        v.turn4 = true;
      } else {
        v.pairing = { U: "L", L: "U", D: "R", R: "D" };   // turnB
        v.turn4 = true;
      }
    }
    function mirrorPairing(p) {
      const flip = d => (d === "L" ? "R" : d === "R" ? "L" : d);
      const out = {};
      for (const d of ALLDIRS) out[flip(d)] = flip(p[d]);
      return out;
    }

    /* ---- trace strands ---- */
    const visited = new Set();
    const dkey = (k, j, d) => (vkey(k, j) * 4 + ALLDIRS.indexOf(d));
    const strands = [];
    const passes = new Map();                    // crossing vertex -> [{strand, axis}]
    let strandId = 0;
    for (const v of verts.values()) {
      for (const d of ALLDIRS) {
        if (!v.open[d] || visited.has(dkey(v.k, v.j, d))) continue;
        const id = strandId++;
        const phase = rng() < 0.5 ? 0 : 1;
        let visitIdx = 0;
        const pts = [[v.k, v.j]];
        let cv = v, cd = d, loop = false, end = null;
        while (true) {
          visited.add(dkey(cv.k, cv.j, cd));
          const wk = cv.k + DIRS[cd][0], wj = cv.j + DIRS[cd][1];
          const w = verts.get(vkey(wk, wj));
          const a = OPP[cd];
          if (w && w.straight) {
            const axis = (a === "U" || a === "D") ? "v" : "h";
            const claim = ((visitIdx++ & 1) === phase) ? "over" : "under";
            const key = vkey(wk, wj);
            if (!passes.has(key)) passes.set(key, []);
            passes.get(key).push({ strand: id, axis, claim });
          }
          pts.push([wk, wj]);
          if (!w || w.n === 1 || !w.pairing || w.pairing[a] == null) {
            end = { tuck: tuckAt(wk, wj) };
            break;
          }
          const nd = w.pairing[a];
          if (visited.has(dkey(wk, wj, nd))) { loop = true; break; }
          cv = verts.get(vkey(wk, wj)); cd = nd;
        }
        strands.push({ id, pts, loop, end, phase });
      }
    }

    function tuckAt(k, j) {
      for (let di = -1; di <= 0; di++) for (let dj = -1; dj <= 0; dj++)
        if (cellHole(k + di, j + dj)) return true;
      // any adjacent stroked cord segment?
      const segCord = (dir) => {
        let s2;
        if (dir === "U") s2 = j > 0 ? vseg[vi(k, j - 1)] : 0;
        else if (dir === "D") s2 = j < nv ? vseg[vi(k, j)] : 0;
        else if (dir === "L") s2 = k > 0 ? hseg[hi(k - 1, j)] : 0;
        else s2 = k < nu ? hseg[hi(k, j)] : 0;
        return s2 === 2 && cordStroked(dir === "U" || dir === "D" ? "v" : "h");
      };
      return ALLDIRS.some(segCord);
    }
    /* cords parallel to the band axis are stroked (panel strokes all) */
    function cordStroked(axis) {
      if (spec.border === "none") return false;
      if (spec.template === "panel") return true;
      return vertical ? axis === "v" : axis === "h";
    }

    /* ---- paint ---- */
    const idx = new Uint8Array(tw * th);
    const s = Math.max(2, Math.round(u / 2));          // strand stroke width (voxels)
    const h = s >> 1;
    const cordW = spec.border === "line" ? 2 : s;
    const hc = cordW >> 1;
    const tuckGap = spec.border === "line" ? 3 : Math.max(2, Math.round(s * 0.6));
    const cham = Math.max(1, Math.round(s * 0.6));
    /* turn geometry: arms pull back by m from a 4-open turn vertex and a 45°
       bridge joins them; the two turning strands' bridges run parallel with a
       thin diagonal gap — the octagonal corner look of the reference plates */
    const m = h + Math.max(1, Math.round(s * 0.4));
    const set = (x, y, v) => { if (x >= 0 && x < tw && y >= 0 && y < th) idx[y * tw + x] = v; };

    function fillRect(x0, y0, x1, y1, v) {
      for (let y = Math.max(0, y0); y <= Math.min(th - 1, y1); y++)
        for (let x = Math.max(0, x0); x <= Math.min(tw - 1, x1); x++) set(x, y, v);
    }
    function chamfer(ox, oy, qx, qy, c) {
      for (let a = 0; a <= c; a++) for (let b = 0; a + b <= c; b++)
        set(ox + qx * a, oy + qy * b, 0);
    }

    /* border cords first (strand ends tuck against them) */
    if (spec.border !== "none") {
      for (let k = 0; k <= nu; k++) for (let j = 0; j < nv; j++)
        if (vseg[vi(k, j)] === 2 && cordStroked("v"))
          fillRect(X(k) - hc, Y(j), X(k) - hc + cordW - 1, Y(j + 1) - 1, 1);
      for (let k = 0; k < nu; k++) for (let j = 0; j <= nv; j++)
        if (hseg[hi(k, j)] === 2 && cordStroked("h"))
          fillRect(X(k), Y(j) - hc, X(k + 1) - 1, Y(j) - hc + cordW - 1, 1);
    }

    /* strands */
    const isTurn4 = pt => {
      const w = verts.get(vkey(pt[0], pt[1]));
      return !!(w && w.turn4);
    };
    const isCorner2 = pt => {
      const w = verts.get(vkey(pt[0], pt[1]));
      return !!(w && w.n === 2);
    };
    /* 45° bridge connecting a pulled-back arm pair at a turn vertex */
    function bridge(Ax, Ay, Bx, By) {
      const dx = Bx - Ax, dy = By - Ay;
      const len2 = dx * dx + dy * dy;
      const x0 = Math.min(Ax, Bx) - h - 2, x1 = Math.max(Ax, Bx) + h + 2;
      const y0 = Math.min(Ay, By) - h - 2, y1 = Math.max(Ay, By) + h + 2;
      for (let y = Math.max(0, y0); y <= Math.min(th - 1, y1); y++)
        for (let x = Math.max(0, x0); x <= Math.min(tw - 1, x1); x++) {
          const t = Math.max(0, Math.min(1, ((x - Ax) * dx + (y - Ay) * dy) / len2));
          const px = Ax + t * dx, py = Ay + t * dy;
          const ddx = x - px, ddy = y - py;
          if (ddx * ddx + ddy * ddy <= (h + 0.4) * (h + 0.4)) set(x, y, 1);
        }
    }
    for (const st of strands) {
      const pts = st.pts, np = pts.length, segCount = np - 1;
      const segDir = i => [Math.sign(pts[i + 1][0] - pts[i][0]), Math.sign(pts[i + 1][1] - pts[i][1])];
      for (let i = 0; i < segCount; i++) {
        const [pk, pj] = pts[i], [qk, qj] = pts[i + 1];
        const dcur = segDir(i);
        const dprev = (i > 0 || st.loop) ? segDir(i > 0 ? i - 1 : segCount - 1) : null;
        const dnext = (i < segCount - 1 || st.loop) ? segDir(i < segCount - 1 ? i + 1 : 0) : null;
        const turns = (d, e) => d && (d[0] !== e[0] || d[1] !== e[1]);
        const turnAtP = turns(dprev, dcur) && isTurn4(pts[i]);
        const turnAtQ = turns(dnext, dcur) && isTurn4(pts[i + 1]);
        const capStart = !turnAtP && (st.loop || i > 0);
        const isLast = !st.loop && i === segCount - 1;
        const tuck = isLast && st.end && st.end.tuck;
        const capEnd = !turnAtQ && !tuck && (st.loop || i < segCount - 1);
        if (pj === qj) {                                     // horizontal
          const x1 = X(pk), x2 = X(qk), yC = Y(pj);
          const sgn = x2 > x1 ? 1 : -1;
          let a1 = turnAtP ? x1 + sgn * m : x1 - sgn * (capStart ? h : 0);
          let a2 = tuck ? x2 - sgn * (h + tuckGap)
                 : turnAtQ ? x2 - sgn * m
                 : x2 + sgn * (capEnd ? h : 0);
          fillRect(Math.min(a1, a2), yC - h, Math.max(a1, a2), yC - h + s - 1, 1);
        } else {                                             // vertical
          const y1 = Y(pj), y2 = Y(qj), xC = X(pk);
          const sgn = y2 > y1 ? 1 : -1;
          let a1 = turnAtP ? y1 + sgn * m : y1 - sgn * (capStart ? h : 0);
          let a2 = tuck ? y2 - sgn * (h + tuckGap)
                 : turnAtQ ? y2 - sgn * m
                 : y2 + sgn * (capEnd ? h : 0);
          fillRect(xC - h, Math.min(a1, a2), xC - h + s - 1, Math.max(a1, a2), 1);
        }
      }
      /* 45° bridges at turn vertices, chamfers at forced 2-open corners */
      const joints = st.loop ? np - 1 : np;
      for (let i = 0; i < joints; i++) {
        const p = pts[i];
        const doutIdx = st.loop ? (i === np - 1 ? 0 : i) : (i === np - 1 ? null : i);
        const dinIdx = st.loop ? (i === 0 ? segCount - 1 : i - 1) : (i === 0 ? null : i - 1);
        if (dinIdx == null || doutIdx == null) continue;
        const din = segDir(dinIdx), dout = segDir(doutIdx);
        if (din[0] === dout[0] && din[1] === dout[1]) continue;
        if (isTurn4(p)) {
          const cx = X(p[0]), cy = Y(p[1]);
          bridge(cx - din[0] * m, cy - din[1] * m, cx + dout[0] * m, cy + dout[1] * m);
        } else if (isCorner2(p)) {
          const qx = -din[0] - dout[0], qy = -din[1] - dout[1];
          chamfer(X(p[0]) + qx * h, Y(p[1]) + qy * h, qx, qy, cham);
        }
      }
    }

    /* weave breaks: clear the under strand at each straight crossing,
       then re-stroke the over strand through it */
    if (spec.weave === "alternate") {
      const bsHalf = ((s + 2) >> 1);
      const crossKeys = [...passes.keys()].sort((a, b) => a - b);
      for (const key of crossKeys) {
        const entries = passes.get(key);
        const j = Math.floor(key / (nu + 1)), k = key % (nu + 1);
        let overAxis;
        if (mirror) {
          const refK = Math.min(k, nu - k);
          overAxis = ((refK + j) % 2 === 0) ? "v" : "h";
        } else {
          const overEntry = entries.find(e => e.claim === "over") || entries[0];
          overAxis = overEntry.axis;
        }
        const cx = X(k), cy = Y(j);
        fillRect(cx - bsHalf, cy - bsHalf, cx + bsHalf - 1, cy + bsHalf - 1, 0);
        if (overAxis === "v")
          fillRect(cx - h, cy - bsHalf - h, cx - h + s - 1, cy + bsHalf + h - 1, 1);
        else
          fillRect(cx - bsHalf - h, cy - h, cx + bsHalf + h - 1, cy - h + s - 1, 1);
      }
    }

    /* medallion nodes: nested diamonds inscribed in each hole */
    if (spec.junctionNode === "medallion") {
      for (const ho of holes) {
        const cxU = (ho.i0 + ho.i1) / 2, cyU = (ho.j0 + ho.j1) / 2;
        const cx = Math.round(cxU * sx);
        const cy = Math.round(cyU * sy);
        const rx = Math.max(3, ((ho.i1 - ho.i0) / 2) * sx * 0.9);
        const ry = Math.max(3, ((ho.j1 - ho.j0) / 2) * sy * 0.9);
        const sw = s / Math.min(rx, ry);
        const x0 = Math.max(0, Math.floor(cx - rx) - 2), x1 = Math.min(tw - 1, Math.ceil(cx + rx) + 2);
        const y0 = Math.max(0, Math.floor(cy - ry) - 2), y1 = Math.min(th - 1, Math.ceil(cy + ry) + 2);
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const dx = Math.abs(x - cx) / rx, dy = Math.abs(y - cy) / ry;
          const t = dx + dy;
          if (t <= 1 && t >= 1 - sw) set(x, y, 1);                       // outer diamond
          else {
            const ti = t / 0.55;
            if (t <= 0.9 && ti <= 1 && ti >= 1 - sw * 0.6) set(x, y, 1); // inner diamond
          }
        }
      }
    }

    /* mirror symmetry: decisions and skeleton are already mirrored, but
       rasterisation edges (caps, tucks, chamfer tips, axis-centred diamonds)
       can differ by 1px. Overwrite the right half with the mirrored left
       half — exact by construction. */
    if (mirror) {
      for (let y = 0; y < th; y++)
        for (let x = 0; x < tw >> 1; x++)
          idx[y * tw + (tw - 1 - x)] = idx[y * tw + x];
    }

    return idx;
  }

  return { VERSION, canonical, render };
})();
