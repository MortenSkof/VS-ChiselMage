'use strict';
/* editor.js — ALttP terrain patch editor (local spike, no GitHub dependency).
 * Browser UI layer. Pure constants/helpers live in pure.js, loaded first as a
 * plain script (C, CH, TIER_H, rampColor, b64… are globals from there) — this
 * file has NO guard block: everything is top-level, so no strict-mode block
 * scoping can hide a function from another function again (the bug class that
 * produced "viewScale is not defined" inside magnetSnap).
 *
 * Data model (all in BUILD space = artwork-canonical, matches heights.bin):
 *   baseline  Uint8Array(1024*1024)  final generator heights, 1..104 voxels
 *   chunk     4x4 grid, each 256x256 columns (16x16 chiseled blocks)
 *   patch     absolute height override per painted column + notes;
 *             untouched columns stay byte-identical to baseline at merge.
 *
 * Persistence: File System Access API writes into the picked workspace dir
 *   patches/chunk-<r>-<c>.json + patches/status.json   (debounced auto-save)
 * Fallback (no FS access / declined): IndexedDB + manual import/export.
 */

/* ------------------------------------------------------------- state */
const S = {
  baseline: null,               // Uint8Array(C*C), from heights.bin
  overlayImg: null,             // Image of pv-top.png (build space) or null
  overlayAlpha: 0,
  cur: '0,0',                   // selected chunk key
  chunks: new Map(),            // key -> chunk record
  // v2: ONE height tool — brush value is an absolute height (0..104). Heights
  // are region-relative; meanings live in the player's head + chunk notes.
  // v2.1 tag channel: 'tag' mode paints a landform tag (TAGS ids) per column,
  // independent of the height override; tags drive material choice at render.
  tool: { mode: 'height', size: 12, tag: tagByName('canopy').id, value: 30 },
  view: { scale: 0, vx: 0, vy: 0 },   // chunk-canvas zoom/pan (0 = fit)
  cursor: null,                       // column coords under pointer (brush ring)
  grad: null,                         // gradient drag state {ax,ay,bx,by,a}
  poly: null,                         // open polygon {pts:[[x,y],...]}
  polyChannel: 'height',              // what a poly fill stamps: heights | tags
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
    r = { key, heights: null, mask: null, tags: null, tagMask: null,
          notes: '', state: 'todo',
          undo: [], redo: [], loaded: false };
    S.chunks.set(key, r);
  }
  return r;
}
function chunkKeyOf(px, py) {   // px,py: full-map column coords
  return Math.floor(py / CH) + ',' + Math.floor(px / CH);
}
function chunkOrigin(key) { const [r, c] = key.split(',').map(Number); return [c * CH, r * CH]; }

/* --------------------------------------------------------- persistence */

const CANVAS_W = 768;           // #chunkCanvas device width (fixed in the HTML)
/* view transform: scale = device px per column (0 = fit); vx/vy = chunk-local
 * column coords at the canvas top-left. Lives at TOP LEVEL because magnetSnap
 * (also top level) needs it — strict-mode block functions don't leak, so a
 * guard-internal viewScale was invisible here (the "viewScale is not defined"
 * ReferenceError that killed poly whenever artwork was loaded). */
function viewScale() { return S.view.scale || CANVAS_W / CH; }
function viewW() { return CANVAS_W / viewScale(); }   // visible columns (square canvas)
function clampView() {
  const max = Math.max(0, CH - viewW());
  S.view.vx = Math.max(0, Math.min(max, S.view.vx));
  S.view.vy = Math.max(0, Math.min(max, S.view.vy));
}
function resetView() { S.view.scale = 0; S.view.vx = 0; S.view.vy = 0; }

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
    // v2.1 tag channel: tags[k] = TAGS id, tagMask[k] = 1 = tagged. Additive
    // fields — patch files without them load as untagged.
    taggedColumns: r.tagMask ? r.tagMask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0,
    tags: r.tags && r.tagMask && r.tagMask.some(v => v) ? b64enc(r.tags) : null,
    tagMask: r.tagMask && r.tagMask.some(v => v) ? b64enc(r.tagMask) : null,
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
    st.chunks[key] = { state: r.state, notes: r.notes, notesAt: r.notesAt || null };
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
  if (merge && cur) {
    // never regress: the dir must not silently overwrite richer in-memory work.
    // Notes-aware even for records that are only status-loaded (not materialized):
    // an empty/older patch note must never erase a typed note (the drop bug).
    const curPainted = cur.mask ? cur.mask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0;
    const objPainted = obj.paintedColumns || 0;
    if (objPainted < curPainted) return;                     // dir is older work
    // tag regression guard: a dir patch with fewer tagged columns must not
    // erase richer in-memory tags (same rule as painted heights)
    const curTagged = cur.tagMask ? cur.tagMask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0;
    if (cur.loaded && curTagged > (obj.taggedColumns || 0) && curTagged > 0)
      obj = Object.assign({}, obj, { tags: b64enc(cur.tags), tagMask: b64enc(cur.tagMask),
                                     taggedColumns: curTagged });
    const curNotes = cur.notes || '';
    const notes = mergePatchNotes(curNotes, obj.notes, cur.notesAt, obj.savedAt);
    if (notes !== (obj.notes || ''))          // memory note won -> its state too
      obj = Object.assign({}, obj, { notes, state: cur.state, notesAt: cur.notesAt });
  }
  const r = chunkRec(key, true);
  r.heights = obj.heights ? b64dec(obj.heights) : null;
  r.mask = obj.mask ? b64dec(obj.mask) : null;
  r.tags = obj.tags ? b64dec(obj.tags) : null;          // v2.1 tag channel
  r.tagMask = obj.tagMask ? b64dec(obj.tagMask) : null;
  r.notes = obj.notes || '';
  r.notesAt = r.notes ? (obj.notesAt || obj.savedAt || null) : null;
  // legacy patches have no tag bytes — normalize to untagged so every consumer
  // can assume tags/tagMask exist whenever the chunk is loaded
  if (r.heights && !r.tags) {
    r.tags = new Uint8Array(CH * CH).fill(SENTINEL);
    r.tagMask = new Uint8Array(CH * CH);
  }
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
    r.notesAt = r.notes ? (st.notesAt || null) : null;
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

