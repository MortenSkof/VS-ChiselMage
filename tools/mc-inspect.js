/* Inspect a .litematic / .schem file: NBT structure summary + block histogram.
 *
 * Usage: node tools/mc-inspect.js <file.litematic> [<more>...]
 * Node-only (uses zlib for gunzip; the browser path uses DecompressionStream).
 */
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const MCNBT = require('../js/mcnbt.js');
const MF = require('../js/mcformats.js');

function tagSummary(v, depth) {
  if (depth > 3) return '...';
  if (v === null || typeof v === 'number' || typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return `bytearr[${v.length}]`;
  if (v instanceof Int32Array) return `intarr[${v.length}]`;
  if (v instanceof BigInt64Array) return `longarr[${v.length}]`;
  if (v.type !== undefined && Array.isArray(v.items)) {
    const t = v.items.length === 0 ? '' : ` e.g. ${tagSummary(v.items[0], depth + 1)}`;
    return `list[${v.items.length}]${t}`;
  }
  const keys = Object.keys(v);
  return keys.map((k) => `${k}=${tagSummary(v[k], depth + 1)}`).join(' ');
}

function histogram(statePalette, blockStates, volume) {
  // Litematica: palette indices bit-packed into 64-bit longs.
  // Hypothesis A: entries do not straddle longs (floor(64/nBits) per long).
  // Hypothesis B: pure bit packing across long boundaries (the real format —
  // verified against Metadata TotalVolume/TotalBlocks on real files). The
  // decode itself comes from js/mcformats.js so this tool can never drift
  // from the parser again.
  const nBits = Math.max(1, Math.ceil(Math.log2(statePalette.length)));
  const countsA = new Array(statePalette.length).fill(0);
  let filledA = 0;
  const perLong = Math.floor(64 / nBits);

  for (let li = 0; li < blockStates.length && filledA < volume; li++) {
    const L = BigInt.asUintN(64, blockStates[li]);
    for (let e = 0; e < perLong && filledA < volume; e++) {
      const idx = Number((L >> BigInt(e * nBits)) & ((1n << BigInt(nBits)) - 1n));
      countsA[idx]++; filledA++;
    }
  }
  const packed = MF.decodePackedStates(blockStates, nBits, volume);
  const countsB = new Array(statePalette.length).fill(0);
  for (let i = 0; i < volume; i++) countsB[packed[i]]++;
  return { nBits, perLong, A: countsA, B: countsB, filledA, filledB: volume };
}

for (const path of process.argv.slice(2)) {
  console.log(`\n=== ${path} (${fs.statSync(path).size} bytes) ===`);
  const raw = fs.readFileSync(path);
  const bytes = MCNBT.isGzip(raw) ? zlib.gunzipSync(raw) : raw;
  const nbt = MCNBT.readNBT(bytes);
  const root = nbt.value;
  console.log(`root name: "${nbt.name}"`);
  for (const [k, v] of Object.entries(root)) {
    console.log(`  ${k}: ${tagSummary(v, 1)}`);
  }
  if (root.Regions) {
    for (const [rname, r] of Object.entries(root.Regions)) {
      const s = r.Size, x = Number(s.x), y = Number(s.y), z = Number(s.z);
      const vol = x * y * z;
      const pal = r.BlockStatePalette.items;
      const hist = histogram(pal, r.BlockStates, vol);
      const nameOf = (i) => {
        const st = pal[i] || {};
        const props = st.Properties ? Object.entries(st.Properties).map(([a, b]) => `${a}=${b}`).join(',') : '';
        return st.Name + (props ? `[${props}]` : '');
      };
      console.log(`\n  -- region "${rname}": size ${x}x${y}x${z} vol=${vol}`);
      console.log(`     palette=${pal.length} states, BlockStates longs=${r.BlockStates.length}, nBits=${hist.nBits} perLong=${hist.perLong}`);
      console.log(`     hypA filled=${hist.filledA}/${vol}, hypB filled=${hist.filledB}/${vol}`);
      for (const [tag, counts, filled] of [['A', hist.A, hist.filledA], ['B', hist.B, hist.filledB]]) {
        if (filled === vol) {
          const rows = counts.map((c, i) => [c, nameOf(i)]).filter((r) => r[0] > 0)
            .sort((a, b) => b[0] - a[0]).slice(0, 25)
            .map(([c, n]) => `       ${String(c).padStart(7)}  ${n}`);
          console.log(`     hyp${tag} histogram:`);
          console.log(rows.join('\n'));
        }
      }
      if (r.TileEntities) console.log(`     tile entities: ${r.TileEntities.items.length}`);
    }
  }
}
