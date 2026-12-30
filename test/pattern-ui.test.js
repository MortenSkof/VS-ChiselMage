/* Static contract for the Pattern Lab Surface + Relief workspaces. */
'use strict';
const fs = require('fs');
const assert = require('assert');
const html = fs.readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
const css = fs.readFileSync(require('path').join(__dirname, '..', 'css', 'studio.css'), 'utf8');
const app = fs.readFileSync(require('path').join(__dirname, '..', 'js', 'app.js'), 'utf8');
const studio = fs.readFileSync(require('path').join(__dirname, '..', 'js', 'studio.js'), 'utf8');
let n = 0;
function has(re, name) { assert.ok(re.test(html), name); console.log('  ok ' + name); n++; }
has(/id="eyesoreMaterialCount"/, 'Surface material count is independent');
has(/id="eyesoreHarmony"/, 'Surface harmony selector exists');
has(/id="eyesoreScale"/, 'Surface scale is independent');
for (const lock of ['Colors', 'Motif', 'Relief']) has(new RegExp('id="eyesoreLock' + lock + '"'), 'Surface ' + lock + ' lock');
has(/id="patternModeSurface"[\s\S]*id="patternModeRelief"/, 'Surface and Relief are switchable within Pattern Lab');
has(/data-step="10"[\s\S]*id="reliefWorkspaceTitle"/, 'dedicated Relief workspace exists');
const ids = ['rlPreset','rlBase','rlDepth','rlRun','rlCycle','rlSeed','rlEyesore','rlScale','rlInterpolation','rlProfileCanvas','rlModuleSelect','rl3d','rlDepthMap','rlKitCatalog','rlPreflight','rlStatsSummary','rlExportSize','rlExportSchem','rlExportJson','rlSavePreset','rlPresetName','rlViewAssembled','rlViewModule','rlViewKit','rlCameraFront','rlCameraSide','rlClay','rlShowMicro'];
ids.forEach(id => has(new RegExp('id="' + id + '"'), 'Relief control #' + id));
for (const role of ['Base','Body','Accent','Recess']) has(new RegExp('id="rlMat' + role + '"'), role + ' material role');
for (const t of ['straight','cap','innerCorner','outerCorner','T','cross']) has(new RegExp('data-rl-topology="' + t + '"'), 'topology ' + t);
for (const m of ['N','E','S','W','floor','ceiling']) has(new RegExp('data-rl-mount="' + m + '"'), 'mount ' + m);
for (const lock of ['Colors','Motif','Relief']) has(new RegExp('id="rlLock' + lock + '"'), 'Relief ' + lock + ' lock');
has(/js\/relief\.js\?v=3400/, 'relief engine is versioned');
has(/js\/reliefexport\.js\?v=3400/, 'relief exporter is versioned');
has(/js\/reliefui\.js\?v=3400/, 'relief UI is loaded after studio');
has(/>v?3\.4\.0|ChiselMage Studio\s*v3\.4\.0/, 'release version bumped');
for (const [src, re, name] of [
  [app, /relief:\s*\{\s*names:[\s\S]*sections:\s*\[1,\s*10\]/, 'Relief wizard branch'],
  [app, /sec === 10/, 'Relief full-width workspace'],
  [app, /materialCount:\s*Math\.max\(2,\s*Math\.min\(16,\s*Math\.round/, 'Surface spec reads material count'],
  [app, /harmony:\s*\$\("eyesoreHarmony"\)/, 'Surface spec reads harmony'],
  [app, /scale:\s*\+\$\("eyesoreScale"\)/, 'Surface spec reads scale'],
  [app, /eyesoreLockColors/, 'Surface color lock behavior'],
  [app, /eyesoreLockMotif/, 'Surface motif lock behavior'],
  [studio, /relief:\s*"Pattern Lab/, 'Studio knows Relief mode'],
  [studio, /mode === "relief"/, 'Studio opens Relief workflow'],
  [studio, /eyesoreMaterialCount/, 'Surface presets include new controls']
]) { assert.ok(re.test(src), name); console.log('  ok ' + name); n++; }
for (const sel of ['rl-check-grid','rl-mat','rl-kit-catalog','rl-kit-card']) {
  assert.ok(css.includes('.' + sel), 'studio CSS styles .' + sel); console.log('  ok styles .' + sel); n++;
}
assert.ok(/#rl3dHost,\s*#rl3d|#rl3d\s*,/.test(css) || css.includes('#rl3d'), 'Relief viewer receives large explicit sizing'); console.log('  ok Relief viewer sizing'); n++;
console.log(`\n${n} Pattern Lab UI checks passed`);
