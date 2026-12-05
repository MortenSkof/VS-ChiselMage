'use strict';
/* editor.js — ALttP terrain patch editor (local spike, no GitHub dependency).
 *
 * Data model (all in BUILD space = artwork-canonical, matches heights.bin):
 *   baseline  Uint8Array(1024*1024)  final generator heights, 1..104 voxels
 *   chunk     4x4 grid, each 256x256 columns (16x16 chiseled blocks)
 *   patch     absolute height override per painted column + notes;
 *             untouched columns stay byte-identical to baseline at merge.
 *
 * Brush units: tiers L0..L7 stamp the canonical terrace height
 *   TBASE=4, TSTEP=13  ->  4,17,30,43,56,69,82,95
 * fine brush paints raw voxel heights 0..104 (or +/- delta).
 *
 * Persistence: File System Access API writes into the picked workspace dir
 *   patches/chunk-<r>-<c>.json + patches/status.json   (debounced auto-save)
 * Fallback (no FS access / declined): IndexedDB + manual import/export.
 */
const C = 1024;                 // full map columns per axis
const CH = 256;                 // chunk columns per axis
const NCHUNK = 4;               // 4x4 chunks
const VMAX = 104;
const TBASE = 4, TSTEP = 13;
const TIER_H = [0, 1, 2, 3, 4, 5, 6, 7].map(t => TBASE + TSTEP * t);
const TIER_NAMES = [
  'L0 deep water', 'L1 swamp/shallow', 'L2 base valley', 'L3 plateaus',
  'L4 desert basin', 'L5 Zora gorge', 'L6 lower Death Mtn', 'L7 summit'];
const STATES = ['todo', 'painting', 'awaiting-render', 'merged'];
const SENTINEL = 255;           // "no tag" in tag byte arrays

/* ------------------------------------------------------------- state */
const S = {
  baseline: null,               // Uint8Array(C*C), from heights.bin
  overlayImg: null,             // Image of pv-top.png (build space) or null
  overlayAlpha: 0,
  cur: '0,0',                   // selected chunk key
  chunks: new Map(),            // key -> chunk record
  tool: { mode: 'tier', tier: 2, fineValue: 30, fineDelta: 0, fineMode: 'abs',
          size: 12, tag: SENTINEL, value: TIER_H[2] },
  view: { scale: 0, vx: 0, vy: 0 },   // chunk-canvas zoom/pan (0 = fit)
  cursor: null,                       // column coords under pointer (brush ring)
  grad: null,                         // gradient drag state {ax,ay,bx,by,a}
  poly: null,                         // open polygon {pts:[[x,y],...]}
  magnet: true,                       // snap poly vertices to artwork edges
  edgeMap: null,                      // Uint8Array edge px of the overlay (edgeW*edgeH)
  edgeW: 0, edgeH: 0,
  dirHandle: null,              // FS Access API workspace dir
  dirty: new Set(),             // chunk keys needing save
  statusDirty: false,
  undo: [],                     // per-chunk undo stack (stacks live on chunk rec)
  showBaseline: true,
};

function chunkRec(key, create) {
  let r = S.chunks.get(key);
  if (!r && create) {
    r = { key, heights: null, mask: null, notes: '', state: 'todo',
          undo: [], redo: [], loaded: false };
    S.chunks.set(key, r);
  }
  return r;
}
function chunkKeyOf(px, py) {   // px,py: full-map column coords
  return Math.floor(py / CH) + ',' + Math.floor(px / CH);
}
function chunkOrigin(key) { const [r, c] = key.split(',').map(Number); return [c * CH, r * CH]; }

/* ------------------------------------------------------------- color ramp */
/* hypsometric-ish ramp keyed by voxel height (0..104): deep water -> grass ->
   field -> hills -> mountain -> snow. Matches the generator's band spirit. */
const RAMP = [
  [0.00, 24, 56, 120],   // deep water (L0=4 -> t=.038 stays blue)
  [0.05, 36, 74, 138],   // water hold
  [0.12, 58, 160, 92],   // shore
  [0.18, 76, 156, 62],   // grass
  [0.28, 109, 181, 38],  // field (L2=30 -> t=.29)
  [0.45, 138, 122, 64],  // hills
  [0.65, 125, 92, 49],   // high hills
  [0.80, 109, 109, 109], // mountain
  [0.92, 171, 171, 171], // grey peak
  [1.00, 228, 228, 228], // snow
];
function rampColor(h) {
  const t = Math.max(0, Math.min(1, h / VMAX));
  for (let i = 1; i < RAMP.length; i++) {
    if (t <= RAMP[i][0]) {
      const a = RAMP[i - 1], b = RAMP[i];
      const f = (t - a[0]) / (b[0] - a[0] || 1);
      return [a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2]), a[3] + f * (b[3] - a[3])];
    }
  }
  return RAMP[RAMP.length - 1].slice(1);
}
function tierOfHeight(h) {
  let best = 0, bd = 1e9;
  for (let t = 0; t < 8; t++) { const d = Math.abs(h - TIER_H[t]); if (d < bd) { bd = d; best = t; } }
  return best;
}

/* --------------------------------------------------------- persistence */
function b64enc(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000)
    s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64dec(str) {
  const s = atob(str), u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

const idb = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => {
      const rq = indexedDB.open('terrain-editor', 2);
      rq.onupgradeneeded = () => {
        const d = rq.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('patches')) d.createObjectStore('patches');
      };
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
    return this.db;
  },
  async put(store, key, val) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const tx = d.transaction(store, 'readwrite');
      tx.objectStore(store).put(val, key);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  },
  async get(store, key) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const rq = d.transaction(store).objectStore(store).get(key);
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  },
  async keys(store) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const rq = d.transaction(store).objectStore(store).getAllKeys();
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  },
};

