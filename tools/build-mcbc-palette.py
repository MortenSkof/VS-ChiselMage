#!/usr/bin/env python3
"""Rebuild block-palette-mcbc.json colors from the mod's own block textures.

The mod (More Creative Block Colors by HumanTrashCow) ships no color list —
the block textures are the only ground truth. The color values originally in
block-palette-mcbc.json were mostly malformed hex (7–9 digits, which rendered
no swatch in the palette chooser and broke palette matching) and, where valid,
did not match the actual textures.

Each block's color is the mean of its texture's opaque pixels: the mod's
textures are 32×32 noise fields, and their mean is the color the block reads
as in game and the right target for palette matching.

Names, codes and categories are preserved from the existing JSON; only the
`color` field is rewritten.

Usage: python3 tools/build-mcbc-palette.py <mod.zip> [palette.json]
       (defaults: morecreativeblockcolorsv4.0.0.zip, block-palette-mcbc.json)
"""
import io
import json
import sys
import zipfile

from PIL import Image

TEX_PREFIX = "assets/morecreativeblockcolors/textures/block/creative/"


def texture_mean(data: bytes):
    im = Image.open(io.BytesIO(data)).convert("RGBA")
    raw = im.tobytes()  # RGBA8
    opaque = 0
    rs = gs = bs = 0
    for p in range(0, len(raw), 4):
        if raw[p + 3] == 0:
            continue
        rs += raw[p]; gs += raw[p + 1]; bs += raw[p + 2]
        opaque += 1
    if not opaque:
        raise ValueError("texture has no opaque pixels")
    return f"#{rs // opaque:02x}{gs // opaque:02x}{bs // opaque:02x}"


def main():
    zip_path = sys.argv[1] if len(sys.argv) > 1 else "morecreativeblockcolorsv4.0.0.zip"
    out_path = sys.argv[2] if len(sys.argv) > 2 else "block-palette-mcbc.json"

    with open(out_path, "r", encoding="utf-8") as f:
        doc = json.load(f)

    with zipfile.ZipFile(zip_path) as zf:
        names = set(zf.namelist())
        fixed, missing = 0, []
        for block in doc["blocks"]:
            tex = block.get("texture", "")
            member = TEX_PREFIX + tex
            if not tex or member not in names:
                missing.append((block["code"], tex))
                continue
            block["color"] = texture_mean(zf.read(member))
            fixed += 1

    doc["version"] = "1.1"
    doc["colorSource"] = (
        "mean of mod block textures (noise textures average to the "
        "perceived in-game color); rebuilt by tools/build-mcbc-palette.py"
    )

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=1, ensure_ascii=False)
        f.write("\n")

    print(f"fixed {fixed} block colors in {out_path}")
    if missing:
        print("MISSING textures for:", *missing, sep="\n  ")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
