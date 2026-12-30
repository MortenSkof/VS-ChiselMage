# ChiselMage Studio v3.0.0 — UX redesign and parity record

## Product direction

ChiselMage Studio keeps the established name and all local processing, but replaces the two-step wizard with a source launcher and persistent, source-aware workspaces. The editing model is **controls beside one useful preview, with output always close at hand**.

- **Source launcher:** Image, Lettering, Pattern lab, and Minecraft import. Standard sources open their workspace immediately; Minecraft opens its local file/drop panel.
- **Persistent workflow navigation:** switch modes without a Next button. `Alt+1…4` selects a workflow and `Alt+0` opens the launcher.
- **Focused controls:** one expanded settings group per workspace, while the preview remains visible.
- **Editor views:** Crop, Result, and a new side-by-side Compare view. Focus mode hides both sidebars; `Esc` exits.
- **Output dock:** guide/schematic distinction, depth, size/material preflight, warnings, stats, presets, and overlay-first import guidance.
- **Visual system:** self-contained dark workshop theme, acid-lime accent, explicit large canvases, responsive layouts, visible focus states, and no remote UI/font dependencies.

## Personas and jobs

| Persona | Job to do | Relevant workspace |
|---|---|---|
| Survival builder | Turn a reference into a readable ChiselGraph guide using obtainable materials and known effort. | Image → Survival palette → PNG/stats |
| Creative artist | Produce crisp lettering, art, or seamless patterns as a finished relief without hand-chiseling. | Text/Pattern/Image → WorldEdit schematic |
| Schematic porter | Bring a Minecraft build into Vintage Story at a useful size without losing mixed-cell detail or material control. | Minecraft crop/scale/map/chisel → VS result/export |
| Returning VS builder | Re-target an existing WorldEdit build to a different block palette at one source pixel per voxel. | VS schematic import → requantize → export |

## Baseline pain points addressed

- Source selection and the workspace were separate wizard states; mode switching was unnecessarily modal.
- All settings groups were expanded, making the control rail long and the active task hard to scan.
- Export actions and warnings competed with conversion controls instead of forming a clear output/preflight area.
- Crop and result required repeated switching; there was no direct source/result comparison or distraction-free editor.
- Dark materials and transparent voxels had only one preview backdrop.
- Source dimensions, build freshness, and import guidance were dispersed across the page.

## Feature-parity matrix

Test keys: **UI** = `node test/studio-ui.test.js`; **B** = real Edge `tools/studio-smoke.html`; **W** = real Edge/WebGL `tools/mc-smoke.html`; **N** = named existing Node regression suite. “Retained” means the original DOM control and engine wiring remain in place; the new location is where the user now finds it.

### A. Image / Vintage Story schematic → build

