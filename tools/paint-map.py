#!/usr/bin/env python3
"""paint-map.py — sample the aligned ALTTP map image into per-column materials.

  python3 paint-map.py <image.png> <outprefix> --cols C [--k 3] [--auto]

Steps:
  1. load P-mode PNG, crop to the square content (right black bar dropped)
  2. auto-detect the dihedral transform vs the STL raster's water mask
     (default for this panel: k=3), unless --k given
  3. for each of C*C columns: majority artwork palette index over the column's
     image-space footprint (weighted by overlap area)
  4. quantize each artwork palette color -> nearest More Creative Colors block
     (weighted RGB distance, glow variants excluded)
  5. write <prefix>.bin (Uint8 material index per column, row-major cy*CX+cx)
     and <prefix>.json ({C, k, mats: [{id, code, color, rgb}]})
"""
from PIL import Image
import struct, sys, json, os

SCRATCH = '/home/mskof/.hermes/profiles/vintagestory/cache/scratch'
RASTER = os.path.join(SCRATCH, 'zelda2-raster.f32')

args = sys.argv[1:]
img_path = args[0]
prefix = args[1]
C = 1024
K = None
if '--cols' in args: C = int(args[args.index('--cols') + 1])
if '--k' in args: K = int(args[args.index('--k') + 1])
AUTO = '--auto' in args

