# Pattern Lab v3.4.0 — Surface, Relief and Trim Kits

## Shipped design

Pattern Lab has two families inside the same top-level feature:

- **Surface:** deterministic noise and curated masonry/geometric tiles, explicit 2–16 material count (6 by default), independent pattern scale, and monochrome/analogous/complementary/triadic harmony. Eyesore changes color clash and interior aggression instead of collapsing palette richness or motif legibility. Motif and color reroll streams are separate, so their locks are real.
- **Relief:** backed 16³ microvoxel heightfields with base thickness 0–15 and relief height 1–16 (sum clamped to 16), ten architectural presets, a draggable 16-sample profile and stepped/linear/smooth interpolation quantized before preview/export. Motif scale and 0–100 eyesore are independent; structural ports and base geometry remain invariant.

A **Trim Kit** is a reusable construction library: one VS block per entry, straights/caps, inner and outer corners, T and cross junctions, 1–4-block cycles, and explicit wall/floor/ceiling rotations. Voxel-identical rotations become aliases rather than duplicate entries. Mount and run direction are separate. Junctions have exact byte-level port comparisons and purpose-built branching/ornaments. The UI filters incompatible combinations.

Each kit exports one WorldEdit schematic with one-air-block gaps plus a recipe/manifest JSON with topology, orientation, aliases, cycle/phase, material roles, slot and x/y/z coordinates. Users can regenerate one module while siblings remain unchanged; global rebuilds retain only matching individual overrides. Local named recipes are supported.

## Preview and export architecture

- `js/eyesore.js`: DOM-free Surface generator.
- `js/relief.js`: DOM-free geometry, rotations, ports, profiles, modules and kit layout.
- `js/reliefexport.js`: placement-adapter → plain/chiseled cells → proven CMSchem writer and MCView payload. Local materials are keyed by **resolved block code**, so shared Base/Body blocks do not become duplicate material slots.
- `js/reliefui.js`: Studio workspace, material roles, catalog, profile editing, recipe presets, exports and three contexts: Assembled, Selected Module, exact Kit Layout.
- `js/mcview.js`: real instanced microvoxels, orbit, clay and front/side camera snaps.

For cycles ≥2, T/cross branch ports match vertical runs except the two edge columns occupied by the through-run cross-section. Cycle-1 ports match byte-exactly. This is an explicit geometry boundary, not silently claimed universal junction compatibility.

## Verification record (30 Dec 2026)

Verified locally with real command output:

- `node test/relief.test.js`: **3775 assertions** covering deterministic geometry, cycles, collision-safe byte-exact dedupe, port seams, topologies, rotations, aliases, profiles, presets, eyesore and preview/schematic data.
- `node test/eyesore.test.js`: **33 checks** for palette independence, harmony, curated styles, determinism, wrap and low-eyesore behavior.
- `node test/reliefexport.test.js`: **31 checks**, including resolved-code dedupe and exact voxel decoding.
- `node test/pattern-ui.test.js`: **74 structural/UI contracts**.
- `node test/shell-v330.test.js`: **75 checks**, including actual Studio DOM navigation, Surface locks and integer counts, kit generation, per-module overrides, two-phase cycles, recipe and schematic downloads, self-contained recipe codes and exact eyesore preset restoration.
- Existing suites: studio UI, stairs (107), MC codec/mapping/transform/export, cap, inspector, terrain editor and filename all green. The long-documented `schematic.test.js` stale merged-cuboid expectation remains excluded/untouched.
- `node tools/verify-pattern-lab.js`: generated seven-module Greek-key kit; **7/7 chiseled blocks round-trip voxel-exactly by resolved block material**, 137 merged chisel operations, **5,980 bytes** total.

Acceptance files:

- `out/pattern-lab/chiselmage-trim-kit.json`
- `out/pattern-lab/chiselmage-trim-kit-recipe.json`

Local WebGL smoke: `http://127.0.0.1:8765/tools/relief-smoke.html` (Studio workflow) and `/tools/relief-webgl-smoke.html` (direct side-by-side 3D). In this WSL session Edge loaded the viewer scripts but `--dump-dom` and debugger transport timed out; headful capture failed because `$DISPLAY` is unset. **Real rendered preview is therefore not claimed verified.** Likewise, in-game `/we import`, copying kit entries and visual seam review remain Morten's acceptance gate.

## Publishing gate

Before a main push, run the complete Node/jsdom set again, commit only Pattern Lab files (never unrelated `out/` or terrain changes), then obtain publishing approval. After a Pages push, hash-compare every changed runtime asset between HEAD and the live URL and verify the v3.4.0 brand.