| Current capability | New location / interaction | Verification |
|---|---|---|
| Image file selection, drag/drop, clipboard paste | Image workspace → Source; drop onto editor or paste anywhere | UI; B drives all three input paths |
| Import VS `.json` and requantize at 1 source pixel/voxel | Image workspace → Source → Import a Vintage Story build | UI; B exports then re-imports a real schematic through the file input |
| Source-pixel crop coordinates and numeric X/Y/W/H | Central Crop view, toolbar below canvas | UI; B checks native dimensions and crop values |
| Draggable crop/move and eight resize handles | Central Crop view; original pointer engine retained | UI; retained `app.js` pointer path; keyboard/button path covered by B |
| Magnifier/loupe with source pixel and colour readout | Central Crop view; original loupe retained | UI; retained `app.js` loupe path |
| 1-pixel buttons, keyboard move/resize, R/F shortcuts | Crop toolbar and focused editor keyboard controls | UI; B checks 1 px nudge/full reset/snap; original key handler retained |
| Ratio lock, snap-to-ratio, full-image reset | Crop actions below canvas | UI; B checks all three behaviours |
| Grid X/Y, presets, Match crop | Left controls → Grid & fit | UI; B applies grid settings and preset save/restore |
| Cover/contain/stretch fit | Left controls → Grid & fit → Fit mode | UI; retained processing path |
| Auto-trim empty margins | Left controls → Grid & fit | UI; retained processing path |
| Mirror X/Y in crop → flip → sample order | Left controls → Grid & fit; Compare/Result reflect the same state | UI; B verifies changed pixels and `flip` in plan JSON |
| Median/dominant/mean/nearest sampling | Left controls → Color & dithering | UI; core quantization tests remain unchanged |
| Remove/keep/fill-first backdrop and threshold | Left controls → Color & dithering | UI; B uses keep; core background helpers unchanged |
| Auto/1×/2×/3×/4×/6×/8× native pixel scale | Left controls → Color & dithering | UI; retained `CM.detectNativeScale` path |
| None/Bayer 4×4/Bayer 8×8/Floyd–Steinberg/Atkinson + strength | Left controls → Color & dithering | UI; B saves/restores Bayer; core quantization unchanged |
| Oklab or weighted RGB; alpha/edge threshold | Left controls → Color & dithering | UI; retained `CM.quantise` path |
| Survival/Creative/Creative+MCBC/Pop universes | Left controls → Palette | UI + `test/inspector.test.js` universe checks |
| Search/category tabs/all-block drawer | Left controls → Palette → Show All Blocks | UI; original drawer wiring retained |
| Active palette, add/remove/reorder drag-drop | Left controls → Palette active material rail | UI; original palette wiring retained |
| Custom named colour | Left controls → Palette → Custom color | UI; original custom material wiring retained |
| Source suggestions and Apply All | Left controls → Palette suggestions | UI; original suggestion pipeline retained |
| Original-image opacity overlay | Result view → Original slider | UI; original overlay renderer retained |
| Block grid, voxel grid, 3×3 seam repeat, zoom/fit | Result view controls | UI; original overlay/zoom/tile controls retained |
| Picture/block material inspector, pin/clear | Result view inspector and material chips | UI + `test/inspector.test.js` |
| Side-by-side source/result comparison | **New Compare view** next to Crop/Result | UI; B checks source dimensions and non-empty live result pixels |
| Distraction-free editor | **New Focus button** on 2D and 3D preview toolbars; Esc exits | UI; B enters and exits focus |
| Material-safe preview background | **New Checker/Dark/Light backdrop button**, remembered locally | UI; B cycles the backdrop |
| ChiselGraph PNG, plan JSON, VS schematic | Right Output dock, separated into guide vs finished build cards | UI; B downloads and parses all three |
| Schematic depth 1/2/4/8/16 | Output dock → Finished WorldEdit build → Relief depth | UI; B exports the default relief; codec suites cover formats |
| Per-block stats/raw stats/copy stats | Output dock collapsible stats and utility buttons | UI; B verifies exports unlock; `test/cap.test.js` covers limits |
| Reset/start over | Output dock utilities | UI; original reset handlers retained |
| Settings-only named presets | **New Output dock → Saved workspace presets** | UI; B saves/applies and verifies no pixels are persisted |
| Export preflight and import-guide copy | **New Output dock preflight + Copy import guide** | UI; B checks READY state; MC stale lock checked below |
| PNG guide vs finished JSON build; invisible empty voxels; ≤16 materials/face | Explicit guide/build cards and preflight language | UI; B checks dimensions/finite IDs; `test/cap.test.js`, `test/schematic.test.js` |

### B. Text → build

| Current capability | New location / interaction | Verification |
|---|---|---|
| Text, fill colour, built-in fonts, custom family | Lettering workspace → Source | UI; B edits real text |
| Weight and alignment | Lettering workspace → Source | UI; original `textToCells` path retained |
| Optional 1-voxel outline and outline colour | Lettering workspace → Source | UI; B enables outline |
| Direct grid rasterization without crop/resampling; readable stems | Lettering opens directly on Result; text explicitly bypasses image crop | UI; B verifies live voxel change and export unlock |

### C. Pattern lab (“Eye sore”)