async function savePatch(key) {
  const r = chunkRec(key);
  if (!r || !r.loaded) return;
  const [row, col] = key.split(',').map(Number);
  const obj = {
    version: 1, row, col, C: CH, VMAX,
    state: r.state, notes: r.notes,
    savedAt: new Date().toISOString(),
    paintedColumns: r.mask ? r.mask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0,
    heights: r.heights ? b64enc(r.heights) : null,   // absolute heights, build space
    mask: r.mask ? b64enc(r.mask) : null,            // 1 = painted (override)
  };
  if (S.dirHandle) {
    try {
      const pdir = await S.dirHandle.getDirectoryHandle('patches', { create: true });
      const fh = await pdir.getFileHandle(`chunk-${row}-${col}.json`, { create: true });
      const w = await fh.createWritable();
      await w.write(JSON.stringify(obj));
      await w.close();
    } catch (e) { console.error('save failed', e); toast('save failed: ' + e.message); }
  }
  await idb.put('patches', key, JSON.stringify(obj));
  r.dirtySaved = true;
}

async function saveStatus() {
  const st = { version: 1, savedAt: new Date().toISOString(), chunks: {} };
  for (const [key, r] of S.chunks)
    st.chunks[key] = { state: r.state, notes: r.notes };
  const txt = JSON.stringify(st, null, 1);
  if (S.dirHandle) {
    try {
      const pdir = await S.dirHandle.getDirectoryHandle('patches', { create: true });
      const fh = await pdir.getFileHandle('status.json', { create: true });
      const w = await fh.createWritable();
      await w.write(txt); await w.close();
    } catch (e) { console.error('status save failed', e); }
  }
  await idb.put('kv', 'status', txt);
  S.statusDirty = false;
}

async function loadPatchFromObj(key, obj, merge) {
  const cur = S.chunks.get(key);
  if (merge && cur && cur.loaded) {
    // never regress: the dir must not silently overwrite richer in-memory work
    const curPainted = cur.mask ? cur.mask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0;
    const objPainted = obj.paintedColumns || 0;
    if (objPainted < curPainted) return;                     // dir is older work
    if (objPainted <= curPainted && !(obj.notes || '').trim() && (cur.notes || '').trim()) {
      obj = Object.assign({}, obj, { notes: cur.notes, state: cur.state });  // keep memory notes
    }
  }
  const r = chunkRec(key, true);
  r.heights = obj.heights ? b64dec(obj.heights) : null;
  r.mask = obj.mask ? b64dec(obj.mask) : null;
  r.notes = obj.notes || '';
  r.state = obj.state || (r.mask && r.mask.some(v => v) ? 'painting' : 'todo');
  r.loaded = true;
  r.paintedFromDisk = obj.paintedColumns || 0;
}

async function loadStatusObj(obj, merge) {
  if (!obj || !obj.chunks) return;
  for (const [key, st] of Object.entries(obj.chunks)) {
    const cur = S.chunks.get(key);
    // a note typed in memory beats an empty note from disk, always
    if (merge && cur && (cur.notes || '').trim() && !(st.notes || '').trim()) continue;
    const r = chunkRec(key, true);
    r.state = st.state || 'todo';
    r.notes = st.notes || '';
  }
}

/* ---------------------------------------------------------- workspace */
async function pickWorkspace() {
  if (!window.showDirectoryPicker) { toast('no File System Access API — using fallback'); return; }
  try {
    S.dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await idb.put('kv', 'dirHandle', S.dirHandle);
    await loadWorkspaceFromDir();
  } catch (e) { if (e.name !== 'AbortError') { console.error(e); toast(e.message); } }
}

async function loadWorkspaceFromDir() {
  // persist current memory to IndexedDB BEFORE the dir read — a folder pick
  // must never be able to destroy unsaved work (notes typed moments ago)
  await flushAll();
  let baseline = null;
  try {
    const fh = await S.dirHandle.getFileHandle('zelda-alttp-map-64-heights.bin');
    baseline = new Uint8Array(await (await fh.getFile()).arrayBuffer());
  } catch (e) { /* fall through to overlay try */ }
  if (baseline) { setBaseline(baseline, 'workspace'); }
  else toast('heights.bin not found in picked folder — load it via the file button');
  try {
    const fh = await S.dirHandle.getFileHandle('artwork-1024.png');
    await setOverlay(URL.createObjectURL(await fh.getFile()));
  } catch (e) { /* optional */ }
  // patches + status
  try {
    const pdir = await S.dirHandle.getDirectoryHandle('patches');
    try {
      const fh = await pdir.getFileHandle('status.json');
      await loadStatusObj(JSON.parse(await (await fh.getFile()).text()), true);
    } catch (e) { /* fresh */ }
    for (let r = 0; r < NCHUNK; r++) for (let c = 0; c < NCHUNK; c++) {
      const key = r + ',' + c;
      try {
        const fh = await pdir.getFileHandle(`chunk-${r}-${c}.json`);
        const obj = JSON.parse(await (await fh.getFile()).text());
        if (obj.version === 1) await loadPatchFromObj(key, obj, true);
      } catch (e) { /* chunk not saved yet */ }
    }
  } catch (e) { /* no patches dir yet */ }
  renderAll();
  toast('workspace connected: ' + S.dirHandle.name);
}

async function setBaseline(u8, from) {
  if (u8.length !== C * C) { toast(`bad baseline: ${u8.length} != ${C * C}`); return; }
  S.baseline = u8;
  await idb.put('kv', 'baseline', u8);
  document.getElementById('baselineSrc').textContent = from;
  renderAll();
}
async function setOverlay(url) {
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  S.overlayImg = img;
  computeEdgeMap();
}
/* edge map: luminance gradient > threshold, once per overlay load. Snap targets
 * for the poly magnet (coastlines, region borders — any strong artwork edge). */
