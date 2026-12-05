# Terrain patch editor — local spike

A browser-based editor for fine-tuning the ALttP terrain map topology. It is a
**separate local tool** — not part of the ChiselMage GitHub Pages page.

## Open it (from Windows)

1. WSL side runs a static server: `python3 -m http.server 8765` in `~/VS-ChiselMage`
   (already running as a background process in Hermes sessions when needed).
2. Windows browser (Chrome/Edge — needs the File System Access API):
   **http://localhost:8765/editor/terrain-editor.html**
3. Click **📁 Open workspace folder** and pick
   `\\wsl.localhost\<DistroName>\home\mskof\VS-ChiselMage\out\zelda-map`
   (navigate there via the address bar in the folder dialog if needed).
   Alternatively any Windows folder works — the editor looks for
   `zelda-alttp-map-64-heights.bin` and `artwork-1024.png` in it, and writes
   patches next to them. Tell Hermes which folder you picked so the merge pass
   can find it.

The editor remembers the folder permission across reloads. If folder access is
unavailable/declined it falls back to IndexedDB + manual export/import buttons.

## What it edits

Data model is the **final generator heights** (`heights.bin`, 1024×1024 columns,
1..104 voxels, build space = artwork-canonical orientation). Editing is per
**chunk**: 4×4 grid of 16×16-block chunks (256×256 columns each).

**v2 brush model — one height tool, no tier/fine split.** Heights are
region-relative; the player defines what a height *means* (via chunk notes),
so the editor only deals in absolute voxel heights.

- **Value chips (dynamic):** a short grid of chips, one per height value
  actually used in the current chunk (painted columns), auto-extending as new
  values appear; each chip shows its painted-column count in the tooltip.
  Click a chip → it becomes the brush value. Keys **1–9** pick the Nth chip.
- **Custom value:** type any height 1..104 in the number box and press Enter
  or **use** (key **F** focuses the box). Stamping a new value adds its chip
  automatically.
- **Eyedropper (I):** stamps the height under the cursor as the brush value.
- **Gradient (G):** drag a span; columns in the brush-radius capsule interpolate
  from the height under the start point to the active brush value. One undo
  step per gradient.
- **Polygon (P):** click points to trace a form (dashed preview + translucent
  fill while open); click the first vertex, right-click, or Enter to fill the
  whole form with the active value in one undo step. Esc cancels. Crisp borders
  for exactly following pixel/coastline edges at zoom. **Magnet (M):** with the
  artwork overlay loaded, vertices snap to the nearest artwork edge (luminance
  gradient map, computed once at overlay load; ~2.6% edge density at
  threshold 30) within a screen-scaled radius — a white circle marks the snap
  target while you move. Toggle off for free placement.
- **Zoom/pan:** wheel zooms at the cursor (3×–24×), middle/right-drag or
  Alt+drag pans, arrows pan, `fit` resets; brush ring shows the footprint.
- **Erase (E):** reverts columns to baseline (byte-identical).
- **Artwork overlay:** opacity slider over the artwork (same orientation).
- **Notes box per chunk:** the prose channel — *how the area reads*, what feels
  wrong, what the ledges should do. Hermes reads notes together with patches.
- **¾ preview:** lightweight in-page iso render; painted columns get gold edges.
- Auto-saves each edited chunk ~1 s after you stop painting, into
  `patches/chunk-<row>-<col>.json` + `patches/status.json`. No export ritual.

## Status board

Each chunk has a state: `todo → painting → awaiting-render → merged`.
- Starts as `painting` on first stroke.
- Set **awaiting-render** when you're happy with the chunk — that's the signal
  for Hermes to run a render pass and, after your sign-off, merge it.

## Hermes-side loop (per pass)

1. Read patches from `out/zelda-map/patches/`.
2. `node tools/apply-patches.js out/zelda-map/zelda-alttp-map-64-heights.bin \
   out/zelda-map/patches /tmp/working-heights.bin` → merged heights +
   per-chunk report (incl. your notes) + border feather (one half-step, ≤12 vox,
   on unpainted border columns — `--nofeather` for hard edges).
3. `node tools/make-terrain-map.js <any> <outDir> --blocks 64 --vlevels 104 \
   --heights-file /tmp/working-heights.bin --paint tools/zelda-paint24 \
   --voxels --noparts --plain --name zelda-alttp-map-p<N>` → new schematic.
