#!/usr/bin/env python3
"""Bake the web's variable woff2 fonts into static TTFs tvOS can register.

The web ships ONE file per family and lets the browser interpolate the weight
axis (`font-weight: 300 700` in shared/theme.css). Neither half of that works
here: CoreText cannot read woff2 at all, and while it does support OpenType
variations, reaching a weight through SwiftUI means building a UIFontDescriptor
with an axis dictionary at every call site instead of naming a face. Baking a
face per weight buys back `Font.custom("Fredoka-SemiBold")`.

WHICH WEIGHTS: the ones a TV shell asks for, which is fewer than the CSS names.
Both shells stage this directory whole (the Android one through its
stage-assets.sh). Fredoka's axis stops at 700, so a heavier request clamps there
(the browser does the same). Pit Pass is Nunito at a dozen weights from 700 to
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

The SIL OFL requires the license to travel with the font, so the two OFL texts
are copied alongside — same obligation the web tree satisfies in
public/assets/fonts/.
"""

import pathlib
import shutil
import sys

try:
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
except ImportError:
    sys.exit("needs fontTools + brotli:  pip install fonttools brotli")

ROOT = pathlib.Path(__file__).resolve().parents[3]
SRC = ROOT / "public" / "assets" / "fonts"
OUT = ROOT / "shells" / "tvos" / "TinyTrackParty" / "Resources" / "Fonts"

# (file, family, {weight: style-name}). The style names are what CoreText
# reports as the face name, so they are what Swift's Font.custom() spells.
FAMILIES = [
    ("fredoka-variable.woff2", "Fredoka", {
        600: "SemiBold", 700: "Bold",
    }),
    ("nunito-variable.woff2", "Nunito", {
        700: "Bold", 750: "W750", 800: "ExtraBold", 900: "Black", 950: "W950", 1000: "W1000",
    }),
]


def bake(src: pathlib.Path, family: str, weights: dict) -> None:
    for wght, style in sorted(weights.items()):
        font = TTFont(src, fontNumber=0)
        axis = next(a for a in font["fvar"].axes if a.axisTag == "wght")
        # Fredoka's axis tops out at 700; a request past it clamps, exactly as the
        # browser clamps a font-weight past the declared range.
        value = min(max(wght, axis.minValue), axis.maxValue)
        instancer.instantiateVariableFont(font, {"wght": value}, inplace=True)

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

        font.flavor = None  # woff2 in, plain TTF out
        dest = OUT / f"{post}.ttf"
        font.save(dest)
        print(f"  {dest.name}  ({dest.stat().st_size // 1024} KB, wght {value:g})")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for filename, family, weights in FAMILIES:
        src = SRC / filename
        if not src.exists():
            sys.exit(f"missing {src}")
        print(f"{family}:")
        bake(src, family, weights)
    for licence in ("OFL-Fredoka.txt", "OFL-Nunito.txt"):
        shutil.copy2(SRC / licence, OUT / licence)
    print(f"==> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
