/* ChiselMage Minecraft-import workspace (UI wiring for the MC branch).
 *
 * After a source file is parsed, step 2 is a single workspace: every knob
 * (crop, cut layers, scale, flip, chisel detail, materials) sits in a sidebar
 * next to one live 3D preview with an Original / VS-result toggle. Every
 * change re-runs the transform/export pipeline (Web Worker, 150 ms debounce;
 * main-thread fallback) and refreshes the preview + export stats.
 *
 * Pure logic lives in js/mctransform.js (crop -> flip -> scale, chiseled
 * downscale) + js/mcworker.js; this file is the DOM layer. All top-level,
 * no guards — see the terrain-editor lessons in the repo docs.
 */
"use strict";

/* ---------------- state ---------------- */

let mcState = {
  parsed: null,          // MCFormats result
  fileName: "",
  mapping: null,         // MCMap.buildMapping result (base, without overrides)
  overrides: {},         // paletteIndex -> {code, vsColor}
  universe: "survival",  // preset key for the fallback universe
  crop: { x: 0, y: 0, z: 0, sx: 0, sy: 0, sz: 0 },
  scale: 1,              // 1/16 .. 8
  flip: { x: false, y: false, z: false },
  chisel: true,
  chiselThresh: 5,       // percent
  view: "orig",          // 'orig' | 'result'
  showMicro: false,
  lastJson: null,        // serialized VS schematic of the last build
  lastStats: null,
  lastOutput: null,      // {size, kind, matIdx, microMap, scale}
  buildPending: false,
  mcColors: null,        // fetched mc-colors.json
  curated: null          // fetched mc-vs-map.json
};

let mcDataPromise = null;
function mcData() {
  if (!mcDataPromise) {
    mcDataPromise = Promise.all([
      fetch("mc-colors.json", { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error("mc-colors.json HTTP " + r.status); return r.json(); }),
      fetch("mc-vs-map.json", { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error("mc-vs-map.json HTTP " + r.status); return r.json(); })
    ]).then(([colors, map]) => {
      mcState.mcColors = colors;
      mcState.curated = map.map || map;
      return true;
    }).catch(e => {
      mcDataPromise = null;
      throw e;
    });
  }
  return mcDataPromise;
}

/* ---------------- pure helpers ---------------- */

function mcAirSet(parsed) {
  const set = new Set();
  if (parsed.airIndex >= 0) set.add(parsed.airIndex);
  parsed.palette.forEach((p, i) => { if (/^minecraft:(void_)?air$/.test(p.name) || p.name === "minecraft:cave_air") set.add(i); });
  return set;
}

/* Best MC colour for a palette entry (names may carry [props] suffixes). */
function mcColorFor(parsed, idx) {
  if (!mcState.mcColors) return null;
  const entry = parsed.palette[idx];
  const direct = mcState.mcColors[entry.name];
  if (direct) return direct;
  const b = MCMap.baseName(entry.name);
  for (const ex of b.expansions) {
    const c = mcState.mcColors["minecraft:" + ex];
    if (c) return c;
  }
  return null;
}

/* colours for the raw-Minecraft 3D view: paletteIndex -> hex */
function mcViewColors(parsed) {
  const out = {};
  parsed.palette.forEach((p, i) => {
    if (mcAirSet(parsed).has(i)) return;
    const rgb = mcColorFor(parsed, i);
    out[i] = rgb ? ("#" + rgb.map(v => v.toString(16).padStart(2, "0")).join("")) : "#ff00ff";
  });
  return out;
}

/* colours for the mapped result view: MC paletteIndex -> mapped VS hex */
function mcResultColors() {
  const out = {};
  effectiveMapping().forEach(e => { if (e.vsColor) out[e.index] = e.vsColor; });
  return out;
}

function effectiveMapping() {
  return MCMap.applyOverrides(mcState.mapping, mcState.overrides);
}

function fmtInt(n) { return Number(n).toLocaleString("en-US"); }
function fmtScale(s) {
  if (s === 1) return "1×";
  if (s > 1) return s + "×";
  const inv = Math.round((1 / s) * 1000) / 1000;
  return Number.isInteger(inv) ? "1/" + inv : "1/" + inv.toFixed(2);
}

