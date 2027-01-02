#!/usr/bin/env python3
"""Bake the web's variable Nunito into static TTFs tvOS can register.

The web ships ONE woff2 and lets the browser interpolate the weight
axis (`font-weight: 200 1000` in shared/theme.css). Neither half of that works
here: CoreText cannot read woff2 at all, and while it does support OpenType
variations, reaching a weight through SwiftUI means building a UIFontDescriptor
with an axis dictionary at every call site instead of naming a face. Baking a
face per weight buys back `Font.custom("Nunito-ExtraBold")`.

WHICH WEIGHTS: the ones a TV shell asks for, which is fewer than the CSS names.
Both shells stage this directory whole (the Android one through its
stage-assets.sh). Pit Pass is Nunito at a dozen weights from 700 to
1000; the six baked here are the ones `Fonts.pit` snaps to on both shells, none
more than 30 units away. Another weight is added here, to `UIAppFonts` in
project.yml, and to the tables in Fonts.swift and Fonts.kt
(tests/shell-fonts.test.js holds the four together).

The OUTPUT IS COMMITTED, under TinyTrackParty/Resources/Fonts/. It is generated
build output like the .filamat blobs, but unlike those it needs fontTools +
brotli, which are not repo dependencies — a checked-in TTF keeps them out of the
ordinary build (`shells/tvos/scripts/build.sh`), and this script is what you run
on the rare day the woff2 files are refreshed.

    pip install fonttools brotli
    shells/tvos/scripts/gen-fonts.py

The SIL OFL requires the license to travel with the font, so its text is copied
alongside — same obligation the web tree satisfies in
public/assets/fonts/.
"""

import pathlib
import shutil
import sys
import tempfile

try:
    from fontTools.merge import Merger
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
except ImportError:
    sys.exit("needs fontTools + brotli:  pip install fonttools brotli")

ROOT = pathlib.Path(__file__).resolve().parents[3]
SRC = ROOT / "public" / "assets" / "fonts"
OUT = ROOT / "shells" / "tvos" / "TinyTrackParty" / "Resources" / "Fonts"

# (files, family, {weight: style-name}). The web's subsets, latin first: a face
# here carries all of them, a TV having no unicode-range to fetch one by. The
# style names are what CoreText reports as the face name, so they are what
# Swift's Font.custom() spells.
FAMILIES = [
    (["nunito-variable.woff2", "nunito-latin-ext-variable.woff2", "nunito-cyrillic-variable.woff2"], "Nunito", {
        700: "Bold", 750: "W750", 800: "ExtraBold", 900: "Black", 950: "W950", 1000: "W1000",
    }),
]


def merged(srcs: list, wght: int, tmp: str) -> TTFont:
    parts = []
    for i, src in enumerate(srcs):
        part = TTFont(src, fontNumber=0)
        instancer.instantiateVariableFont(part, {"wght": wght}, inplace=True)
        part.flavor = None  # woff2 in, plain TTF out
        parts.append(f"{tmp}/{i}.ttf")
        part.save(parts[-1])
    return Merger().merge(parts)


def bake(srcs: list, family: str, weights: dict, tmp: str) -> None:
    for wght, style in sorted(weights.items()):
        font = merged(srcs, wght, tmp)

        # Rename so the baked instance is a NAMED FACE rather than a variable
        # font's default. 1/2 are the legacy family/subfamily pair CoreText keys
        # on; 4 is the full name; 6 the PostScript name Font.custom() takes.
        post = f"{family}-{style}"
        full = f"{family} {style}"
        name = font["name"]
        for nid, text in ((1, family), (2, style), (4, full), (6, post),
                          (16, family), (17, style)):
            name.setName(text, nid, 3, 1, 0x409)   # Windows / Unicode BMP / en-US
            name.setName(text, nid, 1, 0, 0)       # Macintosh / Roman / English
        # OS/2 usWeightClass is what UIFont's weight trait is read from; leaving
        # it at the variable default makes every baked face report the same
        # weight and the system pick arbitrarily among them.
        font["OS/2"].usWeightClass = wght

        dest = OUT / f"{post}.ttf"
        font.save(dest)
        print(f"  {dest.name}  ({dest.stat().st_size // 1024} KB, wght {wght})")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for filenames, family, weights in FAMILIES:
        srcs = [SRC / filename for filename in filenames]
        for src in srcs:
            if not src.exists():
                sys.exit(f"missing {src}")
        print(f"{family}:")
        with tempfile.TemporaryDirectory() as tmp:
            bake(srcs, family, weights, tmp)
    shutil.copy2(SRC / "OFL-Nunito.txt", OUT / "OFL-Nunito.txt")
    print(f"==> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
