"use strict";

const $ = id => document.getElementById(id);
const VOX = 16;
const MAX_BLOCKS = 16;      // grid cap per axis, in chiseled blocks (16×16 blocks = 256×256 voxels)
const MAX_MATERIALS = 16;   // VS multimaterial limit — per chiseled block face
const SUGGEST_COUNT = 12;

/* The multimaterial limit is per chiseled block, not per image: a bx×by
   picture is bx×by separate chiseled blocks, each holding its own materials.
   A 4-block picture can therefore use 4×16 = 64 materials. */
function maxMaterials() {
  const bx = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksX").value || 1));
  const by = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksY").value || 1));
  return bx * by * MAX_MATERIALS;
}

let img = null;                 // Image when image-mode
let usingText = false;          // text mode?
let usingEyesore = false;       // eyesore pattern mode (v2.7)
let usingKnot = false;          // knotwork generator mode (v2.14)
let result = null;
let gamePalette = [];
let mcbcPalette = [];           // optional More Creative Block Colors mod blocks
let mcbcLoaded = false;
let activePalette = [];
let paletteAuto = false;          // true while the palette is a machine suggestion
let imagePaletteSnapshot = null;  // kept so switching to text and back is lossless
let lastSourceMode = "image";
let suggestedPalette = [];
let currentTab = "all";
let drawerOpen = false;
let paletteReady = null;

/* =========================================================
   WIZARD NAVIGATION
   Two wizard modes share the page: the standard image/text/eyesore
   flow (sections 1-5) and the Minecraft import flow (sections
   1, 6, 7, 8 — js/mcimport.js). currentStep is a POSITION in the
   active step set; data-step attributes are section ids.
   ========================================================= */
const WIZARD_STEPS = {
  standard: { names: ["Source", "Grid", "Crop", "Palette", "Export"], sections: [1, 2, 3, 4, 5] },
  mc:       { names: ["Source", "View & crop", "Materials", "Export"], sections: [1, 6, 7, 8] }
};
let wizMode = "standard";
let currentStep = 1;

function stepSet() { return WIZARD_STEPS[wizMode] || WIZARD_STEPS.standard; }
function sectionForPos(pos) { return stepSet().sections[pos - 1]; }

function renderRail() {
  const set = stepSet();
  $("wizRail").innerHTML = set.names.map((name, i) => {
    const n = i + 1;
    const state = n === currentStep ? "current" : (n < currentStep ? "done" : "");
    return `<button class="rail-step ${state}" data-step="${set.sections[i]}" title="Go to step ${n}: ${name}">
      <span class="dot">${n < currentStep ? "✓" : n}</span><span class="lbl">${name}</span>
    </button>${n < set.names.length ? '<span class="rail-sep">›</span>' : ""}`;
  }).join("");
  $("wizRail").querySelectorAll(".rail-step").forEach(btn => {
    btn.onclick = () => goStep(set.sections.indexOf(+btn.dataset.step) + 1);
  });
}

function goStep(n) {
  currentStep = Math.max(1, Math.min(stepSet().names.length, n));
  const sec = sectionForPos(currentStep);
  document.querySelectorAll(".wiz-step").forEach(el =>
    el.classList.toggle("active", +el.dataset.step === sec));
  renderRail();
  if (wizMode === "standard" && currentStep === 5) requestAnimationFrame(() => sizePreview());
  window.scrollTo({top: 0, behavior: "smooth"});
}

/* Switch wizard branch; called by the source cards in js/mcimport.js. */
function setWizardMode(m) {
  if (!WIZARD_STEPS[m]) return;
  wizMode = m;
  goStep(1);
}


document.querySelectorAll("[data-nav]").forEach(btn => {
  btn.onclick = () => goStep(currentStep + (btn.dataset.nav === "next" ? 1 : -1));
});
$("restartWizard").onclick = () => { resetAllState(); goStep(1); };

/* =========================================================
   CROP STATE — integer source-pixel rect {x,y,w,h}
   ========================================================= */
let crop = {x:0, y:0, w:0, h:0};
let lastSrcW = 0, lastSrcH = 0;   // detect source-size changes -> reset crop
let drag = null;                  // active pointer drag state

const srcCanvas = document.createElement("canvas");
const srcCtx = srcCanvas.getContext("2d", {willReadFrequently:true});

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

function gridRatio() {
  const bx = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksX").value || 1));
  const by = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksY").value || 1));
  return (bx * VOX) / (by * VOX);
}

function ratioLocked() { return $("ratioLock").checked; }

function clampCrop(c) {
  const sw = srcCanvas.width, sh = srcCanvas.height;
  c.x = clamp(Math.round(c.x), 0, Math.max(0, sw - 1));
  c.y = clamp(Math.round(c.y), 0, Math.max(0, sh - 1));
  c.w = clamp(Math.round(c.w), 1, sw - c.x);
  c.h = clamp(Math.round(c.h), 1, sh - c.y);
  return c;
}

function cropToRatio() {
  // adjust crop h (from w) to exactly match grid ratio, clamped; anchored top-left
  if (!srcCanvas.width) return;
  const r = gridRatio();
  let {x, y, w, h} = crop;
  h = clamp(Math.round(w / r), 1, srcCanvas.height - y);
  w = clamp(Math.round(h * r), 1, srcCanvas.width - x);
  h = clamp(Math.round(w / r), 1, srcCanvas.height - y);
  crop = {x, y, w, h};
  updateCropUI();
  process();
}

function setCrop(c, {reprocess = true} = {}) {
  crop = clampCrop(c);
  updateCropUI();
  if (reprocess) process();
}

function updateCropUI() {
  if (!srcCanvas.width) return;
  $("cropX").value = crop.x;
  $("cropY").value = crop.y;
  $("cropW").value = crop.w;
  $("cropH").value = crop.h;
  const r = gridRatio();
  $("ratioLabel").textContent = `${+$("blocksX").value||1}:${+$("blocksY").value||1}`;
  $("cropInfo").textContent = `crop ${crop.w}×${crop.h} px · ratio ${(crop.w/crop.h).toFixed(3)} · grid ${r.toFixed(3)}`;
  drawCropOverlay();
}

/* ---------- crop overlay rendering ---------- */
function drawCropOverlay() {
  const ov = $("cropOverlay");
  ov.width = srcCanvas.width; ov.height = srcCanvas.height;
  const g = ov.getContext("2d");
  g.clearRect(0, 0, ov.width, ov.height);
  const {x, y, w, h} = crop;

  // dim outside the crop
  g.fillStyle = "rgba(5,5,10,0.62)";
  g.fillRect(0, 0, ov.width, y);
  g.fillRect(0, y + h, ov.width, ov.height - y - h);
  g.fillRect(0, y, x, h);
  g.fillRect(x + w, y, ov.width - x - w, h);

  // inside-crop guides: block + voxel grid when ratio-locked
  if (ratioLocked()) {
    const bx = Math.max(1, +$("blocksX").value || 1);
    const by = Math.max(1, +$("blocksY").value || 1);
    // The old code stepped by VOX in *source pixels*, so the guides marched at
    // a fixed 16px interval regardless of how much of the image the crop
    // covered: with ratio lock on they visibly did not line up with the crop.
    // Map the grid proportionally across the crop rect instead.
    const vxs = w / (bx * VOX);   // source px per voxel column
    const vys = h / (by * VOX);
    if (vxs >= 2 && vys >= 2) {
      g.strokeStyle = "rgba(120,170,255,0.20)";
      g.lineWidth = 1;
      g.beginPath();
      for (let i = 1; i < bx * VOX; i++) { const px = Math.round(x + i * vxs) + .5; g.moveTo(px, y); g.lineTo(px, y + h); }
      for (let i = 1; i < by * VOX; i++) { const py = Math.round(y + i * vys) + .5; g.moveTo(x, py); g.lineTo(x + w, py); }
      g.stroke();
    }
    // block boundaries, always drawn and stronger
    g.strokeStyle = "rgba(120,170,255,0.75)";
    g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 1; i < bx; i++) { const px = Math.round(x + i * w / bx) + .5; g.moveTo(px, y); g.lineTo(px, y + h); }
    for (let i = 1; i < by; i++) { const py = Math.round(y + i * h / by) + .5; g.moveTo(x, py); g.lineTo(x + w, py); }
    g.stroke();
  }

  // border
  g.strokeStyle = "#5b8cff";
  g.lineWidth = Math.max(1.5, srcCanvas.width / 400);
  g.strokeRect(x + .5, y + .5, w - 1, h - 1);

  // rule-of-thirds guides
  g.strokeStyle = "rgba(255,255,255,0.22)";
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(x + w/3, y); g.lineTo(x + w/3, y + h);
  g.moveTo(x + w*2/3, y); g.lineTo(x + w*2/3, y + h);
  g.moveTo(x, y + h/3); g.lineTo(x + w, y + h/3);
  g.moveTo(x, y + h*2/3); g.lineTo(x + w, y + h*2/3);
  g.stroke();

  // handles (constant CSS size -> scale to source px)
  const r = editCanvas.getBoundingClientRect();
  if (!r.width) return;
  const hs = Math.max(4, 9 * (srcCanvas.width / r.width));
  g.fillStyle = "#5b8cff";
  g.strokeStyle = "#fff";
  g.lineWidth = Math.max(1, hs / 8);
  const pts = handlePoints(x, y, w, h);
  for (const [hx, hy] of pts) {
    g.fillRect(hx - hs/2, hy - hs/2, hs, hs);
    g.strokeRect(hx - hs/2, hy - hs/2, hs, hs);
  }
}

function handlePoints(x, y, w, h) {
  const cx = x + w/2, cy = y + h/2;
  return [
    [x, y], [cx, y], [x + w, y],
    [x, cy],            [x + w, cy],
    [x, y + h], [cx, y + h], [x + w, y + h],
  ];
}
const HANDLE_IDS = ["nw","n","ne","w","e","sw","s","se"];

function hitHandle(cssX, cssY) {
  const r = editCanvas.getBoundingClientRect();
  if (!r.width) return null;
  const scaleX = r.width / srcCanvas.width;
  const scaleY = r.height / srcCanvas.height;
  // Touch has no hover cursor to aim with — give fingers a wider hit area.
  const coarse = window.matchMedia && matchMedia("(pointer: coarse)").matches;
  const hs = coarse ? 18 : 11; // CSS hit radius
  const pts = handlePoints(crop.x, crop.y, crop.w, crop.h);
  for (let i = 0; i < pts.length; i++) {
    const hx = pts[i][0] * scaleX + r.left;
    const hy = pts[i][1] * scaleY + r.top;
    if (Math.abs(cssX - hx) <= hs && Math.abs(cssY - hy) <= hs) return HANDLE_IDS[i];
  }
  return null;
}

function toSource(e) {
  const r = editCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return {sx: 0, sy: 0};
  return {
    sx: (e.clientX - r.left) / r.width * srcCanvas.width,
    sy: (e.clientY - r.top) / r.height * srcCanvas.height,
  };
}

/* ---------- pointer interaction ---------- */
const stage = $("stage");
const CURSORS = {nw:"nwse-resize", se:"nwse-resize", ne:"nesw-resize", sw:"nesw-resize", n:"ns-resize", s:"ns-resize", w:"ew-resize", e:"ew-resize"};

stage.addEventListener("pointerdown", e => {
  if (!hasSource()) return;
  const h = hitHandle(e.clientX, e.clientY);
  $("editorShell").focus();
  stage.setPointerCapture(e.pointerId);
  const s = toSource(e);
  if (h) drag = {type:"resize", handle:h, orig:{...crop}};
  else if (s.sx >= crop.x && s.sx <= crop.x + crop.w && s.sy >= crop.y && s.sy <= crop.y + crop.h)
    drag = {type:"move", grabDx: Math.round(s.sx) - crop.x, grabDy: Math.round(s.sy) - crop.y};
  else drag = {type:"new", sx: Math.round(clamp(s.sx, 0, srcCanvas.width)), sy: Math.round(clamp(s.sy, 0, srcCanvas.height))};
  hideLoupe();
  e.preventDefault();
});

stage.addEventListener("pointermove", e => {
  if (!hasSource()) return;
  if (drag) { applyDrag(e); updateLoupe(e); }
  else {
    const h = hitHandle(e.clientX, e.clientY);
    const s = toSource(e);
    const inside = s.sx >= crop.x && s.sx <= crop.x + crop.w && s.sy >= crop.y && s.sy <= crop.y + crop.h;
    stage.style.cursor = h ? CURSORS[h] : (inside ? "move" : "crosshair");
    updateLoupe(e);
  }
});

function endDrag() {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.type === "move") { updateCropUI(); process(); return; }
  if (ratioLocked()) cropToRatio(); // snap + process
  else { updateCropUI(); process(); }
}
stage.addEventListener("pointerup", endDrag);
stage.addEventListener("pointercancel", endDrag);
stage.addEventListener("pointerleave", e => { if (!drag) hideLoupe(); });

/* Mobile: a touch on the canvas belongs to the crop gesture, not to page
   scrolling. touch-action:none (CSS) is the primary fix; engines that ignore
   it mid-gesture fire pointercancel a few pixels into the drag, so also
   cancel the default touch behaviour for the gesture's lifetime. */
stage.addEventListener("touchmove", e => { if (drag) e.preventDefault(); }, {passive: false});
stage.addEventListener("touchstart", () => {}, {passive: true});

function applyDrag(e) {
  const s = toSource(e);
  const sw = srcCanvas.width, sh = srcCanvas.height;
  if (drag.type === "move") {
    crop.x = clamp(Math.round(s.sx) - drag.grabDx, 0, sw - crop.w);
    crop.y = clamp(Math.round(s.sy) - drag.grabDy, 0, sh - crop.h);
    updateCropUI();
  } else if (drag.type === "new") {
    const x1 = clamp(Math.round(s.sx), 0, sw), y1 = clamp(Math.round(s.sy), 0, sh);
    let c = {x: Math.min(drag.sx, x1), y: Math.min(drag.sy, y1), w: Math.abs(x1 - drag.sx), h: Math.abs(y1 - drag.sy)};
    if (ratioLocked() && c.w > 0) {
      const r = gridRatio();
      c.h = Math.round(c.w / r);
      if (s.sy < drag.sy) c.y = drag.sy - c.h; // grow upward if dragging up
    }
    crop = clampCrop(c);
    updateCropUI();
  } else if (drag.type === "resize") {
    applyResize(drag.handle, s);
  }
}

function applyResize(handle, s) {
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const o = drag.orig;
  let {x, y, w, h} = o;
  const min = 2;
  const right0 = o.x + o.w, bottom0 = o.y + o.h;
  const mx = clamp(Math.round(s.sx), 0, sw), my = clamp(Math.round(s.sy), 0, sh);

  if (handle.includes("e")) w = clamp(mx - x, min, sw - x);
  if (handle.includes("w")) { x = clamp(mx, 0, right0 - min); w = right0 - x; }
  if (handle.includes("s")) h = clamp(my - y, min, sh - y);
  if (handle.includes("n")) { y = clamp(my, 0, bottom0 - min); h = bottom0 - y; }

  if (ratioLocked() && handle.length === 2) {
    // corner handle: force exact grid ratio, keep the opposite corner anchored
    const r = gridRatio();
    for (let it = 0; it < 3; it++) {
      const nh = clamp(Math.round(w / r), min, sh - y);
      if (handle.includes("n")) y = clamp(bottom0 - nh, 0, bottom0 - min);
      h = Math.min(nh, bottom0 - y);
      const nw = clamp(Math.round(h * r), min, sw - x);
      if (handle.includes("w")) x = clamp(right0 - nw, 0, right0 - min);
      w = Math.min(nw, right0 - x);
    }
  } else if (ratioLocked()) {
    // edge handle: adjust the perpendicular dimension around the original center
    const r = gridRatio();
    const ocx = o.x + o.w / 2, ocy = o.y + o.h / 2;
    if (handle === "e" || handle === "w") {
      h = clamp(Math.round(w / r), min, sh);
      y = clamp(Math.round(ocy - h / 2), 0, sh - h);
    } else {
      w = clamp(Math.round(h * r), min, sw);
      x = clamp(Math.round(ocx - w / 2), 0, sw - w);
    }
  }

  crop = clampCrop({x, y, w, h});
  updateCropUI();
}