/* ---------------- source step ---------------- */

function mcShowControls() {
  $("imageControls").style.display = "none";
  $("textControls").style.display = "none";
  $("eyesoreControls").style.display = "none";
  $("buildControls").style.display = "none";
  $("mcControls").style.display = "block";
  $("choiceMinecraft").classList.add("active");
  ["choiceImage", "choiceText", "choiceEyesore", "choiceParts", "choiceBuild"].forEach(id => {
    const el = $(id); if (el) el.classList.remove("active");
  });
  $("srcNextBtn").textContent = "Next: Workspace →";
  $("srcNextBtn").disabled = !mcState.parsed;
}

function mcHideControls() {
  $("mcControls").style.display = "none";
  $("choiceMinecraft").classList.remove("active");
  $("srcNextBtn").textContent = "Next: Workspace →";
  $("srcNextBtn").disabled = false;
}

function mcFileLabel(parsed) {
  const s = parsed.size;
  const total = [...parsed.counts].reduce((a, b) => a + Number(b), 0);
  const air = parsed.airIndex >= 0 ? Number(parsed.counts[parsed.airIndex]) : 0;
  return `<b>${mcState.fileName}</b> — ${s[0]}×${s[1]}×${s[2]} · ${fmtInt(total - air)} blocks · ${parsed.palette.length} block types` +
    (parsed.meta.name ? ` · “${parsed.meta.name}”` : "");
}

async function mcHandleFile(file) {
  const errBox = $("mcParseError");
  errBox.style.display = "none";
  const info = $("mcFileInfo");
  info.style.display = "block";
  info.textContent = `Parsing ${file.name} (${(file.size / 1024).toFixed(0)} KiB)…`;
  try {
    await mcData();
    const buf = new Uint8Array(await file.arrayBuffer());
    const nbt = await MCNBT.loadAsync(buf);
    let parsed;
    if (nbt.value && nbt.value.Regions) parsed = MCFormats.parseLitematic(nbt);
    else parsed = MCFormats.parseSchem(nbt);
    mcState.parsed = parsed;
    mcState.fileName = file.name;
    mcState.overrides = {};
    mcState.crop = { x: 0, y: 0, z: 0, sx: parsed.size[0], sy: parsed.size[1], sz: parsed.size[2] };
    mcState.scale = 1;
    mcState.flip = { x: false, y: false, z: false };
    mcState.chisel = true;
    mcState.chiselThresh = 5;
    mcState.view = "orig";
    mcState.showMicro = false;
    mcState.lastJson = null; mcState.lastStats = null; mcState.lastOutput = null;
    mcState.mapping = MCMap.buildMapping(parsed, mcState.mcColors, mcState.curated, mcUniversePalette());
    info.innerHTML = mcFileLabel(parsed);
    $("srcNextBtn").disabled = false;
    if (totalVolume(parsed) > 4000000) {
      info.innerHTML += `<br><b>Big build:</b> ${fmtInt(totalVolume(parsed))} voxels — the 3D view renders only surface cells; cropping before export is recommended.`;
    }
    goStep(2);
  } catch (e) {
    info.style.display = "none";
    errBox.style.display = "block";
    errBox.textContent = "⚠ Could not read this file: " + (e && e.message ? e.message : e);
  }
}

function totalVolume(parsed) {
  return parsed.size[0] * parsed.size[1] * parsed.size[2];
}

function mcUniversePalette() {
  const spec = PALETTE_PRESETS[mcState.universe];
  const base = spec.mcbc ? gamePalette.concat(mcbcLoaded ? mcbcPalette : []) : gamePalette;
  return CM.presetUniverse(spec, base, CREATIVE_CAT_LIST);
}

/* ---------------- workspace enter ---------------- */

function mcEnterWorkspace() {
  if (!mcState.parsed) return;
  $("mc3dEmpty").style.display = "none";
  $("mc3dHost").style.display = "block";
  mcSetView("orig", true);
  mcSyncCropFields();
  mcUpdateCropInfo();
  mcUpdateScaleInfo();
  mcUpdateChiselUi();
  mcRenderMappingTable();
  mcRunBuild();
}

/* ---------------- crop + cut layers ---------------- */