/* toast at TOP LEVEL: savePatch (top level) reports failures through it — a
 * guard-internal toast would throw ReferenceError exactly when a save fails */
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._h);
  t._h = setTimeout(() => t.style.display = 'none', 4000);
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
  r.tags = new Uint8Array(CH * CH).fill(SENTINEL);
  r.tagMask = new Uint8Array(CH * CH);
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
  r.undo.push({ heights: r.heights.slice(), mask: r.mask.slice(),
                tags: r.tags.slice(), tagMask: r.tagMask.slice() });
  if (r.undo.length > 40) r.undo.shift();
  r.redo.length = 0;
}
function doUndo() {
  const r = chunkRec(S.cur);
  if (!r || !r.undo.length) return;
  r.redo.push({ heights: r.heights.slice(), mask: r.mask.slice(),
                tags: r.tags.slice(), tagMask: r.tagMask.slice() });
  const u = r.undo.pop();
  r.heights = u.heights; r.mask = u.mask; r.tags = u.tags; r.tagMask = u.tagMask;
  markDirty(r.key); drawChunk(); drawIsoSoon(); updateValueButtons();
}
function doRedo() {
  const r = chunkRec(S.cur);
  if (!r || !r.redo.length) return;
  r.undo.push({ heights: r.heights.slice(), mask: r.mask.slice(),
                tags: r.tags.slice(), tagMask: r.tagMask.slice() });
  const u = r.redo.pop();
  r.heights = u.heights; r.mask = u.mask; r.tags = u.tags; r.tagMask = u.tagMask;
  markDirty(r.key); drawChunk(); drawIsoSoon(); updateValueButtons();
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
    const before = r.heights[k], beforeTag = r.tags[k];
    if (t.mode === 'erase') {   // revert BOTH channels to untouched
      r.mask[k] = 0;
      r.heights[k] = baselineAt(r.key)[k];
      r.tagMask[k] = 0;
      r.tags[k] = SENTINEL;
    } else if (t.mode === 'height') {
      r.heights[k] = gradEndVal();
      r.mask[k] = 1;
    } else if (t.mode === 'tag') {
      r.tags[k] = t.tag;
      r.tagMask[k] = 1;
    }
    if (r.heights[k] !== before || r.tags[k] !== beforeTag) changed.push(k);
  }
  return changed.length;
}

/* ================= browser UI (top level, no guard block) ================ */
const chunkCv = document.getElementById('chunkCanvas');
const chunkCtx = chunkCv.getContext('2d', { alpha: false });
const buf = document.createElement('canvas'); buf.width = buf.height = CH;
const bufCtx = buf.getContext('2d', { alpha: false });
const bufImg = bufCtx.createImageData(CH, CH);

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
    let [cr, cg, cb] = rampColor(h);
    if (!(r && r.loaded && r.mask[k])) {
      const dim = S.showBaseline ? 0.75 : 1;
      cr *= dim; cg *= dim; cb *= dim;
    }
    // v2.1: tagged columns tint toward the tag color (50/50) so the tag
    // channel is visible over both painted and baseline heights
    if (r && r.loaded && r.tagMask[k]) {
      const [tr, tg, tb] = tagRGB(r.tags[k]);
      cr = (cr + tr) / 2; cg = (cg + tg) / 2; cb = (cb + tb) / 2;
    }
    const o = k * 4;
    d[o] = cr; d[o + 1] = cg; d[o + 2] = cb; d[o + 3] = 255;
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
      } else if (r.tagMask[k]) {   // tagged but not height-painted: tag-colored edge
        const [tr, tg, tb] = tagRGB(r.tags[k]);
        isoCtx.strokeStyle = `rgba(${tr | 0},${tg | 0},${tb | 0},0.75)`;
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
  updateValueButtons(); updateTagButtons();
}

