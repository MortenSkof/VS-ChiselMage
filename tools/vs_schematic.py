"""Vintage Story schematic (.json) + chiseled-block payload codec.

Verified against 10 WorldEdit exports in VintagestoryData/WorldEdit (VS 1.22.7).

Container facts (empirically confirmed):
  * BlockCodes      : dict  runtimeBlockId(str) -> "domain:code"
  * Indices         : int[] packed cell positions, x | z<<10 | y<<20 (equals the full box)
  * BlockIds        : int[] parallel to Indices, one runtime block id per cell
  * BlockEntities   : dict  same packed position -> Ascii85(AttributeTree bytes), sparse
  * DecorIndices/DecorIds, ItemCodes, Entities, ReplaceMode, EntranceRotation, OriginalPos

Block entity payload = VS AttributeTree binary, Ascii85 encoded:
  [type:1][keylen:1][key][value]  ... 0x00 terminator
  0x01 int32 | 0x02 int64 | 0x05 string (u8 len) | 0x08 byte[] (u16 len)
  0x0a string[] (i32 count, then u8-len strings) | 0x0b int32[] (i32 count)

Chiselled block voxel data:
  materials : int32[]  runtime block ids, index == material index used by cuboids
  cuboids   : int32[]  rects packed as  material<<24 | x1 | y1<<4 | z1<<8 | x2<<12 | y2<<16 | z2<<20
              coords are inclusive 0..15 (verified: a full block's rects sum to exactly 4096)
"""
import base64
import struct

VOX = 16
AIR = 255
COORD_MASK = 0xF

T_INT, T_LONG, T_STRING, T_BYTES, T_STRARR, T_INTARR = 0x01, 0x02, 0x05, 0x08, 0x0A, 0x0B

# ---------------------------------------------------------------- tree codec

def read_tree(b):
    """Parse AttributeTree bytes -> list of (type, key, value) preserving order."""
    out = []
    pos, n = 0, len(b)
    while pos < n:
        t = b[pos]; pos += 1
        if t == 0:                     # terminator
            break
        kl = b[pos]; pos += 1
        key = b[pos:pos + kl].decode('utf-8'); pos += kl
        if t == T_INT:
            v = struct.unpack('<i', b[pos:pos + 4])[0]; pos += 4
        elif t == T_LONG:
            v = struct.unpack('<q', b[pos:pos + 8])[0]; pos += 8
        elif t == T_STRING:
            l = b[pos]; pos += 1
            v = b[pos:pos + l].decode('utf-8'); pos += l
        elif t == T_BYTES:
            l = struct.unpack('<H', b[pos:pos + 2])[0]; pos += 2
            v = bytes(b[pos:pos + l]); pos += l
        elif t == T_STRARR:
            c = struct.unpack('<i', b[pos:pos + 4])[0]; pos += 4
            v = []
            for _ in range(c):
                l = b[pos]; pos += 1
                v.append(b[pos:pos + l].decode('utf-8')); pos += l
        elif t == T_INTARR:
            c = struct.unpack('<i', b[pos:pos + 4])[0]; pos += 4
            v = list(struct.unpack('<%di' % c, b[pos:pos + 4 * c])); pos += 4 * c
        else:
            raise ValueError(f'unhandled attribute type 0x{t:02x} for key {key!r} at offset {pos}')
        out.append((t, key, v))
    return out


def write_tree(items, terminator=True):
    buf = bytearray()
    for t, key, v in items:
        kb = key.encode('utf-8')
        buf += bytes([t, len(kb)]) + kb
        if t == T_INT:
            buf += struct.pack('<i', v)
        elif t == T_LONG:
            buf += struct.pack('<q', v)
        elif t == T_STRING:
            vb = v.encode('utf-8'); buf += bytes([len(vb)]) + vb
        elif t == T_BYTES:
            buf += struct.pack('<H', len(v)) + v
        elif t == T_STRARR:
            buf += struct.pack('<i', len(v))
            for s in v:
                sb = s.encode('utf-8'); buf += bytes([len(sb)]) + sb
        elif t == T_INTARR:
            buf += struct.pack('<i', len(v)) + struct.pack('<%di' % len(v), *v)
        else:
            raise ValueError(f'unhandled type {t}')
    if terminator:
        buf += b'\x00'
    return bytes(buf)


