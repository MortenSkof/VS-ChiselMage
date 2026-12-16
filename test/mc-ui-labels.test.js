const fs = require('fs');
const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
function has(pattern, message) {
  if (!pattern.test(html)) {
    console.error('FAIL: ' + message);
    process.exitCode = 1;
  } else {
    console.log('PASS: ' + message);
  }
}

has(/v2\.16\.2/, 'page version reflects this UI update');
has(/Chiseled downscale[^<]*\(export setting\)/, 'chiseled generation control is explicitly marked as export-setting');
has(/Show chiseled micro-voxels \(preview only\)/, 'micro-voxel toggle is explicitly marked preview-only');
has(/does not affect the exported schematic/i, 'preview-only note says it does not affect export');
has(/\/we import[^<]*Schematics\/name\.json/i, 'direct import example includes the WorldEdit-relative subfolder path');
has(/\/we ims[^<]*\/Schematics\/name\.json/i, 'preview import example includes the slash-prefixed relative subfolder path');
