const assert = require('assert');
const { forExport } = require('../js/mcfilename.js');

const a = forExport('SilentReaperSt124-vs (4).litematic', 0.125);
const b = forExport('SilentReaperSt124-vs (4).litematic', 0.125);
assert.notStrictEqual(a, b, 'repeated exports get distinct names');
assert.match(a, /^SilentReaperSt124-vs-4-vs-s0p125-[a-z0-9-]+\.json$/);
assert.doesNotMatch(a, /\s|[()]/, 'filename must survive WorldEdit CmdArgs whitespace splitting');
assert.match(forExport('Acacia ship.litematic', 1), /^Acacia-ship-vs-s1-[a-z0-9-]+\.json$/);
console.log('mcfilename: 4 checks passed');