| Current capability | New location / interaction | Verification |
|---|---|---|
| Deterministic seed and reroll | Pattern lab → Source | UI + `test/eyesore.test.js`; B sets a fixed seed |
| Intensity controls clash, brightness, and 2–16 materials | Pattern lab → Source intensity slider | UI + `test/eyesore.test.js`; B checks material range |
| Noise blobs/checker/stripes/camo | Pattern lab → Source style | UI + all-style `test/eyesore.test.js`; B uses checker |
| None/X/Y/XY symmetry | Pattern lab → Source symmetry | UI + `test/eyesore.test.js`; B uses XY |
| Seam-aware tiled preview and pixel-perfect repeat | Source 2×2 preview plus Result 3×3 repeat | UI + `test/eyesore.test.js`; B compares result pixels directly with `EYESORE.renderPattern` |

### D. Minecraft import → Vintage Story

| Current capability | New location / interaction | Verification |
|---|---|---|
| `.litematic`, Sponge `.schem` v1–v3, legacy `.schematic` | Minecraft source drop/file panel | UI + `test/mcformats.test.js`; B/W load real `.litematic` fixtures |
| Local NBT/decompression, dimensions/origin/palette/blocks, air | Same local-only pipeline; parsed source context appears beside preview | N + B; W reports 31×58×35, 62,930 volume, 8,029 non-air |
| 3D source preview, orbit/zoom/fit | Central 3D stage; **Fit is now always visible** | UI; B mounts Three.js; W draws 8,029 cells + crop-dim view |
| Numeric X/Y/Z crop bounds and whole-build reset | Left controls → Crop | UI; retained crop handlers |
| Cut bottom/top sliders | Left controls → Crop | UI; B cuts two layers and verifies output changes |
| Continuous 1/16–8 scale, numeric/slider/presets | Left controls → Scale & flip | UI + `test/mctransform.test.js`; B uses 0.5 |
| Flip X/Y/Z | Left controls → Scale & flip | UI; B flips X and checks fresh build/export |
| Original MC vs VS result | Preview segmented control; scale auto-selects VS result | UI; B verifies the switch |
| Preview-only micro-voxel detail | Result preview toggle, explicitly separate from export chiseling | UI; B verifies JSON is byte-identical before/after toggle |
| Curated mapping → Oklab nearest fallback | Left controls → Materials | `test/mcmap.test.js`; W reports 37 curated + 5 nearest |
| Survival/Creative/Creative+MCBC universes and manual overrides | Left controls → Materials table | UI + `test/mcmap.test.js`; original override handlers retained |
| Chiseled downscale, mixed 16³ cells, threshold, >16 fallback | Left controls → Detail preservation | `test/mctransform.test.js`; B verifies chiseled cells exist |
| Export dimensions, plain/chiseled/material counts | Right Output dock build summary/material breakdown | UI; B/W parse real output and dimensions |
| Unmapped warning and user control | Materials warning plus preflight/export confirmation | UI + `test/mcexport.test.js` unmapped guard |
| ~200 KiB client warning/server-side path | Output preflight/warning and import help | UI; B sees the warning on a large real export |
| WorldEdit JSON download with unique scale-tagged name | Output dock primary action | `test/mcfilename.test.js`; B parses downloaded JSON |
| Crop/scale/flip cannot export stale previous build | Busy status/progress line and disabled export until current result | `test/mc-ui-labels.test.js`; B checks scale, layer crop, and flip locks |
| Current preview and exported data match | Shared `mcState.lastOutput` / `lastJson` path | B checks 15×28×17 after scale+cut and finite `BlockIds` |

## Technical invariants retained

No processing engine or codec was rewritten. `core.js`, `schematic.js`, `eyesore.js`, NBT/parsers, mapping, transform, worker, filename helper, Three.js viewer, palette data, and vendored dependencies remain intact. In particular:

- 16×16 voxels per block face and 16 materials per face.
- VS AttributeTree/Ascii85/chiseled BlockEntity codec and finite `game:chiseledblock` IDs.
- MC X-fastest indexing, negative Litematic-axis normalization, and unaligned bit-stream decoding.
- Crop → flip → scale for MC; crop → flip → sample for images.
- Air-initialized micro-voxel buffers; no stale MC export after transform changes.
- Surface-only large 3D previews and capped micro-detail, without truncating exports.
- Full block-state flattening remains a stated limitation; rotations/stairs/slabs are not newly claimed.
- Overlay-first in-game guidance; whitespace caveat only for manual command entry.

