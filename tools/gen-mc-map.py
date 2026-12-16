#!/usr/bin/env python3
"""Generate mc-colors.json (Minecraft block average colors) and mc-vs-map.json
(curated MC->VS mapping with verified codes and real VS texture colors).

Sources:
  - tools/mc-assets/extract/assets/minecraft/{blockstates,models,textures}  (vanilla client.jar)
  - tools/mc-assets/vs-assets -> symlink to the Windows VS install assets dir
  - ~/VS-RegistryDump/out/block-registry-assets-finalize.json  (code validation)

Outputs (repo root, fetched by the web app like block-palette.json):
  mc-colors.json   { "minecraft:stone": [r,g,b], ... }
  mc-vs-map.json   { "minecraft:stone": {"code": "game:rock-andesite", "color": "#666e74"}, ... }

Every curated VS code is validated against the runtime registry dump; the script
dies loudly on any code that does not exist (never ship an unverified code).
"""
import json
import os
import re
import glob
import sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTRACT = os.path.join(ROOT, 'tools', 'mc-assets', 'extract', 'assets', 'minecraft')
VS_ASSETS = os.path.join(ROOT, 'tools', 'mc-assets', 'vs-assets')
REGDUMP = os.path.expanduser('~/VS-RegistryDump/out/block-registry-assets-finalize.json')

TINTS = {
    'minecraft:grass_block': (145, 189, 89),        # plains grass
    'minecraft:tall_grass': (145, 189, 89),
    'minecraft:fern': (145, 189, 89),
    'minecraft:large_fern': (145, 189, 89),
    'minecraft:water': (63, 118, 228),
    'minecraft:lava': (226, 88, 34),
    # the vanilla glass texture is almost fully transparent; avg finds nothing
    'minecraft:glass': (188, 198, 202),
    'minecraft:glass_pane': (188, 198, 202),
}
FOLIAGE_TINT = (119, 171, 47)                        # plains foliage

