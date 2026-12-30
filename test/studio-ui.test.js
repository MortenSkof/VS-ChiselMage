const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const studioCss = fs.readFileSync(path.join(root, 'css/studio.css'), 'utf8');
let failures = 0;
let passes = 0;
function check(condition, message) {
  if (condition) { passes++; console.log('PASS: ' + message); }
  else { console.error('FAIL: ' + message); failures++; }
}
function has(re, message) { check(re.test(html), message); }

has(/<title>ChiselMage Studio/, 'product is presented as ChiselMage Studio');
check(!/user-scalable=no/.test(html), 'browser zoom remains available for accessibility');
has(/v3\.4\.0/, 'v3.4.0 shell/feature restructure has a new version');
has(/id="studioNav"/, 'persistent workflow navigation exists');
for (const mode of ['image', 'text', 'eyesore', 'minecraft', 'parts', 'build']) {
  has(new RegExp('data-studio-source="' + mode + '"'), mode + ' is directly switchable from the navbar');
}
has(/navbar-expand-lg/, 'navbar uses the vendored Bootstrap responsive breakpoint');
has(/data-bs-toggle="collapse"[^>]*data-bs-target="#studioNavMenu"/, 'mobile hamburger collapses the feature menu');
has(/id="studioNavMenu"/, 'collapsible feature menu exists');
check(/id="navReset"/.test(html) && !/<div class="collapse navbar-collapse"[^>]*>[\s\S]*id="navReset"/.test(html), 'navbar Reset stays outside the collapsible menu (mobile-accessible)');
has(/css\/vendor\/bootstrap\.min\.css/, 'Bootstrap 5 CSS is vendored locally');
has(/js\/vendor\/bootstrap\.bundle\.min\.js\?v=3400/, 'Bootstrap bundle JS is vendored locally and cache-busted');
check(html.indexOf('css/vendor/bootstrap.min.css') < html.indexOf('css/style.css'), 'Bootstrap loads before the custom styles so components win');
has(/id="standardExportDock"/, 'standard export has a dedicated output dock');
has(/id="mcExportDock"/, '3D Build Importer export has a dedicated output dock');
has(/id="studioStatus"/, 'workspace has a live status region');
has(/id="studioPresetName"/, 'standard settings can be saved as named presets');
has(/id="studioPreflight"/, 'export preflight is visible');
has(/id="wsViewCompare"/, 'editor offers side-by-side source/result comparison');
has(/id="wsCompareView"/, 'comparison has a dedicated two-canvas view');
has(/id="studioFocus"/, '2D editor has a focus mode');
has(/id="studioMcFocus"/, '3D editor has a focus mode');
has(/id="studioBackdrop"/, 'preview backdrop can be changed for dark and transparent materials');
has(/id="studioMcFit"/, '3D fit control remains visible beside the preview');
has(/id="wizRail"[^>]*hidden/, 'legacy wizard rail is not shown');
has(/id="srcNextBtn"[^>]*hidden/, 'source selection does not require a Next button');
check((html.match(/\?v=3400/g) || []).length >= 15, 'all shipped assets carry the v3.4.0 cache key together');
has(/js\/studio\.js\?v=3400/, 'studio UI script is cache-busted');
check(html.indexOf('js/mcimport.js') < html.indexOf('js/studio.js'), 'studio enhancement loads after legacy wiring');
check(fs.existsSync(path.join(root, 'css/studio.css')), 'studio visual system exists');
check(fs.existsSync(path.join(root, 'js/studio.js')), 'studio interaction layer exists');