function mcSyncCropFields() {
  const c = mcState.crop;
  $("mcCropX").value = c.x; $("mcCropY").value = c.y; $("mcCropZ").value = c.z;
  $("mcCropW").value = c.sx; $("mcCropH").value = c.sy; $("mcCropD").value = c.sz;
  mcSyncCutSliders();
}

function mcSyncCutSliders() {
  const s = mcState.parsed.size, c = mcState.crop;
  const max = Math.max(0, s[1] - 1);
  const bot = $("mcCutBottom"), top = $("mcCutTop");
  bot.max = max; top.max = max;
  const topCut = Math.max(0, s[1] - (c.y + c.sy));
  bot.value = c.y;
  top.value = topCut;
  $("mcCutBottomVal").textContent = c.y;
  $("mcCutTopVal").textContent = topCut;
}

/* Called by the six numeric fields: */
function mcReadCropFields() {
  const s = mcState.parsed.size;
  const clampv = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const c = mcState.crop;
  // read the SIZE first, then slide the origin into bounds — changing an
  // out-of-range origin must move the box, never shrink it
  c.sx = clampv(Math.floor(+$("mcCropW").value || 1), 1, s[0]);
  c.sy = clampv(Math.floor(+$("mcCropH").value || 1), 1, s[1]);
  c.sz = clampv(Math.floor(+$("mcCropD").value || 1), 1, s[2]);
  c.x = clampv(Math.floor(+$("mcCropX").value || 0), 0, s[0] - c.sx);
  c.y = clampv(Math.floor(+$("mcCropY").value || 0), 0, s[1] - c.sy);
  c.z = clampv(Math.floor(+$("mcCropZ").value || 0), 0, s[2] - c.sz);
  mcSyncCropFields();
  mcAfterCropChange();
}