im = Image.open(img_path)
W, H = im.size
# square content: find the dark right bar
pal = im.getpalette()
px = im.load()
def rgb(idx): return (pal[3*idx], pal[3*idx+1], pal[3*idx+2])
content_w = W
dark_run = 0
for x in range(W - 1, -1, -1):
    if sum(rgb(px[x, H // 2])) < 40: dark_run += 1
    else: break
if dark_run > 0 and dark_run < W // 4:
    content_w = W - dark_run
S = min(content_w, H)
print(f'image {W}x{H} -> content {S}x{S} (right bar {dark_run}px)')

# --- STL water mask at G x G for transform detection
G = 32
raw = open(RASTER, 'rb').read()
NC = 1500
raster = struct.unpack('<%df' % (NC * NC), raw)
ZLV = [0.64 + 0.08 * i for i in range(22)]
def level(z):
    best, bd = 0, 1e9
    for l, v in enumerate(ZLV):
        d = abs(z - v)
        if d < bd: bd, best = d, l
    return best
stl_water = [[0] * G for _ in range(G)]
for gy in range(G):
    j0, j1 = gy * NC // G, max(gy * NC // G + 1, (gy + 1) * NC // G)
    for gx in range(G):
        i0, i1 = gx * NC // G, max(gx * NC // G + 1, (gx + 1) * NC // G)
        vals = [level(raster[j * NC + i]) for j in range(j0, j1) for i in range(i0, i1)]
        stl_water[gy][gx] = 1 if sum(1 for v in vals if v <= 1) * 2 > len(vals) else 0

small = im.crop((0, 0, S, S)).resize((G, G), Image.NEAREST)
sp = small.load()
def f_k(a, b, n, k):
    if k == 0: return (a, b)
    if k == 1: return (n - 1 - b, a)
    if k == 2: return (n - 1 - a, n - 1 - b)
    if k == 3: return (b, n - 1 - a)
    return f_k(b, a, n, k - 4)

if K is None or AUTO:
    img_water = [[0] * G for _ in range(G)]
    for a in range(G):
        for b in range(G):
            r, c = f_k(a, b, G, 3)  # placeholder, replaced below per k
    best = None
    for k in range(8):
        inter = union = 0
        for a in range(G):
            for b in range(G):
                r, c = f_k(a, b, G, k)
                iw = 1 if (lambda cc: cc[2] > cc[0] + 25 and cc[2] > cc[1] + 10)(rgb(sp[c, r])) else 0
                sw = stl_water[a][b]
                if iw and sw: inter += 1
                if iw or sw: union += 1
        iou = inter / union if union else 0
        if best is None or iou > best[1]: best = (k, iou)
    print(f'auto-detect: k={best[0]} water IoU={best[1]:.3f}')
    K = best[0]
else:
    print(f'using k={K}')

# --- quantizer: artwork palette index -> nearest MCBC color
palj = json.load(open(os.path.expanduser('~/VS-ChiselMage/block-palette-mcbc.json')))
mcbc = [b for b in palj['blocks'] if not 'glow' in str(b['category']).lower()]
# dedupe by code, keep order
seen = set(); mats = []
for b in mcbc:
    if b['code'] in seen: continue
    seen.add(b['code'])
    mats.append(b)
w = (0.30, 0.59, 0.11)
def hex2rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))
def nearest_mc(c):
    best, bd = 0, 1e18
    for i, b in enumerate(mats):
        r2 = hex2rgb(b['color'])
        d = sum(w[j] * (c[j] - r2[j]) ** 2 for j in range(3))
        if d < bd: bd, best = d, i
    return best
lut = {}
def idx_to_mat(idx):
    if idx not in lut:
        lut[idx] = nearest_mc(rgb(idx))
    return lut[idx]

# --- per-column majority artwork palette index over the image footprint
# column (cx, cy): panel u in [cx/C, (cx+1)/C), v in [cy/C, (cy+1)/C)
# image coords via f_k on normalized grid: r_norm, c_norm from f_k
# f_k works on grid indices; convert: a = v*(n-1), b = u*(n-1) with n = S (pixel units)
# footprint: iterate panel-space subpixels is cleaner: step the footprint in
# image space directly.
def col_img_rect(cx, cy):
    u0, u1 = cx / C, (cx + 1) / C
    v0, v1 = cy / C, (cy + 1) / C
    # continuous version of the discrete dihedral mapping f_k:
    # panel grid [a][b] (a=row=v*n, b=col=u*n) samples image at (row,col).
    # k=0:(a,b) k=1:(1-b,a) k=2:(1-a,1-b) k=3:(b,1-a) k>=4: swap args first.
    # (rows measured from TOP of image content, cols from LEFT.)
    def cont(a, b, k=K):
        if k == 0: return (a, b)
        if k == 1: return (1 - b, a)
        if k == 2: return (1 - a, 1 - b)
        if k == 3: return (b, 1 - a)
        return cont(b, a, k - 4)
    # corners in normalized panel coords (u=b, v=a), map to image row/col norms
    pts = [cont(v, u) for (u, v) in [(u0, v0), (u0, v1), (u1, v0), (u1, v1)]]
    rs = [p[0] for p in pts]; cs = [p[1] for p in pts]
    return (min(rs), min(cs), max(rs), max(cs))

full = im.crop((0, 0, S, S))
fpx = full.load()
out = bytearray(C * C)
classes = bytearray(C * C)   # 0 grass 1 forest 2 water 3 tan/path 4 dark 5 white 6 other
def classify(c):
    r, g, b = c
    if b > r + 25 and b > g + 25: return 2          # water
    if r > 200 and g > 200 and b > 200: return 5     # white: castle walls / snow
    if g > r + 15 and g > b + 15 and g <= 120 and r < 90: return 1  # forest
    if g > r + 25 and g > b + 10 and g > 120: return 0             # grass
    if abs(r - g) <= 25 and g > b + 25 and r >= 90: return 3       # tan: paths/dirt/sand
    if r < 110 and g < 90: return 4                  # dark: roofs, trunks, dark rock
    return 6
from collections import Counter
for cy in range(C):
    for cx in range(C):
        r0, c0, r1, c1 = col_img_rect(cx, cy)
        ri0, ri1 = int(r0 * S), min(S, int(r1 * S) + 1)
        ci0, ci1 = int(c0 * S), min(S, int(c1 * S) + 1)
        cnt = Counter()
        for rr in range(ri0, ri1):
            wa = min(rr + 1, r1 * S) - max(rr, r0 * S)
            if wa <= 0: continue
            for cc in range(ci0, ci1):
                wa2 = wa * (min(cc + 1, c1 * S) - max(cc, c0 * S))
                if wa2 <= 0: continue
                cnt[fpx[cc, rr]] += wa2
        idx = cnt.most_common(1)[0][0]
        out[cy * C + cx] = idx_to_mat(idx)
        classes[cy * C + cx] = classify(rgb(idx))

os.makedirs(os.path.dirname(prefix) or '.', exist_ok=True)

# global palette reduction: keep the K most frequent materials, remap the rest
# to the nearest kept (weighted RGB). The artwork is 16-bit with ~30 significant
# colors; fewer materials per block = smaller BE payloads + fewer cuboids.
kcolors = 24
if '--kcolors' in args: kcolors = int(args[args.index('--kcolors') + 1])
freq = Counter(out)
if len(freq) > kcolors:
    keep = [m for m, _ in freq.most_common(kcolors)]
    keep_set = set(keep)
    w = (0.30, 0.59, 0.11)
    keep_rgb = [hex2rgb(mats[m]['color']) for m in keep]
    remap = {}
    for m in freq:
        if m in keep_set: continue
        c = hex2rgb(mats[m]['color'])
        best, bd = keep[0], 1e18
        for i, kr in enumerate(keep_rgb):
            d = sum(w[j] * (c[j] - kr[j]) ** 2 for j in range(3))
            if d < bd: bd, best = d, keep[i]
        remap[m] = best
    out = bytearray(remap.get(v, v) for v in out)
    print(f'palette reduced: {len(freq)} -> {kcolors} materials ({sum(n for m, n in freq.items() if m not in keep_set)} columns remapped, {100*sum(n for m, n in freq.items() if m not in keep_set)/(C*C):.1f}%)')

open(prefix + '.bin', 'wb').write(bytes(out))
open(prefix + '-classes.bin', 'wb').write(bytes(classes))
meta = {
    'C': C, 'k': K, 'image': img_path, 'content': S,
    'classes': ['grass', 'forest', 'water', 'tan', 'dark', 'white', 'other'],
    'mats': [{'id': i, 'code': b['code'], 'color': b['color'],
              'rgb': list(hex2rgb(b['color']))} for i, b in enumerate(mats)],
    'artworkLut': {str(k): {'rgb': list(rgb(int(k))), 'mat': v} for k, v in lut.items()},
}
json.dump(meta, open(prefix + '.json', 'w'))
used = Counter(out)
print(f'wrote {prefix}.bin ({C}x{C}) + .json + -classes.bin; distinct materials: {len(used)}')
clsHist = Counter(classes)
names = meta['classes']
print('terrain classes:', ', '.join(f'{names[i]} {100*clsHist[i]/(C*C):.1f}%' for i in range(7)))
print('top materials by column count:')
for m, n in used.most_common(10):
    b = mats[m]
    print(f'  {b["code"]} {b["color"]}  {100*n/(C*C):.1f}%')