// v3.4.0 shell: artwork, theme, full-width main
for (const icon of ['chiselmage.png', 'chiselmage-128.png', 'chiselmage-64.png', 'ImageEditor.png', 'Lettering.png', 'PatternLab.png', '3DBuildImporter.png', 'BuildingParts.png', 'BuildEditor.png']) {
  check(fs.existsSync(path.join(root, 'assets/icons', icon)), 'artwork vendored: assets/icons/' + icon);
}
has(/class="hub-logo" src="assets\/icons\/chiselmage\.png/, 'home launcher reuses the logo artwork');
has(/class="choice-art" src="assets\/icons\/ImageEditor\.png/, 'launcher cards reuse the feature artwork');
check((html.match(/class="ws-art"/g) || []).length === 5, 'workspace headings carry feature artwork (standard, importer, catalog, stairs, relief)');
check(/\.studio-main \{ max-width: none;/.test(studioCss), 'main area is full-width with gutters, no centred cap');
check(/\.source-choice, \.parts-grid \{ display: flex; flex-wrap: wrap;/.test(studioCss), 'launcher/catalog rows use the Bootstrap flex grid (legacy auto-fit grid overridden)');
check(!/\.source-choice \{[^}]*display: grid/.test(studioCss), 'no legacy grid layout remains on the launcher row');
check(/\.choice-art \{[^}]*height: auto;[^}]*aspect-ratio: 2 \/ 1/.test(studioCss), 'card artwork keeps its 2:1 box on wide cards (no attribute-height strip crop)');
check(/--accent: #d2a24a/.test(studioCss) && /--bg: #141518/.test(studioCss), 'graphite surfaces with a warm-brass accent');
check(/--warn:/.test(studioCss) && /--bad:/.test(studioCss) && /--good:/.test(studioCss), 'semantic warn/bad/good colours retained');
check(!/d6f56a|101310|788174/i.test(studioCss), 'no acid-lime/green theme colours remain in the studio stylesheet');

// v3.4.0 feature boundaries
const imgBlock = html.slice(html.indexOf('id="imageControls"'), html.indexOf('id="buildControls"'));
const buildBlock = html.slice(html.indexOf('id="buildControls"'), html.indexOf('id="textControls"'));
check(buildBlock.includes('id="schemInput"'), 'VS schematic import lives in the Build Editor source panel');
check(!imgBlock.includes('schemInput'), 'the Image Editor no longer carries the VS import control');
has(/id="buildEditorBanner"[^>]*hidden/, 'Build Editor carries the honest coming-later banner');
has(/build-editor-banner[\s\S]*?github\.com\/MortenSkof\/VS-ChiselMage\/issues/, 'banner links to the GitHub discovery issue');
has(/class="studio-workspace parts-catalog wiz-step" data-step="9"/, 'Building Parts catalog section exists');
has(/id="partStairs"/, 'catalog contains the Stairs part');
has(/BUILDING PARTS <span class="crumb"[^>]*>\/<\/span> STAIR DESIGNER/, 'stair designer shows the Building Parts / Stairs context');
has(/data-studio-source="minecraft"[^>]*>\s*<img[^>]*3DBuildImporter\.png[^>]*><span>3D Build Importer/, 'navbar labels Minecraft import as 3D Build Importer');


// Every legacy control remains in the document: the redesign may move these
// controls, but must not silently drop their engines or interactions.
const requiredIds = [
  'fileInput','schemInput','textInput','textColor','fontSelect','customFont','textWeight','textAlign','textOutline','textOutlineColor',
  'eyesoreSlider','eyesoreStyle','eyesoreSymmetry','eyesoreSeed','eyesoreReroll','eyesorePreview',
  'blocksX','blocksY','gridPresets','suggestRatio','fitMode','autoTrim','flipX','flipY','sampleMode','bgMode','bgTol','nativeScale',
  'dither','ditherStrength','colorspace','alphaThresh','presetRow','paletteBar','paletteSearch','paletteTabs','paletteGrid',
  'customName','customColor','addCustom','suggestedGrid','applySuggested','editCanvas','cropOverlay','loupeCanvas',
  'cropX','cropY','cropW','cropH','ratioLock','snapRatio','fullCrop','preview','originalOverlay','gridOverlay','voxelOverlay',
  'overlayOpacity','showGrid','showVoxelGrid','tileRepeat','zoomIn','zoomOut','zoomReset','scopePicture','scopeBlock',
  'exportPng','exportJson','exportSchem','schemDepth','statsDetails','stats','copyStats','resetAll','restartWizard',
  'mcFileInput','mcCropX','mcCropY','mcCropZ','mcCropW','mcCropH','mcCropD','mcCutBottom','mcCutTop','mcFullCrop','mcFitView',
  'mcScaleNum','mcScaleSlider','mcScaleQuick','mcFlipX','mcFlipY','mcFlipZ','mcChiselOn','mcChiselThresh','mcShowMicro',
  'mcViewOrig','mcViewResult','mcUniverse','mcMapTable','mcUnmappedWarn','mcStatsSummary','mcStatsCards','mcSizeWarn','mcExportSchem'
];
for (const id of requiredIds) has(new RegExp('id="' + id + '"'), 'parity control #' + id);
check(/function process\(\)/.test(app), 'standard processing engine remains available');

if (failures) {
  console.error(`\nstudio-ui: ${failures} checks failed`);
  process.exitCode = 1;
} else console.log(`\nstudio-ui: ${passes} checks passed`);
