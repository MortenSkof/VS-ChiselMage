const fs = require('fs');
const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
const mcimport = fs.readFileSync(require.resolve('../js/mcimport.js'), 'utf8');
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

has(/v2\.16\.4/, 'page version reflects the air-preservation fix');
has(/src="js\/mcimport\.js\?v=2164"/, 'MC UI script URL is cache-busted');
has(/src="js\/mctransform\.js\?v=2164"/, 'MC transform URL is cache-busted');
codeHas(/if\s*\(mcState\.parsed && mcState\.view !== "result"\)\s*mcSetView\("result", true\)/, 'scale change switches to the result preview before rebuilding');
has(/Chiseled downscale[^<]*\(export setting\)/, 'chiseled generation control is explicitly marked as export-setting');
has(/Show chiseled micro-voxels \(preview only\)/, 'micro-voxel toggle is explicitly marked preview-only');
has(/does not affect the exported schematic/i, 'preview-only note says it does not affect export');
has(/\/we import[^<]*Schematics\/name\.json/i, 'direct import example includes the WorldEdit-relative subfolder path');
has(/\/we ims[^<]*\/Schematics\/name\.json/i, 'preview import example includes the slash-prefixed relative subfolder path');