/* --------------------------------------------- v2 dynamic value picker ---
 * A short row of chips, one per height value ACTUALLY USED in the current
 * chunk (painted columns), auto-extending as new values appear. Clicking a
 * chip makes it the brush value. The active brush value always has a chip
 * (even before its first stamp) so keys 1–9 and the chip row agree. */
function currentValuePairs() {
  const r = chunkRec(S.cur);
  const pairs = chunkValueCounts(r && r.loaded ? r.heights : null,
                                 r && r.loaded ? r.mask : null);
  if (!pairs.some(p => p[0] === S.tool.value)) pairs.push([gradEndVal(), 0]);
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs;
}
function updateValueButtons() {
  const row = document.getElementById('valueButtons');
  if (!row) return;
  row.innerHTML = '';
  currentValuePairs().forEach(([v, n], i) => {
    const b = document.createElement('button');
    const [cr, cg, cb] = rampColor(v);
    b.style.borderColor = `rgb(${cr | 0},${cg | 0},${cb | 0})`;
    b.title = `${v} voxels (~L${tierOfHeight(v)}) — ${n} painted cols — key ${i + 1}`;
    b.textContent = v;
    if (S.tool.value === v && S.tool.mode === 'height') b.classList.add('on');
    b.onclick = () => { S.tool.value = v; setToolMode('height'); };
    row.appendChild(b);
  });
}
/* tag chips: the shared landform vocabulary; clicking one switches to tag mode */
function updateTagButtons() {
  const row = document.getElementById('tagButtons');
  if (!row) return;
  row.innerHTML = '';
  TAGS.forEach(t => {
    const b = document.createElement('button');
    const [r, g, bl] = tagRGB(t.id);
    b.style.borderColor = `rgb(${r},${g},${bl})`;
    b.title = `${t.name} — tag ${t.id}${t.id < 9 ? ' — key ' + (t.id + 1) : ''}`;
    b.textContent = t.name;
    if (S.tool.mode === 'tag' && S.tool.tag === t.id) b.classList.add('on');
    b.onclick = () => { S.tool.tag = t.id; setToolMode('tag'); };
    row.appendChild(b);
  });
}

