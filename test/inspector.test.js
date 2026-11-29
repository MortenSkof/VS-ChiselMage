/* Headless tests for the v2.8 palette presets + inspector highlights.
   Pulls the pure functions out of js/core.js and runs them against the real
   shipped palette JSONs. Run: node test/inspector.test.js */
"use strict";
const fs = require("fs");
const path = require("path");

const repo = path.join(__dirname, "..");
const cmSrc = fs.readFileSync(path.join(repo, "js", "core.js"), "utf8");
const CM = eval(`${cmSrc}; CM;`);

const game = JSON.parse(fs.readFileSync(path.join(repo, "block-palette.json"), "utf8")).blocks;
const mcbc = JSON.parse(fs.readFileSync(path.join(repo, "block-palette-mcbc.json"), "utf8")).blocks;

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok  ${name}`);
  else { failures++; console.error(`FAIL  ${name} — ${detail}`); }
}

const CATS = ["Creative Colors", "More Creative Colors", "More Creative Colors (glow)"];

/* ---------- presetUniverse ---------- */
{
  const base = [
    { name: "Oak", category: "Planks", color: "#806246" },
    { name: "C1", category: "Creative Colors", color: "#ff00ff" },
    { name: "M1", category: "More Creative Colors", color: "#00ffee" },
    { name: "G1", category: "More Creative Colors (glow)", color: "#ccff00" },
  ];
  const u = spec => CM.presetUniverse(spec, base, CATS).map(b => b.name);
  check("survival excludes creative cats", JSON.stringify(u({ mode: "no-creative" })) === '["Oak"]', JSON.stringify(u({ mode: "no-creative" })));
  check("pop keeps only creative cats", JSON.stringify(u({ mode: "only-creative" })) === '["C1","M1","G1"]', JSON.stringify(u({ mode: "only-creative" })));
  check("all keeps everything", u({ mode: "all" }).length === 4, JSON.stringify(u({ mode: "all" })));
  check("all returns a copy", CM.presetUniverse({ mode: "all" }, base, CATS) !== base, "returned the same array");
}

/* ---------- universes against the real shipped palettes ---------- */
{
  const mk = spec => CM.presetUniverse(spec, spec.mcbc ? game.concat(mcbc) : game, CATS).length;
  check("survival universe = 136 vanilla obtainable", mk({ mcbc: false, mode: "no-creative" }) === 136, String(mk({ mcbc: false, mode: "no-creative" })));
  check("creative universe = 216 vanilla", mk({ mcbc: false, mode: "all" }) === 216, String(mk({ mcbc: false, mode: "all" })));
  check("creative-mcbc universe = 435", mk({ mcbc: true, mode: "all" }) === 435, String(mk({ mcbc: true, mode: "all" })));
  check("pop universe = 299 creative-only", mk({ mcbc: true, mode: "only-creative" }) === 299, String(mk({ mcbc: true, mode: "only-creative" })));
}

/* ---------- recommendPreset ---------- */
function rgbOf(hexes) { return hexes.map(h => CM.hexToRgb(h)); }
{
  // muted greys/browns: survival covers them as well as anything wider
  const muted = rgbOf(["#806246", "#908a7e", "#c1c0b9", "#727b82"]);
  check("muted image → survival", CM.recommendPreset(muted, {
    survival: rgbOf(["#806246", "#908a7e", "#c1c0b9", "#727b82"]),
    creative: rgbOf(["#806246", "#908a7e", "#c1c0b9", "#727b82"]),
    "creative-mcbc": rgbOf(["#806246", "#908a7e", "#c1c0b9", "#727b82"]),
    pop: rgbOf(["#ff00ff", "#00ffee"]),
  }) === "survival", "got " + CM.recommendPreset(muted, {
    survival: rgbOf(["#806246", "#908a7e", "#c1c0b9", "#727b82"]),
    creative: rgbOf(["#806246", "#908a7e", "#c1c0b9", "#727b82"]),
    "creative-mcbc": rgbOf(["#806246", "#908a7e", "#c1c0b9", "#727b82"]),
    pop: rgbOf(["#ff00ff", "#00ffee"]),
  }));
}
{
  // pure saturated neons: only the creative-only colors get close
  const neon = rgbOf(["#ff00c8", "#00e5ff", "#d4ff00", "#7b2bff"]);
  const rec = CM.recommendPreset(neon, {
    survival: rgbOf(["#806246", "#727b82", "#c1c0b9", "#333333"]),   // nothing saturated
    pop: rgbOf(["#ff00c8", "#00e5ff", "#d4ff00", "#7b2bff"]),        // exact
    creative: rgbOf(["#ff00c8", "#00e5ff", "#d4ff00", "#7b2bff"]),   // exact too
    "creative-mcbc": rgbOf(["#ff00c8", "#00e5ff", "#d4ff00", "#7b2bff"]),
  });
  check("neon image → pop (most restrictive covering preset)", rec === "pop", "got " + rec);
}
{
  // mixed muted + neon: survival cannot cover the neons, pop cannot cover the muted
  const mixed = rgbOf(["#806246", "#ff00c8", "#c1c0b9", "#00e5ff"]);
  const rec = CM.recommendPreset(mixed, {
    survival: rgbOf(["#806246", "#727b82", "#c1c0b9", "#333333"]),
    pop: rgbOf(["#ff00c8", "#00e5ff", "#d4ff00", "#7b2bff"]),
    creative: rgbOf(["#806246", "#727b82", "#c1c0b9", "#ff00c8", "#00e5ff"]),
    "creative-mcbc": rgbOf(["#806246", "#727b82", "#c1c0b9", "#ff00c8", "#00e5ff"]),
  });
  check("mixed image → creative (not survival, not pop)", rec === "creative", "got " + rec);
}

/* ---------- highlightMask ---------- */
{
  const tw = 4, th = 4;
  const data = new Uint8Array([
    0, 0, 1, 1,
    0, 1, 1, 2,
    3, 3, 255, 255,
    1, 255, 255, 0,
  ]);
  const m1 = CM.highlightMask(tw, th, data, 1, null);
  check("picture scope marks all idx-1 voxels", m1.filter(v => v).length === 5 &&
    m1[2] === 1 && m1[3] === 1 && m1[5] === 1 && m1[6] === 1 && m1[12] === 1, JSON.stringify([...m1]));
  const m2 = CM.highlightMask(tw, th, data, 1, { x0: 0, y0: 2, x1: 3, y1: 3 });
  check("block scope limits to bounds", m2.filter(v => v).length === 1 && m2[12] === 1, JSON.stringify([...m2]));
  const m3 = CM.highlightMask(tw, th, data, 255, null);
  check("idx 255 highlights empty voxels", m3.filter(v => v).length === 4, JSON.stringify([...m3]));
  const m4 = CM.highlightMask(tw, th, data, 0, { x0: 0, y0: 0, x1: 1, y1: 1 });
  check("block scope exact bounds", m4.filter(v => v).length === 3 &&
    m4[0] === 1 && m4[1] === 1 && m4[4] === 1, JSON.stringify([...m4]));
}

console.log(failures ? `\n${failures} FAILURES` : "\nall inspector tests pass");
process.exit(failures ? 1 : 0);