# MC block name -> VS full runtime code. Names here are FULL-CUBE canonical names;
# derived names (stairs/slabs/...) normalize onto these in js/mcmap.js.
CURATED = [
    # stone family
    ('minecraft:stone', 'game:rock-andesite'),
    ('minecraft:cobblestone', 'game:cobblestone-andesite'),
    ('minecraft:andesite', 'game:rock-andesite'),
    ('minecraft:polished_andesite', 'game:rockpolished-andesite'),
    ('minecraft:granite', 'game:rock-granite'),
    ('minecraft:polished_granite', 'game:rockpolished-granite'),
    ('minecraft:diorite', 'game:rock-chalk'),
    ('minecraft:polished_diorite', 'game:rockpolished-chalk'),
    ('minecraft:stone_bricks', 'game:stonebricks-andesite'),
    ('minecraft:mossy_stone_bricks', 'game:stonebricks-phyllite'),
    ('minecraft:cracked_stone_bricks', 'game:stonebricks-claystone'),
    ('minecraft:chiseled_stone_bricks', 'game:rockpolished-andesite'),
    ('minecraft:bedrock', 'game:rock-basalt'),
    ('minecraft:deepslate', 'game:rock-shale'),
    ('minecraft:cobbled_deepslate', 'game:cobblestone-shale'),
    ('minecraft:deepslate_bricks', 'game:stonebricks-shale'),
    ('minecraft:deepslate_tiles', 'game:rockpolished-shale'),
    ('minecraft:obsidian', 'game:rock-shale'),
    ('minecraft:bricks', 'game:claybricks-uneven-four-running-red'),
    # woods: planks
    ('minecraft:oak_planks', 'game:planks-oak-ud'),
    ('minecraft:spruce_planks', 'game:planks-pine-ud'),
    ('minecraft:birch_planks', 'game:planks-birch-ud'),
    ('minecraft:jungle_planks', 'game:planks-kapok-ud'),
    ('minecraft:acacia_planks', 'game:planks-acacia-ud'),
    ('minecraft:dark_oak_planks', 'game:planks-ebony-ud'),
    ('minecraft:mangrove_planks', 'game:planks-purpleheart-ud'),
    ('minecraft:cherry_planks', 'game:planks-larch-ud'),
    ('minecraft:bamboo_planks', 'game:planks-kapok-ud'),
    ('minecraft:crimson_planks', 'game:planks-purpleheart-ud'),
    ('minecraft:warped_planks', 'game:planks-birch-ud'),
    # woods: logs (bark side)
    ('minecraft:oak_log', 'game:log-placed-oak-ud'),
    ('minecraft:spruce_log', 'game:log-placed-pine-ud'),
    ('minecraft:birch_log', 'game:log-placed-birch-ud'),
    ('minecraft:jungle_log', 'game:log-placed-kapok-ud'),
    ('minecraft:acacia_log', 'game:log-placed-acacia-ud'),
    ('minecraft:dark_oak_log', 'game:log-placed-ebony-ud'),
    ('minecraft:mangrove_log', 'game:log-placed-purpleheart-ud'),
    ('minecraft:cherry_log', 'game:log-placed-larch-ud'),
    # earth
    ('minecraft:dirt', 'game:soil-low-none'),
    ('minecraft:coarse_dirt', 'game:soil-verylow-none'),
    ('minecraft:grass_block', 'game:soil-medium-none'),
    ('minecraft:sand', 'game:sand-chalk'),
    ('minecraft:red_sand', 'game:sand-bauxite'),
    ('minecraft:sandstone', 'game:stonebricks-sandstone'),
    ('minecraft:gravel', 'game:gravel-andesite-land-1'),
    # glass + light
    ('minecraft:glass', 'game:glass-plain'),
    ('minecraft:tinted_glass', 'game:glass-smoky'),
    ('minecraft:glowstone', 'game:creativeglow-79'),
    # Wool colors need solid block variants; the wool-* variants are face coatings
    ('minecraft:white_wool', 'game:creativeblock-79'),
    ('minecraft:brown_wool', 'game:planks-acacia-ud'),
    ('minecraft:black_wool', 'game:cobblestone-obsidian'),
    # extras
    ('minecraft:snow_block', 'game:plaster-plain'),
    ('minecraft:clay', 'game:plaster-plain'),
    ('minecraft:terracotta', 'game:plaster-square'),
    ('minecraft:calcite', 'game:plaster-plain'),
    ('minecraft:bookshelf', 'game:bookshelf'),
]


def avg_png(path, opaque_only=True, tint=None):
    try:
        im = Image.open(path).convert('RGBA')
    except Exception:
        return None
    im.thumbnail((32, 32))
    px = list(im.getdata())
    good = [p for p in px if p[3] > (200 if opaque_only else 0)]
    if not good:
        good = [p for p in px if p[3] > 0]
    if not good:
        return None
    n = len(good)
    r = sum(p[0] for p in good) / n
    g = sum(p[1] for p in good) / n
    b = sum(p[2] for p in good) / n
    if tint:
        r, g, b = r * tint[0] / 255, g * tint[1] / 255, b * tint[2] / 255
    return [round(r), round(g), round(b)]


def tex_path_from_entry(t):
    """MC texture ref like 'block/dirt' -> absolute png path."""
    ref = t if not t.startswith('block/') else t
    ref = ref.replace('textures/', '')
    if not ref.startswith('block/'):
        ref = 'block/' + ref.split('/')[-1]
    p = os.path.join(EXTRACT, 'textures', ref + '.png')
    return p if os.path.exists(p) else None


def model_textures(model_name, depth=0):
    """Recursively merge a model's textures through its parent chain.
    Returns (merged_textures, has_tint)."""
    if depth > 6:
        return {}, False
    path = os.path.join(EXTRACT, 'models', re.sub(r'^[a-z]+:', '', model_name) + '.json')
    if not os.path.exists(path):
        return {}, False
    with open(path) as f:
        m = json.load(f)
    parent, ptint = {}, False
    if m.get('parent'):
        parent, ptint = model_textures(m['parent'], depth + 1)
    tex = dict(parent)
    tex.update(m.get('textures', {}))
    tint = ptint or any('tintindex' in e for e in (m.get('elements') or []))
    return tex, tint


