#!/usr/bin/env python3
"""Material-labeled ASCII projections of a voxel dump: text a vision-less agent
can read. Union along the view axis, NEAREST material to the camera wins.
Chars: # marble skin, R red, w wool, . air/void.
usage: ascii_view.py [bin] [view ...]   views: palm back thumb pinky quarter
"""
import sys, json, math

bin_path = sys.argv[1] if len(sys.argv) > 1 else f'{SC}/god-hand-v3-voxels.bin'
hdr = json.load(open(bin_path.replace('.bin', '.json')))
VX, VY, VZ = hdr['VX'], hdr['VY'], hdr['VZ']
d = open(bin_path, 'rb').read()
CH = {1: '#', 2: 'R', 3: 'w'}
S = 2  # samples per block

def at(x, y, z):
    if 0 <= x < VX and 0 <= y < VY and 0 <= z < VZ:
        return d[(y * VX + x) * VZ + z]
    return 0

# views: name -> (u_axis_fn on (x,z), depth axis + near direction, u range)
def render(name, ymid_slice=True):
    ysl = VY // 2  # sample the mid slab of each block row: 8 voxel-rows around centre
    def get(x, yb, z):
        y0 = yb * S * S  # unused; we scan vy range below
        return None
    if name == 'palm':      # camera at -z looking +z
        urange = [(x, 0) for x in range(VX)]
        uf = lambda x, z: x
        U0, U1 = 0, VX
        def hitf(u, yb):
            for z in range(0, VZ):          # near = z0 (palm side)
                for vy in range(VY - 1, -1, -1):
                    pass
                v = at(int(u), 0, z)
            return None
        near_scan = lambda u, vy: range(0, VZ)
        pick = lambda x, z: (int(u), z)
    # generic: u along x or z, depth along the other
    cfg = {
        'palm':   dict(ua='x', u0=0, u1=VX, da='z', dnear=0),      # camera -z
        'back':   dict(ua='x', u0=0, u1=VX, da='z', dnear=1),      # camera +z
        'thumb':  dict(ua='z', u0=0, u1=VZ, da='x', dnear=0),      # camera -x (thumb side)
        'pinky':  dict(ua='z', u0=0, u1=VZ, da='x', dnear=1),      # camera +x
    }
    q = cfg[name]
    ua, da, dnear = q['ua'], q['da'], q['dnear']
    A, Bn = (VX // 16, VZ // 16) if ua == 'x' else (VZ // 16, VX // 16)   # BLOCK extents
    Wc = int(A * S)
    print(f'--- {name} view (1 char = half block; top = ceiling) #=marble R=red w=wool')
    rows = []
    for yb in range(VY // 16 - 1, -1, -1):
        row = []
        for u_i in range(Wc):
            u = (u_i + 0.5) / S
            m = 0
            # depth scan from the near side; x/z in voxel units
            rng = range(0, Bn * 16 * S) if dnear == 0 else range(Bn * 16 * S - 1, -1, -1)
            for s in rng:
                w = (s + 0.5) / S
                if ua == 'x':
                    x, z = u * 16, w * 16
                else:
                    x, z = w * 16, u * 16
                # sample a 2-voxel-thick slab around each block-row centre
                for vy in (yb * 16 + 7, yb * 16 + 8):
                    v = at(int(x), vy, int(z))
                    if v:
                        m = v
                        break
                if m:
                    break
            row.append(CH.get(m, ' '))
        rows.append(''.join(row))
    for r in rows:
        print(r)

def quarter(yaw=35.0):
    c, s = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
    BW, BD = VX // 16, VZ // 16                      # block extents
    corners = [(x, z) for x in (0, BW) for z in (0, BD)]
    us = [x * c + z * s for x, z in corners]
    ds = [-x * s + z * c for x, z in corners]
    u0, u1 = min(us), max(us)
    d0, d1 = min(ds), max(ds)
    Wc = int((u1 - u0) * S) + 1
    print(f'--- quarter yaw={yaw} (1 char = half block) #=marble R=red w=wool')
    for yb in range(VY // 16 - 1, -1, -1):
        row = []
        for u_i in range(Wc):
            u = u0 + (u_i + 0.5) / S
            m = 0
            steps = int((d1 - d0) * S) + 2
            for si in range(steps):
                dd = d1 - (si + 0.5) / S
                # inverse of [u = x c + z s; dd = -x s + z c]:  x = u c - dd s ; z = u s + dd c
                x = (u * c - dd * s) * 16
                z = (u * s + dd * c) * 16
                for vy in (yb * 16 + 7, yb * 16 + 8):
                    v = at(int(x), vy, int(z))
                    if v:
                        m = v
                        break
                if m:
                    break
            row.append(CH.get(m, ' '))
        print(''.join(row))

views = sys.argv[2:] if len(sys.argv) > 2 else ['palm', 'back', 'thumb', 'quarter']
for v in views:
    if v.startswith('quarter'):
        quarter(float(v.split('-')[1]) if '-' in v else 35.0)
    else:
        render(v)