/* ---------- magnifier loupe ---------- */
const LOUPE_ZOOM = 8, LOUPE_SPAN = 21;
function updateLoupe(e) {
  const loupe = $("loupe");
  const r = editCanvas.getBoundingClientRect();
  if (!r.width) return;
  const s = toSource(e);
  if (s.sx < 0 || s.sx > srcCanvas.width || s.sy < 0 || s.sy > srcCanvas.height) { hideLoupe(); return; }
  const px = clamp(Math.floor(s.sx), 0, srcCanvas.width - 1);
  const py = clamp(Math.floor(s.sy), 0, srcCanvas.height - 1);

  loupe.style.display = "block";
  const lc = $("loupeCanvas");
  const g = lc.getContext("2d");
  g.imageSmoothingEnabled = false;
  const cell = lc.width / LOUPE_SPAN;
  const half = Math.floor(LOUPE_SPAN / 2);
  const sx0 = px - half, sy0 = py - half;
  g.fillStyle = "#0c0c10";
  g.fillRect(0, 0, lc.width, lc.height);
  // clipped source window so edges don't stretch
  const sx = Math.max(0, sx0), sy = Math.max(0, sy0);
  const sw2 = Math.min(LOUPE_SPAN, srcCanvas.width - sx0);
  const sh2 = Math.min(LOUPE_SPAN, srcCanvas.height - sy0);
  g.drawImage(srcCanvas, sx, sy, sw2, sh2,
              (sx - sx0) * cell, (sy - sy0) * cell, sw2 * cell, sh2 * cell);
  // crosshair
  g.strokeStyle = "rgba(91,140,255,0.9)";
  g.lineWidth = 1.5;
  g.strokeRect(lc.width/2 - cell/2, lc.height/2 - cell/2, cell, cell);

  // pixel color label
  try {
    const d = srcCtx.getImageData(px, py, 1, 1).data;
    const hex = "#" + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, "0")).join("");
    $("loupeLabel").textContent = `${px}, ${py}  ${hex}`;
  } catch { $("loupeLabel").textContent = `${px}, ${py}`; }

  // position: prefer right of cursor, flip if near right edge
  const stageR = stage.getBoundingClientRect();
  const lw = loupe.offsetWidth || 180, lh = loupe.offsetHeight || 190;
  let lx = e.clientX - stageR.left + 18;
  let ly = e.clientY - stageR.top + 18;
  if (lx + lw > stageR.width) lx = e.clientX - stageR.left - lw - 18;
  if (ly + lh > stageR.height) ly = Math.max(0, e.clientY - stageR.top - lh - 18);
  loupe.style.left = lx + "px";
  loupe.style.top = ly + "px";
}
function hideLoupe() { $("loupe").style.display = "none"; }

/* ---------- keyboard nudging ---------- */
$("editorShell").addEventListener("keydown", e => {
  if (!hasSource()) return;
  const step = e.shiftKey ? 8 : 1;
  const k = e.key;
  let handled = true;
  if (e.shiftKey) {
    if (k === "ArrowRight") setCrop({...crop, w: Math.min(crop.w + step, srcCanvas.width - crop.x)});
    else if (k === "ArrowLeft") setCrop({...crop, x: crop.x, w: Math.max(1, crop.w - step)});
    else if (k === "ArrowDown") setCrop({...crop, h: Math.min(crop.h + step, srcCanvas.height - crop.y)});
    else if (k === "ArrowUp") setCrop({...crop, y: crop.y, h: Math.max(1, crop.h - step)});
    else handled = false;
  } else if (k === "ArrowLeft") setCrop({...crop, x: Math.max(0, crop.x - step)});
  else if (k === "ArrowRight") setCrop({...crop, x: Math.min(srcCanvas.width - crop.w, crop.x + step)});
  else if (k === "ArrowUp") setCrop({...crop, y: Math.max(0, crop.y - step)});
  else if (k === "ArrowDown") setCrop({...crop, y: Math.min(srcCanvas.height - crop.h, crop.y + step)});
  else if (k === "r" || k === "R") { cropToRatio(); showToast("Crop snapped to grid ratio"); }
  else if (k === "f" || k === "F") { setCrop({x:0, y:0, w:srcCanvas.width, h:srcCanvas.height}); }
  else handled = false;
  if (handled) e.preventDefault();
});

/* nudge buttons */
$("nudgeL").onclick = () => setCrop({...crop, x: Math.max(0, crop.x - 1)});
$("nudgeR").onclick = () => setCrop({...crop, x: Math.min(srcCanvas.width - crop.w, crop.x + 1)});
$("nudgeU").onclick = () => setCrop({...crop, y: Math.max(0, crop.y - 1)});
$("nudgeD").onclick = () => setCrop({...crop, y: Math.min(srcCanvas.height - crop.h, crop.y + 1)});

/* numeric inputs */
for (const [id, key] of [["cropX","x"],["cropY","y"],["cropW","w"],["cropH","h"]]) {
  $(id).addEventListener("change", () => {
    let v = Math.round(+$(id).value);
    if (!Number.isFinite(v)) v = crop[key];
    const c = {...crop, [key]: v};
    if (!ratioLocked() || key === "x" || key === "y") setCrop(c);
    else { setCrop(c, {reprocess: false}); cropToRatio(); }
  });
}

$("snapRatio").onclick = () => cropToRatio();
$("fullCrop").onclick = () => setCrop({x:0, y:0, w:srcCanvas.width, h:srcCanvas.height});
$("ratioLock").onchange = () => {
  if (ratioLocked()) cropToRatio();
  else { updateCropUI(); }
};

function hasSource() { return srcCanvas.width > 0; }

/* =========================================================
   SOURCE (image / text)
   ========================================================= */
function showTab(which) {
  usingText = which === "text";
  usingEyesore = which === "eyesore";
  usingKnot = which === "knot";
  if (which !== "image" && lastSourceMode === "image") imagePaletteSnapshot = activePalette.slice();
  if (which === "image" && lastSourceMode !== "image" && imagePaletteSnapshot && imagePaletteSnapshot.length) {
    activePalette = imagePaletteSnapshot.slice();
    renderPaletteBar(); renderPaletteGrid();
  }
  lastSourceMode = which;
  if (usingEyesore && !$("eyesoreSeed").value) $("eyesoreSeed").value = Math.floor(Math.random() * 4294967296);
  if (usingKnot && !$("knotSeed").value) $("knotSeed").value = Math.floor(Math.random() * 4294967296);
  $("choiceImage").classList.toggle("active", which === "image");
  $("choiceText").classList.toggle("active", usingText);
  $("choiceEyesore").classList.toggle("active", usingEyesore);
  $("choiceKnot").classList.toggle("active", usingKnot);
  $("imageControls").style.display = which === "image" ? "block" : "none";
  $("textControls").style.display = usingText ? "block" : "none";
  $("eyesoreControls").style.display = usingEyesore ? "block" : "none";
  $("knotControls").style.display = usingKnot ? "block" : "none";
  $("cropStepTitle").textContent = usingText ? "Text preview" : usingEyesore ? "Pattern preview"
    : usingKnot ? "Knotwork preview" : "Crop your image";
  updatePresetRecommendation();
  renderSource();
  refreshSuggestions();
  ensureTextMaterials();
  ensureEyesoreMaterials();
  ensureKnotMaterials();
  process();
}
$("choiceImage").onclick = () => showTab("image");
$("choiceText").onclick = () => showTab("text");
$("choiceEyesore").onclick = () => showTab("eyesore");
$("choiceKnot").onclick = () => showTab("knot");

function activeFontFamily() {
  const v = $("fontSelect").value;
  return v === "__custom" ? ($("customFont").value.trim() || "sans-serif") : v;
}

/* ---------------------------------------------------------
   PALETTE PRESETS
   The preset is the single source of truth for which blocks
   exist (which mod palettes are in, whether creative-only
   categories are allowed). It replaces the old survival-only
   and MCBC checkboxes. Custom colors are always allowed and
   survive preset switches — they were added deliberately.
   --------------------------------------------------------- */
const CREATIVE_CATS = new Set([
  "Creative Colors",                    // 80 vanilla creative palette blocks
  "More Creative Colors",               // MCBC mod
  "More Creative Colors (glow)",        // MCBC mod, light-emitting variants
]);
const CREATIVE_CAT_LIST = [...CREATIVE_CATS];
const isCreativeBlock = b => CREATIVE_CATS.has(b.category);

const PALETTE_PRESETS = {
  "survival": {
    label: "Survival", mcbc: false, mode: "no-creative",
    hint: `Vanilla blocks a survival player can obtain — no creative-only colors, no mod blocks. Creative-only blocks give much better saturated reds and blues, but a survival player has to place them by hand.`,
  },
  "creative": {
    label: "Creative", mcbc: false, mode: "all",
    hint: `All vanilla blocks, including the 80 creative-only colors. No mod blocks.`,
  },
  "creative-mcbc": {
    label: "Creative + MCBC", mcbc: true, mode: "all",
    hint: `Everything: all vanilla blocks plus the <a href="https://mods.vintagestory.at/show/mod/36358" target="_blank" rel="noopener" style="color:var(--muted)">More Creative Block Colors</a> mod (219 extra creative-only colors, incl. 8 glowing). Only for builds you don't have to gather by hand.`,
  },
  "pop": {
    label: "Pop", mcbc: true, mode: "only-creative",
    hint: `Only the creative colors from vanilla + <a href="https://mods.vintagestory.at/show/mod/36358" target="_blank" rel="noopener" style="color:var(--muted)">MCBC</a> — the poppiest, most saturated palette for loud builds.`,
  },
};
const PRESET_STORAGE_KEY = "chiselmage-preset";
let currentPreset = "survival";
try {
  const saved = localStorage.getItem(PRESET_STORAGE_KEY);
  if (PALETTE_PRESETS[saved]) currentPreset = saved;
} catch {}

function presetName() { return currentPreset; }
function mcbcEnabled() { return PALETTE_PRESETS[currentPreset].mcbc && mcbcLoaded; }
function usablePalette() {
  const spec = PALETTE_PRESETS[currentPreset];
  const base = spec.mcbc ? gamePalette.concat(mcbcPalette) : gamePalette;
  return CM.presetUniverse(spec, base, CREATIVE_CAT_LIST);
}

function renderPresetUI() {
  document.querySelectorAll(".preset-btn").forEach(b =>
    b.classList.toggle("active", b.dataset.preset === currentPreset));
  const spec = PALETTE_PRESETS[currentPreset];
  const missingMod = spec.mcbc && !mcbcLoaded;
  $("presetHint").innerHTML = spec.hint +
    (missingMod ? ' <b>The mod palette is not loaded — vanilla blocks only.</b>' : "");
}

/* Switching a preset re-picks the palette from the new universe (that is
   what a preset IS) and requantises immediately. A hand-curated palette is
   asked first; Custom colors always survive the re-pick. */
function applyPreset(name, {force = false} = {}) {
  if (!PALETTE_PRESETS[name] || name === currentPreset) return;
  const handCurated = !paletteAuto && activePalette.some(b => !b.custom);
  if (!force && handCurated) {
    const ok = confirm(`Switch the palette preset to “${PALETTE_PRESETS[name].label}”?\n\nThe active palette is hand-curated — switching re-picks it from the new preset's blocks. Custom colors are kept.`);
    if (!ok) return;
  }
  currentPreset = name;
  try { localStorage.setItem(PRESET_STORAGE_KEY, name); } catch {}
  renderPresetUI();
  currentTab = "all";
  renderTabs(); renderPaletteGrid(); renderPaletteBar(); updateDrawerCount();
  if (usingEyesore) {
    // the generator owns material picks in this mode — it re-picks from the
    // new universe (hand-picked eyesore colors are regenerated too)
    paletteAuto = true;
    ensureEyesoreMaterials();
    renderSource();
    process();
  } else if (usingKnot) {
    paletteAuto = true;
    ensureKnotMaterials();
    renderSource();
    process();
  } else if (paletteAuto || !activePalette.length) {
    reapplyAutoSuggestions();
  } else {
    // hand-curated: keep customs, refill the rest from the new universe
    refreshSuggestions();
    const keep = [...activePalette.filter(b => b.custom)];
    for (const s of suggestedPalette) {
      if (keep.length >= maxMaterials()) break;
      if (!keep.some(k => k.code === s.code)) keep.push({...s, custom: false, matchScore: undefined});
    }
    activePalette = keep;
    renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
    process();
  }
  updatePresetRecommendation();
  showToast(`Preset: ${PALETTE_PRESETS[name].label}`);
}
document.querySelectorAll(".preset-btn").forEach(btn => {
  btn.onclick = () => applyPreset(btn.dataset.preset);
});

/* ---------- preset recommendation ----------
   Which preset covers this image best? Mean Oklab distance from the image's
   dominant colours to each preset's nearest block colour. The most
   restrictive preset within JND of the best coverage wins, so a wider
   palette is only recommended when the image really needs it. Survival is
   never auto-applied — it stays the user's call; it is only recommended
   when it covers the image as well as anything else. */
function presetUniverses() {
  const sig = `${gamePalette.length}:${mcbcLoaded}:${mcbcPalette.length}`;
  if (universeCache && universeCache.sig === sig) return universeCache.unis;
  const mkRgb = spec => CM.presetUniverse(spec, spec.mcbc ? gamePalette.concat(mcbcPalette) : gamePalette, CREATIVE_CAT_LIST)
    .map(b => CM.hexToRgb(b.color));
  const unis = {
    survival: mkRgb(PALETTE_PRESETS.survival),
    creative: mkRgb(PALETTE_PRESETS.creative),
    "creative-mcbc": mkRgb(PALETTE_PRESETS["creative-mcbc"]),
    pop: mkRgb(PALETTE_PRESETS.pop),
  };
  universeCache = { sig, unis };
  return unis;
}
let universeCache = null;

