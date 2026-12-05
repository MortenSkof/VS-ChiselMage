'use strict';
/* pure.js — pure data + helpers for the terrain patch editor, no DOM.
 * Loaded as a plain <script> BEFORE editor.js (constants become globals);
 * doubles as the node-test module (tests require this file, NOT editor.js,
 * so the browser-only code can live unguarded at top level).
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

/* Tag channel (v2.1): a per-column LANDFORM tag, independent of the height
 * override — "this is canopy / a path / water" — that drives MATERIAL choice
 * at render time (tools/zelda-tags.json maps tag name -> paint material code).
 * Byte ids are fixed: never reorder, only append. Material defaults are just
 * that — defaults; the player re-points any tag in the config without
 * re-painting or re-classifying. */
const TAGS = [
  { id: 0,  name: 'water',  color: '#3a6ea8' },  // lakes, rivers (deep)
  { id: 1,  name: 'shallow',color: '#34b082' },  // swamp, river shallows
  { id: 2,  name: 'grass',  color: '#4c9c3e' },  // field / valley ground
  { id: 3,  name: 'paths',  color: '#c08060' },  // dirt paths, walkways
  { id: 4,  name: 'step',   color: '#4e7353' },  // unwalkable cliff step
  { id: 5,  name: 'trunks', color: '#8d7955' },  // hollow trunks, crossable
  { id: 6,  name: 'canopy', color: '#06653f' },  // tree canopy
  { id: 7,  name: 'sand',   color: '#ebcd83' },  // desert basin
  { id: 8,  name: 'rock',   color: '#8d8f91' },  // mountain / bare rock
  { id: 9,  name: 'snow',   color: '#f3f3f1' },  // summit caps
  { id: 10, name: 'walls',  color: '#c1c4cd' },  // structure stone
  { id: 11, name: 'roofs',  color: '#c8340f' },  // structure roofs
];
function tagByName(name) {
  return TAGS.find(t => t.name === name) || null;
}
function tagById(id) {
  return TAGS[id] || null;   // ids are array indices by construction
}
function tagRGB(tag) {   // hex '#rrggbb' -> [r,g,b] for chips/tints
  const c = TAGS[tag] ? TAGS[tag].color : '#808080';
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
}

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
/* v2 value picker: distinct heights actually used in a chunk (painted columns
 * only), ascending, each with its painted-column count. Heights are
 * region-relative — the player defines meanings, the ladder is just a hint. */
function chunkValueCounts(heights, mask) {
  if (!heights) return [];
  const m = new Map();
  for (let i = 0; i < heights.length; i++)
    if (mask && mask[i]) m.set(heights[i], (m.get(heights[i]) || 0) + 1);
  return [...m.entries()].sort((a, b) => a[0] - b[0]);
}
/* notes merge across status.json <-> chunk patch files: a non-empty note beats
 * an empty one; when both are non-empty the NEWER one wins (notesAt vs the
 * patch's savedAt), falling back to the longer text when timestamps are
 * missing (legacy files). This is the fix for "notes silently drop text": the
 * patch load used to overwrite status-loaded notes with the patch's empty or
 * older note text. */
function mergePatchNotes(curNotes, objNotes, curAt, objAt) {
  curNotes = curNotes || ''; objNotes = objNotes || '';
  if (!curNotes.trim()) return objNotes;
  if (!objNotes.trim()) return curNotes;
  if (curAt && objAt) return curAt > objAt ? curNotes : objNotes;
  return curNotes.length >= objNotes.length ? curNotes : objNotes;
}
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { C, CH, NCHUNK, VMAX, TIER_H, TIER_NAMES, STATES, SENTINEL, TAGS,
                     tagByName, tagById, tagRGB,
                     rampColor, tierOfHeight, chunkValueCounts, mergePatchNotes,
                     b64enc, b64dec };
}