function computeEdgeMap() {
  const img = S.overlayImg;
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const cv = document.createElement('canvas'); cv.width = iw; cv.height = ih;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, 0, 0);
  const d = cx.getImageData(0, 0, iw, ih).data;
  const lum = new Float32Array(iw * ih);
  for (let i = 0, j = 0; i < lum.length; i++, j += 4)
    lum[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  const m = new Uint8Array(iw * ih);
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) {
    const i = y * iw + x;
    if (x && Math.abs(lum[i] - lum[i - 1]) > 60) m[i] = 1;
    else if (y && Math.abs(lum[i] - lum[i - iw]) > 60) m[i] = 1;
  }
  S.edgeMap = m; S.edgeW = iw; S.edgeH = ih;
}
/* nearest artwork edge within ~10 px screen radius -> snapped col (full-map
 * coords, float) or null. Works for ANY overlay size: map coords are converted
 * to image px (the overlay's whole image spans the full map, same as the
 * drawChunk source-rect convention) and back — so the 4096x4352 original snaps
 * identically to artwork-1024.png instead of teleporting vertices off-chunk.
 * excludeMap: existing poly vertices in FULL-MAP coords (a new vertex must
 * never snap onto one — two clicks collapsing onto the same edge pixel
 * instantly self-close the polygon). */
function magnetSnap(fmx, fmy, excludeMap) {
  if (!S.magnet || !S.edgeMap) return null;
  const sx = S.edgeW / C, sy = S.edgeH / C;
  const radMap = Math.max(1, Math.round(10 / viewScale()));
  const ix = fmx * sx, iy = fmy * sy;
  const irad = Math.max(1, Math.round(radMap * sx));
  const exImg = excludeMap ? excludeMap.map(p => [p[0] * sx, p[1] * sy]) : null;
  let best = null, bd = irad * irad;
  const x0 = Math.max(0, Math.floor(ix - irad)), x1 = Math.min(S.edgeW - 1, Math.ceil(ix + irad));
  const y0 = Math.max(0, Math.floor(iy - irad)), y1 = Math.min(S.edgeH - 1, Math.ceil(iy + irad));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!S.edgeMap[y * S.edgeW + x]) continue;
    if (exImg && exImg.some(p => Math.abs(p[0] - x) < 2 * sx && Math.abs(p[1] - y) < 2 * sy)) continue;
    const d = (x - ix) * (x - ix) + (y - iy) * (y - iy);
    if (d <= bd) { bd = d; best = [x, y]; }   // <= : an edge at exactly the radius counts
  }
  return best ? [best[0] / sx, best[1] / sy] : null;
}

/* auto-save loop: flush dirty chunk patches + status */
if (typeof document !== 'undefined') setInterval(() => {
  const keys = [...S.dirty]; S.dirty.clear();
  for (const k of keys) savePatch(k).catch(console.error);
  if (S.statusDirty) saveStatus().catch(console.error);
}, 1000);

/* ------------------------------------------------------------- editing */
function ensureChunk(key) {
  const r = chunkRec(key, true);
  if (r.loaded || !S.baseline) return r;
  const [ox, oy] = chunkOrigin(key);
  r.heights = new Uint8Array(CH * CH);
  r.mask = new Uint8Array(CH * CH);
  for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++)
    r.heights[y * CH + x] = S.baseline[(oy + y) * C + ox + x];
  r.loaded = true;
  return r;
}
function baselineAt(key) {
  const r = chunkRec(key, true);
  if (r.baselineCache) return r.baselineCache;
  const [ox, oy] = chunkOrigin(key);
  const b = new Uint8Array(CH * CH);
  for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++)
    b[y * CH + x] = S.baseline ? S.baseline[(oy + y) * C + ox + x] : 0;
  r.baselineCache = b;
  return b;
}

function pushUndo(r) {
  r.undo.push({ heights: r.heights.slice(), mask: r.mask.slice() });
  if (r.undo.length > 40) r.undo.shift();
  r.redo.length = 0;
}
function doUndo() {
  const r = chunkRec(S.cur);
  if (!r || !r.undo.length) return;
  r.redo.push({ heights: r.heights.slice(), mask: r.mask.slice() });
  const u = r.undo.pop();
  r.heights = u.heights; r.mask = u.mask;
  markDirty(r.key); drawChunk(); drawIsoSoon();
}
function doRedo() {
  const r = chunkRec(S.cur);
  if (!r || !r.redo.length) return;
  r.undo.push({ heights: r.heights.slice(), mask: r.mask.slice() });
  const u = r.redo.pop();
  r.heights = u.heights; r.mask = u.mask;
  markDirty(r.key); drawChunk(); drawIsoSoon();
}
function markDirty(key) {
  const r = chunkRec(key);
  S.dirty.add(key);
  if (r.state === 'todo') { r.state = 'painting'; S.statusDirty = true; }
  updateBoard();
  updateInspector();
}

/* stroke application: cx,cy in chunk-local column coords */
function applyBrush(r, cx, cy) {
  const sz = S.tool.size, rad = sz / 2;
  const t = S.tool;
  const changed = [];
  for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
    if (dx * dx + dy * dy > rad * rad) continue;
    const x = cx + dx, y = cy + dy;
    if (x < 0 || y < 0 || x >= CH || y >= CH) continue;
    const k = y * CH + x;
    const before = r.heights[k];
    if (t.mode === 'erase') {
      r.mask[k] = 0;
      r.heights[k] = baselineAt(r.key)[k];
    } else if (t.mode === 'tier') {
      r.heights[k] = TIER_H[t.tier];
      r.mask[k] = 1;
    } else if (t.mode === 'fine') {
      const base = baselineAt(r.key)[k];
      r.heights[k] = t.fineMode === 'abs'
        ? t.fineValue
        : Math.max(1, Math.min(VMAX, (r.mask[k] ? before : base) + t.fineDelta));
      r.mask[k] = 1;
    }
    if (r.heights[k] !== before) changed.push(k);
  }
  return changed.length;
}