function updatePresetRecommendation() {
  const badge = $("presetRecommend");
  // img, not srcCanvas: this runs from showTab while the source canvas is
  // not filled yet. Crop coords are the image's natural pixel space.
  if (!img || !img.naturalWidth || usingText || usingEyesore || usingKnot || !gamePalette.length) { badge.style.display = "none"; return; }
  // Dominant colours of what the pipeline actually sees: the crop, fitted,
  // sampled down to 48×48; backdrop pixels skipped via alpha.
  const c = document.createElement("canvas");
  c.width = 48; c.height = 48;
  const g = c.getContext("2d", { willReadFrequently: true });
  const fr = fitRect({x: crop.x, y: crop.y, w: Math.max(1, crop.w), h: Math.max(1, crop.h)}, 48, 48, $("fitMode").value);
  g.imageSmoothingEnabled = false;
  g.drawImage(img, Math.round(fr.rect.x), Math.round(fr.rect.y),
              Math.max(1, Math.round(fr.rect.w)), Math.max(1, Math.round(fr.rect.h)), 0, 0, 48, 48);
  const d = g.getImageData(0, 0, 48, 48).data;
  const pts = [];
  for (let p = 0; p < d.length; p += 4) if (d[p + 3] >= 128) pts.push([d[p], d[p + 1], d[p + 2]]);
  if (pts.length < 16) { badge.style.display = "none"; return; }
  const cents = kmeans(pts, 8);
  const rec = CM.recommendPreset(cents, presetUniverses());
  if (rec === currentPreset) { badge.style.display = "none"; return; }
  badge.textContent = `★ Recommended: ${PALETTE_PRESETS[rec].label}`;
  badge.style.display = "inline-block";
  badge.onclick = () => applyPreset(rec);
}

/* ---------------------------------------------------------
   TEXT -> VOXELS
   Rendering text into the source canvas and then resampling it is what made
   text mode unusable: canvas glyphs are antialiased, and lowering a 100px
   render to 32x16 mangles every stem. Instead the glyphs are fitted to the
   target grid, drawn at 4x supersampling, and thresholded straight into
   voxels - one voxel per pixel, never resampled.
   --------------------------------------------------------- */
const TEXT_SS = 4;
function hexToRgbArr(h) {
  const v = (h || "#ffffff").replace("#", "");
  const n = v.length === 3 ? v.split("").map(c => c + c).join("") : v;
  return [parseInt(n.slice(0, 2), 16) || 0, parseInt(n.slice(2, 4), 16) || 0, parseInt(n.slice(4, 6), 16) || 0];
}

function textToCells(tw, th) {
  const text = ($("textInput").value || " ").trim() || " ";
  const fam = activeFontFamily();
  const weight = $("textWeight").value || "bold";
  const align = $("textAlign").value || "center";
  const wantOutline = $("textOutline").value !== "none";

  const c = document.createElement("canvas");
  c.width = tw * TEXT_SS; c.height = th * TEXT_SS;
  const cx = c.getContext("2d", { willReadFrequently: true });
  cx.textBaseline = "alphabetic";
  cx.fillStyle = "#ffffff";

  // Largest size whose ink still fits inside the grid.
  const maxW = c.width * 0.98, maxH = c.height * 0.94;
  let lo = 2, hi = c.height * 1.2;
  for (let i = 0; i < 26; i++) {
    const mid = (lo + hi) / 2;
    cx.font = `${weight} ${mid}px ${fam}`;
    const m = cx.measureText(text);
    const hh = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    if (m.width <= maxW && hh <= maxH) lo = mid; else hi = mid;
  }
  const size = Math.max(4, lo);
  cx.font = `${weight} ${size}px ${fam}`;
  const m = cx.measureText(text);
  const asc = m.actualBoundingBoxAscent || size * 0.7;
  const desc = m.actualBoundingBoxDescent || 0;
  let x = (c.width - m.width) / 2;
  if (align === "left") x = c.width * 0.02;
  if (align === "right") x = c.width * 0.98 - m.width;
  const y = (c.height + asc - desc) / 2;
  cx.fillText(text, x, y);

  const px = cx.getImageData(0, 0, c.width, c.height).data;
  const on = new Uint8Array(tw * th);
  for (let gy = 0; gy < th; gy++) for (let gx = 0; gx < tw; gx++) {
    let sum = 0;
    for (let sy = 0; sy < TEXT_SS; sy++) for (let sx = 0; sx < TEXT_SS; sx++) {
      const ix = gx * TEXT_SS + sx, iy = gy * TEXT_SS + sy;
      sum += px[(iy * c.width + ix) * 4 + 3] / 255;
    }
    on[gy * tw + gx] = (sum / (TEXT_SS * TEXT_SS)) >= 0.45 ? 1 : 0;
  }

  const edge = new Uint8Array(tw * th);
  if (wantOutline) {
    for (let gy = 0; gy < th; gy++) for (let gx = 0; gx < tw; gx++) {
      const i = gy * tw + gx;
      if (on[i]) continue;
      if ((gx > 0 && on[i - 1]) || (gx < tw - 1 && on[i + 1]) ||
          (gy > 0 && on[i - tw]) || (gy < th - 1 && on[i + tw])) edge[i] = 1;
    }
  }

  const fill = hexToRgbArr($("textColor").value);
  const line = hexToRgbArr($("textOutlineColor").value);
  const rgb = new Float32Array(tw * th * 3);
  const cov = new Float32Array(tw * th);
  for (let i = 0; i < tw * th; i++) {
    const col = on[i] ? fill : (edge[i] ? line : null);
    if (!col) continue;
    rgb[i * 3] = col[0]; rgb[i * 3 + 1] = col[1]; rgb[i * 3 + 2] = col[2];
    cov[i] = 1;
  }
  return { rgb, cov };
}

/* A palette derived from a photo has no business being used for lettering, so
   make sure the text and outline colours each have a close material in reach. */
function ensureTextMaterials() {
  if (!usingText || !gamePalette.length) return false;
  const pool = usablePalette();
  const nearest = col => {
    const lab = CM.rgbToOklab(col[0], col[1], col[2]);
    let best = null, bestD = Infinity;
    for (const b of pool) {
      const c2 = CM.hexToRgb(b.color);
      const l2 = CM.rgbToOklab(c2[0], c2[1], c2[2]);
      const d = (lab[0] - l2[0]) ** 2 + (lab[1] - l2[1]) ** 2 + (lab[2] - l2[2]) ** 2;
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  };

  const fillB = nearest(hexToRgbArr($("textColor").value));
  const outB = $("textOutline").value !== "none" ? nearest(hexToRgbArr($("textOutlineColor").value)) : null;
  if (!fillB) return false;

  // A palette derived from a photo has no place in lettering. While it is still
  // a machine suggestion, replace it with the two materials the text needs.
  if (paletteAuto) {
    const next = [fillB];
    if (outB && outB.code !== fillB.code) next.push(outB);
    const same = next.length === activePalette.length && next.every((b, i) => activePalette[i] && activePalette[i].code === b.code);
    if (!same) {
      activePalette = next.map(b => ({...b, custom: false}));
      renderPaletteBar(); renderPaletteGrid();
      return true;
    }
    return false;
  }

  // Hand-built palette: never discard work, only fill a close gap if there is room.
  let added = false;
  for (const b of [fillB, outB].filter(Boolean)) {
    if (activePalette.some(a => a.code === b.code)) continue;
    if (activePalette.length >= maxMaterials()) break;
    activePalette.push({...b, custom: false});
    added = true;
  }
  if (added) { renderPaletteBar(); renderPaletteGrid(); }
  return added;
}

/* ---------------------------------------------------------
   EYESORE PATTERN MODE
   A random repeating tile generated straight at the grid's own
   resolution (1 px = 1 voxel), using the active palette's exact
   block colours. The EYESORE module (js/eyesore.js) is pure and
   headless-tested; everything here is UI wiring around it.

   Palette semantics are identical to image mode: the generator
   fills the active palette while it is a machine suggestion
   (paletteAuto), a hand-edited palette is respected until the
   next regeneration (slider, style, symmetry, seed, reroll).
   --------------------------------------------------------- */
function readEyesoreSpec() {
  return {
    slider: +$("eyesoreSlider").value || 0,
    style: $("eyesoreStyle").value || "noise",
    symmetry: $("eyesoreSymmetry").value || "none",
    seed: (+$("eyesoreSeed").value || 0) >>> 0,
  };
}

function eyesoreWord(v) {
  return v <= 20 ? "tasteful" : v <= 45 ? "quirky" : v <= 70 ? "loud" : "cursed";
}

/* Fill the active palette with the pattern's material picks. Only while the
   palette is machine-owned; regeneration re-fills (and re-owns) it. */
function ensureEyesoreMaterials() {
  if (!usingEyesore || !gamePalette.length) return;
  if (!paletteAuto && activePalette.length) return;
  const spec = readEyesoreSpec();
  const pool = usablePalette();
  if (!pool.length) return;
  const want = EYESORE.materialCount(spec.slider / 100);
  // A separate PRNG stream (seed XOR) so changing style or symmetry never
  // reshuffles the colours.
  const rng = EYESORE.mulberry32((spec.seed ^ 0x9e3779b9) >>> 0);
  const picked = EYESORE.pickMaterials(pool, rng, spec.slider / 100, want);
  activePalette = picked.map(b => ({...b, custom: false, matchScore: undefined}));
  paletteAuto = true;
  renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
}

function onEyesoreParamChange() {
  const v = +$("eyesoreSlider").value || 0;
  $("eyesoreSliderVal").textContent = String(v);
  $("eyesoreLevelWord").textContent = eyesoreWord(v);
  if (!usingEyesore) return;
  ensureEyesoreMaterials();
  renderSource();
  process();
}
$("eyesoreSlider").addEventListener("input", onEyesoreParamChange);
["eyesoreStyle", "eyesoreSymmetry"].forEach(id => $(id).addEventListener("change", onEyesoreParamChange));
$("eyesoreSeed").addEventListener("change", onEyesoreParamChange);
$("eyesoreReroll").onclick = () => {
  $("eyesoreSeed").value = Math.floor(Math.random() * 4294967296);
  onEyesoreParamChange();
};

/* ---------------------------------------------------------
   KNOTWORK MODE (v2.14)
   A dwarven knotwork pattern generated straight at the grid's
   own resolution by the pure KNOT module (js/knotwork.js).
   Two materials: activePalette[0] = background block,
   activePalette[1] = strand block. Same seed + params always
   regenerate the identical pattern; the dice rerolls the seed.
   --------------------------------------------------------- */
function readKnotSpec() {
  return {
    seed: (+$("knotSeed").value || 1) >>> 0,
    density: +$("knotDensity").value || 0,
    detail: $("knotDetail").value || "medium",
    bandWidth: +$("knotBand").value || 3,
    template: $("knotTemplate").value || "band",
    junctions: (window.knotJunctions || []).slice(),
    junctionNode: $("knotNode").value || "medallion",
    weave: $("knotWeave").value || "alternate",
    border: $("knotBorder").value || "cord",
    symmetry: $("knotSymmetry").value || "none",
  };
}

function knotWord(v) {
  return v <= 20 ? "plait" : v <= 45 ? "balanced" : v <= 70 ? "knotty" : "baroque";
}

/* Fill the active palette with the two knotwork materials: a light
   background block and a dark strand block (highest-contrast pair,
   seeded so rerolling varies the choice). Only while machine-owned. */
function ensureKnotMaterials() {
  if (!usingKnot || !gamePalette.length) return;
  if (!paletteAuto && activePalette.length >= 2) return;
  const pool = usablePalette();
  if (pool.length < 2) return;
  const items = pool.map(b => {
    const rgb = CM.hexToRgb(b.color);
    return { block: b, L: CM.rgbToOklab(rgb[0], rgb[1], rgb[2])[0] };
  }).sort((a, b) => a.L - b.L);
  const rng = KNOT.canonical(readKnotSpec()) && EYESORE.mulberry32(((+$("knotSeed").value || 1) ^ 0x6a09e667) >>> 0);
  const darkPool = items.slice(0, Math.max(1, Math.floor(items.length * 0.3)));
  const lightPool = items.slice(Math.max(darkPool.length, items.length - Math.max(1, Math.floor(items.length * 0.3))));
  const strand = darkPool[Math.floor(rng() * darkPool.length)].block;
  let bg = lightPool[Math.floor(rng() * lightPool.length)].block;
  if (bg.code === strand.code) bg = items[items.length - 1].block;
  activePalette = [
    { ...bg, custom: false, matchScore: undefined },
    { ...strand, custom: false, matchScore: undefined },
  ];
  paletteAuto = true;
  renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
}

function onKnotParamChange() {
  const v = +$("knotDensity").value || 0;
  $("knotDensityVal").textContent = String(v);
  $("knotDensityWord").textContent = knotWord(v);
  if (!usingKnot) return;
  ensureKnotMaterials();
  renderSource();
  process();
}
$("knotDensity").addEventListener("input", onKnotParamChange);
["knotTemplate", "knotBand", "knotDetail", "knotWeave", "knotBorder", "knotNode", "knotSymmetry"]
  .forEach(id => $(id).addEventListener("change", onKnotParamChange));
$("knotSeed").addEventListener("change", onKnotParamChange);
$("knotReroll").onclick = () => {
  $("knotSeed").value = Math.floor(Math.random() * 4294967296);
  onKnotParamChange();
};
$("knotClearJ").onclick = () => {
  window.knotJunctions = [];
  onKnotParamChange();
};

/* Step-1 live preview + junction click editing.
   Maps a click to unit coordinates with the same layout maths as the
   core (vertical band: u along the band axis = rows, dir = side). */
function drawKnotPreview() {
  const c = $("knotPreview");
  const bx = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksX").value || 1));
  const by = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksY").value || 1));
  const tw = bx * VOX, th = by * VOX;
  c.width = tw; c.height = th;
  const colors = activePalette.map(p => hexToRgb(p.color));
  if (!colors.length) return;
  const idx = KNOT.render(readKnotSpec(), tw, th);
  const im = c.getContext("2d").createImageData(tw, th);
  for (let i = 0; i < tw * th; i++) {
    const col = colors[idx[i]] || colors[0];
    im.data[i * 4] = col[0]; im.data[i * 4 + 1] = col[1]; im.data[i * 4 + 2] = col[2]; im.data[i * 4 + 3] = 255;
  }
  c.getContext("2d").putImageData(im, 0, 0);
}

$("knotPreview").addEventListener("click", e => {
  if (!usingKnot || !["band", "tsection"].includes($("knotTemplate").value)) return;
  const c = $("knotPreview");
  const rect = c.getBoundingClientRect();
  const vx = (e.clientX - rect.left) * (c.width / rect.width);
  const vy = (e.clientY - rect.top) * (c.height / rect.height);
  const spec = readKnotSpec();
  const u = { coarse: 32, medium: 24, fine: 16 }[spec.detail] || 24;
  const tw = c.width, th = c.height;
  const nu = Math.max(2, Math.round(tw / u)), nv = Math.max(2, Math.round(th / u));
  const bw = spec.bandWidth;
  const vertical = th >= tw;
  const c0 = Math.max(0, Math.floor((nu - bw) / 2));
  const r0 = Math.max(0, Math.floor((nv - bw) / 2));
  const xu = vx / (tw / nu), yu = vy / (th / nv);
  const L = vertical ? nv : nu;
  const alongHalf = bw / 2 - (bw >> 1);
  let dir, anchor;
  if (vertical) {
    if (xu < c0) dir = "n"; else if (xu >= c0 + bw) dir = "p"; else dir = null;
    anchor = Math.max(0, Math.min(L - 1, Math.round(yu - alongHalf)));
  } else {
    if (yu < r0) dir = "n"; else if (yu >= r0 + bw) dir = "p"; else dir = null;
    anchor = Math.max(0, Math.min(L - 1, Math.round(xu - alongHalf)));
  }
  if (!dir) {                       // inside the band: drop the nearest junction
    const juncs = window.knotJunctions || [];
    let best = -1, bestD = 1.6;
    juncs.forEach((j, i) => { const d = Math.abs(j.u - anchor); if (d < bestD) { bestD = d; best = i; } });
    if (best >= 0) juncs.splice(best, 1);
    window.knotJunctions = juncs;
  } else {
    const juncs = window.knotJunctions || [];
    const hit = juncs.findIndex(j => j.dir === dir && Math.abs(j.u - anchor) <= 1);
    if (hit >= 0) juncs.splice(hit, 1); else juncs.push({ u: anchor, dir });
    window.knotJunctions = juncs;
  }
  onKnotParamChange();
});


/* Step-1 live preview: the tile drawn 2×2 so the seam is visible while the
   slider is still being dragged. */
function drawEyesoreStepPreview(idx, tw, th, colors) {
  const c = $("eyesorePreview");
  c.width = tw * 2; c.height = th * 2;
  const g = c.getContext("2d");
  const im = g.createImageData(tw * 2, th * 2);
  for (let y = 0; y < th * 2; y++) for (let x = 0; x < tw * 2; x++) {
    const col = colors[idx[(y % th) * tw + (x % tw)]];
    const d = (y * tw * 2 + x) * 4;
    im.data[d] = col[0]; im.data[d + 1] = col[1]; im.data[d + 2] = col[2]; im.data[d + 3] = 255;
  }
  g.putImageData(im, 0, 0);
}

function renderSource() {
  if (!usingText && img) {
    srcCanvas.width = img.naturalWidth; srcCanvas.height = img.naturalHeight;
    srcCtx.clearRect(0, 0, srcCanvas.width, srcCanvas.height);
    srcCtx.drawImage(img, 0, 0);
  } else if (usingText) {
    const text = $("textInput").value || " ";
    const fontFam = activeFontFamily();
    const fs = 100;
    srcCtx.font = `bold ${fs}px ${fontFam}`;
    const tw = Math.ceil(srcCtx.measureText(text).width) || 1;
    srcCanvas.width = tw + 20; srcCanvas.height = Math.ceil(fs * 1.5);
    srcCtx.clearRect(0, 0, srcCanvas.width, srcCanvas.height);
    srcCtx.font = `bold ${fs}px ${fontFam}`;
    srcCtx.textBaseline = "middle";
    srcCtx.fillStyle = $("textColor").value;
    srcCtx.fillText(text, 10, srcCanvas.height / 2);
  } else if (usingEyesore) {
    // The pattern lives exactly on the block grid: tw×th source pixels.
    const bx = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksX").value || 1));
    const by = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksY").value || 1));
    const tw = bx * VOX, th = by * VOX;
    srcCanvas.width = tw; srcCanvas.height = th;
    const colors = activePalette.map(p => hexToRgb(p.color));
    if (colors.length) {
      const idx = EYESORE.renderPattern(readEyesoreSpec(), tw, th, colors);
      const im = srcCtx.createImageData(tw, th);
      for (let i = 0; i < tw * th; i++) {
        const c = colors[idx[i]];
        im.data[i * 4] = c[0]; im.data[i * 4 + 1] = c[1]; im.data[i * 4 + 2] = c[2]; im.data[i * 4 + 3] = 255;
      }
      srcCtx.putImageData(im, 0, 0);
    }
  } else if (usingKnot) {
    // Knotwork is generated straight at the block grid, 1 px = 1 voxel.
    // activePalette[0] is the background block, [1] the strand block.
    const bx = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksX").value || 1));
    const by = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksY").value || 1));
    const tw = bx * VOX, th = by * VOX;
    srcCanvas.width = tw; srcCanvas.height = th;
    const colors = activePalette.map(p => hexToRgb(p.color));
    if (colors.length) {
      const idx = KNOT.render(readKnotSpec(), tw, th);
      const im = srcCtx.createImageData(tw, th);
      for (let i = 0; i < tw * th; i++) {
        const c = colors[idx[i]] || colors[0];
        im.data[i * 4] = c[0]; im.data[i * 4 + 1] = c[1]; im.data[i * 4 + 2] = c[2]; im.data[i * 4 + 3] = 255;
      }
      srcCtx.putImageData(im, 0, 0);
    }
    drawKnotPreview();
  } else {
    srcCanvas.width = 0; srcCanvas.height = 0;
  }

  // Reset crop if the source dimensions changed
  if (srcCanvas.width !== lastSrcW || srcCanvas.height !== lastSrcH) {
    crop = {x: 0, y: 0, w: srcCanvas.width, h: srcCanvas.height};
    lastSrcW = srcCanvas.width; lastSrcH = srcCanvas.height;
  }

  const has = hasSource();
  $("stage").style.display = has ? "inline-block" : "none";
  $("editorEmpty").style.display = has ? "none" : "flex";
  const cropUi = has && !usingText && !usingEyesore && !usingKnot;
  $("cropToolbar").style.display = cropUi ? "grid" : "none";
  $("cropActions").style.display = cropUi ? "flex" : "none";
  $("editorKeys").style.display = cropUi ? "block" : "none";
  $("textCropNote").style.display = (has && (usingText || usingEyesore || usingKnot)) ? "block" : "none";

  if (has) {
    const ec = $("editCanvas");
    ec.width = srcCanvas.width; ec.height = srcCanvas.height;
    ec.getContext("2d").drawImage(srcCanvas, 0, 0);
    updateCropUI();
  }
}

/* ---------- image loading (file / drop / paste) ---------- */
function loadFromImage(im) {
  img = im;
  // A new file is a new composition, even when it has the same dimensions as
  // the previous one. Keeping the old crop here makes different images look
  // deceptively identical when the prior crop was narrow or off-centre.
  crop = {x: 0, y: 0, w: im.naturalWidth, h: im.naturalHeight};
  lastSrcW = im.naturalWidth;
  lastSrcH = im.naturalHeight;
  showTab("image");
  renderSource();

  const applySuggestions = () => {
    // Palette loading is asynchronous; do not analyse against an empty palette
    // if the user selects an image before block-palette.json has arrived.
    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = im.naturalWidth; tempCanvas.height = im.naturalHeight;
    tempCanvas.getContext("2d").drawImage(im, 0, 0);
    suggestedPalette = generateSuggestedPalette();
    activePalette = suggestedPalette.slice(0, maxMaterials())
      .map(s => ({...s, custom: false, matchScore: undefined}));
    paletteAuto = true;
    renderPaletteBar();
    renderSuggestedPalette();
    renderPaletteGrid();
    process();
    updatePresetRecommendation();
  };

  if (gamePalette.length) applySuggestions();
  else if (paletteReady) paletteReady.then(applySuggestions);
  else applySuggestions();
  goStep(2); // advance the wizard to the grid step — the grid decides how the crop must be shaped
  // With ratio lock on, the rectangle must already match the grid, otherwise
  // "cover" silently re-crops inside the visible selection.
  if (ratioLocked()) cropToRatio(); else updateCropUI();
  process();
  showToast(`Loaded ${im.naturalWidth}×${im.naturalHeight}px`);
}

$("fileInput").onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  imageFileToImg(f);
};

