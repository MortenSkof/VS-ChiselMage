#!/usr/bin/env node
/* Render a voxel grid to shaded preview images (orthographic raycast).
 *
 *   node tools/render-voxels.js voxels.bin header.json outPrefix [views]
 *
 * voxels.bin : Uint8 per voxel, 0 = air, otherwise material id (1..N)
 * header.json: { VX, VY, VZ, palette: { "1": [r,g,b], ... } }
 * views      : comma list, default right,left,front,back,top,bottom,quarter
 *
 * Orthographic raymarch, back-to-front. Normals come from the depth buffer
 * (central differences), shading = material colour * (ambient + diffuse),
 * depth-discontinuity edges darkened. Writes outPrefix-<view>.ppm.
 */
'use strict';
const fs = require('fs');

let shadeDbg = null;
const [, , binPath, hdrPath, outPrefix, viewArg] = process.argv;
const hdr = JSON.parse(fs.readFileSync(hdrPath, 'utf8'));
const vox = new Uint8Array(fs.readFileSync(binPath));
const { VX, VY, VZ } = hdr;
const palette = Object.assign({}, hdr.palette);
if (vox.length !== VX * VY * VZ) throw new Error(`voxel buffer ${vox.length} != ${VX * VY * VZ}`);

const VIEWS = {
  right:  { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] },
  left:   { u: [-1, 0, 0], v: [0, 1, 0], w: [0, 0, -1] },
  front:  { u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] },
  back:   { u: [0, 0, -1], v: [0, 1, 0], w: [-1, 0, 0] },
  top:    { u: [1, 0, 0], v: [0, 0, 1], w: [0, 1, 0] },
  bottom: { u: [1, 0, 0], v: [0, 0, -1], w: [0, -1, 0] },
};

function quarter(yawDeg, pitchDeg) {
  const cy = Math.cos(yawDeg * Math.PI / 180), sy = Math.sin(yawDeg * Math.PI / 180);
  const cp = Math.cos(pitchDeg * Math.PI / 180), sp = Math.sin(pitchDeg * Math.PI / 180);
  // orthonormal basis: u = right, v = up (world -y), w = toward camera; v = u x w
  return { u: [cy, 0, sy], v: [-sp * sy, -cp, sp * cy], w: [-cp * sy, sp, cp * cy] };
}

function buildView(name) {
  if (VIEWS[name]) return VIEWS[name];
  const m = name.match(/^quarter(?:-(\d+)-(\d+))?$/);
  if (m) return quarter(+m[1], +m[2]);
  throw new Error('unknown view ' + name);
}

const PX = 3, SS = 2, BG = [30, 32, 36];

