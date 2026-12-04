#!/usr/bin/env python3
"""Rebuild block-palette.json against the authoritative runtime block registry.

    tools/rebuild-palette-from-registry.py \
        --registry <dataPath>/block-registry-assets-finalize.json \
        --exports  <worldEditDir> \
        --palette  block-palette.json

The registry dump comes from the RegistryDump mod (~/VS-RegistryDump) which writes
block-registry-assets-finalize.json into the game's data path at AssetsFinalize --
no world needed. Codes seen in real WorldEdit exports are also accepted as valid so
mod-provided blocks (rocks added by geology mods) survive a vanilla-only dump.

Rules
  1. code resolves in registry/exports            -> keep
  2. code+"-ud" resolves (rotation variantgroup)  -> retarget, e.g. planks-oak-ud
  3. explicit alias in ALIASES                    -> retarget
  4. otherwise                                    -> drop and report
Entries whose "code" was a texture part rather than a block (the old Log/Trunk
section was built from wood/trunk/*.png) are replaced with real log blocks whose
colour is averaged from the block's own bark texture.
"""
import argparse
import glob
import json
import os
import re

from PIL import Image

DOMAINS = ("game", "survival", "creative")

ALIASES = {
    "rock-meteorite-iron": "meteorite-iron",
}

# old texture-part entries -> replacement strategy
LOG_REPLACEMENTS = ["oak", "aged", "birch", "maple", "pine", "acacia", "kapok", "larch"]


def load_valid(registry_path, exports_dir):
    valid = set()
    by_code = {}
    if registry_path and os.path.exists(registry_path):
        for b in json.load(open(registry_path))["blocks"]:
            by_code[b["code"]] = b
            if b["domain"] == "game":
                valid.add(b["path"])
    export_codes = set()
    for f in glob.glob(os.path.join(exports_dir or "", "*.json")):
        try:
            d = json.load(open(f))
        except Exception:
            continue
        for c in (d.get("BlockCodes") or {}).values():
            if c.startswith("game:"):
                export_codes.add(c.split(":", 1)[1])
    return valid | export_codes, by_code, export_codes


def tex_avg(tex, assets):
    """Average colour of a texture path, searching every asset domain."""
    if not tex:
        return None
    dom, _, path = tex.partition(":")
    if not path:
        dom, path = "game", tex
    stems = []
    for d in (dom,) + tuple(x for x in DOMAINS if x != dom):
        base = os.path.join(assets, d, "textures", path)
        if base.endswith("*"):
            stems.append(base[:-1])
        else:
            stems.append(base)
    for stem in stems:
        if stem.endswith(os.sep) or not os.path.exists(stem + ".png"):
            files = sorted(glob.glob(stem + "*.png"))
        else:
            files = [stem + ".png"]
        for f in files:
            try:
                im = Image.open(f).convert("RGBA")
            except Exception:
                continue
            px = [p for p in im.getdata() if p[3] > 128]
            if not px:
                continue
            n = len(px)
            return "#%02x%02x%02x" % (sum(p[0] for p in px) // n,
                                      sum(p[1] for p in px) // n,
                                      sum(p[2] for p in px) // n)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--registry", default="")
    ap.add_argument("--exports", default="/mnt/c/Users/Gordon/AppData/Roaming/VintagestoryData/WorldEdit")
    ap.add_argument("--palette", default="block-palette.json")
    ap.add_argument("--assets", default=os.path.expanduser("~/Vintagestory/assets"))
    args = ap.parse_args()

    valid, by_code, export_only = load_valid(args.registry, args.exports)
    pal = json.load(open(args.palette))
    kept, dropped, retargeted = [], [], []

    for e in pal["blocks"]:
        c = e["code"]
        if c.startswith("morecreative"):          # mod palette handled separately
            kept.append(e)
            continue
        if c in valid:
            kept.append(e)
            continue
        if c in ALIASES and ALIASES[c] in valid:
            e["code"] = ALIASES[c]
            retargeted.append((c, ALIASES[c]))
            kept.append(e)
            continue
        if c + "-ud" in valid:
            e["code"] = c + "-ud"
            retargeted.append((c, c + "-ud"))
            kept.append(e)
            continue
        dropped.append(e)

    # real log blocks in place of the texture-part entries that were dropped
    added = []
    for wood in LOG_REPLACEMENTS:
        code = "game:log-grown-%s-ud" % wood
        if code not in by_code:
            continue
        tex = (by_code[code].get("textures") or {}).get("all", "")
        col = tex_avg(tex, args.assets) or "#7a5f42"
        kept.append({
            "name": wood.capitalize() + " Log",
            "code": "log-grown-%s-ud" % wood,
            "color": col,
            "category": "Log/Trunk",
            "texture": tex.split(":", 1)[-1],
        })
        added.append((code, col))

    seen, out = set(), []
    for e in kept:
        if e["code"] in seen:
            continue
        seen.add(e["code"])
        out.append(e)

    unresolved = [e["code"] for e in out
                  if e["code"] not in valid and not e["code"].startswith("morecreative")]

    print("registry codes: %d (+%d from exports)" % (len(valid) - len(export_only), len(export_only)))
    print("kept %d, retargeted %d, dropped %d, added %d, deduped %d"
          % (len(kept), len(retargeted), len(dropped), len(added), len(kept) - len(out)))
    for a, b in retargeted:
        print("   retarget  %-28s -> %s" % (a, b))
    for e in dropped:
        print("   dropped   %-28s (%s)" % (e["code"], e.get("name", "")))
    for code, col in added:
        print("   added     %-28s %s" % (code, col))
    print("final palette: %d blocks, unresolved: %s" % (len(out), unresolved or "none"))

    pal["blocks"] = out
    pal["version"] = "1.3"
    pal["codeSource"] = ("VS 1.22.7 runtime block registry (RegistryDump mod, headless server, "
                         "14091 vanilla blocks) validated against in-game WorldEdit exports")
    json.dump(pal, open(args.palette, "w"), indent=2)
    return 1 if unresolved else 0


if __name__ == "__main__":
    raise SystemExit(main())