/* ---------- schematic import (v2.12) ----------
   Reads a VS schematic, projects the painted face to a per-pixel grid of block
   codes, colourises it from the loaded palettes and feeds it through the normal
   pipeline. From there the existing crop/grid/quantise steps re-target the art
   at whatever palette the user picks. */
function schematicColorMap() {
  const m = new Map();
  for (const e of [...(gamePalette || []), ...(typeof mcbcPalette !== "undefined" ? mcbcPalette : [])]) {
    if (!e || !e.code || !e.color) continue;
    m.set(e.code.includes(":") ? e.code : "game:" + e.code, e.color);
  }
  return m;
}

function loadSchematicObject(schem) {
  if (!window.CMSchem) { alert("Schematic codec not loaded."); return false; }
  let proj;
  try {
    proj = CMSchem.schematicToPixels(schem, {face: "auto"});
  } catch (e) {
    console.error(e);
    alert("That file does not look like a Vintage Story schematic: " + e.message);
    return false;
  }
  if (!proj.w || !proj.h) { alert("Schematic is empty."); return false; }

  const colours = schematicColorMap();
  const unknown = new Set();
  const cv = document.createElement("canvas");
  cv.width = proj.w; cv.height = proj.h;
  const cx = cv.getContext("2d");
  const im = cx.createImageData(proj.w, proj.h);
  for (let i = 0; i < proj.pixels.length; i++) {
    const code = proj.pixels[i];
    if (!code) continue;                       // air stays transparent
    let hex = colours.get(code);
    if (!hex) { unknown.add(code); hex = "#ff00ff"; }
    im.data[i * 4] = parseInt(hex.slice(1, 3), 16);
    im.data[i * 4 + 1] = parseInt(hex.slice(3, 5), 16);
    im.data[i * 4 + 2] = parseInt(hex.slice(5, 7), 16);
    im.data[i * 4 + 3] = 255;
  }
  cx.putImageData(im, 0, 0);

  // 1 px == 1 voxel: match the grid to the import so nothing gets resampled
  $("blocksX").value = String(proj.blocksX);
  $("blocksY").value = String(proj.blocksY);

  const hint = $("schemImportHint");
  if (hint) {
    const u = [...unknown];
    hint.innerHTML = `Imported <b>${proj.blocksX}×${proj.blocksY} blocks</b> `
      + `(${proj.w}×${proj.h} px, painted face: ${proj.face}), `
      + `${Object.keys(proj.codes).length} materials`
      + (u.length ? `, <span style="color:#e06c75">${u.length} unknown to the palette</span> (magenta)` : "")
      + ". Pick a palette preset to re-target it.";
  }
  if (unknown.size) console.warn("schematic import: unknown materials", [...unknown]);

  const img = new Image();
  img.onload = () => loadFromImage(img);
  img.src = cv.toDataURL();
  return true;
}

$("schemInput").onchange = e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  const fr = new FileReader();
  fr.onload = () => {
    try { loadSchematicObject(JSON.parse(String(fr.result))); }
    catch (err) { console.error(err); alert("Could not read that JSON: " + err.message); }
  };
  fr.readAsText(f);
};

function imageFileToImg(f) {
  const url = URL.createObjectURL(f);
  const im = new Image();
  im.onload = () => { loadFromImage(im); URL.revokeObjectURL(url); };
  im.src = url;
}

/* drag & drop onto the whole editor shell */
const shell = $("editorShell");
["dragover", "dragenter"].forEach(ev => shell.addEventListener(ev, e => { e.preventDefault(); shell.style.borderColor = "var(--accent)"; }));
["dragleave", "drop"].forEach(ev => shell.addEventListener(ev, e => { e.preventDefault(); shell.style.borderColor = ""; }));
shell.addEventListener("drop", e => {
  const f = e.dataTransfer?.files?.[0];
  if (f && f.type.startsWith("image/")) imageFileToImg(f);
});

/* clipboard paste (works anywhere in the app) */
document.addEventListener("paste", e => {
  for (const item of e.clipboardData?.items || []) {
    if (item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) { imageFileToImg(f); e.preventDefault(); return; }
    }
  }
});

/* =========================================================
   PALETTE
   ========================================================= */
async function loadGamePalette() {
  const loading = $("paletteLoading");
  const search = $("paletteSearch");
  const tabs = $("paletteTabs");
  const grid = $("paletteGrid");
  try {
    const resp = await fetch("block-palette.json", {cache: "no-cache"});
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    gamePalette = data.blocks || [];
    console.log(`Loaded ${gamePalette.length} blocks from game assets`);
  } catch (e) {
    console.warn("Could not load block-palette.json, using fallback:", e);
    $("paletteError").style.display = "block";
    $("paletteError").textContent = "⚠ block-palette.json not reachable (serving from file://?) — using 16-block fallback. Serve the folder with a web server for the full 216-block palette.";
    gamePalette = [
      {name:"Granite",code:"rock-granite",color:"#908a7e",category:"Rock",texture:""},
      {name:"Andesite",code:"rock-andesite",color:"#727b82",category:"Rock",texture:""},
      {name:"Basalt",code:"rock-basalt",color:"#333333",category:"Rock",texture:""},
      {name:"Sandstone",code:"rock-sandstone",color:"#c49d66",category:"Rock",texture:""},
      {name:"Limestone",code:"rock-limestone",color:"#b6ac90",category:"Rock",texture:""},
      {name:"Marble (White)",code:"rock-whitemarble",color:"#c5c8c8",category:"Rock",texture:""},
      {name:"Marble (Green)",code:"rock-greenmarble",color:"#b1b2a2",category:"Rock",texture:""},
      {name:"Marble (Red)",code:"rock-redmarble",color:"#c1aa91",category:"Rock",texture:""},
      {name:"Obsidian",code:"rock-obsidian",color:"#110a19",category:"Rock",texture:""},
      {name:"Oak Planks",code:"planks-oak",color:"#806246",category:"Planks",texture:""},
      {name:"Birch Planks",code:"planks-birch",color:"#a88e65",category:"Planks",texture:""},
      {name:"Pine Planks",code:"planks-pine",color:"#875a24",category:"Planks",texture:""},
      {name:"Acacia Planks",code:"planks-acacia",color:"#77432d",category:"Planks",texture:""},
      {name:"Cobblestone",code:"cobblestone-granite",color:"#726c60",category:"Cobblestone",texture:""},
      {name:"Brick (Clay)",code:"brick-claystone",color:"#846c4d",category:"Bricks",texture:""},
      {name:"Plaster",code:"plaster-plain",color:"#c1c0b9",category:"Plaster",texture:""},
    ];
  }
  loading.style.display = "none";
  search.style.display = "block";
  tabs.style.display = "flex";
  grid.style.display = "grid";
  renderTabs();
  renderPaletteGrid();
  updateDrawerCount();

  // Optional mod palette: non-fatal. If the file is not there the checkbox
  // stays inert with a note, everything else keeps working.
  try {
    const r2 = await fetch("block-palette-mcbc.json", {cache: "no-cache"});
    if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
    const d2 = await r2.json();
    mcbcPalette = (d2.blocks || []).map(b => ({...b}));
    mcbcLoaded = mcbcPalette.length > 0;
    if (!mcbcLoaded) throw new Error("empty palette");
  } catch (e) {
    console.warn("Optional MCBC palette not loaded:", e);
    mcbcLoaded = false;
    const note = $("mcbcError");
    note.style.display = "block";
    note.textContent = "ℹ Optional mod palette (block-palette-mcbc.json) not reachable — the presets that include More Creative Block Colors fall back to vanilla blocks. Everything else works.";
  }
  renderPresetUI();
  // Presets can include MCBC from the moment the page loads, so the drawer
  // must re-render once the mod palette is attached (or has failed).
  renderTabs(); renderPaletteGrid(); renderPaletteBar(); updateDrawerCount();
}

function renderTabs() {
  const tabs = $("paletteTabs");
  const categories = ["all", ...new Set(usablePalette().map(b => b.category))];
  tabs.innerHTML = categories.map(cat =>
    `<button class="palette-tab ${cat === currentTab ? "active" : ""}" data-cat="${cat}">${cat === "all" ? "All" : cat}</button>`
  ).join("");
  tabs.querySelectorAll(".palette-tab").forEach(btn => {
    btn.onclick = () => { currentTab = btn.dataset.cat; renderTabs(); renderPaletteGrid(); };
  });
}