/* Called by the cut-bottom / cut-top sliders. */
function mcReadCutSliders() {
  const s = mcState.parsed.size, c = mcState.crop;
  const bot = clampi(+$("mcCutBottom").value || 0, 0, s[1] - 1);
  const top = clampi(+$("mcCutTop").value || 0, 0, s[1] - bot);
  c.y = bot;
  c.sy = Math.max(1, s[1] - bot - top);
  mcSyncCropFields();
  mcAfterCropChange();
}
function clampi(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function mcAfterCropChange() {
  mcUpdateCropInfo();
  mcUpdateScaleInfo();
  if (mcState.view === "orig") mcRenderOrig();
  mcSchedule();
}

function mcUpdateCropInfo() {
  const c = mcState.crop;
  $("mcCropVol").innerHTML = `${c.sx}×${c.sy}×${c.sz} = <b>${fmtInt(c.sx * c.sy * c.sz)}</b> source blocks`;
}

/* ---------------- scale & flip ---------------- */

function mcSetScale(s, from) {
  s = clampi(+s || 1, 1 / 16, 8);
  mcState.scale = s;
  if (from !== "num") $("mcScaleNum").value = Math.round(s * 1000) / 1000;
  if (from !== "slider") $("mcScaleSlider").value = clampi(Math.round(4 * Math.log2(s)), -16, 12);
  mcUpdateScaleInfo();
  // Scaling is an output transform. Switch off the unchanged source view so
  // the user immediately sees the rebuilt VS result in the live preview.
  if (mcState.parsed && mcState.view !== "result") mcSetView("result", true);
  mcSchedule();
}

function mcUpdateScaleInfo() {
  const s = MCTransform.resolveScale(mcState.scale);
  const c = mcState.crop;
  const ax = (len) => s.mode === "pass" ? len : (s.mode === "up" ? Math.max(1, Math.round(len * s.f)) : Math.max(1, Math.floor(len / s.f)));
  const ox = ax(c.sx), oy = ax(c.sy), oz = ax(c.sz);
  const vol = ox * oy * oz;
  const note = s.mode === "pass" ? "" : (s.mode === "up" ? ` — upscaled ×${s.s}` : ` — downscale factor ${Math.round(s.f * 100) / 100}`);
  $("mcScaleRead").textContent = fmtScale(mcState.scale) + note;
  $("mcScaleVol").innerHTML = `output: <b>${ox}×${oy}×${oz}</b> = ${fmtInt(vol)} VS blocks` +
    (s.mode === "down" ? " · mixed regions become chiseled voxels" : "");
}

/* ---------------- chisel detail ---------------- */

function mcUpdateChiselUi() {
  $("mcChiselThreshVal").textContent = mcState.chiselThresh + "%";
}

/* ---------------- worker / build pipeline ---------------- */

let mcWorker = null, mcWorkerFailed = false, mcJobId = 0, mcAwaitId = 0, mcDeferTimer = 0;

function mcSetBuildPending(pending) {
  mcState.buildPending = pending;
  const btn = $("mcExportSchem");
  if (btn) {
    btn.disabled = pending || !mcState.lastJson;
    btn.textContent = pending ? "⏳ Building current schematic…" : "⬇ Download VS schematic (.json)";
  }
  if (pending && mcState.view === "result") $("mc3dHud").textContent = "Updating VS result…";
}

function mcGetWorker() {
  if (mcWorkerFailed) return null;
  if (mcWorker !== null) return mcWorker;
  try {
    mcWorker = new Worker("js/mcworker.js?v=3300");
    mcWorker.onmessage = e => mcWorkerResult(e.data);
    mcWorker.onerror = () => {
      if (mcWorker && mcWorker.terminate) mcWorker.terminate();
      mcWorker = null;
      mcWorkerFailed = true;
      clearTimeout(mcDeferTimer);
      mcRunBuild();
    };
  } catch (e) { mcWorker = null; mcWorkerFailed = true; }
  return mcWorker;
}

function mcSchedule() {
  clearTimeout(mcDeferTimer);
  mcAwaitId = -1; // invalidate any slower result from the previous settings immediately
  if (mcState.parsed) {
    mcState.lastJson = null;
    mcSetBuildPending(true);
  }
  mcDeferTimer = setTimeout(mcRunBuild, 150);
}

function mcBuildPayload() {
  return {
    id: ++mcJobId,
    parsed: {
      size: mcState.parsed.size, blocks: mcState.parsed.blocks,
      palette: mcState.parsed.palette, airIndex: mcState.parsed.airIndex
    },
    mapping: effectiveMapping().map(e => ({ index: e.index, code: e.code, vsColor: e.vsColor })),
    opts: {
      crop: Object.assign({}, mcState.crop), scale: mcState.scale,
      flip: Object.assign({}, mcState.flip), chisel: mcState.chisel,
      threshold: mcState.chiselThresh / 100, allowUnmapped: true
    }
  };
}

function mcRunBuild() {
  if (!mcState.parsed) return;
  mcSetBuildPending(true);
  const payload = mcBuildPayload();
  mcAwaitId = payload.id;
  const w = mcGetWorker();
  if (w) {
    try { w.postMessage(payload); return; }
    catch (err) {
      if (w.terminate) w.terminate();
      mcWorker = null;
      mcWorkerFailed = true;
    }
  }
  // main-thread fallback (no Worker, or a worker startup/message error)
  try {
    const res = MCTransform.toVSSchematic(payload.parsed, payload.mapping, payload.opts);
    mcWorkerResult({
      id: payload.id, ok: true, json: JSON.stringify(res.schematic), stats: res.stats,
      output: {
        size: res.output.size, kind: res.output.kind, matIdx: res.output.matIdx,
        microEntries: Array.from(res.output.microMap, ([k, v]) => [k, v]), scale: res.output.scale
      }
    });
  } catch (err) {
    mcWorkerResult({ id: payload.id, ok: false, message: err && err.message ? err.message : String(err) });
  }
}

function mcWorkerResult(d) {
  if (d.id !== mcAwaitId) return;   // stale result
  if (!d.ok) {
    if (mcWorker && !mcWorkerFailed) {
      if (mcWorker.terminate) mcWorker.terminate();
      mcWorker = null;
      mcWorkerFailed = true;
      mcRunBuild();
      return;
    }
    mcState.lastJson = null;
    mcState.lastStats = null;
    mcState.lastOutput = null;
    mcSetBuildPending(false);
    if (mcState.view === "result") $("mc3dHud").textContent = "⚠ Preview build failed";
    $("mcExportSize").textContent = "⚠ " + d.message;
    return;
  }
  mcState.lastJson = d.json;
  mcState.lastStats = d.stats;
  const out = d.output;
  mcState.lastOutput = {
    size: out.size, kind: out.kind, matIdx: out.matIdx,
    microMap: new Map(out.microEntries), scale: out.scale
  };
  mcSetBuildPending(false);

  const st = d.stats;
  const kib = (st.jsonBytes / 1024).toFixed(0);
  $("mcStatsSummary").innerHTML =
    `<b>${fmtInt(st.blocks)}</b> blocks · ${fmtInt(st.plainBlocks)} plain · <b>${fmtInt(st.chiseledBlocks)}</b> chiseled` +
    ` · ${st.materials} materials · ${st.chiselOps} chisel ops`;
  $("mcExportSize").textContent =
    `~${kib} KiB · ${fmtInt(st.blocks)} blocks (${fmtInt(st.plainBlocks)} plain + ${fmtInt(st.chiseledBlocks)} chiseled)` +
    (st.unmappedCells ? ` · ${fmtInt(st.unmappedCells)} unmapped cells become air` : "");
  $("mcChiselRead").textContent = mcState.scale === 1 ? "scale 1× — all plain" : `${fmtInt(st.plainBlocks)} plain · ${fmtInt(st.chiseledBlocks)} chiseled`;

  const warn = $("mcSizeWarn");
  if (st.jsonBytes > 200 * 1024) {
    warn.style.display = "block";
    warn.textContent = `⚠ ${kib} KiB is above the ~200 KiB client import dialog — put the file in WorldEdit/Schematics and use server-side /we import (no size cap).`;
  } else {
    warn.style.display = "none";
  }

  const cards = Object.entries(st.perCode).sort((a, b) => b[1] - a[1]).slice(0, 16)
    .map(([c, n]) => `<div class="stat-card"><b>${fmtInt(n)}</b>${c.replace(/^game:/, "")}</div>`).join("");
  $("mcStatsCards").innerHTML = cards;

  if (mcState.view === "result") mcRenderResult();
}

/* ---------------- preview ---------------- */

function mcSetView(v, skipRender) {
  mcState.view = v;
  $("mcViewOrig").classList.toggle("active", v === "orig");
  $("mcViewResult").classList.toggle("active", v === "result");
  $("mcMicroWrap").style.display = v === "result" ? "inline-flex" : "none";
  if (!skipRender) {
    if (v === "orig") mcRenderOrig(); else mcRenderResult();
  }
}

function mcRenderOrig() {
  const parsed = mcState.parsed;
  if (!parsed) return;
  const data = {
    size: parsed.size, blocks: parsed.blocks, colors: mcViewColors(parsed),
    airSet: mcAirSet(parsed), crop: mcState.crop
  };
  MCView.show("mc3d", data).then(total => {
    const s = parsed.size;
    $("mc3dHud").textContent = `${s[0]}×${s[1]}×${s[2]} · ${fmtInt(total)} cells drawn${totalVolume(parsed) > 200000 ? " (surface only)" : ""} · grey = outside crop`;
  });
}

function mcRenderResult() {
  const out = mcState.lastOutput;
  if (!out) return;
  const colors = mcResultColors();
  const showMicro = mcState.showMicro && out.microMap.size > 0;
  const data = {
    size: out.size, blocks: out.matIdx, kind: out.kind, matIdx: out.matIdx,
    colors: colors, microMap: out.microMap, showMicro: showMicro,
    crop: { x: 0, y: 0, z: 0, sx: out.size[0], sy: out.size[1], sz: out.size[2] }
  };
  MCView.show("mc3d", data).then(() => {
    const s = out.size;
    const st = mcState.lastStats;
    const limited = st && st.chiseledBlocks > out.microMap.size;
    $("mc3dHud").textContent = `${s[0]}×${s[1]}×${s[2]} · ${fmtInt(st ? st.blocks : 0)} blocks` +
      (showMicro ? " · chisel detail on" : "") +
      (limited ? ` · detail preview capped at ${fmtInt(out.microMap.size)} of ${fmtInt(st.chiseledBlocks)} chiseled blocks` : "");
  });
}

/* ---------------- materials ---------------- */

function mcRenderMappingTable() {
  const parsed = mcState.parsed;
  if (!parsed) return;
  const mapping = effectiveMapping();
  const host = $("mcMapTable");
  host.innerHTML = "";
  const uni = mcUniversePalette();
  const frag = document.createDocumentFragment();

  mapping.forEach(e => {
    const rgb = e.mcColor ? "#" + e.mcColor.map(v => v.toString(16).padStart(2, "0")).join("") : "#888888";
    const row = document.createElement("div");
    row.className = "mc-map-row" + (e.method === "unmapped" ? " unmapped" : "");
    const opts = [`<option value="">— automatic (${e.method === "curated" ? "curated" : e.method === "nearest" ? "nearest colour" : "unmapped"}) —</option>`];
    uni.forEach((b, bi) => {
      const sel = e.code === (b.code.indexOf(":") < 0 ? "game:" + b.code : b.code) ? " selected" : "";
      opts.push(`<option value="${bi}"${sel}>${b.name} — ${b.code}</option>`);
    });
    row.innerHTML =
      `<span class="mc-sw" style="background:${rgb}"></span>` +
      `<span class="mc-name" title="${e.mc}">${e.mc.replace(/^minecraft:/, "")} <em>${fmtInt(e.count)}</em></span>` +
      `<span class="mc-chip ${e.method}">${e.method}</span>` +
      `<span class="mc-vs-sw" style="background:${e.vsColor}"></span>` +
      `<select class="mc-vs-pick" data-idx="${e.index}">${opts.join("")}</select>`;
    frag.appendChild(row);
  });
  host.appendChild(frag);

  host.querySelectorAll(".mc-vs-pick").forEach(sel => {
    sel.onchange = () => {
      const idx = +sel.dataset.idx;
      if (sel.value === "") delete mcState.overrides[idx];
      else {
        const b = mcUniversePalette()[+sel.value];
        mcState.overrides[idx] = { code: b.code.indexOf(":") < 0 ? "game:" + b.code : b.code, vsColor: b.color };
      }
      mcRenderMappingTable();
      if (mcState.view === "orig") mcRenderOrig();
      mcSchedule();
    };
  });

  const summary = MCMap.codeSummary(mapping);
  const unmapped = mapping.filter(e => e.method === "unmapped");
  $("mcMapSummary").innerHTML =
    `${mapping.length} MC types → <b>${summary.length}</b> VS blocks` +
    (unmapped.length ? ` · <b style="color:#ff5fd2">${unmapped.length} unmapped</b>` : "");
  const warn = $("mcUnmappedWarn");
  if (unmapped.length) {
    warn.style.display = "block";
    warn.textContent = "⚠ Unmapped blocks stay magenta in the preview and are NOT exported — pick a VS block for each above (or they become air).";
  } else {
    warn.style.display = "none";
  }
}

/* ---------------- export ---------------- */

function mcDoExport() {
  if (mcState.buildPending) return;
  if (!mcState.lastJson) { mcRunBuild(); return; }
  const st = mcState.lastStats;
  if (st && st.unmappedCells > 0) {
    const go = confirm(`${fmtInt(st.unmappedCells)} cells use blocks with no VS mapping — they are SKIPPED (air) in the export.\n\nExport anyway? Cancel to resolve them in the Materials section.`);
    if (!go) return;
  }
  const name = MCFilename.forExport(mcState.fileName, mcState.scale);
  const blob = new Blob([mcState.lastJson], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

function mcRestart() {
  mcState.parsed = null;
  mcState.mapping = null;
  mcState.overrides = {};
  mcState.fileName = "";
  mcState.crop = { x: 0, y: 0, z: 0, sx: 0, sy: 0, sz: 0 };
  mcState.scale = 1;
  mcState.flip = { x: false, y: false, z: false };
  mcState.view = "orig";
  mcState.showMicro = false;
  mcState.lastJson = null; mcState.lastStats = null; mcState.lastOutput = null;
  mcAwaitId = 0;
  mcSetBuildPending(false);
  $("mcFileInput").value = "";
  $("mcFileInfo").style.display = "none";
  $("mc3dEmpty").style.display = "";
  $("mc3dHost").style.display = "none";
  $("mcShowMicro").checked = false;
  $("srcNextBtn").disabled = true;
  goStep(1);
}

/* ---------------- wiring ---------------- */

$("choiceMinecraft").onclick = () => { mcShowControls(); setWizardMode("mc"); };
["choiceImage", "choiceText", "choiceEyesore"].forEach(id => {
  const el = $(id);
  const prev = el.onclick;
  el.onclick = function () { if (prev) prev.call(this); mcHideControls(); setWizardMode("standard"); };
});
$("mcFileInput").onchange = e => { if (e.target.files[0]) mcHandleFile(e.target.files[0]); };

// drag & drop onto both the source controls and the workspace 3D shell
["mcControls", "mc3dShell"].forEach(id => {
  const el = $(id);
  el.addEventListener("dragover", e => { e.preventDefault(); el.classList.add("drop"); });
  el.addEventListener("dragleave", () => el.classList.remove("drop"));
  el.addEventListener("drop", e => {
    e.preventDefault();
    el.classList.remove("drop");
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) mcHandleFile(f);
  });
});

// crop fields: live update
["mcCropX", "mcCropY", "mcCropZ", "mcCropW", "mcCropH", "mcCropD"].forEach(id => {
  $(id).addEventListener("input", mcReadCropFields);
});
["mcCutBottom", "mcCutTop"].forEach(id => {
  $(id).addEventListener("input", mcReadCutSliders);
});
$("mcFullCrop").onclick = () => {
  const s = mcState.parsed.size;
  mcState.crop = { x: 0, y: 0, z: 0, sx: s[0], sy: s[1], sz: s[2] };
  mcSyncCropFields(); mcAfterCropChange();
};
$("mcFitView").onclick = () => { if (mcState.view === "orig") mcRenderOrig(); else mcRenderResult(); };

// scale & flip
$("mcScaleNum").addEventListener("input", () => { mcSetScale(+$("mcScaleNum").value, "num"); });
$("mcScaleSlider").addEventListener("input", () => {
  const s = Math.pow(2, (+$("mcScaleSlider").value || 0) / 4);
  mcSetScale(Math.round(s * 1000) / 1000, "slider");
});
document.querySelectorAll("#mcScaleQuick button").forEach(btn => {
  btn.onclick = () => mcSetScale(+btn.dataset.scale);
});
["mcFlipX", "mcFlipY", "mcFlipZ"].forEach((id, i) => {
  $(id).onchange = e => {
    mcState.flip[["x", "y", "z"][i]] = e.target.checked;
    mcSchedule();
  };
});

// chisel detail
$("mcChiselOn").onchange = e => { mcState.chisel = e.target.checked; mcSchedule(); };
$("mcChiselThresh").addEventListener("input", () => {
  mcState.chiselThresh = +$("mcChiselThresh").value;
  mcUpdateChiselUi();
  mcSchedule();
});

// preview view toggle + micro detail
$("mcViewOrig").onclick = () => mcSetView("orig");
$("mcViewResult").onclick = () => mcSetView("result");
$("mcShowMicro").onchange = e => { mcState.showMicro = e.target.checked; if (mcState.view === "result") mcRenderResult(); };

// materials
$("mcUniverse").onchange = e => {
  mcState.universe = e.target.value;
  if (mcState.parsed) {
    mcState.mapping = MCMap.buildMapping(mcState.parsed, mcState.mcColors, mcState.curated, mcUniversePalette());
    mcRenderMappingTable();
    mcSchedule();
  }
};

// Enter-step rendering, whatever moved the wizard (nav buttons or rail):
// wrap goStep once. goStep is a mutable global function binding from app.js.
const mcPrevGoStep = goStep;
goStep = function (n) {
  const before = currentStep;
  mcPrevGoStep(n);
  if (wizMode === "mc") {
    // workspace step = full width (class fallback alongside the :has() rule)
    const main = document.querySelector(".wiz-main");
    if (main) main.classList.toggle("mcwide", currentStep === 2);
    if (currentStep === 2 && before !== 2) mcEnterWorkspace();
  }
};

$("mcExportSchem").onclick = mcDoExport;
$("mcBackToStart").onclick = mcRestart;