/* ================= browser-only section (guarded for node tests) ========= */
if (typeof document === 'undefined') {
  module.exports = { C, CH, NCHUNK, VMAX, TIER_H, rampColor, tierOfHeight, b64enc, b64dec };
} else {

/* ------------------------------------------------------------- drawing */
const chunkCv = document.getElementById('chunkCanvas');
const chunkCtx = chunkCv.getContext('2d', { alpha: false });
const buf = document.createElement('canvas'); buf.width = buf.height = CH;
const bufCtx = buf.getContext('2d', { alpha: false });
const bufImg = bufCtx.createImageData(CH, CH);

/* view transform: scale = device px per column (0 = fit); vx/vy = chunk-local
 * column coords at the canvas top-left. Wheel zooms at the cursor, middle or
 * right drag (or Alt+drag) pans, arrows pan, +/fit buttons in the UI. */
function viewScale() { return S.view.scale || chunkCv.width / CH; }
function viewW() { return chunkCv.width / viewScale(); }   // visible columns (square canvas)
function clampView() {
  const max = Math.max(0, CH - viewW());
  S.view.vx = Math.max(0, Math.min(max, S.view.vx));
  S.view.vy = Math.max(0, Math.min(max, S.view.vy));
}
function resetView() { S.view.scale = 0; S.view.vx = 0; S.view.vy = 0; }
function zoomAt(factor, axCss, ayCss) {
  const rect = chunkCv.getBoundingClientRect();
  const old = viewScale();
  const ns = Math.max(chunkCv.width / CH, Math.min(24, old * factor));
  if (ns === old) { clampView(); drawChunk(); return; }
  const ax = (axCss !== undefined ? axCss : rect.width / 2) / rect.width * viewW();
  const ay = (ayCss !== undefined ? ayCss : rect.width / 2) / rect.width * viewW();
  S.view.vx = ax - (ax - S.view.vx) * old / ns;
  S.view.vy = ay - (ay - S.view.vy) * old / ns;
  S.view.scale = ns;
  clampView(); drawChunk();
}

function fillBuf(key) {
  const r = chunkRec(key);
  const base = baselineAt(key);
  const d = bufImg.data;
  for (let y = 0; y < CH; y++) for (let x = 0; x < CH; x++) {
    const k = y * CH + x;
    const h = r && r.loaded ? r.heights[k] : base[k];
    const [cr, cg, cb] = rampColor(h);
    let o = k * 4;
    if (r && r.loaded && r.mask[k]) { d[o] = cr; d[o + 1] = cg; d[o + 2] = cb; d[o + 3] = 255; }
    else {
      const dim = S.showBaseline ? 0.75 : 1;
      d[o] = cr * dim; d[o + 1] = cg * dim; d[o + 2] = cb * dim; d[o + 3] = 255;
    }
  }
  bufCtx.putImageData(bufImg, 0, 0);
}

function drawChunk() {
  fillBuf(S.cur);
  chunkCtx.imageSmoothingEnabled = false;
  const s = viewScale();
  const vw = chunkCv.width / s, vx = S.view.vx, vy = S.view.vy;
  chunkCtx.clearRect(0, 0, chunkCv.width, chunkCv.height);
  chunkCtx.drawImage(buf, vx, vy, vw, vw, 0, 0, chunkCv.width, chunkCv.height);
  if (S.overlayImg && S.overlayAlpha > 0.01) {
    const [ox, oy] = chunkOrigin(S.cur);
    const iw = S.overlayImg.naturalWidth, ih = S.overlayImg.naturalHeight;
    chunkCtx.save();
    chunkCtx.globalAlpha = S.overlayAlpha;
    chunkCtx.drawImage(S.overlayImg,
      (ox + vx) * iw / C, (oy + vy) * ih / C, vw * iw / C, vw * ih / C,
      0, 0, chunkCv.width, chunkCv.height);
    chunkCtx.restore();
  }
  if (S.grad) {   // gradient preview: dashed span + end heights
    const g = S.grad;
    const x0 = (g.ax + 0.5 - vx) * s, y0 = (g.ay + 0.5 - vy) * s;
    const x1 = (g.bx + 0.5 - vx) * s, y1 = (g.by + 0.5 - vy) * s;
    chunkCtx.strokeStyle = '#ffd23a';
    chunkCtx.lineWidth = 2;
    chunkCtx.setLineDash([6, 4]);
    chunkCtx.beginPath(); chunkCtx.moveTo(x0, y0); chunkCtx.lineTo(x1, y1); chunkCtx.stroke();
    chunkCtx.setLineDash([]);
    chunkCtx.fillStyle = '#ffd23a';
    chunkCtx.font = '12px system-ui';
    chunkCtx.fillText(String(g.a), x0 + 6, y0 - 6);
    chunkCtx.fillText(String(gradEndVal()), x1 + 6, y1 - 6);
  }
  if (S.poly && S.poly.pts.length) {   // polygon preview: translucent fill + edges + vertices
    const pts = S.poly.pts;
    const toPx = (p) => [(p[0] + 0.5 - vx) * s, (p[1] + 0.5 - vy) * s];
    chunkCtx.save();
    chunkCtx.globalAlpha = 0.3;
    chunkCtx.fillStyle = '#ffd23a';
    chunkCtx.beginPath();
    pts.forEach((p, i) => { const [px, py] = toPx(p); i ? chunkCtx.lineTo(px, py) : chunkCtx.moveTo(px, py); });
    if (S.cursor) { const [px, py] = toPx(S.magnet && S.snap ? S.snap : S.cursor); chunkCtx.lineTo(px, py); }
    chunkCtx.closePath(); chunkCtx.fill();
    chunkCtx.restore();
    chunkCtx.strokeStyle = '#ffd23a';
    chunkCtx.lineWidth = 1.5;
    chunkCtx.setLineDash([5, 3]);
    chunkCtx.beginPath();
    pts.forEach((p, i) => { const [px, py] = toPx(p); i ? chunkCtx.lineTo(px, py) : chunkCtx.moveTo(px, py); });
    if (S.cursor) { const [px, py] = toPx(S.magnet && S.snap ? S.snap : S.cursor); chunkCtx.lineTo(px, py); }
    chunkCtx.stroke();
    chunkCtx.setLineDash([]);
    if (S.magnet && S.snap) {   // snap target marker: white circle at the edge point
      const [sx, sy] = toPx(S.snap);
      chunkCtx.strokeStyle = '#ffffff';
      chunkCtx.lineWidth = 1.5;
      chunkCtx.beginPath(); chunkCtx.arc(sx, sy, 5, 0, 7); chunkCtx.stroke();
    }
    pts.forEach((p, i) => {
      const [px, py] = toPx(p);
      chunkCtx.fillStyle = i === 0 ? '#ffffff' : '#ffd23a';
      chunkCtx.beginPath(); chunkCtx.arc(px, py, 3.5, 0, 7); chunkCtx.fill();
    });
  }
  if (S.cursor && !S.grad && !S.poly) {   // brush footprint ring
    const cx = (S.cursor[0] + 0.5 - vx) * s, cy = (S.cursor[1] + 0.5 - vy) * s;
    chunkCtx.strokeStyle = 'rgba(255,255,255,.85)';
    chunkCtx.lineWidth = 1;
    chunkCtx.beginPath();
    chunkCtx.arc(cx, cy, Math.max(2, S.tool.size / 2 * s), 0, 7);
    chunkCtx.stroke();
  }
  const zl = document.getElementById('zoomLabel');
  if (zl) zl.textContent = Math.round(100 * s / (chunkCv.width / CH)) + '%';
}

/* -------------------------------------------------------- iso preview */
const isoCv = document.getElementById('isoCanvas');
const isoCtx = isoCv.getContext('2d', { alpha: true });
let isoTimer = null, isoBusy = false;
function drawIsoSoon() { clearTimeout(isoTimer); isoTimer = setTimeout(renderIso, 350); }

function renderIso() {
  const r = chunkRec(S.cur);
  if (!r || !r.loaded || isoBusy) return;
  isoBusy = true;
  const SW = 3, SH = 1.5, VS = 1.6;             // column half-width, row depth, voxel height px
  const W = (2 * CH) * SW, H = (2 * CH) * SH + VMAX * VS;
  if (isoCv.width !== W) { isoCv.width = W; isoCv.height = H; }
  isoCtx.clearRect(0, 0, W, H);
  const X0 = W / 2, Y0 = 8;
  const sx = (x, z) => X0 + (x - z) * SW;
  const sy = (x, z, h) => Y0 + (x + z) * SH - h * VS;
  const base = baselineAt(S.cur);
  const Hc = r.heights;
  for (let d = 0; d <= 2 * CH - 2; d++) {
    for (let x = Math.max(0, d - CH + 1); x <= Math.min(CH - 1, d); x++) {
      const z = d - x;
      const k = z * CH + x;
      const h = Hc[k];
      const painted = r.mask[k];
      const [cr, cg, cb] = rampColor(h);
      const px = sx(x, z), py = sy(x, z, h);
      // top face (2:1 diamond, SW wide, SH/2 tall)
      isoCtx.fillStyle = rgbStr(cr, cg, cb);
      isoCtx.beginPath();
      isoCtx.moveTo(px, py);
      isoCtx.lineTo(px + SW, py + SH);
      isoCtx.lineTo(px, py + 2 * SH);
      isoCtx.lineTo(px - SW, py + SH);
      isoCtx.closePath();
      isoCtx.fill();
      if (painted) {
        isoCtx.strokeStyle = 'rgba(255,210,80,0.55)';
        isoCtx.lineWidth = 0.5;
        isoCtx.stroke();
      }
      // side faces down to neighbour height (neighbours drawn later cover the rest)
      const nx = x + 1 < CH ? Hc[k + 1] : 0;        // face toward +x (screen right)
      const nz = z + 1 < CH ? Hc[k + CH] : 0;       // face toward +z (screen left)
      if (nx < h) {
        isoCtx.fillStyle = rgbStr(cr * 0.72, cg * 0.72, cb * 0.72);
        quad(px + SW, py + SH, px + SW, py + SH + (h - nx) * VS,
             px, py + 2 * SH + (h - nx) * VS, px, py + 2 * SH);
      }
      if (nz < h) {
        isoCtx.fillStyle = rgbStr(cr * 0.55, cg * 0.55, cb * 0.55);
        quad(px - SW, py + SH, px - SW, py + SH + (h - nz) * VS,
             px, py + 2 * SH + (h - nz) * VS, px, py + 2 * SH);
      }
    }
  }
  isoBusy = false;
}
function rgbStr(r, g, b) {
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}
function quad(x1, y1, x2, y2, x3, y3, x4, y4) {
  isoCtx.beginPath();
  isoCtx.moveTo(x1, y1); isoCtx.lineTo(x2, y2);
  isoCtx.lineTo(x3, y3); isoCtx.lineTo(x4, y4);
  isoCtx.closePath(); isoCtx.fill();
}

/* --------------------------------------------------------------- board */
const boardEl = document.getElementById('board');
function updateBoard() {
  boardEl.innerHTML = '';
  for (let r = 0; r < NCHUNK; r++) {
    const rowEl = document.createElement('div'); rowEl.className = 'brow';
    for (let c = 0; c < NCHUNK; c++) {
      const key = r + ',' + c;
      const rec = chunkRec(key, true);
      const el = document.createElement('div');
      el.className = 'bcell st-' + rec.state + (key === S.cur ? ' sel' : '');
      let painted = 0;
      if (rec.mask) painted = rec.mask.reduce((n, v) => n + (v ? 1 : 0), 0);
      el.innerHTML = `<div class="bkey">${key}</div>` +
        `<div class="bstate">${rec.state}</div>` +
        `<div class="bmeta">${painted ? painted + ' cols' : ''}${rec.notes ? ' ✎' : ''}</div>`;
      el.onclick = () => selectChunk(key);
      rowEl.appendChild(el);
    }
    boardEl.appendChild(rowEl);
  }
}

function selectChunk(key) {
  S.cur = key;
  ensureChunk(key);           // materialize from baseline if untouched
  document.getElementById('notes').value = chunkRec(key).notes;
  resetView();
  S.poly = null; S.snap = null;   // open polygon coords are chunk-local
  drawChunk(); renderIso(); updateBoard(); updateInspector();
}

function updateInspector() {
  const r = chunkRec(S.cur);
  const painted = r && r.mask ? r.mask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0;
  document.getElementById('inspector').textContent =
    `chunk ${S.cur} — ${painted} painted columns, ${r.undo.length} undo steps`;
  // state buttons
  const sb = document.getElementById('stateButtons');
  sb.innerHTML = '';
  for (const st of STATES) {
    const b = document.createElement('button');
    b.textContent = st;
    if (r.state === st) b.classList.add('on');
    b.onclick = () => { r.state = st; S.statusDirty = true; updateBoard(); };
    sb.appendChild(b);
  }
}

/* ---------------------------------------------------------- interaction */
let stroking = false, panning = false, panLast = null;
function canvasPos(e) {
  const rect = chunkCv.getBoundingClientRect();
  const vw = viewW();
  const x = S.view.vx + (e.clientX - rect.left) / rect.width * vw;
  const y = S.view.vy + (e.clientY - rect.top) / rect.height * vw;
  return [Math.max(0, Math.min(CH - 1, Math.floor(x))),
          Math.max(0, Math.min(CH - 1, Math.floor(y)))];
}
function gradEndVal() {
  return S.tool.value !== undefined ? S.tool.value : TIER_H[S.tool.tier];
}
chunkCv.addEventListener('pointerdown', e => {
  if (!S.baseline) { toast('no baseline loaded'); return; }
  if (e.button === 1 || (e.button === 2 && S.tool.mode !== 'poly') || e.altKey) {  // pan: middle/right/alt (right-click finishes a poly instead)
    panning = true; panLast = [e.clientX, e.clientY];
    chunkCv.setPointerCapture(e.pointerId);
    e.preventDefault();
    return;
  }
  if (S.tool.mode === 'poly') {
    let [x, y] = canvasPos(e);
    if (e.button === 2) { closePolygon(); return; }   // right-click = fill
    {   // magnet: snap this vertex to the nearest artwork edge (if any),
      // never onto an existing vertex — exclusion in FULL-MAP coords
      // (S.poly.pts are chunk-local, the edge scan is full-map)
      const [ox, oy] = chunkOrigin(S.cur);
      const exclude = S.poly ? S.poly.pts.map(p => [p[0] + ox, p[1] + oy]) : null;
      const snap = magnetSnap(ox + x, oy + y, exclude);
      if (snap) {
        x = Math.max(0, Math.min(CH - 1, Math.round(snap[0] - ox)));
        y = Math.max(0, Math.min(CH - 1, Math.round(snap[1] - oy)));
      }
      S.snap = snap ? [x, y] : null;
    }
    if (!S.poly) S.poly = { pts: [[x, y]] };
    else {
      const [fx, fy] = S.poly.pts[0];
      // click on the first vertex (screen-space ~6 px = the white dot) = fill;
      // screen-space so the target stays constant across zoom levels
      if (S.poly.pts.length >= 3 &&
          Math.hypot(x - fx, y - fy) * viewScale() < 6) closePolygon();
      else S.poly.pts.push([x, y]);
    }
    drawChunk();
    return;
  }
  if (S.tool.mode === 'grad') {
    const r = ensureChunk(S.cur);
    const [x, y] = canvasPos(e);
    const k = y * CH + x;
    S.grad = { ax: x, ay: y, bx: x, by: y,
               a: r.mask[k] ? r.heights[k] : baselineAt(r.key)[k] };
    stroking = true;
    chunkCv.setPointerCapture(e.pointerId);
    drawChunk();
    return;
  }
  const r = ensureChunk(S.cur);
  pushUndo(r);
  stroking = true;
  chunkCv.setPointerCapture(e.pointerId);
  strokeTo(e);
});
chunkCv.addEventListener('pointermove', e => {
  const [x, y] = canvasPos(e);
  S.cursor = [x, y];
  if (panning) {
    const rect = chunkCv.getBoundingClientRect();
    const vw = viewW();
    S.view.vx -= (e.clientX - panLast[0]) / rect.width * vw;
    S.view.vy -= (e.clientY - panLast[1]) / rect.width * vw;
    panLast = [e.clientX, e.clientY];
    clampView();
  }
  if (S.tool.mode === 'poly' && !panning) {   // live magnet preview (same exclusion as the click)
    const [ox, oy] = chunkOrigin(S.cur);
    const exclude = S.poly ? S.poly.pts.map(p => [p[0] + ox, p[1] + oy]) : null;
    const snap = magnetSnap(ox + x, oy + y, exclude);
    S.snap = snap ? [Math.max(0, Math.min(CH - 1, Math.round(snap[0] - ox))),
                    Math.max(0, Math.min(CH - 1, Math.round(snap[1] - oy)))] : null;
  }
  if (stroking && S.grad) {
    S.grad.bx = x; S.grad.by = y;
    const r = chunkRec(S.cur), k = y * CH + x;
    const h = r.mask[k] ? r.heights[k] : baselineAt(S.cur)[k];
    document.getElementById('hover').textContent =
      `gradient ${S.grad.a} → ${gradEndVal()} vox — release to apply (under cursor ${h})`;
  } else if (stroking) {
    strokeTo(e);
  } else {
    hoverInfo(x, y);
  }
  drawChunk();
});
window.addEventListener('pointerup', () => {
  if (panning) { panning = false; return; }
  if (!stroking) return;
  stroking = false;
  const r = chunkRec(S.cur);
  if (S.grad) {
    const g = S.grad; S.grad = null;
    pushUndo(r);
    applyGradient(r, g);
    touchChunk(r.key);
  } else {
    touchChunk(S.cur);
  }
  updateBoard(); updateInspector();
  drawChunk(); drawIsoSoon();
});
chunkCv.addEventListener('wheel', e => {
  e.preventDefault();
  const rect = chunkCv.getBoundingClientRect();
  zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - rect.left, e.clientY - rect.top);
}, { passive: false });
chunkCv.addEventListener('contextmenu', e => e.preventDefault());
function strokeTo(e) {
  const r = chunkRec(S.cur);
  const [x, y] = canvasPos(e);
  if (applyBrush(r, x, y)) touchChunk(S.cur);
  drawChunk();
}
/* polygon: scanline even-odd fill of the clicked form with the brush value */
function closePolygon() {
  const r = chunkRec(S.cur);
  const pts = S.poly ? S.poly.pts : [];
  if (pts.length < 3) {   // keep the work — a premature close must not wipe the form
    toast('a fillable form needs at least 3 points — kept ' + pts.length);
    drawChunk(); return;
  }
  S.poly = null; S.snap = null;
  const value = Math.max(1, Math.min(VMAX, Math.round(gradEndVal())));
  pushUndo(r);
  const minY = Math.max(0, Math.floor(Math.min(...pts.map(p => p[1]))));
  const maxY = Math.min(CH - 1, Math.ceil(Math.max(...pts.map(p => p[1]))));
  const n = pts.length;
  for (let y = minY; y <= maxY; y++) {
    const yc = y + 0.5;
    const xs = [];
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % n];
      if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc))
        xs.push(x1 + (yc - y1) / (y2 - y1) * (x2 - x1));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const x0 = Math.max(0, Math.round(xs[i]));
      const x1 = Math.min(CH - 1, Math.round(xs[i + 1]) - 1);
      for (let x = x0; x <= x1; x++) {
        const k = y * CH + x;
        r.heights[k] = value; r.mask[k] = 1;
      }
    }
  }
  touchChunk(r.key);
  updateBoard(); updateInspector();
  drawChunk(); drawIsoSoon();
}
/* gradient: capsule along the drag span interpolates start height → brush value */
function applyGradient(r, g) {
  const endVal = gradEndVal();
  const rad = S.tool.size / 2;
  const dx = g.bx - g.ax, dy = g.by - g.ay;
  const len = Math.hypot(dx, dy);
  const ux = len ? dx / len : 0, uy = len ? dy / len : 0;
  const minX = Math.max(0, Math.floor(Math.min(g.ax, g.bx) - rad));
  const maxX = Math.min(CH - 1, Math.ceil(Math.max(g.ax, g.bx) + rad));
  const minY = Math.max(0, Math.floor(Math.min(g.ay, g.by) - rad));
  const maxY = Math.min(CH - 1, Math.ceil(Math.max(g.ay, g.by) + rad));
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const t = Math.max(0, Math.min(1, len ? ((x - g.ax) * ux + (y - g.ay) * uy) / len : 0));
    const px = g.ax + t * dx, py = g.ay + t * dy;
    if (Math.hypot(x - px, y - py) > rad) continue;
    const k = y * CH + x;
    r.heights[k] = Math.max(1, Math.min(VMAX, Math.round(g.a + (endVal - g.a) * t)));
    r.mask[k] = 1;
  }
}
/* lightweight dirty marker for per-move strokes (board refresh stays on pointerup) */
function touchChunk(key) {
  const r = chunkRec(key);
  S.dirty.add(key);
  if (r.state === 'todo') { r.state = 'painting'; S.statusDirty = true; }
}
function hoverInfo(x, y) {
  const r = chunkRec(S.cur);
  const base = baselineAt(S.cur);
  const k = y * CH + x;
  const h = r && r.loaded ? r.heights[k] : base[k];
  const [ox, oy] = chunkOrigin(S.cur);
  document.getElementById('hover').textContent =
    `col ${ox + x},${oy + y}  base ${base[k]}  now ${h}  ~L${tierOfHeight(h)}`;
}

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
  if (e.key >= '1' && e.key <= '8') {
    setToolMode('tier'); S.tool.tier = +e.key - 1; S.tool.value = TIER_H[S.tool.tier]; syncToolUI();
  }
  else if (e.key === 'e') { setToolMode('erase'); }
  else if (e.key === 'f') { setToolMode('fine'); }
  else if (e.key === 'g') { setToolMode('grad'); }
  else if (e.key === 'p') { setToolMode('poly'); }
  else if (e.key === 'i') {   // eyedropper: pick up the height under the cursor
    if (!S.cursor) { toast('move the cursor over the map first'); return; }
    const r = chunkRec(S.cur), k = S.cursor[1] * CH + S.cursor[0];
    const h = r && r.loaded && r.mask[k] ? r.heights[k] : baselineAt(S.cur)[k];
    S.tool.fineValue = h; S.tool.value = h;
    document.getElementById('fineValue').value = h;
    document.getElementById('fineVal').textContent = h;
    setToolMode('fine');
    toast('picked up height ' + h + ' — fine brush now stamps it');
  }
  else if (e.key === 'm') {
    const mg = document.getElementById('magnet');
    mg.checked = !mg.checked; S.magnet = mg.checked; drawChunk();
  }
  else if (e.key === 'Enter' && S.poly) { closePolygon(); }
  else if (e.key === 'Escape' && S.poly) { S.poly = null; S.snap = null; drawChunk(); }
  else if (e.key === 'b') { setToolMode('tier'); }
  else if (e.key === '+' || e.key === '=') { zoomAt(1.25); }
  else if (e.key === '-') { zoomAt(1 / 1.25); }
  else if (e.key.startsWith('Arrow')) {
    e.preventDefault();
    const vw = viewW() / 8;
    S.view.vx += (e.key === 'ArrowRight' ? vw : e.key === 'ArrowLeft' ? -vw : 0);
    S.view.vy += (e.key === 'ArrowDown' ? vw : e.key === 'ArrowUp' ? -vw : 0);
    clampView(); drawChunk();
  }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); }
});