def mc_colors():
    out = {}
    bs_dir = os.path.join(EXTRACT, 'blockstates')
    for fn in sorted(os.listdir(bs_dir)):
        name = 'minecraft:' + fn[:-5]
        if not fn.endswith('.json'):
            continue
        if name in TINTS:
            out[name] = list(TINTS[name])
            continue
        with open(os.path.join(bs_dir, fn)) as f:
            bs = json.load(f)
        model_names = []
        for v in (bs.get('variants') or {}).values():
            vv = v if isinstance(v, list) else [v]
            model_names += [e['model'] for e in vv if 'model' in e]
        for p in (bs.get('multipart') or []):
            ap = p.get('apply')
            ap = ap if isinstance(ap, list) else [ap]
            model_names += [e['model'] for e in ap if 'model' in e]
        if not model_names:
            continue
        merged, tinted = {}, False
        for mn in model_names[:3]:
            t, has_tint = model_textures(mn)
            merged.update({k: v for k, v in t.items() if not str(v).startswith('#')})
            tinted = tinted or has_tint
        if not merged:
            continue
        ref = merged.get('all') or merged.get('side') or merged.get('top') or merged.get('north')
        if not ref:
            continue
        p = tex_path_from_entry(str(ref))
        if not p:
            continue
        tint = None
        if tinted and ('leaves' in name or 'vine' in name):
            tint = FOLIAGE_TINT
        c = avg_png(p, tint=tint)
        if c:
            out[name] = c
    return out


def vs_colors(codes):
    """code -> hex color resolved from real VS textures via the registry dump."""
    with open(REGDUMP) as f:
        reg = json.load(f)
    items = reg.get('blocks', reg.get('registry'))
    by_code = {e['code']: e for e in items}
    out = {}
    for code in codes:
        e = by_code.get(code)
        if not e:
            print(f'FATAL: curated code not in runtime registry: {code}', file=sys.stderr)
            sys.exit(1)
        texs = e.get('textures') or {}
        color = None
        for k in ('all', 'material', 'side', 'top', 'north'):
            if k in texs:
                t = str(texs[k])
                t = re.sub(r'\*.*$', '*', t)          # keep trailing wildcard
                m = re.match(r'^[a-z]+:(.*)$', t)
                rel = m.group(1) if m else t
                rel = rel.replace('block/', 'textures/block/', 1)
                matches = glob.glob(os.path.join(VS_ASSETS, '*', rel)) \
                    or glob.glob(os.path.join(VS_ASSETS, '*', rel + '.png'))
                matches = [p for p in matches if p.endswith('.png')]
                if matches:
                    acc = [0, 0, 0, 0]
                    cnt = 0
                    for p in matches[:8]:
                        c = avg_png(p, opaque_only=False)
                        if c:
                            acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; cnt += 1
                    if cnt:
                        color = [round(a / cnt) for a in acc[:3]]
                        break
        if color is None:
            print(f'WARN: no texture color for {code} (textures: {list(texs)})', file=sys.stderr)
            color = [128, 128, 128]
        out[code] = color
    return out


def main():
    print('computing MC block colors...')
    mcolors = mc_colors()
    print(f'  {len(mcolors)} MC block colors')
    # curated colors: resolve VS side, verify codes
    codes = [c for _, c in CURATED]
    vcols = vs_colors(codes)
    cmap = {}
    for mc, code in CURATED:
        col = vcols[code]
        cmap[mc] = {'code': code, 'color': '#%02x%02x%02x' % tuple(col)}
    # every curated MC name must have an MC color for the 3D preview + nearest match
    missing = [mc for mc, _ in CURATED if mc not in mcolors]
    if missing:
        print('WARN: no MC color computed for:', missing, file=sys.stderr)

    with open(os.path.join(ROOT, 'mc-colors.json'), 'w') as f:
        json.dump(mcolors, f, separators=(',', ':'))
    with open(os.path.join(ROOT, 'mc-vs-map.json'), 'w') as f:
        json.dump({'source': 'generated by tools/gen-mc-map.py; codes validated against runtime registry dump', 'map': cmap}, f, indent=1)
    print(f'  {len(cmap)} curated mappings written')
    print('done')


if __name__ == '__main__':
    main()
