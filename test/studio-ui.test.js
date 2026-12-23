const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
let failures = 0;
let passes = 0;
function check(condition, message) {
  if (condition) { passes++; console.log('PASS: ' + message); }
  else { console.error('FAIL: ' + message); failures++; }
}
function has(re, message) { check(re.test(html), message); }

has(/<title>ChiselMage Studio/, 'product is presented as ChiselMage Studio');
check(!/user-scalable=no/.test(html), 'browser zoom remains available for accessibility');
has(/v3\.1\.0/, 'stairs feature has a new minor version');
has(/id="studioNav"/, 'persistent workflow navigation exists');
for (const mode of ['image', 'text', 'eyesore', 'minecraft', 'stairs']) {
  has(new RegExp('data-studio-source="' + mode + '"'), mode + ' is directly switchable');
}
has(/id="standardExportDock"/, 'standard export has a dedicated output dock');
has(/id="mcExportDock"/, 'Minecraft export has a dedicated output dock');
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
has(/js\/studio\.js\?v=3100/, 'studio UI script is cache-busted');
check(html.indexOf('js/mcimport.js') < html.indexOf('js/studio.js'), 'studio enhancement loads after legacy wiring');
check(fs.existsSync(path.join(root, 'css/studio.css')), 'studio visual system exists');
check(fs.existsSync(path.join(root, 'js/studio.js')), 'studio interaction layer exists');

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