/* -------------------------------------------------------------- tools UI */
function setToolMode(m) {
  S.tool.mode = m;
  if (m !== 'poly' && S.poly) { S.poly = null; S.snap = null; }
  syncToolUI();
}
function syncToolUI() {
  document.querySelectorAll('[data-mode]').forEach(b =>
    b.classList.toggle('on', b.dataset.mode === S.tool.mode));
  document.querySelectorAll('[data-tier]').forEach(b =>
    b.classList.toggle('on', S.tool.mode === 'tier' && +b.dataset.tier === S.tool.tier));
  document.getElementById('fineRow').style.display =
    S.tool.mode === 'fine' ? 'block' : 'none';
  document.getElementById('fineVal').textContent = S.tool.fineValue;
}
document.querySelectorAll('[data-mode]').forEach(b =>
  b.onclick = () => setToolMode(b.dataset.mode));
document.querySelectorAll('[data-tier]').forEach(b =>
  b.onclick = () => {
    S.tool.tier = +b.dataset.tier; S.tool.value = TIER_H[S.tool.tier]; setToolMode('tier');
  });
document.getElementById('zoomIn').onclick = () => zoomAt(1.25);
document.getElementById('zoomOut').onclick = () => zoomAt(1 / 1.25);
document.getElementById('zoomFit').onclick = () => { resetView(); drawChunk(); };
document.getElementById('magnet').onchange = e => { S.magnet = e.target.checked; drawChunk(); };
{
  const sv = document.getElementById('fineValue');
  sv.oninput = () => {
    S.tool.fineValue = +sv.value;
    S.tool.value = S.tool.fineValue;
    document.getElementById('fineVal').textContent = S.tool.fineValue;
  };
  const sz = document.getElementById('brushSize');
  sz.oninput = () => { S.tool.size = +sz.value; document.getElementById('sizeVal').textContent = sz.value; };
  const ov = document.getElementById('overlayAlpha');
  ov.oninput = () => {
    S.overlayAlpha = +ov.value / 100;
    document.getElementById('ovVal').textContent = ov.value + '%';
    drawChunk();
  };
}
document.getElementById('undo').onclick = doUndo;
document.getElementById('redo').onclick = doRedo;
document.getElementById('notes').addEventListener('input', e => {
  chunkRec(S.cur, true).notes = e.target.value;
  S.statusDirty = true;
  S.dirty.add(S.cur);            // the chunk patch file carries the notes too
  updateBoard();
});
document.getElementById('notes').addEventListener('change', () => {
  flushAll().then(() => toast('notes saved'));   // immediate, no debounce
});
document.getElementById('showBaseline').onchange = e => {
  S.showBaseline = e.target.checked; drawChunk();
};
document.getElementById('pickDir').onclick = pickWorkspace;
document.getElementById('loadBaseline').onclick = () => {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.bin';
  inp.onchange = async () => {
    const f = inp.files[0];
    if (f) await setBaseline(new Uint8Array(await f.arrayBuffer()), f.name);
  };
  inp.click();
};
document.getElementById('loadOverlay').onclick = () => {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/png';
  inp.onchange = async () => {
    if (inp.files[0]) await setOverlay(URL.createObjectURL(inp.files[0]));
    drawChunk();
  };
  inp.click();
};
/* fallback import/export (no FS Access API or declined) */
document.getElementById('exportPatches').onclick = async () => {
  await flushAll();
  const keys = await idb.keys('patches');
  for (const key of keys) {
    const txt = await idb.get('patches', key);
    const [r, c] = key.split(',').map(Number);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([txt], { type: 'application/json' }));
    a.download = `chunk-${r}-${c}.json`;
    a.click();
  }
  // export the CURRENT in-memory status, not whatever idb last stored — a
  // stale status file (savedAt hours older than the export) is worthless
  const stNow = { version: 1, savedAt: new Date().toISOString(), chunks: {} };
  for (const [key, r] of S.chunks) stNow.chunks[key] = { state: r.state, notes: r.notes };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(stNow, null, 1)], { type: 'application/json' }));
  a.download = 'status.json'; a.click();
};
document.getElementById('importPatches').onclick = () => {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.multiple = true; inp.accept = '.json';
  inp.onchange = async () => {
    for (const f of inp.files) {
      const obj = JSON.parse(await f.text());
      if (obj.version === 1 && typeof obj.row === 'number') {
        await loadPatchFromObj(obj.row + ',' + obj.col, obj);
        if (f.name === 'status.json' || !obj.heights) await loadStatusObj(obj);
      }
    }
    renderAll();
  };
  inp.click();
};
async function flushAll() {
  for (const k of [...S.dirty]) { await savePatch(k); S.dirty.delete(k); }
  await saveStatus();
}
document.getElementById('flush').onclick = () => flushAll().then(() => toast('flushed'));

