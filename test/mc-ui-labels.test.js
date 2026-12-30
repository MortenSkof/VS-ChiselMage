const fs = require('fs');
const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
const mcimport = fs.readFileSync(require.resolve('../js/mcimport.js'), 'utf8');
const mcworker = fs.readFileSync(require.resolve('../js/mcworker.js'), 'utf8');
function has(pattern, message) {
  if (!pattern.test(html)) {
    console.error('FAIL: ' + message);
    process.exitCode = 1;
  } else {
    console.log('PASS: ' + message);
  }
}

function codeHas(pattern, message) {
  if (!pattern.test(mcimport)) {
    console.error('FAIL: ' + message);
    process.exitCode = 1;
  } else {
    console.log('PASS: ' + message);
  }
}

function workerHas(pattern, message) {
  if (!pattern.test(mcworker)) {
    console.error('FAIL: ' + message);
    process.exitCode = 1;
  } else {
    console.log('PASS: ' + message);
  }
}

has(/v3\.3\.0/, 'page version reflects the v3.3.0 shell restructure');
has(/src="js\/mcimport\.js\?v=3300"/, 'MC UI script URL is cache-busted');
has(/src="js\/mcfilename\.js\?v=3300"/, 'filename helper URL is cache-busted');
has(/src="js\/mctransform\.js\?v=3300"/, 'main-thread transform URL is cache-busted');
codeHas(/new Worker\("js\/mcworker\.js\?v=3300"\)/, 'MC worker script URL is cache-busted');
has(/id="mcExportSchem" disabled/, 'export is disabled until a current build is ready');
codeHas(/Building current schematic/, 'in-flight build status is visible');
has(/space-free filename/i, 'export instructions warn that WorldEdit filenames have no spaces');
has(/in-game WorldEdit overlay[^<]*select that exact file/i, 'export instructions match the overlay file-picker workflow');
has(/manual.{0,80}\/we ims.{0,100}splits on spaces/is, 'space parsing caveat is limited to manual commands');
codeHas(/MCFilename\.forExport\(mcState\.fileName, mcState\.scale\)/, 'MC export uses a unique space-free filename');
codeHas(/if \(mcState\.buildPending\) return;/, 'prevent exporting a stale previous result');
codeHas(/mcAwaitId = -1/, 'scale changes invalidate in-flight older worker results');
codeHas(/mcWorkerFailed = true/, 'worker failures fall back to the main-thread builder');
workerHas(/mctransform\.js\?v=3300/, 'worker imports the air-preserving transform version');
codeHas(/if\s*\(mcState\.parsed && mcState\.view !== "result"\)\s*mcSetView\("result", true\)/, 'scale change switches to the result preview before rebuilding');
has(/Chiseled downscale[^<]*\(export setting\)/, 'chiseled generation control is explicitly marked as export-setting');
has(/Show chiseled micro-voxels \(preview only\)/, 'micro-voxel toggle is explicitly marked preview-only');
has(/does not affect the exported schematic/i, 'preview-only note says it does not affect export');
has(/\/we import[^<]*Schematics\/name\.json/i, 'direct import example includes the WorldEdit-relative subfolder path');
has(/\/we ims[^<]*\/Schematics\/name\.json/i, 'preview import example includes the slash-prefixed relative subfolder path');
