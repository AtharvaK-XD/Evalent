"""Shrinks Rocketbox TGA textures for the web.

Colour maps become 2048 px JPEGs, normal maps 1024 px JPEGs, and opacity maps (hair, lashes,
glasses, which need their alpha) 1024 px PNGs. The FBX files are copied alongside.

Usage: uv run --no-project --with pillow python -I tools/convert-textures.py <raw dir> <web/public/people>
"""

import json
import shutil
import sys
from pathlib import Path

from PIL import Image

raw, out = Path(sys.argv[1]), Path(sys.argv[2])
manifest: dict[str, dict] = {}
for folder in sorted(p for p in raw.iterdir() if p.is_dir() and p.name.startswith("Business_")):
    target = out / folder.name
    target.mkdir(parents=True, exist_ok=True)
    files: list[str] = []
    for fbx in folder.glob("*.fbx"):
        shutil.copyfile(fbx, target / fbx.name)
        model = fbx.name
    for tga in sorted(folder.glob("*.tga")):
        image = Image.open(tga)
        if "opacity" in tga.stem:
            image = image.convert("RGBA")
            image.thumbnail((1024, 1024), Image.LANCZOS)
            name = tga.stem + ".png"
            image.save(target / name, optimize=True)
        else:
            image = image.convert("RGB")
            size = 2048 if "color" in tga.stem else 1024
            image.thumbnail((size, size), Image.LANCZOS)
            name = tga.stem + ".jpg"
            image.save(target / name, quality=86 if "color" in tga.stem else 90, optimize=True, progressive=True)
        files.append(name)
        print(f"{folder.name}/{name} {(target / name).stat().st_size // 1024} KB")
    manifest[folder.name] = {"model": model, "textures": files}
(out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
print("manifest", len(manifest))