## New capabilities beyond parity

- Persistent direct workflow switching and keyboard shortcuts.
- Single-open control groups and dedicated output docks.
- Live standard/MC export preflight and progress feedback.
- Settings-only local presets; no source images, NBT, pixel buffers, or generated schematics persisted.
- Source/output context labels, side-by-side Compare, Focus mode, and three preview backdrops.
- Copyable overlay-first import guide and explicit final visual-acceptance reminder.
- Responsive/accessibility improvements: semantic launcher buttons, aria-pressed workflow/view state, focus styles, skip link, reduced-motion support.

## ALTTP editor audit

`editor/terrain-editor.html`, `editor/editor.js`, `editor/editor.css`, `editor/pure.js`, and `test/terrain-editor.test.js` are a separate local ALttP terrain-patch spike with File System Access persistence and generated `out/zelda-map*` data. They are not part of the published ChiselMage app and **do not belong in this redesign**. They were not modified, staged, or absorbed. The removed Knotwork feature was not resurrected.

## Verification record

- Baseline and final selected Node suites: cap, eyesore, inspector, schematic, MC filename/UI/export/formats/map/transform, and studio UI.
- Final studio static suite: **129 checks passed**, including browser-zoom availability. A focused Edge reset smoke also verifies that standard Reset restores both image state and workflow navigation.
- `test/schematic.test.js`: the documented pre-existing stale total remains **104 passed, 1 failed** (`merge total cuboids == 10068`, actual `2184355`). Its **43,763/43,763 byte-identical**, **43,763/43,763 voxel-exact merge**, and 73/73 extruded-block checks pass. This is unchanged from the e014cb8 baseline.
- All other selected Node suites pass, including `mctransform` **74/74**, formats **32/32**, map **31/31**, and export **25/25**.
- Real Windows Edge `tools/studio-smoke.html`: **STUDIO SMOKE PASS** across direct navigation, text, preset save/apply, deterministic pattern, image file/drop/paste, crop/reset/ratio/mirror, Compare/Focus/backdrop, three standard exports, VS re-import, MC parse/scale/layer crop/flip/chisel/micro-preview, warnings, and export bytes. The repeatable smoke explicitly uses the app's supported main-thread build path because headless virtual time can starve Web Worker jobs.
- Real Windows Edge/WebGL `tools/mc-smoke.html`: **SMOKE PASS**, WebGL2, both demo fixtures, 3D/crop-dim rendering, mapping, and exports.
- Local processing remains browser-local; the redesign adds no remote runtime dependency.
- **In-game WorldEdit overlay import and visual dimensions/chiseled appearance remain pending user acceptance.** Browser success is not represented as in-game visual verification.

## Local review / publishing

Serve the worktree with `python3 -m http.server 8765 --bind 0.0.0.0`, then open `http://localhost:8765/index.html`. The redesign was isolated in `ux-redesign`; the original checkout and its unrelated ALttP changes were not modified. Publishing requires explicit approval and post-push SHA-256 comparison of every changed runtime asset against GitHub Pages.

---

# ChiselMage Studio v3.3.0 — shell rework record (graphite/brass, six features)

## What changed