function renderPaletteGrid() {
  const grid = $("paletteGrid");
  const search = $("paletteSearch").value.toLowerCase();
  const filtered = usablePalette().filter(b =>
    (currentTab === "all" || b.category === currentTab) &&
    b.name.toLowerCase().includes(search)
  );
  if (filtered.length === 0) {
    grid.innerHTML = `<div class="empty-state">No blocks match "${search}"${currentTab !== "all" ? ` in ${currentTab}` : ""}</div>`;
    updateDrawerFilterHint(0);
    return;
  }
  grid.innerHTML = filtered.map((b) => {
    const isActive = activePalette.some(a => a.code === b.code);
    const sugg = suggestedPalette.find(s => s.code === b.code);
    let cls = "palette-item";
    if (isActive) cls += " in-active";
    else if (sugg) cls += " suggested";
    return `
      <div class="${cls}" data-code="${b.code}" draggable="true" title="${b.name} (${b.category})${sugg ? ` — ${sugg.matchScore}% match` : ''}">
        <div class="swatch" style="--c:${b.color}"></div>
        <div class="name">${b.name}</div>
        <div class="cat">${b.category}</div>
        ${sugg && !isActive ? `<div class="match-score">${sugg.matchScore}%</div>` : ''}
      </div>`;
  }).join("");
  updateDrawerFilterHint(filtered.length);
  grid.querySelectorAll(".palette-item").forEach(el => {
    el.onclick = () => { if (!el.classList.contains("dragging")) addToActivePalette(el.dataset.code); };
    el.ondragstart = e => { el.classList.add("dragging"); e.dataTransfer.setData("text/plain", el.dataset.code); e.dataTransfer.effectAllowed = "copy"; };
    el.ondragend = () => el.classList.remove("dragging");
  });
}

function updateDrawerFilterHint(count) {
  const search = $("paletteSearch").value;
  $("drawerFilterHint").textContent = search ? `${count} matches` : `${usablePalette().length} blocks`;
}
function updateDrawerCount() { $("drawerCount").textContent = `(${usablePalette().length})`; }

$("drawerTrigger").onclick = () => {
  drawerOpen = !drawerOpen;
  $("paletteDrawer").classList.toggle("open", drawerOpen);
  $("drawerTrigger").classList.toggle("open", drawerOpen);
};

function addToActivePalette(code) {
  if (activePalette.length >= maxMaterials()) return showToast(`Maximum ${maxMaterials()} materials for this grid (16 per block)`, true);
  const block = usablePalette().find(b => b.code === code);
  if (!block || activePalette.some(a => a.code === code)) return;
  activePalette.push({...block, custom: false});
  paletteAuto = false;
  renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
  process();
  showToast(`Added ${block.name}`);
}

function removeFromActivePalette(index) {
  activePalette.splice(index, 1);
  paletteAuto = false;
  renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
  process();
}

function renderPaletteBar() {
  const bar = $("paletteBar");
  const chipsHtml = activePalette.map((p, i) => `
    <span class="palette-chip${highlight && highlight.pinned && highlight.code === p.code ? " hl-active" : ""}" style="--c:${p.color}" draggable="true" data-index="${i}" title="Click: highlight every voxel of this material in the picture">
      <i></i>${p.name}
      <span class="remove" title="Remove">✕</span>
    </span>`).join("");
  bar.innerHTML = activePalette.length
    ? `<span class="palette-bar-label">Active</span>` + chipsHtml
    : `<span class="palette-bar-label">Active palette — empty</span>`;
  $("paletteBarHint").textContent =
    `${activePalette.length}/${maxMaterials()} materials — 16 per chiseled block`;
  $("paletteBarHint").style.color =
    activePalette.length > maxMaterials() ? "var(--warn)" : "";

  let dragSrcIdx = null;
  bar.querySelectorAll(".palette-chip").forEach(chip => {
    chip.ondragstart = e => { dragSrcIdx = +chip.dataset.index; chip.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", "reorder:" + dragSrcIdx); };
    chip.ondragend = () => chip.classList.remove("dragging");
    chip.ondragover = e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; };
    chip.ondrop = e => {
      e.preventDefault(); e.stopPropagation();
      const targetIdx = +chip.dataset.index;
      if (dragSrcIdx !== null && dragSrcIdx !== targetIdx) {
        const [moved] = activePalette.splice(dragSrcIdx, 1);
        activePalette.splice(targetIdx, 0, moved);
        renderPaletteBar(); process();
      }
    };
    chip.querySelector(".remove").onclick = e => { e.stopPropagation(); removeFromActivePalette(+chip.dataset.index); };
    chip.onclick = () => {
      if (chip.classList.contains("dragging")) return;
      const p = activePalette[+chip.dataset.index];
      if (p) togglePin(p.code, "picture", null);   // picture-wide highlight, pinned
    };
  });

  bar.ondragover = e => { e.preventDefault(); bar.classList.add("drag-over"); };
  bar.ondragleave = () => bar.classList.remove("drag-over");
  bar.ondrop = e => {
    e.preventDefault(); bar.classList.remove("drag-over");
    const code = e.dataTransfer.getData("text/plain");
    if (code && !code.startsWith("reorder:")) addToActivePalette(code);
  };
}

$("addCustom").onclick = () => {
  const name = $("customName").value.trim();
  const color = $("customColor").value;
  if (!name) return showToast("Enter a name", true);
  if (activePalette.length >= maxMaterials()) return showToast(`Max ${maxMaterials()} materials for this grid (16 per block)`, true);
  activePalette.push({name, code: `custom-${Date.now()}`, color, category: "Custom", custom: true});
  paletteAuto = false;   // a custom block makes the palette hand-curated
  $("customName").value = "";
  renderPaletteBar();
  process();
};
$("paletteSearch").oninput = renderPaletteGrid;

/* =========================================================
   SUGGESTED PALETTE
   ========================================================= */
function generateSuggestedPalette() {
  // Pick the blocks that best reproduce what the pipeline actually produces,
  // not the raw full-resolution upload. Matching against the full-res image
  // (mostly backdrop, with compression noise) is why suggestions used to
  // include several near-identical greys and almost no saturated colours.
  if (!hasSource() || !gamePalette.length) return [];
  const bx = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksX").value || 1));
  const by = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksY").value || 1));
  const tw = bx * VOX, th = by * VOX;

  const fr = fitRect({x: crop.x, y: crop.y, w: Math.max(1, crop.w), h: Math.max(1, crop.h)}, tw, th, $("fitMode").value);
  const grab = grabSource(fr.rect);
  let data = grab.data, w = grab.w, h = grab.h;

  let alpha = new Float32Array(w * h).fill(1);
  if ($("bgMode").value === "remove") {
    alpha = sourceHasAlpha(data, w, h)
      ? alphaFromChannel(data, w, h)
      : CM.buildAlpha(data, w, h, ...(() => {
          const bgInfo = CM.detectBackground(data, w, h);
          const manual = +$("bgTol").value;
          return [bgInfo.color, manual > 0 ? manual : bgInfo.tol];
        })());
  }
  const nsSel2 = $("nativeScale").value;
  const ns2 = nsSel2 === "auto" ? CM.detectNativeScale(data, w, h, 12) : parseInt(nsSel2, 10) || 1;
  if (ns2 > 1) {
    const dec = CM.decimate(data, w, h, alpha, ns2);
    data = dec.data; alpha = dec.alpha; w = dec.w; h = dec.h;
  }
  const alphaThresh = Math.max(0.05, Math.min(0.95, (+$("alphaThresh").value || 40) / 100));
  const dw = Math.max(1, Math.round(fr.inner.dw)), dh = Math.max(1, Math.round(fr.inner.dh));
  const cells = CM.resampleCells(data, w, h, alpha, dw, dh, $("sampleMode").value, alphaThresh);

  const pool = usablePalette();
  // Suggest more for bigger grids (each block holds its own 16 materials),
  // but greedy selection stops paying off beyond ~24 — beyond that it starts
  // fitting compression noise instead of content.
  const suggestN = Math.min(maxMaterials(), 24);
  const idxs = CM.selectPalette(cells.rgb, cells.cov, pool, suggestN, {
    alphaThresh, useLab: true, votes: 24,
  });

  const out = [];
  const seen = new Set();
  for (const i of idxs) {
    const b = pool[i];
    if (!b || seen.has(b.name)) continue;   // two blocks can share a display name
    seen.add(b.name);
    out.push({...b, matchScore: "auto"});
  }
  return out;
}


function kmeans(points, k, maxIter = 10) {
  if (points.length <= k) return points;
  // Deterministic farthest-point seeding. Random seeds made the same image
  // produce a different active palette from one load to the next.
  const centroids = [[...points[0]]];
  while (centroids.length < k) {
    let chosen = points[0], farthest = -1;
    for (const p of points) {
      let nearestDist = Infinity;
      for (const c of centroids) {
        const dist = (p[0]-c[0])**2 + (p[1]-c[1])**2 + (p[2]-c[2])**2;
        if (dist < nearestDist) nearestDist = dist;
      }
      if (nearestDist > farthest) { farthest = nearestDist; chosen = p; }
    }
    centroids.push([...chosen]);
  }
  for (let iter = 0; iter < maxIter; iter++) {
    const clusters = Array.from({length: k}, () => []);
    for (const p of points) {
      let best = 0, bestDist = Infinity;
      for (let i = 0; i < k; i++) {
        const c = centroids[i];
        const dist = (p[0]-c[0])**2 + (p[1]-c[1])**2 + (p[2]-c[2])**2;
        if (dist < bestDist) { bestDist = dist; best = i; }
      }
      clusters[best].push(p);
    }
    let moved = false;
    for (let i = 0; i < k; i++) {
      if (!clusters[i].length) continue;
      const sum = clusters[i].reduce((a, p) => [a[0]+p[0], a[1]+p[1], a[2]+p[2]], [0,0,0]);
      const newC = [sum[0]/clusters[i].length, sum[1]/clusters[i].length, sum[2]/clusters[i].length];
      if ((newC[0]-centroids[i][0])**2 + (newC[1]-centroids[i][1])**2 + (newC[2]-centroids[i][2])**2 > 1) moved = true;
      centroids[i] = newC;
    }
    if (!moved) break;
  }
  return centroids;
}

function renderSuggestedPalette() {
  const grid = $("suggestedGrid");
  const hint = $("suggestedHint");
  const applyBtn = $("applySuggested");
  if (suggestedPalette.length === 0) {
    grid.style.display = "none"; applyBtn.style.display = "none"; hint.style.display = "inline";
    return;
  }
  grid.style.display = "grid"; applyBtn.style.display = "inline-block"; hint.style.display = "none";
  grid.innerHTML = suggestedPalette.map((b) => {
    const isActive = activePalette.some(a => a.code === b.code);
    let cls = "palette-item suggested";
    if (isActive) cls += " in-active";
    return `
      <div class="${cls}" data-code="${b.code}" draggable="true" title="${b.name} (${b.category}) — ${b.matchScore}% match">
        <div class="swatch" style="--c:${b.color}"></div>
        <div class="name">${b.name}</div>
        <div class="cat">${b.category}</div>
        <div class="match-score">${b.matchScore}% match</div>
      </div>`;
  }).join("");
  grid.querySelectorAll(".palette-item").forEach(el => {
    el.onclick = () => { if (!el.classList.contains("dragging")) addToActivePalette(el.dataset.code); };
    el.ondragstart = e => { el.classList.add("dragging"); e.dataTransfer.setData("text/plain", el.dataset.code); e.dataTransfer.effectAllowed = "copy"; };
    el.ondragend = () => el.classList.remove("dragging");
  });
}

$("applySuggested").onclick = () => {
  let added = 0;
  for (const s of suggestedPalette) {
    if (activePalette.length >= maxMaterials()) break;
    if (!activePalette.some(a => a.code === s.code)) {
      activePalette.push({...s, custom: false, matchScore: undefined});
      added++;
    }
  }
  if (added > 0) {
    renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette(); process();
    showToast(`Added ${added} suggested materials`);
  } else showToast("Nothing new to add (palette full or all added)", true);
};

/* =========================================================
   COLOR UTILS + QUANTIZATION
   ========================================================= */
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [n>>16&255, n>>8&255, n&255]; }
function srgbToLinear(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
function rgbToLab([r, g, b]) {
  r = srgbToLinear(r); g = srgbToLinear(g); b = srgbToLinear(b);
  let x = (0.4124*r + 0.3576*g + 0.1805*b) / 0.95047;
  let y = (0.2126*r + 0.7152*g + 0.0722*b);
  let z = (0.0193*r + 0.1192*g + 0.9505*b) / 1.08883;
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787*t + 16/116;
  x = f(x); y = f(y); z = f(z);
  return [116*y - 16, 500*(x - y), 200*(y - z)];
}

let palRgb, palLab, pal = [];
function rebuildPaletteCache() {
  palRgb = activePalette.map(p => hexToRgb(p.color));
  palLab = palRgb.map(rgbToLab);
}
function nearest(r, g, b, useLab) {
  let bi = 0, bd = Infinity;
  if (useLab) {
    const [L, a, bb] = rgbToLab([r, g, b]);
    for (let i = 0; i < palLab.length; i++) {
      const p = palLab[i];
      const d = (L-p[0])**2 + (a-p[1])**2 + (bb-p[2])**2;
      if (d < bd) { bd = d; bi = i; }
    }
  } else {
    for (let i = 0; i < palRgb.length; i++) {
      const p = palRgb[i];
      const d = 0.30*(r-p[0])**2 + 0.59*(g-p[1])**2 + 0.11*(b-p[2])**2;
      if (d < bd) { bd = d; bi = i; }
    }
  }
  return bi;
}

const BAYER4 = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];

/* =========================================================
   MAIN PROCESSING (crop-aware, smoothing-aware)
   ========================================================= */
/* ============ conversion pipeline ============ */

/* Read an arbitrary source rect out of the loaded image, no smoothing. */
function grabSource(rect) {
  const w = Math.max(1, Math.round(rect.w)), h = Math.max(1, Math.round(rect.h));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const cx = c.getContext("2d", { willReadFrequently: true });
  cx.imageSmoothingEnabled = false;
  cx.drawImage(srcCanvas, Math.round(rect.x), Math.round(rect.y), w, h, 0, 0, w, h);
  return { data: cx.getImageData(0, 0, w, h).data, w, h };
}

/* Images that already carry transparency (PNG sprites, rendered text) must use
   their alpha channel directly: guessing a backdrop colour there either keys
   out nothing or keys out the subject. */
function sourceHasAlpha(data, w, h) {
  const step = Math.max(4, Math.floor((w * h) / 20000));
  for (let p = 0; p < w * h; p += step) if (data[p * 4 + 3] < 200) return true;
  return false;
}
function alphaFromChannel(data, w, h) {
  const a = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) a[p] = data[p * 4 + 3] / 255;
  return a;
}

/* Which source rect maps to the target, and where it lands in the target. */
function fitRect(rect, tw, th, fit) {
  const sAr = rect.w / rect.h, tAr = tw / th;
  if (fit === "stretch") return { rect, inner: { dw: tw, dh: th, dx: 0, dy: 0 } };
  if (fit === "contain") {
    let dw, dh;
    if (sAr > tAr) { dw = tw; dh = tw / sAr; } else { dh = th; dw = th * sAr; }
    return { rect, inner: { dw, dh, dx: (tw - dw) / 2, dy: (th - dh) / 2 } };
  }
  // cover: shrink the source rect to the target ratio, centred
  const r = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  if (sAr > tAr) { r.w = rect.h * tAr; r.x = rect.x + (rect.w - r.w) / 2; }
  else { r.h = rect.w / tAr; r.y = rect.y + (rect.h - r.h) / 2; }
  return { rect: r, inner: { dw: tw, dh: th, dx: 0, dy: 0 } };
}