function render(viewName) {
  const V = buildView(viewName);
  const axes = [V.u, V.v, V.w], dim = [VX, VY, VZ];
  const span = new Array(3), los = new Array(3);
  for (let a = 0; a < 3; a++) {
    let lo = 1e9, hi = -1e9;
    for (const cx of [0, VX]) for (const cy of [0, VY]) for (const cz of [0, VZ]) {
      const p = cx * axes[a][0] + cy * axes[a][1] + cz * axes[a][2];
      if (p < lo) lo = p; if (p > hi) hi = p;
    }
    span[a] = Math.ceil(hi - lo) + 1;
    los[a] = lo;
  }
  const W = span[0], H = span[1], NW = span[2];
  const iw = W * PX * SS, ih = H * PX * SS;
  const depth = new Float32Array(iw * ih).fill(Infinity);
  const col = new Float32Array(iw * ih * 3);
  const hit = new Uint8Array(iw * ih);

  // one ray per supersample pixel; downsample averages SS^2 of them per output pixel
  // uC/vC must stay inside [0, span): i runs over span*PX*SS supersamples, so the
  // denominator is PX*SS (was /PX -> rays covered SSx the box, model in the corner)
  for (let j = 0; j < ih; j++) {
    const vC = (j + 0.5) / (PX * SS);
    for (let i = 0; i < iw; i++) {
      const uC = (i + 0.5) / (PX * SS);
        // P = (uC+lo_u)u + (vC+lo_v)v + (tFar+lo_w)w, tFar = far end of the depth span
        let x = (uC + los[0]) * V.u[0] + (vC + los[1]) * V.v[0] + (NW - 1 + los[2]) * V.w[0];
        let y = (uC + los[0]) * V.u[1] + (vC + los[1]) * V.v[1] + (NW - 1 + los[2]) * V.w[1];
        let z = (uC + los[0]) * V.u[2] + (vC + los[1]) * V.v[2] + (NW - 1 + los[2]) * V.w[2];
        const dx = -V.w[0], dy = -V.w[1], dz = -V.w[2];
        const steps = NW + 2;   // projected depth span: rays must cross the whole box
        for (let st = 0; st < steps; st++) {
          const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z);
          if (cx >= 0 && cy >= 0 && cz >= 0 && cx < VX && cy < VY && cz < VZ) {
            const m = vox[(cy * VX + cx) * VZ + cz];
            if (m) {
              const idx = j * iw + i, d = st;
              if (d < depth[idx]) { depth[idx] = d; hit[idx] = 1; }
              const c = palette[m] || [255, 0, 255];
              col[idx * 3] += c[0]; col[idx * 3 + 1] += c[1]; col[idx * 3 + 2] += c[2];
              break;
            }
          }
          x += dx; y += dy; z += dz;
        }
    }
  }
  // downsample
  const W2 = W * PX, H2 = H * PX;
  const d2 = new Float32Array(W2 * H2).fill(Infinity);
  const c2 = new Float32Array(W2 * H2 * 3);
  const nHit = new Uint8Array(W2 * H2), nSS = SS * SS;
  for (let j = 0; j < H2; j++) for (let i = 0; i < W2; i++) {
    let dsum = 0, n = 0;
    const cs = [0, 0, 0];
    for (let t2 = 0; t2 < SS; t2++) for (let s2 = 0; s2 < SS; s2++) {
      const idx = (j * SS + t2) * iw + i * SS + s2;
      if (hit[idx]) {
        dsum += depth[idx]; n++;
        cs[0] += col[idx * 3]; cs[1] += col[idx * 3 + 1]; cs[2] += col[idx * 3 + 2];
      }
    }
    const o = j * W2 + i;
    if (n) {
      d2[o] = dsum / n; nHit[o] = n === nSS ? 2 : 1;
      const f = 1 / n;
      c2[o * 3] = cs[0] * f; c2[o * 3 + 1] = cs[1] * f; c2[o * 3 + 2] = cs[2] * f;
    }
  }
  // shade
  if (process.env.DBG) {
    let hits = 0, dmin = 1e9, dmax = -1;
    for (let i = 0; i < d2.length; i++) if (nHit[i]) { hits++; if (d2[i] < dmin) dmin = d2[i]; if (d2[i] > dmax) dmax = d2[i]; }
    console.error(`DBG ${viewName}: W=${W} H=${H} NW=${NW} los=${los} span=${span} hits=${hits}/${W2 * H2} depth ${dmin}..${dmax}`);
  }
  const img = Buffer.alloc(W2 * H2 * 3);
  // light in view space: from upper-left, toward the camera (n ~ +w faces camera)
  const L = (() => { const l = [-0.38, -0.55, 0.74], m = Math.hypot(...l); return l.map(v => v / m); })();
  for (let j = 0; j < H2; j++) for (let i = 0; i < W2; i++) {
    const o = j * W2 + i, o3 = o * 3;
    let r = BG[0], g = BG[1], b = BG[2], dbgLam = 0;
    if (nHit[o]) {
      const d0 = d2[o];
      const get = (a, bb) => (a < 0 || bb < 0 || a >= W2 || bb >= H2) ? Infinity : d2[bb * W2 + a];
      const fin = a => a === Infinity ? d0 : a;
      const gx = fin(get(i - 1, j)) - fin(get(i + 1, j));
      const gy = fin(get(i, j - 1)) - fin(get(i, j + 1));
      const nx = gx, ny = -gy, nz = 2.4;
      const nm = Math.hypot(nx, ny, nz);
      let lam = 0.58 + 0.55 * Math.max(0, (nx * L[0] + ny * L[1] + nz * L[2]) / nm);
      const e = Math.abs(fin(get(i - 1, j)) - fin(get(i + 1, j))) +
                Math.abs(fin(get(i, j - 1)) - fin(get(i, j + 1)));
      lam *= Math.max(0.4, 1 - e * 0.045);
      dbgLam = lam;
      // colour from the downsampled average; partial pixels blend toward bg
      const cov = nHit[o] === 2 ? 1 : 1 - 0.55;   // partial: pull toward bg
      r = c2[o3] * lam * cov + BG[0] * (1 - cov);
      g = c2[o3 + 1] * lam * cov + BG[1] * (1 - cov);
      b = c2[o3 + 2] * lam * cov + BG[2] * (1 - cov);
    }
    img[o3] = Math.min(255, r); img[o3 + 1] = Math.min(255, g); img[o3 + 2] = Math.min(255, b);
    if (process.env.DBG2) {
      if (!shadeDbg) shadeDbg = { over: 0, lamMin: 9, lamMax: -9, lamSum: 0, c2max: [0, 0, 0], n: 0, lamList: [] };
      shadeDbg.n++;
      if (r > 250 && g > 250 && b > 250) shadeDbg.over++;
      if (dbgLam > 0) {
        if (dbgLam < shadeDbg.lamMin) shadeDbg.lamMin = dbgLam;
        if (dbgLam > shadeDbg.lamMax) shadeDbg.lamMax = dbgLam;
        shadeDbg.lamSum += dbgLam;
        if (shadeDbg.lamList.length < 400) shadeDbg.lamList.push(+dbgLam.toFixed(2));
      }
      for (let q = 0; q < 3; q++) if (c2[o3 + q] > shadeDbg.c2max[q]) shadeDbg.c2max[q] = c2[o3 + q];
    }
  }
  if (process.env.DBG2 && shadeDbg) {
    console.error(`DBG2 ${viewName}: n=${shadeDbg.n} over255=${shadeDbg.over} lam ${shadeDbg.lamMin.toFixed(2)}..${(shadeDbg.lamSum / shadeDbg.n).toFixed(2)}..${shadeDbg.lamMax.toFixed(2)} c2max=${shadeDbg.c2max}`);
    console.error('  lam sample:', shadeDbg.lamList.slice(0, 60).join(' '));
  }
  const file = `${outPrefix}-${viewName}`;
  fs.writeFileSync(file + '.ppm', Buffer.concat([Buffer.from(`P6\n${W2} ${H2}\n255\n`), img]));
  console.log(`${file}.ppm ${W2}x${H2}`);
}

const views = (viewArg || 'right,left,front,back,top,bottom,quarter').split(',').filter(Boolean);
for (const v of views) render(v);
