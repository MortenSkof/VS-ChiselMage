/* MC schematic download naming: safe for WorldEdit's whitespace-split /we ims args. */
(function (root) {
  'use strict';

  var sequence = 0;

  function forExport(sourceName, scale) {
    var base = String(sourceName || 'mc-import')
      .replace(/\.(litematic|schem|schematic|json)$/i, '')
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || 'mc-import';
    var scaleTag = String(Number(scale)).replace(/\./g, 'p');
    var stamp = Date.now().toString(36);
    var serial = (++sequence).toString(36);
    var salt = Math.random().toString(36).slice(2, 7) || '0';
    return base + '-vs-s' + scaleTag + '-' + stamp + '-' + serial + '-' + salt + '.json';
  }

  var api = { forExport: forExport };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MCFilename = api;
})(typeof window !== 'undefined' ? window : globalThis);