/* Each chiseled block face holds at most 16 distinct materials (VS
   multimaterial limit — per block, not per image). Global nearest-matching
   can exceed that inside a single block, so merge: repeatedly take the
   block's least-used material and fold it into the perceptually nearest
   material that survives in the same block. Every merge reduces the block's
   distinct material count by exactly one, so the loop terminates. */
function capBlockMaterials(data, tw, bx, by) {
  const capped = [];
  for (let byy = 0; byy < by; byy++) {
    for (let bxx = 0; bxx < bx; bxx++) {
      let before = -1;
      for (let guard = 0; guard < 300; guard++) {
        const counts = new Map();
        for (let y = byy * VOX; y < (byy + 1) * VOX; y++)
          for (let x = bxx * VOX; x < (bxx + 1) * VOX; x++) {
            const idx = data[y * tw + x];
            if (idx === 255) continue;
            counts.set(idx, (counts.get(idx) || 0) + 1);
          }
        if (counts.size <= MAX_MATERIALS) break;
        if (before < 0) before = counts.size;
        let minIdx = -1, minN = Infinity;
        for (const [idx, n] of counts)
          if (n < minN || (n === minN && idx < minIdx)) { minN = n; minIdx = idx; }
        const f = palRgb[minIdx];
        const from = CM.rgbToOklab(f[0], f[1], f[2]);
        let bestIdx = -1, bestD = Infinity;
        for (const idx of counts.keys()) {
          if (idx === minIdx) continue;
          const c = palRgb[idx];
          const l = CM.rgbToOklab(c[0], c[1], c[2]);
          const d = (from[0] - l[0]) ** 2 + (from[1] - l[1]) ** 2 + (from[2] - l[2]) ** 2;
          if (d < bestD) { bestD = d; bestIdx = idx; }
        }
        for (let y = byy * VOX; y < (byy + 1) * VOX; y++)
          for (let x = bxx * VOX; x < (bxx + 1) * VOX; x++)
            if (data[y * tw + x] === minIdx) data[y * tw + x] = bestIdx;
      }
      if (before > 0) capped.push({ x: bxx + 1, y: byy + 1, from: before });
    }
  }
  return capped;
}

function process() {
  const hasPreviewSpace = activePalette.length > 0 && hasSource();
  $("previewEmpty").style.display = hasPreviewSpace ? "none" : "flex";
  $("stagePreview").style.display = hasPreviewSpace ? "inline-block" : "none";
  if (!hasPreviewSpace) {
    $("statsCards").innerHTML = "";
    $("stats").textContent = "";
    $("statsSummary").textContent = "Per-block voxel stats";
    $("previewTag").textContent = "—";
    $("inspectorBar").style.display = "none";
    hideTip();
    highlight = null;
    result = null;
    return;
  }
  rebuildPaletteCache();
  pal = palRgb.map(p => p.slice());
  renderSource();

  const bx = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksX").value || 1));
  const by = Math.max(1, Math.min(MAX_BLOCKS, +$("blocksY").value || 1));
  const tw = bx * VOX, th = by * VOX;
  $("sizeInfo").textContent = `${tw}×${th}`;
  $("previewTag").textContent = `${bx}×${by} blocks = ${tw}×${th} px`;

  const fit = $("fitMode").value;
  const bgSel = $("bgMode").value;
  const alphaThresh = Math.max(0.05, Math.min(0.95, (+$("alphaThresh").value || 40) / 100));
  const method = $("sampleMode").value;

  let rgb, cov;
  if (usingEyesore) {
    // The pattern is generated straight at the grid's own resolution with the
    // active palette's exact colours — nothing to crop, fit or resample, and
    // quantisation maps every pixel back to the exact block it came from.
    const colors = activePalette.map(p => hexToRgb(p.color));
    const ei = EYESORE.renderPattern(readEyesoreSpec(), tw, th, colors);
    rgb = new Float32Array(tw * th * 3);
    cov = new Float32Array(tw * th).fill(1);
    for (let i = 0; i < tw * th; i++) {
      const c = colors[ei[i]];
      rgb[i * 3] = c[0]; rgb[i * 3 + 1] = c[1]; rgb[i * 3 + 2] = c[2];
    }
    $("bgTolVal").textContent = "pattern";
    $("detectedScale").textContent = "generated 1:1";
    drawEyesoreStepPreview(ei, tw, th, colors);
  } else if (usingKnot) {
    // Same contract as eyesore: generated at grid resolution, quantised back
    // to the exact two blocks it was drawn from.
    const colors = activePalette.map(p => hexToRgb(p.color));
    const ki = KNOT.render(readKnotSpec(), tw, th);
    rgb = new Float32Array(tw * th * 3);
    cov = new Float32Array(tw * th).fill(1);
    for (let i = 0; i < tw * th; i++) {
      const c = colors[ki[i]] || colors[0];
      rgb[i * 3] = c[0]; rgb[i * 3 + 1] = c[1]; rgb[i * 3 + 2] = c[2];
    }
    $("bgTolVal").textContent = "pattern";
    $("detectedScale").textContent = "generated 1:1";
    drawKnotPreview();
  } else if (!usingText) {
  // ---- 1. source rect (crop, then fit)
  let base = { x: crop.x, y: crop.y, w: Math.max(1, crop.w), h: Math.max(1, crop.h) };
  const fr = fitRect(base, tw, th, fit);
  const grab = grabSource(fr.rect);
  let data = grab.data, w = grab.w, h = grab.h;

  // ---- 2. background -> alpha
  let alpha;
  if (bgSel === "remove") {
    if (sourceHasAlpha(data, w, h)) {
      alpha = alphaFromChannel(data, w, h);
      $("bgTolVal").textContent = "from alpha";
    } else {
      const bgInfo = CM.detectBackground(data, w, h);
      const manual = +$("bgTol").value;
      const tol = manual > 0 ? manual : bgInfo.tol;
      alpha = CM.buildAlpha(data, w, h, bgInfo.color, tol);
      $("bgTolVal").textContent = manual > 0 ? `manual ${manual}` : `auto ${bgInfo.tol.toFixed(0)}`;
    }
  } else {
    alpha = new Float32Array(w * h).fill(1);
    $("bgTolVal").textContent = "off";
  }

  // ---- 2b. recover the native pixel grid of an upscaled source
  const nsSel = $("nativeScale").value;
  let ns = nsSel === "auto" ? CM.detectNativeScale(data, w, h, 12) : parseInt(nsSel, 10) || 1;
  if (ns > 1) {
    const dec = CM.decimate(data, w, h, alpha, ns);
    data = dec.data; alpha = dec.alpha; w = dec.w; h = dec.h;
  }
  $("detectedScale").textContent = ns > 1
    ? `${ns}× upscale → native ${w}×${h} px`
    : `1× — working at ${w}×${h} px`;

  // ---- 3. auto-trim empty margins (huge effective-resolution win)
  if ($("autoTrim").checked && bgSel === "remove") {
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (alpha[y * w + x] >= 0.5) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    if (x1 >= x0 && y1 >= y0 && (x1 - x0 + 1 !== w || y1 - y0 + 1 !== h)) {
      const nw = x1 - x0 + 1, nh = y1 - y0 + 1;
      const nd = new Uint8ClampedArray(nw * nh * 4), na = new Float32Array(nw * nh);
      for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
        const s = ((y + y0) * w + (x + x0)) * 4, d = (y * nw + x) * 4;
        nd[d] = data[s]; nd[d + 1] = data[s + 1]; nd[d + 2] = data[s + 2]; nd[d + 3] = data[s + 3];
        na[y * nw + x] = alpha[(y + y0) * w + (x + x0)];
      }
      data = nd; alpha = na; w = nw; h = nh;
    }
  }

  // ---- 4. resample each voxel from the pixels that actually cover it
  const inner = fr.inner;
  const dw = Math.max(1, Math.round(inner.dw)), dh = Math.max(1, Math.round(inner.dh));
  const cells = CM.resampleCells(data, w, h, alpha, dw, dh, method, alphaThresh);

  // ---- 5. place into the full target grid (contain letterboxes as empty)
  rgb = new Float32Array(tw * th * 3);
  cov = new Float32Array(tw * th);
  const ox = Math.round(inner.dx), oy = Math.round(inner.dy);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const tx = x + ox, ty = y + oy;
    if (tx < 0 || tx >= tw || ty < 0 || ty >= th) continue;
    const s = y * dw + x, d = ty * tw + tx;
    rgb[d * 3] = cells.rgb[s * 3];
    rgb[d * 3 + 1] = cells.rgb[s * 3 + 1];
    rgb[d * 3 + 2] = cells.rgb[s * 3 + 2];
    cov[d] = cells.cov[s];
  }
  } else {
    // Text is rasterised at the grid's own resolution - nothing to fit, crop
    // or resample.
    const t = textToCells(tw, th);
    rgb = t.rgb; cov = t.cov;
    $("bgTolVal").textContent = "text";
    $("detectedScale").textContent = "rasterised 1:1";
  }

  // ---- 6. quantise against the active palette
  const useLab = $("colorspace").value === "lab";
  const idxs = activePalette.map((_, i) => i);
  const q = CM.quantise(rgb, cov, activePalette, idxs, {
    tw, th, alphaThresh, useLab,
    dither: $("dither").value,
    ditherStrength: +$("ditherStrength").value || 0,
  });

  const out = new Uint8Array(tw * th);
  for (let i = 0; i < tw * th; i++) out[i] = q.mask[i] ? q.pick[i] : 255;
  if (bgSel === "first") for (let i = 0; i < tw * th; i++) if (out[i] === 255) out[i] = 0;

  // ---- 6b. enforce the per-block VS multimaterial limit
  const cappedBlocks = capBlockMaterials(out, tw, bx, by);

  // ---- 7. preview — optionally repeated 3×3 so the seam can be checked.
  //      Preview only: the exported PNG and JSON always stay a single tile.
  const tileRepeat = $("tileRepeat").checked;
  const pw = tileRepeat ? tw * 3 : tw, ph = tileRepeat ? th * 3 : th;
  const pv = $("preview");
  pv.width = pw; pv.height = ph;
  const pctx = pv.getContext("2d");
  const imgData = pctx.createImageData(pw, ph);
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const i = (y * pw + x) * 4;
    const s = (y % th) * tw + (x % tw);
    if (out[s] === 255) { imgData.data[i + 3] = 0; continue; }
    const c = palRgb[out[s]] || [0, 0, 0];
    imgData.data[i] = c[0];
    imgData.data[i + 1] = c[1];
    imgData.data[i + 2] = c[2];
    imgData.data[i + 3] = 255;
  }
  pctx.putImageData(imgData, 0, 0);

  for (const c of [$("gridOverlay"), $("voxelOverlay"), $("originalOverlay"), $("highlightOverlay")]) {
    c.width = pw; c.height = ph;
  }
  drawGrid(pw, ph, bx, by);
  drawVoxelGrid(pw, ph, bx, by);
  drawOriginalOverlay();
  result = { w: tw, h: th, bx, by, data: out, cappedBlocks };
  sizePreview();
  showStats(tw, th, bx, by, out, cappedBlocks);
  updateSchemEffort();
  $("inspectorBar").style.display = "flex";
  if (highlight && highlightIdx() === -1) clearHighlight();   // material gone from the palette
  else renderHighlight();
  if (highlight) renderPinUI();
}

/* Explicit pixel sizing for the preview: the shrink-to-fit wrapper makes
   percentage canvas sizing circular, so we compute the display width here. */
function sizePreview() {
  const pv = $("preview");
  if (!result || !pv.width) return;
  const shell = pv.parentElement;               // .stage-preview
  const holder = shell.parentElement;           // .preview-shell
  const avail = Math.max(0, holder.clientWidth - 28); // shell padding
  const aspect = pv.width / pv.height;
  const maxH = Math.max(240, window.innerHeight * 0.62);
  let w = avail > 0 ? Math.min(avail, maxH * aspect) : 480; // fallback when not yet laid out
  w = Math.max(w, Math.min(360, avail || 480));   // never smaller than 360px if there is room
  // zoom multiplies the fitted base size; the shell scrolls when it overflows
  pv.style.width = Math.round(w * ZOOM_STEPS[zoomIdx]) + "px";
  pv.style.height = "auto";
}
window.addEventListener("resize", () => sizePreview());

/* ---------- v2.9 preview zoom ----------
   Discrete steps on the fitted base size: individual voxels get hard to
   click on big grids (a 128×128 preview fits at ~4px per voxel). Ctrl+wheel
   and the +/- buttons step through ZOOM_STEPS; the shell scrolls the
   overflow. Voxel mapping is zoom-independent — it divides by the on-screen
   rect, which already includes the zoom. */
const ZOOM_STEPS = [1, 2, 3, 4, 6, 8];
let zoomIdx = 0;
function setZoomIdx(i) {
  zoomIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, i));
  $("zoomLevelVal").textContent = ZOOM_STEPS[zoomIdx] + "×";
  sizePreview();
}
$("zoomIn").onclick = () => setZoomIdx(zoomIdx + 1);
$("zoomOut").onclick = () => setZoomIdx(zoomIdx - 1);
$("zoomReset").onclick = () => setZoomIdx(0);
$("previewShellHost").addEventListener("wheel", e => {
  if (!e.ctrlKey || !result) return;
  e.preventDefault();   // stop the page/browser zoom
  setZoomIdx(zoomIdx + (e.deltaY < 0 ? 1 : -1));
}, { passive: false });

function drawGrid(tw, th, bx, by) {
  const go = $("gridOverlay");
  const g = go.getContext("2d");
  g.clearRect(0, 0, tw, th);
  if (!$("showGrid").checked) return;
  g.strokeStyle = "rgba(120,170,255,0.9)";
  g.lineWidth = 0.8;
  // Loop over the full pixel size (not bx/by): with the tiled-repeat preview
  // the canvas is three tiles wide, and every block boundary is still drawn.
  g.beginPath();
  for (let x = 0; x <= tw / VOX; x++) { g.moveTo(x*VOX + .5, 0); g.lineTo(x*VOX + .5, th); }
  for (let y = 0; y <= th / VOX; y++) { g.moveTo(0, y*VOX + .5); g.lineTo(tw, y*VOX + .5); }
  g.stroke();
}

function drawVoxelGrid(tw, th, bx, by) {
  const go = $("voxelOverlay");
  const g = go.getContext("2d");
  g.clearRect(0, 0, tw, th);
  if (!$("showVoxelGrid").checked) return;
  // Dark hairlines preserve the sampled block colour better than white lines,
  // which made the whole preview appear grey at high display scale.
  g.strokeStyle = "rgba(8,12,20,0.48)";
  g.lineWidth = 0.45;
  g.beginPath();
  for (let x = 0; x <= tw; x++) { g.moveTo(x + .5, 0); g.lineTo(x + .5, th); }
  for (let y = 0; y <= th; y++) { g.moveTo(0, y + .5); g.lineTo(tw, y + .5); }
  g.stroke();
}