function updateInspector() {
  const r = chunkRec(S.cur);
  const painted = r && r.mask ? r.mask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0;
  const tagged = r && r.tagMask ? r.tagMask.reduce((n, v) => n + (v ? 1 : 0), 0) : 0;
  document.getElementById('inspector').textContent =
    `chunk ${S.cur} — ${painted} painted, ${tagged} tagged columns, ${r.undo.length} undo steps` +
    (S.tool.mode === 'poly' ? ` — poly fills ${S.polyChannel}` : '');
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
function gradEndVal() {   // the brush's absolute stamp height, clamped 1..VMAX
  return Math.max(1, Math.min(VMAX, Math.round(S.tool.value)));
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
  updateBoard(); updateInspector(); updateValueButtons(); updateTagButtons();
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
/* polygon: scanline even-odd fill of the clicked form with the brush value;
 * fills the channel the poly was entered FROM (S.polyChannel: heights or tags) */
function closePolygon() {
  const r = chunkRec(S.cur);
  const pts = S.poly ? S.poly.pts : [];
  if (pts.length < 3) {   // keep the work — a premature close must not wipe the form
    toast('a fillable form needs at least 3 points — kept ' + pts.length);
    drawChunk(); return;
  }
  S.poly = null; S.snap = null;
  const fillTags = S.polyChannel === 'tag';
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
        if (fillTags) { r.tags[k] = S.tool.tag; r.tagMask[k] = 1; }
        else { r.heights[k] = gradEndVal(); r.mask[k] = 1; }
      }
    }
  }
  touchChunk(r.key);
  updateBoard(); updateInspector(); updateValueButtons(); updateTagButtons();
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
  const tagStr = r && r.loaded && r.tagMask && r.tagMask[k]
    ? `  tag ${TAGS[r.tags[k]] ? TAGS[r.tags[k]].name : r.tags[k]}` : '';
  const [ox, oy] = chunkOrigin(S.cur);
  document.getElementById('hover').textContent =
    `col ${ox + x},${oy + y}  base ${base[k]}  now ${h}  ~L${tierOfHeight(h)}${tagStr}`;
}

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
  if (e.key >= '1' && e.key <= '9') {
    if (S.tool.mode === 'tag') {   // digits pick the Nth tag of the vocabulary
      const t = TAGS[+e.key - 1];
      if (!t) { toast('no tag #' + e.key); return; }
      S.tool.tag = t.id; syncToolUI();   // stay in tag mode
      return;
    }
    const pairs = currentValuePairs();   // pick the Nth value chip of this chunk
    const p = pairs[+e.key - 1];
    if (!p) { toast('no value #' + e.key + ' in this chunk yet'); return; }
    S.tool.value = p[0]; setToolMode('height');
  }
  else if (e.key === 't') { setToolMode('tag'); }
  else if (e.key === 'e') { setToolMode('erase'); }
  else if (e.key === 'f') {   // focus the custom-value box (Esc/click back out)
    const cv = document.getElementById('customValue');
    cv.focus(); cv.select();
  }
  else if (e.key === 'g') { setToolMode('grad'); }
  else if (e.key === 'p') { setToolMode('poly'); }
  else if (e.key === 'i') {   // eyedropper: pick up the height/tag under the cursor
    if (!S.cursor) { toast('move the cursor over the map first'); return; }
    const r = chunkRec(S.cur), k = S.cursor[1] * CH + S.cursor[0];
    if (S.tool.mode === 'tag') {
      if (r && r.loaded && r.tagMask[k]) {
        S.tool.tag = r.tags[k]; syncToolUI();
        toast('picked up tag ' + TAGS[S.tool.tag].name + ' — brush now stamps it');
      } else toast('no tag under the cursor');
      return;
    }
    const h = r && r.loaded && r.mask[k] ? r.heights[k] : baselineAt(S.cur)[k];
    S.tool.value = Math.max(1, Math.min(VMAX, h));
    setToolMode('height');
    toast('picked up height ' + S.tool.value + ' — brush now stamps it');
  }
  else if (e.key === 'm') {
    const mg = document.getElementById('magnet');
    mg.checked = !mg.checked; S.magnet = mg.checked; drawChunk();
  }
  else if (e.key === 'Enter' && S.poly) { closePolygon(); }
  else if (e.key === 'Escape' && S.poly) { S.poly = null; S.snap = null; drawChunk(); }
  else if (e.key === 'b') { setToolMode('height'); }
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
  // entering poly keeps the channel you came from: 'p' from tag mode fills
  // tags, from height/grad mode fills heights
  if (m === 'poly') S.polyChannel = (S.tool.mode === 'tag') ? 'tag' : 'height';
  S.tool.mode = m;
  if (m !== 'poly' && S.poly) { S.poly = null; S.snap = null; }
  syncToolUI();
}
function syncToolUI() {
  document.querySelectorAll('[data-mode]').forEach(b =>
    b.classList.toggle('on', b.dataset.mode === S.tool.mode));
  updateValueButtons();
  updateTagButtons();
}
document.querySelectorAll('[data-mode]').forEach(b =>
  b.onclick = () => setToolMode(b.dataset.mode));
{   // custom value entry: any height 1..VMAX, becomes the brush value; using it
  // in a stroke adds it to the chunk's chip row automatically (painted = used)
  const cv = document.getElementById('customValue');
  const applyCustom = () => {
    const v = Math.round(+cv.value);
    if (!(v >= 1) || v > VMAX) { toast('height must be 1..' + VMAX); return; }
    S.tool.value = v;
    setToolMode('height');
    toast('brush height ' + v);
  };
  document.getElementById('useValue').onclick = applyCustom;
  cv.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyCustom(); } });
}
document.getElementById('zoomIn').onclick = () => zoomAt(1.25);
document.getElementById('zoomOut').onclick = () => zoomAt(1 / 1.25);
document.getElementById('zoomFit').onclick = () => { resetView(); drawChunk(); };
document.getElementById('magnet').onchange = e => { S.magnet = e.target.checked; drawChunk(); };
{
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
  const r = chunkRec(S.cur, true);
  r.notes = e.target.value;
  r.notesAt = new Date().toISOString();   // lets load-time merge pick the newer text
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
/* notes + strokes survive a tab switch or close: flush everything that's dirty */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushAll().catch(console.error);
});
window.addEventListener('beforeunload', () => { flushAll().catch(console.error); });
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
  for (const [key, r] of S.chunks) stNow.chunks[key] =
    { state: r.state, notes: r.notes, notesAt: r.notesAt || null };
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
/* any uncaught JS error surfaces as a toast instead of silently killing the
 * handler chain — the spike has no devtools workflow for the player */
window.addEventListener('error', ev =>
  toast('JS error: ' + ev.message + ' (line ' + ev.lineno + ')'));
function renderAll() {
  selectChunk(S.cur);
}
(async function boot() {
  syncToolUI();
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
