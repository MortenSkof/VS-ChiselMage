/* ChiselMage Minecraft-import orchestration (UI wiring for the MC wizard branch).
 *
 * Branch flow: Source (file) → View & crop (3D) → Materials (mapping) → Export.
 * Pure logic lives in js/mcnbt.js, js/mcformats.js, js/mcmap.js, js/mcexport.js
 * (all node-testable); this file is the DOM layer. All top-level, no guards —
 * see the terrain-editor lessons in the repo docs.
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
  scale: 1,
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

/* colours for the mapped 3D view: paletteIndex -> mapped VS hex */
function mappedViewColors(mapping) {
  const out = {};
  mapping.forEach(e => { out[e.index] = e.vsColor || "#ff00ff"; });
  return out;
}

function effectiveMapping() {
  return MCMap.applyOverrides(mcState.mapping, mcState.overrides);
}

function fmtInt(n) { return Number(n).toLocaleString("en-US"); }

/* ---------------- source step ---------------- */

function mcShowControls() {
  $("imageControls").style.display = "none";
  $("textControls").style.display = "none";
  $("eyesoreControls").style.display = "none";
  $("mcControls").style.display = "block";
  $("choiceMinecraft").classList.add("active");
  $("choiceImage").classList.remove("active");
  $("choiceText").classList.remove("active");
  $("choiceEyesore").classList.remove("active");
  $("srcNextBtn").textContent = "Next: View & crop →";
  $("srcNextBtn").disabled = !mcState.parsed;
}

function mcHideControls() {
  $("mcControls").style.display = "none";
  $("choiceMinecraft").classList.remove("active");
  $("srcNextBtn").textContent = "Next: Grid →";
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
    $("mcScale").value = "1";
    mcState.mapping = MCMap.buildMapping(parsed, mcState.mcColors, mcState.curated, mcUniversePalette());
    info.innerHTML = mcFileLabel(parsed);
    $("srcNextBtn").disabled = false;
    if (totalVolume(parsed) > 4000000) {
      info.innerHTML += `<br><b>Big build:</b> ${fmtInt(totalVolume(parsed))} voxels — the 3D view renders only surface cells; cropping before export is recommended.`;
    }
    goStep(2);
    mcRender3D();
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

/* ---------------- view & crop step ---------------- */

function mcRender3D() {
  const parsed = mcState.parsed;
  if (!parsed) return;
  $("mc3dEmpty").style.display = "none";
  $("mc3dHost").style.display = "block";
  $("mcCropToolbar").style.display = "flex";
  $("mcCropInfo").style.display = "block";
  const data = {
    size: parsed.size,
    blocks: parsed.blocks,
    colors: mcViewColors(parsed),
    airSet: mcAirSet(parsed),
    crop: mcState.crop
  };
  MCView.show("mc3d", data).then(total => {
    const s = parsed.size;
    $("mc3dHud").textContent = `${s[0]}×${s[1]}×${s[2]} · ${fmtInt(total)} cells drawn${totalVolume(parsed) > 200000 ? " (surface only)" : ""}`;
  });
  mcSyncCropFields();
  mcUpdateCropInfo();
}

function mcSyncCropFields() {
  const c = mcState.crop;
  $("mcCropX").value = c.x; $("mcCropY").value = c.y; $("mcCropZ").value = c.z;
  $("mcCropW").value = c.sx; $("mcCropH").value = c.sy; $("mcCropD").value = c.sz;
}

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
  mcUpdateCropInfo();
  mcRender3D();
}

function mcScaledVolume() {
  const c = mcState.crop;
  const vol = c.sx * c.sy * c.sz;
  const sc = +$("mcScale").value || 1;
  if (sc === 1) return { out: vol, note: "" };
  if (sc > 1) return { out: vol * sc * sc * sc, note: ` (×${sc}³ upscale)` };
  const f = Math.round(1 / sc);
  return { out: Math.floor(c.sx / f) * Math.floor(c.sy / f) * Math.floor(c.sz / f), note: ` (÷${f}³ decimation)` };
}

function mcUpdateCropInfo() {
  const c = mcState.crop;
  const sc = mcScaledVolume();
  $("mcCropVol").innerHTML = `${c.sx}×${c.sy}×${c.sz} = <b>${fmtInt(c.sx * c.sy * c.sz)}</b> blocks` +
    (sc.note ? `<br>after size adjustment: <b>${fmtInt(sc.out)}</b>${sc.note}` : "");
}

/* ---------------- materials step ---------------- */

function mcEnterMaterials() {
  const parsed = mcState.parsed;
  if (!parsed) return;
  mcState.mapping = MCMap.buildMapping(parsed, mcState.mcColors, mcState.curated, mcUniversePalette());
  mcRenderMappingTable();
}

function mcRenderMappingTable() {
  const parsed = mcState.parsed;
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
    };
  });

  const summary = MCMap.codeSummary(mapping);
  const unmapped = mapping.filter(e => e.method === "unmapped");
  $("mcMapSummary").innerHTML =
    `${mapping.length} Minecraft block types → <b>${summary.length}</b> VS blocks` +
    (unmapped.length ? ` · <b style="color:#ff5fd2">${unmapped.length} unmapped</b>` : "");
  const warn = $("mcUnmappedWarn");
  if (unmapped.length) {
    warn.style.display = "block";
    warn.textContent = "⚠ Unmapped blocks stay magenta in the preview and are NOT exported — pick a VS block for each above (or they can be skipped as air).";
  } else {
    warn.style.display = "none";
  }
}

