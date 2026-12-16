/* ChiselMage MC-build worker: runs the transform/export pipeline off the
 * main thread so preview knobs stay live on multi-MB builds.
 *
 * Messages in:  { id, parsed: {size, blocks, palette, airIndex},
 *                 mapping: [{index, code, vsColor}], opts: {crop, scale,
 *                 flip, chisel, threshold, allowUnmapped} }
 * Messages out: { id, ok, json, stats, output }  (output: {size, kind,
 *                 matIdx, microEntries: [[cellIdx, Uint8Array]], scale})
 *               { id, ok: false, message }
 *
 * Falls back to main-thread execution in mcimport.js when workers or
 * importScripts are unavailable (e.g. file:// origin).
 */
'use strict';
try {
  importScripts('core.js', 'schematic.js', 'mcmap.js', 'mctransform.js?v=2165');
} catch (e) {
  // modules already present (some bundling) or unavailable — toVSSchematic
  // below will throw a useful error either way
}

self.onmessage = function (e) {
  var d = e.data;
  try {
    var parsed = {
      size: d.parsed.size,
      blocks: d.parsed.blocks instanceof Uint32Array ? d.parsed.blocks : new Uint32Array(d.parsed.blocks),
      palette: d.parsed.palette,
      airIndex: d.parsed.airIndex,
      counts: d.parsed.counts || []
    };
    var res = MCTransform.toVSSchematic(parsed, d.mapping, d.opts);
    var microEntries = [];
    res.output.microMap.forEach(function (v, k) { microEntries.push([k, v]); });
    self.postMessage({
      id: d.id, ok: true,
      json: JSON.stringify(res.schematic),
      stats: res.stats,
      output: {
        size: res.output.size, kind: res.output.kind, matIdx: res.output.matIdx,
        microEntries: microEntries, scale: res.output.scale
      }
    });
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, message: (err && err.message) ? err.message : String(err) });
  }
};