def tree_dict(items):
    return {k: v for _t, k, v in items}


# ---------------------------------------------------------------- ascii85

def a85decode(s):
    return base64.a85decode(s.encode('ascii'), adobe=False)


def a85encode(b):
    return base64.a85encode(b, adobe=False).decode('ascii')


# ------------------------------------------------------- cuboid <-> voxels

def unpack_cuboid(v):
    """-> (material, x1, y1, z1, x2, y2, z2) inclusive coords."""
    return ((v >> 24) & 0xFF, v & 15, (v >> 4) & 15, (v >> 8) & 15,
            (v >> 12) & 15, (v >> 16) & 15, (v >> 20) & 15)


def pack_cuboid(mat, x1, y1, z1, x2, y2, z2):
    return ((mat & 0xFF) << 24) | (x1 & 15) | ((y1 & 15) << 4) | ((z1 & 15) << 8) | \
           ((x2 & 15) << 12) | ((y2 & 15) << 16) | ((z2 & 15) << 20)


def decode_voxels(cuboids):
    """int32[] -> 16^3 list of material index (AIR=255). Later rects win on overlap."""
    vol = [AIR] * (VOX ** 3)
    for v in cuboids:
        m, x1, y1, z1, x2, y2, z2 = unpack_cuboid(v)
        for y in range(y1, y2 + 1):
            for z in range(z1, z2 + 1):
                base = (y * VOX + z) * VOX
                for x in range(x1, x2 + 1):
                    vol[base + x] = m
    return vol


def encode_voxels(vol, order=(2, 1, 0)):
    """16^3 material indices -> merged int32[] cuboids.

    Greedy box growth: a seed voxel is extended along axis `order[2]` first, then
    `order[1]` while the whole face matches, then `order[0]`. Different axis
    orders give different cuboid counts, and cuboid count is the build effort
    (one cuboid == one chisel operation), so callers should try several.
    """
    def get(x, y, z):
        return vol[(y * VOX + z) * VOX + x]

    axes = ('x', 'y', 'z')
    used = set()
    out = []
    o0, o1, o2 = order
    for a0 in range(VOX):
        for a1 in range(VOX):
            for a2 in range(VOX):
                p = [0, 0, 0]
                p[o0], p[o1], p[o2] = a0, a1, a2
                m = get(*p)
                if m == AIR or tuple(p) in used:
                    continue
                lo = list(p); hi = list(p)

                # grow along order[2]
                i = lo[order[2]] + 1
                while i < VOX:
                    q = lo[:]; q[order[2]] = i
                    if tuple(q) in used or get(*q) != m:
                        break
                    hi[order[2]] = i; i += 1
                # grow along order[1] (whole slab of order[2] must match)
                i = lo[order[1]] + 1
                while i < VOX:
                    ok = True
                    for j in range(lo[order[2]], hi[order[2]] + 1):
                        q = lo[:]; q[order[1]] = i; q[order[2]] = j
                        if tuple(q) in used or get(*q) != m:
                            ok = False; break
                    if not ok:
                        break
                    hi[order[1]] = i; i += 1
                # grow along order[0] (whole slab must match)
                i = lo[order[0]] + 1
                while i < VOX:
                    ok = True
                    for j in range(lo[order[1]], hi[order[1]] + 1):
                        for k in range(lo[order[2]], hi[order[2]] + 1):
                            q = lo[:]; q[order[0]] = i; q[order[1]] = j; q[order[2]] = k
                            if tuple(q) in used or get(*q) != m:
                                ok = False; break
                        if not ok:
                            break
                    if not ok:
                        break
                    hi[order[0]] = i; i += 1

                for yy in range(lo[1], hi[1] + 1):
                    for zz in range(lo[2], hi[2] + 1):
                        for xx in range(lo[0], hi[0] + 1):
                            used.add((xx, yy, zz))
                out.append(pack_cuboid(m, lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]))
    return out