4. Chunk-local previews for your sign-off, then merge the chunk state to
   `merged` and continue with the next chunk.

Untouched columns stay byte-identical to the confirmed baseline at every step.

## Files

- `terrain-editor.html` + `editor.js` + `editor.css` — the editor
- `../tools/apply-patches.js` — patch merge (with feather) → working heights
- `../tools/make-demo-patch.js` — synthetic demo patch for the lake chunk
  (delete the generated `patches/chunk-2-2.json` before real sessions)
- `../test/terrain-editor.test.js` — 37 node checks (tier model, value chips,
  notes merge, tag channel, base64, merge+feather, heights-file render)

## Tag channel (v2.1, done)

A per-column **landform tag** — "this is canopy / a path / water" — independent
of the height override. Tags drive **material choice** at render; heights stay
the explicit geometry channel.

- **Vocabulary** (`editor/pure.js` `TAGS`, 12 starter tags, byte ids fixed —
  append-only): water, shallow, grass, paths, step, trunks, canopy, sand,
  rock, snow, walls, roofs. SENTINEL 255 = untagged.
- **Editor:** `tag` tool mode (**T**) paints tags with the same brush mechanics;
  tag chips row (keys 1–9 pick tags in tag mode); tagged columns tint toward
  the tag color on the chunk canvas and get a tag-colored edge in the ¾
  preview; eyedropper (I) picks up tags in tag mode; **erase (E) clears both
  channels**; poly (**P**) fills the channel you entered it from — `p` from
  tag mode = tag fill (the inspector shows what poly will fill).
- **Persistence:** patches carry additive `tags`/`tagMask` b64 fields
  (version stays 1 — files without them load untagged); undo covers both
  channels; the dir-vs-memory regression guard protects tags like heights.
- **Merge:** `apply-patches.js` emits `<out>-tags.bin` (map-wide, build space,
  255=none) + a per-chunk tag histogram in the report.
- **Render:** `make-terrain-map.js --tags <bin>` (--tags-config, default
  `tools/zelda-tags.json`) — tagged columns take the tag's material (tag name
  → paint material code) instead of the artwork-derived one. Tag grid is
  BUILD space: no mirror, even where heights/paint flip.
- **Legend pass:** `legend-map.js` writes a tag per classified column; player
  tags win where the legend has none, legend wins disagreements (same rule as
  heights). The four woods chunks were retro-tagged from their class-map PPMs
  via `tools/add-ppm-tags.js` (cross-checks tag counts against the patch
  notes before writing).
- Verified: 37 node checks; live merge = 117,797 tagged columns (11.2%),
  heights output byte-identical; full render shows tag materials at their
  exact configured colors (trunks 19.5%, canopy 5.2%, paths 3.1%, step 1.8%).

## Editor v2 (done)

- **One height tool** (replaces the tier/fine split): brush stamps an absolute
  height; the L0–L7 ladder and the fine slider are gone.
- **Dynamic value chips** per chunk, auto-extending (replaces the ladder +
  slider); keys 1–9 pick chips, F = custom value box, I = eyedropper.
- **Notes drop root-caused and fixed:** at load, `loadPatchFromObj` used to
  overwrite status-restored notes with the patch file's (empty or older) note
  text — the boot path ran without merge protection and the dir path skipped
  the merge while the chunk was only status-loaded. Now `mergePatchNotes`
  (pure.js, tested) picks the winner: non-empty beats empty; both non-empty →
  newer wins (`notesAt` timestamp vs the patch's `savedAt`; legacy files fall
  back to longer-wins). Notes also flush on tab-hide and page close.

## TODO — next

- Unresolved map question: unclassified spots in chunk 0,1 woods
  (map x≈440–480, y≈140–160) — colors outside the legend palette.
- First tag-driven render pass for player sign-off (woods chunks already
  tagged; the render above was a scratch run to /tmp).

## Known limits (spike)

- `editor.js` is loaded with a cache-buster query (`editor.js?v=N`) — bump `v`
  in `terrain-editor.html` whenever editor.js changes, or browsers may pair
  stale cached JS with fresh HTML (or vice versa). Ctrl+F5 always works too.

- Chrome/Edge only for folder persistence (Firefox: fallback path only).
- The ¾ preview is intentionally cheap: no greedy cuboids, no materials.
- Tag channel (landform tags driving material choice) is **not implemented
  yet** — notes are the meaning channel for now.
