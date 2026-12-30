/* ChiselMage Studio — presentation and workspace coordination.
 * The conversion engines remain owned by app.js / mcimport.js. This layer only
 * moves between their workflows, reflects their real state, and persists
 * optional settings-only presets in localStorage. No source file is persisted.
 */
(function () {
  "use strict";

  const byId = id => document.getElementById(id);
  const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
  const navButtons = [...document.querySelectorAll("[data-studio-source]")];
  const modeNames = { image: "Image Editor", text: "Lettering", eyesore: "Pattern Lab", relief: "Pattern Lab / Relief + Trim Kits", minecraft: "3D Build Importer", parts: "Building Parts", build: "Build Editor", stairs: "Stairs" };
  const wsArtByMode = { image: "assets/icons/ImageEditor.png", text: "assets/icons/Lettering.png", eyesore: "assets/icons/PatternLab.png", build: "assets/icons/BuildEditor.png" };
  const PRESET_KEY = "chiselmage-studio-presets-v1";
  let studioMode = "image";
  let homeMode = "image";

  function toast(message, error) {
    if (typeof showToast === "function") showToast(message, !!error);
  }

  function setStatus(message, state) {
    const el = byId("studioStatus");
    el.textContent = message;
    el.classList.toggle("ready", state === "ready");
    el.classList.toggle("busy", state === "busy");
  }

  function openWorkflow(mode) {
    if (!modeNames[mode]) return;
    studioMode = mode;
    if (mode !== "parts") homeMode = mode === "minecraft" || mode === "stairs" ? homeMode : mode;
    if (mode === "minecraft") {
      mcHideControls();
      mcShowControls();
      const backToWs = currentStep > 1;   // nav clicked from a workspace → land in the MC workspace
      setWizardMode("mc");
      if (backToWs) goStep(2);
      setStatus("3D Build Importer · drop a .litematic, .schem or .schematic onto the source panel, or choose a file. Minecraft in, Vintage Story out.");
    } else if (mode === "stairs") {
      mcHideControls();
      setWizardMode("stairs");
      goStep(2);
      if (window.StairsUI) window.StairsUI.rebuild();
      setStatus("Building Parts / Stairs · tune the knobs; the 3D preview and export stay current.");
    } else if (mode === "relief") {
      mcHideControls();
      setWizardMode("relief");
      goStep(2);
      if (window.ReliefUI) window.ReliefUI.rebuild();
      setStatus("Pattern Lab / Relief · build a compatible Trim Kit and inspect every connection.");
    } else if (mode === "parts") {
      mcHideControls();
      setWizardMode("standard");
      goStep(1);
      setStatus("Building Parts catalog · pick a part to open its designer.");
    } else if (mode === "build") {
      mcHideControls();
      setWizardMode("standard");
      showTab("build");
      goStep(2);
      showWsView("crop");
      setStatus("Build Editor · import a Vintage Story schematic to re-materialize its faces with a new palette.");
    } else {
      mcHideControls();
      setWizardMode("standard");
      showTab(mode);
      goStep(2);
      showWsView(mode === "image" ? "crop" : "result");
    }
    syncStudio();
  }

  // Replace the legacy launcher handlers, not the conversion handlers. Standard
  // sources open their workbench immediately; Minecraft opens its file picker;
  // Building Parts opens its catalog; Build Editor opens the VS re-materializer.
  ["Image", "Text", "Eyesore", "Minecraft", "Parts", "Build"].forEach(name => {
    const mode = name.toLowerCase();
    byId("choice" + name).onclick = () => openWorkflow(mode);
  });
  const partStairs = byId("partStairs");
  if (partStairs) partStairs.onclick = () => openWorkflow("stairs");
  navButtons.forEach(btn => {
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", () => openWorkflow(btn.dataset.studioSource));
  });
  function showSources() {
    setFocus(false);
    if (studioMode === "parts") studioMode = homeMode;
    goStep(1);
    if (studioMode === "minecraft") mcShowControls(); else mcHideControls();
    setStatus("Choose a feature. Your current settings remain in this tab until you reset or start over.");
    syncStudio();
  }
  byId("studioHome").onclick = event => { event.preventDefault(); showSources(); };
  const sourcesBtn = byId("studioSources");
  if (sourcesBtn) sourcesBtn.onclick = showSources;

  // Keep the compact control rail focused: one expanded group per workspace.
  document.querySelectorAll(".studio-controls").forEach(side => {
    const groups = [...side.querySelectorAll(":scope > details.mc-sec")];
    groups.forEach((group, index) => { if (index > 0) group.open = false; });
    groups.forEach(group => group.addEventListener("toggle", () => {
      if (!group.open) return;
      groups.forEach(other => { if (other !== group) other.open = false; });
    }));
  });

  /* ---------------- editor comparison / focus / backdrop ---------------- */
  const standardStage = document.querySelector('.wiz-step[data-step="7"] .studio-stage');
  const mcStage = document.querySelector('.wiz-step[data-step="6"] .studio-stage');

  function drawCompare() {
    const view = byId("wsCompareView");
    if (!view || view.style.display === "none") return;
    const source = byId("compareSource");
    const sourceW = hasSource() ? srcCanvas.width : 320;
    const sourceH = hasSource() ? srcCanvas.height : 160;
    if (source.width !== sourceW) source.width = sourceW;
    if (source.height !== sourceH) source.height = sourceH;
    const sg = source.getContext("2d");
    sg.clearRect(0, 0, source.width, source.height);
    if (hasSource()) {
      sg.drawImage(srcCanvas, 0, 0);
      const cropLayer = byId("cropOverlay");
      if (cropLayer.width && cropLayer.height) sg.drawImage(cropLayer, 0, 0);
    }
    const target = byId("compareResult");
    const sourcePreview = byId("preview");
    const targetW = result ? sourcePreview.width : 320;
    const targetH = result ? sourcePreview.height : 160;
    if (target.width !== targetW) target.width = targetW;
    if (target.height !== targetH) target.height = targetH;
    const tg = target.getContext("2d");
    tg.clearRect(0, 0, target.width, target.height);
    if (result) {
      tg.imageSmoothingEnabled = false;
      tg.drawImage(sourcePreview, 0, 0);
      for (const id of ["gridOverlay", "voxelOverlay", "highlightOverlay"]) {
        const layer = byId(id);
        if (layer.width && layer.height) tg.drawImage(layer, 0, 0);
      }
    }
  }

  const studioPrevShowWsView = showWsView;
  showWsView = function (view) {
    const compare = view === "compare";
    studioPrevShowWsView(compare ? "result" : view);
    byId("wsCompareView").style.display = compare ? "block" : "none";
    if (compare) {
      byId("wsCropView").style.display = "none";
      byId("wsResultView").style.display = "none";
      byId("wsViewCrop").classList.remove("active");
      byId("wsViewResult").classList.remove("active");
      wsView = "compare";
      requestAnimationFrame(drawCompare);
    }
    byId("wsViewCompare").classList.toggle("active", compare);
    ["wsViewCrop", "wsViewResult", "wsViewCompare"].forEach(id => {
      const wanted = id === "wsViewCompare" ? "compare" : id === "wsViewCrop" ? "crop" : "result";
      byId(id).setAttribute("aria-pressed", String(view === wanted));
    });
  };
  byId("wsViewCompare").onclick = () => showWsView("compare");

  function setFocus(on) {
    document.body.classList.toggle("studio-focus-mode", !!on);
    for (const id of ["studioFocus", "studioMcFocus"]) {
      const button = byId(id);
      button.setAttribute("aria-pressed", String(!!on));
      button.textContent = on ? "⛶ Exit focus" : "⛶ Focus";
    }
    window.dispatchEvent(new Event("resize"));
    requestAnimationFrame(() => { sizePreview(); drawCompare(); });
  }
  byId("studioFocus").onclick = () => setFocus(!document.body.classList.contains("studio-focus-mode"));
  byId("studioMcFocus").onclick = () => setFocus(!document.body.classList.contains("studio-focus-mode"));
  byId("studioMcFit").onclick = () => byId("mcFitView").click();

  const backdropModes = ["checker", "dark", "light"];
  let backdrop = "checker";
  try {
    const saved = localStorage.getItem("chiselmage-preview-backdrop");
    if (backdropModes.includes(saved)) backdrop = saved;
  } catch {}
  function applyBackdrop() {
    standardStage.dataset.previewBackdrop = backdrop;
    byId("studioBackdrop").textContent = backdrop === "checker" ? "◩ Checker" : backdrop === "dark" ? "◼ Dark" : "◻ Light";
  }
  byId("studioBackdrop").onclick = () => {
    backdrop = backdropModes[(backdropModes.indexOf(backdrop) + 1) % backdropModes.length];
    try { localStorage.setItem("chiselmage-preview-backdrop", backdrop); } catch {}
    applyBackdrop();
  };
  applyBackdrop();

  function standardPreflight() {
    const host = byId("studioPreflight");
    const ready = !!(typeof result !== "undefined" && result && activePalette.length && hasSource());
    const items = [];
    if (hasSource()) items.push({ ok: true, text: `${usingText ? "Text" : usingEyesore ? "Pattern" : studioMode === "build" ? "VS build" : "Image"} source ready · ${srcCanvas.width}×${srcCanvas.height} source px` });
    else items.push({ ok: false, text: studioMode === "build" ? "Import a Vintage Story schematic, or switch to the Image Editor to load an image." : "Load an image, or choose another source." });
    if (activePalette.length) items.push({ ok: true, text: `${activePalette.length}/${maxMaterials()} materials selected · ${presetName()} universe` });
    else items.push({ ok: false, text: "Add at least one material to create a result." });
    if (result) {
      let empty = 0;
      for (const i of result.data) if (i === 255) empty++;
      items.push({ ok: true, text: `${result.bx}×${result.by} blocks · ${result.w}×${result.h} px · ${empty.toLocaleString("en-US")} transparent voxels` });
      items.push({ ok: true, text: `${byId("schemDepth").selectedOptions[0].textContent} · exact 16×16 voxel faces` });
      if (result.cappedBlocks && result.cappedBlocks.length) items.push({ warn: true, text: `${result.cappedBlocks.length} block faces were merged to the 16-material limit. Inspect before export.` });
    }
    host.innerHTML = items.map(item => `<li class="${item.warn ? "warn" : item.ok ? "ok" : ""}">${item.text}</li>`).join("");
    const badge = byId("studioReadyBadge");
    badge.textContent = ready ? "READY" : "WAITING";
    badge.classList.toggle("ready", ready);
    ["exportPng", "exportJson", "exportSchem", "copyStats"].forEach(id => { byId(id).disabled = !ready; });
    return ready;
  }

  function mcPreflight() {
    const host = byId("mcPreflight");
    const items = [];
    if (!mcState.parsed) items.push({ text: "Import a Minecraft schematic to begin." });
    else {
      const s = mcState.parsed.size;
      items.push({ ok: true, text: `${escapeHtml(mcState.fileName)} · ${s.join("×")} source blocks` });
      const c = mcState.crop;
      items.push({ ok: true, text: `Crop ${c.sx}×${c.sy}×${c.sz} · scale ${fmtScale(mcState.scale)} · crop → flip → scale` });
      items.push({ ok: true, text: mcState.chisel && mcState.scale < 1 ? "Chiseled downscale enabled for mixed cells; preview micro-detail remains preview-only." : "Plain-block export for uniform regions; transform settings match preview and export." });
      if (mcState.buildPending) items.push({ warn: true, text: "Building the current result. Export is locked until this finishes." });
      if (mcState.lastStats) {
        const st = mcState.lastStats;
        items.push({ ok: !st.unmappedCells, warn: !!st.unmappedCells, text: st.unmappedCells ? `${fmtInt(st.unmappedCells)} unmapped cells become air. Resolve mappings or confirm at export.` : `${fmtInt(st.blocks)} blocks · ${fmtInt(st.chiseledBlocks)} chiseled · no unmapped cells` });
        items.push({ ok: st.jsonBytes <= 200 * 1024, warn: st.jsonBytes > 200 * 1024, text: st.jsonBytes > 200 * 1024 ? `${(st.jsonBytes / 1024).toFixed(0)} KiB · use server-side WorldEdit (client dialog limit ~200 KiB).` : `${(st.jsonBytes / 1024).toFixed(0)} KiB · within the approximate client dialog limit.` });
      }
    }
    host.innerHTML = items.map(item => `<li class="${item.warn ? "warn" : item.ok ? "ok" : ""}">${item.text}</li>`).join("");
    const badge = byId("mcReadyBadge");
    const ready = !!(mcState.lastJson && !mcState.buildPending);
    badge.textContent = mcState.buildPending ? "BUILDING" : ready ? "READY" : "WAITING";
    badge.classList.toggle("ready", ready);
    badge.classList.toggle("busy", mcState.buildPending);
    return ready;
  }

  function syncStudio() {
    const onSource = currentStep === 1;
    document.body.dataset.studioMode = studioMode;
    document.body.dataset.studioStep = onSource ? "source" : "workspace";
    // Building Parts is a catalog, not a wizard step: when it is active at the
    // source position, show its section instead of the launcher.
    const partsSec = document.querySelector('.wiz-step[data-step="9"]');
    const showParts = studioMode === "parts" && onSource;
    if (partsSec) {
      partsSec.classList.toggle("active", showParts);
      if (showParts) document.querySelectorAll(".wiz-step").forEach(el => { if (el !== partsSec) el.classList.remove("active"); });
    }
    const banner = byId("buildEditorBanner");
    if (banner) banner.hidden = studioMode !== "build";
    const wsArt = byId("wsArt");
    if (wsArt && wsArtByMode[studioMode]) wsArt.src = wsArtByMode[studioMode] + "?v=3400";
    navButtons.forEach(btn => {
      const active = btn.dataset.studioSource === studioMode || (studioMode === "relief" && btn.dataset.studioSource === "eyesore");
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    byId("studioSourceContext").textContent = hasSource()
      ? `${usingText ? "Lettering" : usingEyesore ? "Pattern" : studioMode === "build" ? "VS build" : "Image"} · ${srcCanvas.width}×${srcCanvas.height} px${result ? ` → ${result.w}×${result.h}` : ""}`
      : "No source loaded";
    byId("studioMcSourceContext").textContent = mcState.parsed
      ? `${mcState.fileName} · ${mcState.parsed.size.join("×")}${mcState.lastOutput ? ` → ${mcState.lastOutput.size.join("×")}` : ""}`
      : "No schematic loaded";
    mcStage.classList.toggle("is-busy", !!mcState.buildPending);
    drawCompare();
    const standardReady = standardPreflight();
    const mcReady = mcPreflight();
    if (!onSource && studioMode === "relief") {
      const ctx = window.ReliefUI && window.ReliefUI.status ? window.ReliefUI.status() : null;
      if (ctx) setStatus(ctx, "ready");
      else setStatus("Relief designer · choose a pattern and mounting face to build your Trim Kit.");
    } else if (!onSource && studioMode === "stairs") {
      const ctx = window.StairsUI && window.StairsUI.status ? window.StairsUI.status() : null;
      if (ctx) setStatus(ctx, "ready");
      else setStatus("Stair designer · tune the knobs to build your staircase.");
    } else if (!onSource && studioMode !== "minecraft") {
      if (standardReady) {
        setStatus(`${modeNames[studioMode]} workspace · ${result.w}×${result.h} px · ${activePalette.length} materials · ready to export.`, "ready");
      } else setStatus(`${modeNames[studioMode]} workspace · load a source and choose materials to create a result.`);
    } else if (!onSource && studioMode === "minecraft") {
      if (mcState.buildPending) setStatus("Minecraft import · updating the current VS result; export is locked to prevent a stale file.", "busy");
      else if (mcReady) setStatus(`Minecraft import · ${mcState.lastOutput.size.join("×")} · ${fmtInt(mcState.lastStats.blocks)} blocks · current schematic ready.`, "ready");
    }
    if (onSource) {
      const title = document.querySelector('.source-hub-intro h1');
      if (title) title.textContent = studioMode === "minecraft" ? "Bring your Minecraft build." : "Make something worth chiseling.";
    }
  }

  // Legacy processing is synchronous for 2D and async for MC. Observe the small
  // status nodes both pipelines already update rather than duplicating engines.
  const observer = new MutationObserver(() => syncStudio());
  ["previewTag", "statsSummary", "mcStatsSummary", "mcExportSize", "mc3dHud"].forEach(id => {
    const el = byId(id);
    if (el) observer.observe(el, { childList: true, characterData: true, subtree: true });
  });
  document.addEventListener("input", () => requestAnimationFrame(syncStudio));
  document.addEventListener("change", () => requestAnimationFrame(syncStudio));
  document.addEventListener("click", () => requestAnimationFrame(syncStudio));

  function importGuide(isMc) {
    let filename = "chiselmage-schematic.json";
    if (isMc && mcState.parsed) filename = MCFilename.forExport(mcState.fileName, mcState.scale);
    else if (!isMc && result) {
      const depth = schemDepth();
      const tag = depth === "full" ? "solid" : "d" + depth;
      filename = `chiselmage-${result.bx}x${result.by}-${tag}.json`;
    }
    return [
      "ChiselMage Studio — Vintage Story WorldEdit import",
      `1. Copy ${filename} into the server's WorldEdit/Schematics/ folder (create it if needed).`,
      "2. In Vintage Story, open the WorldEdit import overlay and select that exact file. This is the recommended path.",
      `3. Manual alternative: /we import Schematics/${filename}`,
      `   Import-tool preview: /we ims /Schematics/${filename}`,
      "   Manual command entry splits on spaces; exported filenames are space-free.",
      "4. Files above roughly 200 KiB need server-side WorldEdit; the client import dialog rejects them.",
      "5. Loading the file is not visual acceptance: verify dimensions, scale and chiseled appearance in game."
    ].join("\n");
  }

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed"; area.style.opacity = "0";
    document.body.appendChild(area); area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) throw new Error("Clipboard unavailable");
  }
  function wireCopyGuide(id, isMc) {
    byId(id).onclick = async () => {
      try { await copyText(importGuide(isMc)); toast("Import guide copied"); }
      catch { toast("Could not access the clipboard", true); }
    };
  }
  wireCopyGuide("studioCopyGuide", false);
  wireCopyGuide("mcCopyGuide", true);

  // Settings-only presets. Images, parsed NBT, generated pixel buffers and
  // schematic JSON are deliberately excluded from persistence.
  const VALUE_IDS = ["blocksX","blocksY","fitMode","sampleMode","bgMode","bgTol","nativeScale","dither","ditherStrength","colorspace","alphaThresh","overlayOpacity","schemDepth","eyesoreSlider","eyesoreMaterialCount","eyesoreHarmony","eyesoreScale","eyesoreStyle","eyesoreSymmetry","eyesoreSeed","textInput","textColor","fontSelect","customFont","textWeight","textAlign","textOutline","textOutlineColor"];
  const CHECK_IDS = ["autoTrim","flipX","flipY","showGrid","showVoxelGrid","tileRepeat","eyesoreLockColors","eyesoreLockMotif","eyesoreLockRelief"];
  function readSettings() {
    const values = {}, checks = {};
    VALUE_IDS.forEach(id => { values[id] = byId(id).value; });
    CHECK_IDS.forEach(id => { checks[id] = byId(id).checked; });
    return {
      version: 1,
      mode: studioMode === "minecraft" ? lastSourceMode : studioMode,
      values, checks,
      palettePreset: currentPreset,
      palette: activePalette.map(b => ({ name: b.name, code: b.code, color: b.color, category: b.category, custom: !!b.custom }))
    };
  }
  function readPresets() {
    try {
      const value = JSON.parse(localStorage.getItem(PRESET_KEY) || "[]");
      return Array.isArray(value) ? value.filter(p => p && p.version === 1 && typeof p.name === "string" && p.values && p.checks) : [];
    } catch { return []; }
  }
  function writePresets(presets) {
    localStorage.setItem(PRESET_KEY, JSON.stringify(presets.slice(0, 12)));
  }
  function renderPresetNames() {
    const presets = readPresets();
    const select = byId("studioPresetSelect");
    const previous = select.value;
    select.innerHTML = presets.length ? presets.map((p, i) => `<option value="${i}">${p.name.replace(/[<>&"]/g, "")}</option>`).join("") : '<option value="">No saved presets</option>';
    if (previous && presets[previous]) select.value = previous;
    byId("studioApplyPreset").disabled = !presets.length;
    byId("studioDeletePreset").disabled = !presets.length;
  }
  byId("studioSavePreset").onclick = () => {
    const name = byId("studioPresetName").value.trim();
    if (!name) return toast("Name the preset first", true);
    const presets = readPresets();
    const existing = presets.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
    if (existing >= 0 && !confirm(`Replace the saved preset “${name}”?`)) return;
    const record = Object.assign(readSettings(), { name, savedAt: new Date().toISOString() });
    if (existing >= 0) presets[existing] = record; else presets.unshift(record);
    try { writePresets(presets); byId("studioPresetName").value = ""; renderPresetNames(); toast(`Saved “${name}”`); }
    catch { toast("Browser storage is unavailable or full", true); }
  };
  byId("studioApplyPreset").onclick = () => {
    const preset = readPresets()[+byId("studioPresetSelect").value];
    if (!preset) return;
    if (!PALETTE_PRESETS[preset.palettePreset] || !Array.isArray(preset.palette)) return toast("This preset is not compatible", true);
    VALUE_IDS.forEach(id => { if (typeof preset.values[id] === "string" || typeof preset.values[id] === "number") byId(id).value = preset.values[id]; });
    CHECK_IDS.forEach(id => { byId(id).checked = !!preset.checks[id]; });
    currentPreset = preset.palettePreset;
    activePalette = preset.palette.filter(b => b && typeof b.code === "string" && /^#[0-9a-f]{6}$/i.test(b.color || "")).slice(0, maxMaterials()).map(b => Object.assign({}, b));
    paletteAuto = false;
    renderPresetUI(); renderTabs(); renderPaletteBar(); renderPaletteGrid(); renderSuggestedPalette();
    openWorkflow(["image","text","eyesore"].includes(preset.mode) ? preset.mode : "image");
    onGridChange(); process();
    toast(`Applied “${preset.name}”`);
  };
  byId("studioDeletePreset").onclick = () => {
    const index = +byId("studioPresetSelect").value;
    const presets = readPresets();
    if (!presets[index]) return;
    const name = presets[index].name;
    if (!confirm(`Delete the saved preset “${name}”?`)) return;
    presets.splice(index, 1);
    try { writePresets(presets); renderPresetNames(); toast(`Deleted “${name}”`); }
    catch { toast("Could not update browser storage", true); }
  };

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && document.body.classList.contains("studio-focus-mode")) {
      setFocus(false);
      return;
    }
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    const modes = { "1": "image", "2": "text", "3": "eyesore", "4": "minecraft", "5": "parts", "6": "build" };
    if (modes[event.key]) { event.preventDefault(); openWorkflow(modes[event.key]); }
    else if (event.key === "0") { event.preventDefault(); showSources(); }
  });

  // Navbar Reset: confirm only when current in-tab work would be lost (a loaded
  // file/build source or a parsed MC import), then reload to defaults with no
  // file loaded. localStorage (saved presets, backdrop and palette preferences)
  // survives the reload. The workspace-level Start over keeps its own confirm.
  byId("navReset").onclick = () => {
    const dirty = hasSource() || !!(typeof mcState !== "undefined" && mcState.parsed);
    if (dirty && !confirm("Reset ChiselMage Studio?\n\nThe current file or build in this tab will be discarded and the app reloads to defaults.\nSaved presets and preferences are kept.")) return;
    location.reload();
  };

  // Reset and other legacy entry points can change the standard source without
  // passing through CMStudio.openWorkflow. Keep navigation in the same state.
  const studioPrevShowTab = showTab;
  showTab = function (which) {
    studioPrevShowTab(which);
    if (studioMode !== "minecraft" && studioMode !== "stairs" && studioMode !== "relief" && studioMode !== "parts") studioMode = which;
    syncStudio();
  };

  // Reflect step changes made by legacy file loading/reset handlers as well.
  const studioPrevGoStep = goStep;
  goStep = function (n) {
    studioPrevGoStep(n);
    if (wizMode === "mc") studioMode = "minecraft";
    else if (wizMode === "stairs") studioMode = "stairs";
    else if (wizMode === "relief") studioMode = "relief";
    else if (studioMode === "minecraft") studioMode = lastSourceMode || "image";
    syncStudio();
  };

  window.CMStudio = Object.freeze({
    openWorkflow,
    importGuide,
    readSettings,
    drawCompare,
    setFocus,
    storageKey: PRESET_KEY
  });
  renderPresetNames();
  syncStudio();
})();