- **Shell:** responsive Bootstrap 5.3.3 navbar (vendored locally in `css/vendor/` + `js/vendor/`, no remote runtime deps). Left: logo + `v3.3.0`. Right: six features with icon artwork — Image Editor, Lettering, Pattern Lab, 3D Build Importer, Building Parts, Build Editor — then Reset. Below `lg` the features collapse into a hamburger menu (`#studioNavMenu`); Reset stays outside the collapse. Main area is full-width with gutters (`.studio-main { max-width: none }`).
- **Visual system:** acid-lime replaced by graphite/slate surfaces (`--bg #141518`, cards `#1c1e23…#2a2e35`), warm-grey text, sandstone secondary (`--sand #c9b18c`) and a restrained warm-brass accent derived from the logo (`--accent #d2a24a`, `--on-accent #201806`). Semantic good/warn/bad retained (re-tuned warm). Feature artwork (`assets/icons/`, from `dev/chiselmage/icons`) reused in the navbar, the home launcher (`hub-logo` + `choice-art` cards in a Bootstrap grid), and workspace headings (`ws-art`, swapped per mode).
- **Feature boundaries:** 3D Build Importer = Minecraft → Vintage Story only (crop/scale/materials/chisel controls unchanged). Building Parts opens a catalog (`data-step="9"`) containing Stairs, which opens the existing stair designer with a `BUILDING PARTS / STAIR DESIGNER` crumb. Build Editor opens the standard workspace in `build` mode: the VS schematic import moved out of the Image Editor into `#buildControls`, imports land in the Build Editor tab (1 px = 1 voxel), and an honest banner notes that sophisticated 3D build editing is not built yet and links to the GitHub discovery issue. Navbar Reset confirms only when a file/build is loaded (or an MC import parsed), then reloads to defaults; presets/preferences in localStorage survive. `Alt+1…6` map to the six features, `Alt+0` to the launcher.
- **Version/cache keys:** `v3.3.0` with unified `?v=3300` on all shipped scripts/styles/icons, bumped together.

## Verification (v3.3.0)

- `test/studio-ui.test.js`: **163 checks passed** (was 130; new: navbar/hamburger/Reset placement, vendored Bootstrap, artwork files, full-width main, graphite palette, no green remnants, moved VS import, banner + issue link, parts catalog, crumb, cache-key unity).
- `test/shell-v330.test.js` (new jsdom harness, `test/node_modules` gitignored): **61 passed, 0 failed** — six-feature navigation desktop + collapse toggle with aria-expanded, parts→stairs flow, Build Editor mode (banner/panels/art swap), moved VS import wiring, Reset confirm-only-when-dirty + preset survival, arrow/shift-arrow/F/R crop keys, preflight READY + PNG/plan/schematic export bytes, skip link/live region/aria labels/focus/reduced-motion. NOTE: jsdom does not fire `Image.onload` for data URLs, so the import's pixel-load step is covered by the real-browser smoke instead.
- `test/mc-ui-labels.test.js`: **21 passed** (stale v3.1.4 version assertion updated to v3.3.0; cache keys v3300).
- Full node sweep: cap, eyesore, inspector, mcexport 25/25, mcfilename 4/4, mcformats 32/32, mcmap 31/31, mctransform 74/74, stairs 107/107, terrain-editor 37/37, studio-ui 163/163, shell-v330 61/61. `test/schematic.test.js` remains **104 passed, 1 failed** — the documented pre-existing stale merge-total check, unchanged from baseline (verified identical on pristine `d57c564`).
- `tools/studio-smoke.html` updated for v3.3.0 (six switches, brand version, Reset placement, hamburger, parts→stairs, Build Editor import staying in build mode) — to be run in real Edge by the user; the bundled Hermes Chromium cannot start here (`libnspr4.so` missing), so real-browser verification was not possible from this environment.
- Engines untouched: no changes to conversion geometry, material mapping, schematic serialization, stairs geometry, or MC import pipeline.
- Post-review fix (same release): the legacy `style.css` `.source-choice { display:grid; auto-fit minmax(150px,1fr) }` and `.row { gap:8px; align-items:end }` still applied to the new Bootstrap rows, collapsing launcher/catalog cards into slim strips on wide viewports. `css/studio.css` now forces `.source-choice, .parts-grid { display:flex; flex-wrap:wrap; gap:0; align-items:stretch }`; guarded by two new studio-ui checks (165 total).
- Post-review fix 2 (same release): `.choice-art` had no CSS `height`, so the `height="83"` attribute pinned wide cards to a 560×83 box and `object-fit: cover` cropped the 2:1 artwork into a strip. Now `height: auto` + `aspect-ratio: 2/1`; guarded by a new studio-ui check (166 total).