function drawOriginalOverlay() {
  if (usingText || usingEyesore || usingKnot) return;   // the generated source is already the output
  const ov = $("originalOverlay");
  const tw = ov.width, th = ov.height;
  const octx = ov.getContext("2d");
  octx.clearRect(0, 0, tw, th);
  const opacity = +$("overlayOpacity").value / 100;
  $("overlayOpacityVal").textContent = `${$("overlayOpacity").value}%`;
  if (opacity === 0 || !hasSource()) return;

  const sxr = crop.x, syr = crop.y, sww = crop.w, shh = crop.h;
  const sAr = sww / shh, tAr = tw / th;
  const fit = $("fitMode").value;
  octx.globalAlpha = opacity;
  octx.imageSmoothingEnabled = false;   // pixel-exact reference of what was sampled

  if (fit === "stretch") {
    octx.drawImage(srcCanvas, sxr, syr, sww, shh, 0, 0, tw, th);
  } else if (fit === "contain") {
    let dw, dh;
    if (sAr > tAr) { dw = tw; dh = tw / sAr; }
    else { dh = th; dw = th * sAr; }
    octx.drawImage(srcCanvas, sxr, syr, sww, shh, (tw-dw)/2, (th-dh)/2, dw, dh);
  } else {
    let csx = sxr, csy = syr, cw = sww, ch = shh;
    if (sAr > tAr) { cw = shh * tAr; csx = sxr + (sww - cw) / 2; }
    else { ch = sww / tAr; csy = syr + (shh - ch) / 2; }
    octx.drawImage(srcCanvas, csx, csy, cw, ch, 0, 0, tw, th);
  }
  octx.globalAlpha = 1;
}

$("overlayOpacity").oninput = drawOriginalOverlay;
/* Dragging a slider fires dozens of input events per second; each one re-runs
   the whole pipeline. Coalescing onto one animation frame keeps the UI fluid
   without changing the result. */
let processQueued = false;
function scheduleProcess() {
  if (processQueued) return;
  processQueued = true;
  requestAnimationFrame(() => { processQueued = false; process(); });
}
$("ditherStrength").addEventListener("input", () => {
  $("ditherStrengthVal").textContent = `${$("ditherStrength").value}%`;
  scheduleProcess();
});
$("alphaThresh").addEventListener("input", () => {
  $("alphaThreshVal").textContent = `${$("alphaThresh").value}%`;
  scheduleProcess(); scheduleSuggestions();
});
$("bgTol").addEventListener("input", () => { scheduleProcess(); scheduleSuggestions(); });
$("sampleMode").addEventListener("change", () => { process(); scheduleSuggestions(); });
$("autoTrim").addEventListener("change", () => { process(); scheduleSuggestions(); });
["textInput", "textColor", "textWeight", "textAlign", "textOutline", "textOutlineColor", "fontSelect", "customFont"]
  .forEach(id => {
    const el = $(id); if (!el) return;
    const h = () => { renderSource(); ensureTextMaterials(); process(); };
    el.addEventListener("input", h);
    if (el.tagName === "SELECT" || el.type === "color") el.addEventListener("change", h);
  });
$("clearPalette").onclick = () => {
  if (!activePalette.length) return showToast("Palette is already empty", true);
  activePalette = [];
  paletteAuto = false;
  renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
  process();
  showToast("Palette cleared");
};
$("nativeScale").addEventListener("change", () => { refreshSuggestions(); process(); });
$("showGrid").addEventListener("change", () => process());
$("showVoxelGrid").addEventListener("change", () => process());
$("tileRepeat").addEventListener("change", () => process());

function showStats(w, h, bx, by, data, cappedBlocks) {
  const capped = new Map((cappedBlocks || []).map(c => [`${c.x},${c.y}`, c.from]));
  const cards = [];
  const lines = [`Export: ${w}×${h} px = ${bx}×${by} blocks (16×16 voxels each)`,
                 `Crop: x=${crop.x} y=${crop.y} w=${crop.w} h=${crop.h} (source px)`,
                 `Dither: ${$("dither").value} at ${$("ditherStrength").value}%`,
                 `Sampling: ${$("sampleMode").value} · edge cut-off ${$("alphaThresh").value}%`,
                 `Backdrop: ${$("bgMode").value}${$("autoTrim").checked ? " · auto-trim on" : ""}`,
                 `Material limit: ${MAX_MATERIALS} per block (VS multimaterial limit) — a ${bx}×${by} picture may use up to ${bx * by * MAX_MATERIALS}`];
  for (let byy = 0; byy < by; byy++) {
    for (let bxx = 0; bxx < bx; bxx++) {
      const counts = new Map();   // palette idx -> voxel count (255 = empty, skipped)
      for (let y = byy*VOX; y < (byy+1)*VOX; y++)
        for (let x = bxx*VOX; x < (bxx+1)*VOX; x++) {
          const idx = data[y*w + x];
          if (idx === 255) continue;
          counts.set(idx, (counts.get(idx) || 0) + 1);
        }
      const used = counts.size;
      const total = VOX * VOX;
      const filled = [...counts.values()].reduce((a, b) => a + b, 0);
      const empty = total - filled;
      const mergeNote = capped.get(`${bxx+1},${byy+1}`);
      lines.push(`Block (${bxx+1},${byy+1}): ${used}/${MAX_MATERIALS} mats` +
        (mergeNote ? ` [merged from ${mergeNote} to fit the limit]` : "") +
        ` — ${filled}/${total} voxels` +
        (empty ? ` (${empty} empty)` : "") + " — " +
        [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([i, v]) => `${activePalette[i]?.name || `Mat${i}`}×${v}`).join(", "));

      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.width = VOX; thumbCanvas.height = VOX;
      const tctx = thumbCanvas.getContext("2d");
      const timg = tctx.createImageData(VOX, VOX);
      for (let y = 0; y < VOX; y++) for (let x = 0; x < VOX; x++) {
        const idx = data[(byy*VOX + y)*w + (bxx*VOX + x)];
        if (idx === 255) timg.data[(y*VOX + x)*4 + 3] = 0;
        else {
          const c = pal[idx];
          timg.data[(y*VOX + x)*4] = c[0]; timg.data[(y*VOX + x)*4+1] = c[1];
          timg.data[(y*VOX + x)*4+2] = c[2]; timg.data[(y*VOX + x)*4+3] = 255;
        }
      }
      tctx.putImageData(timg, 0, 0);
      cards.push({x: bxx+1, y: byy+1, used, filled, total, empty, counts, mergeNote, thumb: thumbCanvas.toDataURL("image/png")});
    }
  }
  $("stats").textContent = lines.join("\n");
  if (result) result.stats = lines.slice(4);

  // compact, collapsed summary for the stats drawer
  const usedMats = new Set();
  for (const i of data) if (i !== 255) usedMats.add(i);
  $("statsSummary").textContent =
    `Per-block voxel stats — ${bx}×${by} blocks · ${usedMats.size} materials total (max ${bx * by}×${MAX_MATERIALS}) (click to expand)`;

  $("statsCards").innerHTML = cards.map(c => `
    <div class="stat-card">
      <div class="stat-card-header">
        <img class="stat-card-thumb" src="${c.thumb}" alt="Block ${c.x},${c.y}">
        <div>
          <div class="stat-card-title">Block (${c.x}, ${c.y})</div>
          <div class="stat-card-meta">${c.used}/${MAX_MATERIALS} materials · ${c.filled}/${c.total} voxels${c.empty ? ` • ${c.empty} empty` : ''}${c.mergeNote ? ` • merged to fit ${MAX_MATERIALS}` : ''}</div>
        </div>
      </div>
      <div class="stat-card-materials">
        ${[...c.counts.entries()].sort((a, b) => b[1] - a[1]).map(([idx, vox]) => {
          const p = activePalette[idx];
          const name = p?.name || `Mat${idx}`;
          const color = p ? p.color : "#888";
          const code = p ? p.code : `__idx${idx}`;
          const pct = ((vox / c.total) * 100).toFixed(1);
          const hl = highlight && highlight.pinned && highlight.code === code &&
            (highlight.scope === "picture" ||
             (highlight.block && highlight.block.bx === c.x && highlight.block.by === c.y)) ? " hl-active" : "";
          return `<span class="stat-card-material${hl}" data-code="${code}" data-block="${c.x},${c.y}" title="Click: highlight these voxels (block ${c.x}, ${c.y})"><i style="background:${color}"></i>${name} ${vox} <span class="pct">(${pct}%)</span></span>`;
        }).join("")}
        ${c.empty ? (() => {
          const hl = highlight && highlight.pinned && highlight.code === "__empty" &&
            (highlight.scope === "picture" ||
             (highlight.block && highlight.block.bx === c.x && highlight.block.by === c.y)) ? " hl-active" : "";
          return `<span class="stat-card-material${hl}" data-code="__empty" data-block="${c.x},${c.y}" title="Click: highlight the empty voxels (block ${c.x}, ${c.y})"><i style="background:#333"></i>Empty ${c.empty}</span>`;
        })() : ""}
      </div>
    </div>`).join("");
  $("statsCards").querySelectorAll(".stat-card-material").forEach(el => {
    el.onclick = () => {
      const [bx, by] = el.dataset.block.split(",").map(Number);
      togglePin(el.dataset.code, "block", {bx, by});   // block-scoped highlight, pinned
    };
  });
}

/* =========================================================
   HOVER INSPECTOR (v2.8)
   Hover (tap on touch) a preview voxel to see exactly which
   material it is and highlight every voxel of that material —
   in the whole picture or only inside the hovered 16×16 block.
   Clicking a material pins the highlight: palette chips pin
   picture-wide, per-block stat cards pin to their block.
   Esc, the ✕ button, a second click or a click on the preview
   clears a pin.
   ========================================================= */
let highlight = null;      // {code, scope:'picture'|'block', block:{bx,by}|null, pinned}
let inspScope = "picture"; // scope used for hover inspection
let lastHover = null;      // {vx, vy} tile-local voxel under the cursor
let lastTipEvent = null;   // last cursor position, for tooltip re-renders
let highlightCount = 0;    // voxels matching the current highlight

function highlightIdx() {
  if (!highlight) return -2;
  if (highlight.code === "__empty") return 255;
  return activePalette.findIndex(p => p.code === highlight.code);
}

function blockOfVoxel(v) {
  return { bx: Math.floor(v.vx / VOX) + 1, by: Math.floor(v.vy / VOX) + 1 };
}

function blockBounds(block) {
  return { x0: (block.bx - 1) * VOX, y0: (block.by - 1) * VOX, x1: block.bx * VOX - 1, y1: block.by * VOX - 1 };
}

function scopeLabel() {
  if (!highlight) return "";
  return highlight.scope === "block" && highlight.block
    ? `in block (${highlight.block.bx}, ${highlight.block.by})`
    : "in the whole picture";
}

/* Dim-others highlight on its own overlay: matching voxels keep full colour,
   everything filled dims to 15%, empty voxels stay transparent so the
   checkerboard shows through. Highlighting empties (idx 255) washes them
   amber instead. Repeats across the 3×3 tiled preview — the tiles are
   identical by construction. */
function renderHighlight() {
  const ov = $("highlightOverlay");
  if (!result) return;
  const tw = result.w, th = result.h, pw = ov.width, ph = ov.height;
  const g = ov.getContext("2d");
  g.clearRect(0, 0, pw, ph);
  highlightCount = 0;
  if (!highlight) return;
  const idx = highlightIdx();
  if (idx === -1) { highlight = null; renderPinUI(); return; }
  const mask = CM.highlightMask(tw, th, result.data, idx,
    highlight.scope === "block" && highlight.block ? blockBounds(highlight.block) : null);
  for (let s = 0; s < mask.length; s++) if (mask[s]) highlightCount++;
  const im = g.createImageData(pw, ph);
  const src = result.data;
  for (let y = 0; y < ph; y++) {
    const sRow = (y % th) * tw;
    for (let x = 0; x < pw; x++) {
      const s = sRow + (x % tw);
      const i = (y * pw + x) * 4;
      if (mask[s]) {
        if (idx === 255) { im.data[i] = 255; im.data[i+1] = 176; im.data[i+2] = 0; im.data[i+3] = 110; }
        else {
          const c = palRgb[idx] || [0, 0, 0];
          im.data[i] = c[0]; im.data[i+1] = c[1]; im.data[i+2] = c[2]; im.data[i+3] = 255;
        }
      } else if (src[s] === 255) {
        // empty stays transparent — the checkerboard keeps showing through
      } else {
        const c = palRgb[src[s]] || [0, 0, 0];
        im.data[i] = c[0] * 0.15; im.data[i+1] = c[1] * 0.15; im.data[i+2] = c[2] * 0.15; im.data[i+3] = 255;
      }
    }
  }
  g.putImageData(im, 0, 0);
}

function showTip(e, v, idx) {
  const tip = $("voxelTip");
  let html;
  if (idx === 255) {
    html = `<i class="tip-swatch" style="--c:transparent"></i><b>Empty</b> ` +
      `<span class="tip-sub">backdrop voxel${highlight ? ` · ${highlightCount} ${scopeLabel()}` : ""}</span>`;
  } else {
    const p = activePalette[idx];
    if (!p) { hideTip(); return; }
    const badge = isCreativeBlock(p) ? '<span class="tip-badge creative">Creative</span>'
      : p.custom ? '<span class="tip-badge">Custom</span>'
      : '<span class="tip-badge survival">Survival</span>';
    html = `<i class="tip-swatch" style="--c:${p.color}"></i><b>${p.name}</b> ${badge} ` +
      `<span class="tip-sub">${p.category}${highlight ? ` · ${highlightCount} ${scopeLabel()}` : ""}</span>`;
  }
  tip.innerHTML = html;
  tip.style.display = "flex";
  const sr = $("stagePreview").getBoundingClientRect();
  let x = e.clientX - sr.left + 14, y = e.clientY - sr.top + 18;
  x = Math.max(2, Math.min(x, sr.width - tip.offsetWidth - 2));
  y = Math.max(2, Math.min(y, sr.height - tip.offsetHeight - 2));
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}

function hideTip() { $("voxelTip").style.display = "none"; }

function renderPinUI() {
  const el = $("inspPinned");
  $("previewClear").style.display = (highlight && highlight.pinned) ? "flex" : "none";
  if (!highlight || !highlight.pinned) { el.innerHTML = ""; return; }
  const idx = highlightIdx();
  if (idx === 255) {
    el.innerHTML = `<i style="background:repeating-conic-gradient(#555 0 25%, #333 0 50%) 0 0/8px 8px"></i>Pinned: Empty · ${scopeLabel()}`;
  } else {
    const p = activePalette[idx];
    el.innerHTML = p ? `<i style="background:${p.color}"></i>Pinned: ${p.name} · ${scopeLabel()}` : "";
  }
}

function syncListHl() {
  document.querySelectorAll("#paletteBar .palette-chip").forEach(chip => {
    const p = activePalette[+chip.dataset.index];
    chip.classList.toggle("hl-active", !!(highlight && highlight.pinned && p && highlight.code === p.code));
  });
  document.querySelectorAll("#statsCards .stat-card-material[data-code]").forEach(el => {
    el.classList.toggle("hl-active", !!(highlight && highlight.pinned &&
      highlight.code === el.dataset.code &&
      (highlight.scope === "picture" ||
       (highlight.block && el.dataset.block === `${highlight.block.bx},${highlight.block.by}`))));
  });
}

function togglePin(code, scope, block) {
  const same = highlight && highlight.pinned && highlight.code === code && highlight.scope === scope &&
    (scope === "picture" ||
     (highlight.block && block && highlight.block.bx === block.bx && highlight.block.by === block.by));
  if (same) { clearHighlight(); return; }
  highlight = { code, scope, block: scope === "block" ? block : null, pinned: true };
  renderHighlight();
  renderPinUI();
  syncListHl();
}