/* ---------------- export step ---------------- */

function mcEnterExport() {
  const parsed = mcState.parsed;
  if (!parsed) return;
  const cropAndScaled = MCExport.cropAndScale(parsed, mcState.crop, mcState.scale);
  const colors = mappedViewColors(effectiveMapping());
  const data = {
    size: cropAndScaled.size,
    blocks: cropAndScaled.blocks,
    colors: colors,
    airSet: mcAirSet(parsed),
    crop: { x: 0, y: 0, z: 0, sx: cropAndScaled.size[0], sy: cropAndScaled.size[1], sz: cropAndScaled.size[2] }
  };
  MCView.show("mc3dFinal", data).then(total => {
    const s = cropAndScaled.size;
    $("mc3dHud2").textContent = `${s[0]}×${s[1]}×${s[2]} · ${fmtInt(total)} cells drawn`;
  });
  mcBuildExportPreview();
}

let mcLastExport = null;
function mcBuildExportPreview() {
  const parsed = mcState.parsed;
  if (!parsed) return;
  try {
    const res = MCExport.toVSSchematic(parsed, effectiveMapping(), {
      crop: mcState.crop, scale: mcState.scale, allowUnmapped: true
    });
    mcLastExport = res;
    const st = res.stats;
    $("mcStatsSummary").textContent =
      `${fmtInt(st.blocks)} blocks · ${st.materials} materials · ${(st.jsonBytes / 1024).toFixed(0)} KiB`;
    $("mcExportSize").textContent =
      `${fmtInt(st.blocks)} VS blocks · ${st.materials} distinct materials · ~${(st.jsonBytes / 1024).toFixed(0)} KiB` +
      (st.unmappedCells ? ` · ${fmtInt(st.unmappedCells)} unmapped cells become air` : "");
    const cards = Object.entries(st.perCode).sort((a, b) => b[1] - a[1]).slice(0, 16)
      .map(([c, n]) => `<div class="stat-card"><b>${fmtInt(n)}</b>${c.replace(/^game:/, "")}</div>`).join("");
    $("mcStatsCards").innerHTML = cards;
    $("mcStatsRaw").textContent = JSON.stringify(st, (k, v) => Array.isArray(v) ? v.slice(0, 0) : v, 2);
  } catch (e) {
    mcLastExport = null;
    $("mcExportSize").textContent = "⚠ " + (e && e.message ? e.message : e);
  }
}

function mcDoExport() {
  if (!mcLastExport) { mcBuildExportPreview(); }
  if (!mcLastExport) return;
  const unmapped = mcLastExport.stats.unmappedCells;
  if (unmapped > 0) {
    const go = confirm(`${fmtInt(unmapped)} cells use blocks with no VS mapping — they will be SKIPPED (air) in the export.\n\nExport anyway? Cancel to resolve them in the Materials step.`);
    if (!go) { goStep(3); return; }
  }
  const name = (mcState.fileName.replace(/\.(litematic|schem|schematic)$/i, "") || "mc-import") + "-vs.json";
  const blob = new Blob([JSON.stringify(mcLastExport.schematic)], { type: "application/json" });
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
  mcLastExport = null;
  $("mcFileInput").value = "";
  $("mcFileInfo").style.display = "none";
  $("mc3dEmpty").style.display = "";
  $("mc3dHost").style.display = "none";
  $("mcCropToolbar").style.display = "none";
  $("mcCropInfo").style.display = "none";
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

// drag & drop onto both the source controls and the 3D shell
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
$("mcFullCrop").onclick = () => {
  const s = mcState.parsed.size;
  mcState.crop = { x: 0, y: 0, z: 0, sx: s[0], sy: s[1], sz: s[2] };
  mcSyncCropFields(); mcUpdateCropInfo(); mcRender3D();
};
$("mcFitView").onclick = () => mcRender3D();
$("mcScale").onchange = e => { mcState.scale = +e.target.value || 1; mcUpdateCropInfo(); };

$("mcUniverse").onchange = e => {
  mcState.universe = e.target.value;
  if (mcState.parsed) {
    mcState.mapping = MCMap.buildMapping(mcState.parsed, mcState.mcColors, mcState.curated, mcUniversePalette());
    mcRenderMappingTable();
  }
};

// Enter-step rendering, whatever moved the wizard (nav buttons or rail):
// wrap goStep once. goStep is a mutable global function binding from app.js.
const mcPrevGoStep = goStep;
goStep = function (n) {
  const before = currentStep;
  mcPrevGoStep(n);
  if (wizMode === "mc") {
    if (currentStep === 3 && before !== 3) mcEnterMaterials();
    if (currentStep === 4 && before !== 4) mcEnterExport();
  }
};

$("mcExportSchem").onclick = mcDoExport;
$("mcRestart").onclick = mcRestart;
$("mcBackToStart").onclick = mcRestart;