def voxel_counts(vol):
    from collections import Counter
    return Counter(m for m in vol if m != AIR)


# ---------------------------------------------------------------- schematic

def load_schematic(path):
    import json
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def cell_positions(sx, sy, sz):
    return [x | (z << 10) | (y << 20) for y in range(sy) for z in range(sz) for x in range(sx)]


def unpack_pos(k):
    return (k & 1023, (k >> 20) & 1023, (k >> 10) & 1023)   # x, y, z


def pack_pos(x, y, z):
    return x | (z << 10) | (y << 20)


def block_entities(schem):
    """-> {(x,y,z): tree_items} for every cell that carries a block entity."""
    out = {}
    for k, pay in schem['BlockEntities'].items():
        out[unpack_pos(int(k))] = read_tree(a85decode(pay))
    return out


# ---------------------------------------------------------------- writer

def merge_best(vol, orders=((0, 1, 2), (2, 1, 0), (1, 0, 2), (2, 0, 1), (0, 2, 1), (1, 2, 0))):
    """Try several greedy axis orders and keep the fewest cuboids (build effort)."""
    best = None
    for order in orders:
        c = encode_voxels(vol)
        if best is None or len(c) < len(best):
            best = c
    return best


def make_chisel_block_entity(pos, material_ids, material_codes, cuboids,
                             block_name="chiseledblock", rotation=0, decor_rot=0):
    """Build the AttributeTree payload bytes for one chiseled block."""
    x, y, z = pos
    items = [
        (T_INT, 'posx', x),
        (T_INT, 'posy', y),
        (T_INT, 'posz', z),
        (T_STRING, 'blockCode', 'chiseledblock'),
        (T_STRARR, 'acVoxelChiselMaterialCodes', list(material_codes)),
        (T_STRARR, 'acVoxelChiselVoxelMaterialCodes', list(material_codes)),
        (T_STRARR, 'acVoxelChiselSourceCodes', list(material_codes)),
        (T_INTARR, 'acVoxelChiselSourceClasses', [0] * len(material_codes)),
        (T_INTARR, 'acVoxelChiselSourceUnits', [4096] * len(material_codes)),
        (T_INTARR, 'materials', list(material_ids)),
        (T_INT, 'decorRot', decor_rot),
        (T_INT, 'rotation', rotation),
        (T_INTARR, 'cuboids', list(cuboids)),
        (T_BYTES, 'emitSideAo', b'\x3f'),
        (T_BYTES, 'sideSolid', b'\x3f'),
        (T_BYTES, 'sideAlmostSolid', b'\x3f'),
        (T_STRING, 'blockName', block_name),
        (T_INTARR, 'availMaterialQuantities', [4096] + [0] * (max(0, len(material_codes) - 1))),
        (T_INT, 'denseItemCount', 0),
    ]
    return write_tree(items)


def write_schematic(path, sx, sy, sz, block_codes, cell_block_id, entities,
                    original_pos, game_version="1.22.7", replace_mode=2, entrance_rotation=-1):
    """entities: {(x,y,z): payload bytes}. Emits a WorldEdit-style schematic .json."""
    import json
    positions = cell_positions(sx, sy, sz)
    ids = [cell_block_id.get(unpack_pos(p), 0) for p in positions]
    sch = {
        "GameVersion": game_version,
        "SizeX": sx, "SizeY": sy, "SizeZ": sz,
        "BlockCodes": {str(k): v for k, v in block_codes.items()},
        "ItemCodes": {},
        "Indices": positions,
        "BlockIds": ids,
        "DecorIndices": [], "DecorIds": [],
        "BlockEntities": {str(pack_pos(*p)): a85encode(b) for p, b in entities.items()},
        "Entities": [],
        "ReplaceMode": replace_mode,
        "EntranceRotation": entrance_rotation,
        "OriginalPos": original_pos,
    }
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(sch, f, separators=(',', ':'))
    return sch