function clearHighlight() {
  highlight = null;
  hideTip();
  renderHighlight();
  renderPinUI();
  syncListHl();
}

const previewCanvas = $("preview");
function voxelFromEvent(e) {
  if (!result) return null;
  const r = previewCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const px = (e.clientX - r.left) / r.width * previewCanvas.width;
  const py = (e.clientY - r.top) / r.height * previewCanvas.height;
  if (px < 0 || py < 0 || px >= previewCanvas.width || py >= previewCanvas.height) return null;
  return { vx: Math.floor(px) % result.w, vy: Math.floor(py) % result.h };
}

function inspectAt(e, v) {
  const idx = result.data[v.vy * result.w + v.vx];
  const code = idx === 255 ? "__empty" : activePalette[idx]?.code;
  if (code === undefined) return;
  lastHover = v;
  lastTipEvent = { clientX: e.clientX, clientY: e.clientY };
  if (!highlight || !highlight.pinned) {
    const b = blockOfVoxel(v);
    const same = highlight && highlight.code === code && highlight.scope === inspScope &&
      (inspScope === "picture" ||
       (highlight.block && highlight.block.bx === b.bx && highlight.block.by === b.by));
    if (!same) {
      highlight = { code, scope: inspScope, block: inspScope === "block" ? b : null, pinned: false };
      renderHighlight();
      syncListHl();
    }
  }
  showTip(e, v, idx);
}

previewCanvas.addEventListener("mousemove", e => {
  const v = voxelFromEvent(e);
  if (!v) return;
  inspectAt(e, v);
});
previewCanvas.addEventListener("mouseleave", () => {
  hideTip();
  lastHover = null;
  if (highlight && !highlight.pinned) {
    highlight = null;
    renderHighlight();
    syncListHl();
  }
});
// click a voxel: pin its material color (same material again unpins) —
// mouse clicks and touch taps both land here; hover stays transient
previewCanvas.addEventListener("click", e => {
  const v = voxelFromEvent(e);
  if (!v) return;
  const idx = result.data[v.vy * result.w + v.vx];
  const code = idx === 255 ? "__empty" : activePalette[idx]?.code;
  if (code === undefined) return;
  const b = blockOfVoxel(v);
  togglePin(code, inspScope, inspScope === "block" ? b : null);
  showTip(e, v, idx);
});

function setInspScope(s) {
  inspScope = s;
  $("scopePicture").classList.toggle("active", s === "picture");
  $("scopeBlock").classList.toggle("active", s === "block");
  // a pinned highlight keeps its own scope; this re-scopes the hover inspect
  if (highlight && !highlight.pinned && lastHover) {
    highlight.scope = s;
    highlight.block = s === "block" ? blockOfVoxel(lastHover) : null;
    renderHighlight();
    if (lastTipEvent) showTip(lastTipEvent, lastHover, result.data[lastHover.vy * result.w + lastHover.vx]);
  }
}
$("scopePicture").onclick = () => setInspScope("picture");
$("scopeBlock").onclick = () => setInspScope("block");
$("inspClear").onclick = () => clearHighlight();
$("previewClear").onclick = () => clearHighlight();
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
  if (highlight) clearHighlight();
});

/* =========================================================
   EXPORT
   ========================================================= */
function download(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

$("exportPng").onclick = () => {
  if (!result) return showToast("Nothing to export yet", true);
  // Always a single tile, even with the 3×3 tiled-repeat preview on —
  // ChiselGraph wants the repeating unit, not a tiling of it.
  const c = document.createElement("canvas");
  c.width = result.w; c.height = result.h;
  const g = c.getContext("2d");
  const im = g.createImageData(result.w, result.h);
  for (let i = 0; i < result.data.length; i++) {
    const idx = result.data[i];
    if (idx === 255) continue;
    const col = palRgb[idx] || [0, 0, 0];
    im.data[i * 4] = col[0]; im.data[i * 4 + 1] = col[1]; im.data[i * 4 + 2] = col[2]; im.data[i * 4 + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  c.toBlob(b => download(`chiselmage_${result.bx}x${result.by}blocks_${c.width}x${c.height}.png`, b), "image/png");
};

$("exportJson").onclick = () => {
  if (!result) return;
  // per-block material lists — the in-game choreography: which materials go
  // into which chiseled block's multimaterial slots
  const blockMaterials = [];
  for (let byy = 0; byy < result.by; byy++) {
    for (let bxx = 0; bxx < result.bx; bxx++) {
      const used = new Set();
      for (let y = byy * VOX; y < (byy + 1) * VOX; y++)
        for (let x = bxx * VOX; x < (bxx + 1) * VOX; x++) {
          const idx = result.data[y * result.w + x];
          if (idx !== 255) used.add(idx);
        }
      blockMaterials.push([...used].map(i => ({
        code: activePalette[i]?.code || `Mat${i}`,
        name: activePalette[i]?.name || `Mat${i}`,
      })));
    }
  }
  const json = {
    version: "2.12.0",
    materialsPerBlock: MAX_MATERIALS,
    mcbcPalette: mcbcEnabled(),
    mcbcSurvivalExcluded: currentPreset === "survival",
    preset: currentPreset,
    grid: {w: result.w, h: result.h, voxel: VOX, blocksX: result.bx, blocksY: result.by},
    crop: {...crop},
    dither: $("dither").value,
    ditherStrengthPct: +$("ditherStrength").value,
    sampleMode: $("sampleMode").value,
    edgeCutoffPct: +$("alphaThresh").value,
    backdrop: $("bgMode").value,
    autoTrim: $("autoTrim").checked,
    source: usingText ? "text" : usingEyesore ? "eyesore" : usingKnot ? "knot" : "image",
    text: usingText ? {
      value: $("textInput").value, font: activeFontFamily(), weight: $("textWeight").value,
      align: $("textAlign").value, color: $("textColor").value,
      outline: $("textOutline").value, outlineColor: $("textOutlineColor").value
    } : null,
    // The full generator spec: any exported eye sore tile can be regenerated
    // exactly by re-entering seed + level + style + symmetry.
    eyesore: usingEyesore ? { ...readEyesoreSpec() } : null,
    // Same for knotwork: seed + every parameter, including placed junctions.
    knot: usingKnot ? { ...readKnotSpec(), junctions: (window.knotJunctions || []).map(j => ({ ...j })) } : null,
    survivalOnly: currentPreset === "survival",
    palette: activePalette.map(p => ({name: p.name, color: p.color, code: p.code, category: p.category})),
    blockMaterials,
    blockStats: result.stats,
    pixels: Array.from(result.data)
  };
  download("chisel-plan.json", new Blob([JSON.stringify(json, null, 2)], {type: "application/json"}));
};

/* ---------- schematic export (v2.11) ----------
   Writes a real VS WorldEdit schematic: every block is a chiselled block with
   the art baked into its voxels, so /we import produces the finished build
   instead of a reference image. Codec lives in js/schematic.js and is verified
   against 216 real in-game block payloads (see test/schematic.test.js). */
let schemCache = null;

function schemPlan() {
  if (!result) return null;
  return {
    grid: {w: result.w, h: result.h, voxel: VOX, blocksX: result.bx, blocksY: result.by},
    pixels: Array.from(result.data),
    palette: activePalette.map(p => ({code: p.code, name: p.name, color: p.color})),
  };
}

function schemDepth() {
  const v = $("schemDepth").value;
  return v === "full" ? "full" : +v;
}

let effortToken = 0;
function updateSchemEffort() {
  const el = $("schemEffort");
  if (!el) return;
  const plan = schemPlan();
  if (!plan || !window.CMSchem) { el.textContent = ""; return; }
  const depth = schemDepth();
  const token = ++effortToken;
  el.textContent = "estimating build effort…";
  setTimeout(() => {
    if (token !== effortToken) return;
    const t0 = performance.now();
    const built = CMSchem.planToSchematic(plan, {depth, face: "front"});
    if (token !== effortToken) return;
    schemCache = {plan, depth, built};
    const st = built.stats;
    el.textContent = `≈${st.chiselOps.toLocaleString()} chisel ops ` +
      `(${st.opsPerBlock.toFixed(1)}/block) · ${st.materials} materials · ` +
      `${st.emptyBlocks} empty blocks · ${(performance.now() - t0).toFixed(0)} ms`;
  }, 0);
}

$("schemDepth").onchange = () => { schemCache = null; updateSchemEffort(); };

$("exportSchem").onclick = () => {
  const plan = schemPlan();
  if (!plan || !window.CMSchem) return;
  const depth = schemDepth();
  let built = (schemCache && schemCache.plan === plan && schemCache.depth === depth)
    ? schemCache.built : null;
  if (!built) {
    built = CMSchem.planToSchematic(plan, {depth, face: "front"});
    schemCache = {plan, depth, built};
  }
  const st = built.stats;
  console.log("schematic:", st);
  const tag = depth === "full" ? "solid" : "d" + depth;
  download(`chiselmage-${result.bx}x${result.by}-${tag}.json`,
    new Blob([JSON.stringify(built.schematic)], {type: "application/json"}));
};

$("copyStats").onclick = () => {
  if (!result) return;
  navigator.clipboard.writeText($("stats").textContent).then(() => {
    const btn = $("copyStats");
    btn.textContent = "✓ Copied";
    setTimeout(() => btn.textContent = "📋 Copy Stats", 1500);
  });
};

function resetAllState() {
  activePalette = []; suggestedPalette = [];
  $("fileInput").value = "";
  $("textInput").value = "VS";
  $("blocksX").value = 2; $("blocksY").value = 1;
  $("fitMode").value = "cover";
  $("dither").value = "none"; $("colorspace").value = "lab";
  $("ditherStrength").value = 25; $("ditherStrengthVal").textContent = "25%";
  $("alphaThresh").value = 40; $("alphaThreshVal").textContent = "40%";
  $("bgTol").value = 0; $("sampleMode").value = "median";
  $("bgMode").value = "remove"; $("autoTrim").checked = true;
  $("nativeScale").value = "auto"; $("detectedScale").textContent = "—";
  $("showGrid").checked = true; $("showVoxelGrid").checked = false;
  $("tileRepeat").checked = false;
  $("eyesoreSlider").value = 40; $("eyesoreSliderVal").textContent = "40";
  $("eyesoreLevelWord").textContent = eyesoreWord(40);
  $("eyesoreStyle").value = "noise"; $("eyesoreSymmetry").value = "none";
  $("eyesoreSeed").value = "";
  $("overlayOpacity").value = 0;
  currentPreset = "survival";
  try { localStorage.removeItem(PRESET_STORAGE_KEY); } catch {}
  renderPresetUI();
  $("presetRecommend").style.display = "none";
  zoomIdx = 0; $("zoomLevelVal").textContent = "1×";
  img = null; result = null;
  renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
  showTab("image");
  process();
  goStep(1);
}

$("resetAll").onclick = () => {
  if (!confirm("Reset everything? This clears the palette and settings.")) return;
  resetAllState();
};

/* =========================================================
   GRID HELPERS
   ========================================================= */
$("suggestRatio").onclick = () => {
  if (!hasSource()) return showToast("Load an image first", true);
  const ar = crop.w / crop.h;
  let best = {bx: 2, by: 1, diff: Infinity};
  for (let bx = 1; bx <= MAX_BLOCKS; bx++)
    for (let by = 1; by <= MAX_BLOCKS; by++) {
      const diff = Math.abs(Math.log(ar / (bx / by)));
      if (diff < best.diff) best = {bx, by, diff};
    }
  $("blocksX").value = best.bx; $("blocksY").value = best.by;
  onGridChange();
  showToast(`Suggested ${best.bx}×${best.by} blocks (crop ratio ${ar.toFixed(2)})`);
};

const PRESETS = [[1,1],[2,1],[2,2],[3,2],[4,2],[4,4],[6,4],[8,8],[16,8],[16,16]];
$("gridPresets").innerHTML = PRESETS.map(([x, y]) =>
  `<button type="button" data-x="${x}" data-y="${y}">${x}×${y}</button>`).join("");
$("gridPresets").querySelectorAll("button").forEach(btn => {
  btn.onclick = () => { $("blocksX").value = btn.dataset.x; $("blocksY").value = btn.dataset.y; onGridChange(); };
});

function onGridChange() {
  $("ratioLabel").textContent = `${+$("blocksX").value || 1}:${+$("blocksY").value || 1}`;
  if (hasSource() && ratioLocked()) cropToRatio();
  else { updateCropUI(); }
  refreshSuggestions();
  process();
}

/* A machine-suggested palette (paletteAuto) must track the pool it is drawn
   from: toggling the mod palette or the survival filter re-runs the selection
   over the widened/narrowed pool and replaces the active palette wholesale.
   A hand-built palette is never touched here. */
function reapplyAutoSuggestions() {
  // In eyesore mode a machine-owned palette is re-picked by the generator
  // itself (harmony-ranked), not by the image-suggestion pipeline.
  if (usingEyesore && paletteAuto) {
    ensureEyesoreMaterials();
    renderSource();
    process();
    return;
  }
  if (usingKnot && paletteAuto) {
    ensureKnotMaterials();
    renderSource();
    process();
    return;
  }
  refreshSuggestions();
  if (paletteAuto && suggestedPalette.length) {
    activePalette = suggestedPalette.slice(0, maxMaterials())
      .map(s => ({...s, custom: false, matchScore: undefined}));
    renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
  }
  process();
}

/* Suggestions are derived from the current crop + grid + sampling, so they are
   recomputed on every relevant change instead of once per upload. */
function refreshSuggestions() {
  if (!hasSource() || !gamePalette.length) return;
  const fresh = generateSuggestedPalette();
  if (!fresh.length) return;
  suggestedPalette = fresh;
  renderSuggestedPalette();
  renderPaletteGrid();
}
/* Sampling/fit/backdrop controls change what the suggestion sees; the
   sliders fire dozens of events per second, so debounce like scheduleProcess. */
let suggestQueued = false;
function scheduleSuggestions() {
  if (suggestQueued) return;
  suggestQueued = true;
  requestAnimationFrame(() => { suggestQueued = false; refreshSuggestions(); updatePresetRecommendation(); });
}
$("blocksX").addEventListener("input", onGridChange);
$("blocksY").addEventListener("input", onGridChange);

["textInput", "fontSelect", "textColor", "customFont"].forEach(id => {
  $(id).addEventListener("input", onTextParamChange);
  $(id).addEventListener("change", onTextParamChange);
});
function onTextParamChange() {
  $("customFontWrap").style.display = $("fontSelect").value === "__custom" ? "block" : "none";
  if (usingText) { img = null; renderSource(); }
  process();
}
["fitMode", "bgMode"].forEach(id => $(id).addEventListener("change", () => {
  scheduleSuggestions();
  process();
}));
["dither", "colorspace"].forEach(id => $(id).addEventListener("change", () => {
  // Strength is meaningless without dithering — keep the row from confusing.
  $("ditherStrengthLine").style.display = $("dither").value === "none" ? "none" : "flex";
  process();
}));
$("ditherStrengthLine").style.display = $("dither").value === "none" ? "none" : "flex";

function showToast(msg, isError = false) {
  const existing = document.querySelector(".toast");
  if (existing) existing.remove();
  const t = document.createElement("div");
  t.className = "toast" + (isError ? " error" : " success");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => { t.style.opacity = "0"; setTimeout(() => t.remove(), 350); }, 2800);
}

/* ---------- init ---------- */
renderRail();
goStep(1);
paletteReady = loadGamePalette().then(() => {
  renderSource();
  process();
});