/* --------------------------------------------------------------- boot */
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._h);
  t._h = setTimeout(() => t.style.display = 'none', 4000);
}
/* any uncaught JS error surfaces as a toast instead of silently killing the
 * handler chain — the spike has no devtools workflow for the player */
window.addEventListener('error', ev =>
  toast('JS error: ' + ev.message + ' (line ' + ev.lineno + ')'));
function renderAll() {
  buildTierButtons();
  selectChunk(S.cur);
}
function buildTierButtons() {
  const row = document.getElementById('tierButtons');
  row.innerHTML = '';
  TIER_H.forEach((h, t) => {
    const b = document.createElement('button');
    b.dataset.tier = t;
    b.title = `${TIER_NAMES[t]} = ${h} voxels`;
    const [r, g, bl] = rampColor(h);
    b.style.borderColor = `rgb(${r | 0},${g | 0},${bl | 0})`;
    b.textContent = `L${t}`;
    b.onclick = () => { S.tool.tier = t; S.tool.value = TIER_H[t]; setToolMode('tier'); };
    row.appendChild(b);
  });
}
(async function boot() {
  buildTierButtons(); syncToolUI();
  // reconnect FS handle or restore idb fallback
  try {
    const h = await idb.get('kv', 'dirHandle');
    if (h && await h.queryPermission({ mode: 'readwrite' }) === 'granted') {
      S.dirHandle = h;
      await loadWorkspaceFromDir();
      return;
    }
  } catch (e) { /* ignore */ }
  const base = await idb.get('kv', 'baseline');
  if (base) {
    S.baseline = base instanceof Uint8Array ? base : new Uint8Array(base);
    document.getElementById('baselineSrc').textContent = 'indexeddb';
  }
  const st = await idb.get('kv', 'status');
  if (st) await loadStatusObj(JSON.parse(st));
  const keys = await idb.keys('patches');
  for (const key of keys) {
    const obj = JSON.parse(await idb.get('patches', key));
    await loadPatchFromObj(key, obj);
  }
  renderAll();
  if (!S.baseline) toast('open a workspace folder or load heights.bin to start');
})();

}   // end browser-only guard
