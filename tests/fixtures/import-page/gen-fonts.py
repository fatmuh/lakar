"""Builds the two test fonts next to this file (needs fonttools and brotli).

variable.woff2: box letters A-Z, a-z and space with a weight axis 200-800; its name table grants no open license.
icons.woff2: one icon at U+E001 under the SIL Open Font License.
"""
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib.tables.TupleVariation import TupleVariation

OUT = Path(__file__).parent / "fonts"


def box(x0, y0, x1, y1):
    pen = TTGlyphPen(None)
    pen.moveTo((x0, y0))
    for p in ((x0, y1), (x1, y1), (x1, y0)):
        pen.lineTo(p)
    pen.closePath()
    return pen.glyph()


def build(name, family, chars, names, variable):
    glyphs = {".notdef": box(50, 0, 450, 700)}
    widths = {".notdef": (500, 50)}
    cmap = {}
    for i, ch in enumerate(chars):
        g = f"g{ord(ch):04x}"
        cmap[ord(ch)] = g
        w = 250 if ch == " " else 420 + (i % 7) * 40
        glyphs[g] = TTGlyphPen(None).glyph() if ch == " " else box(40, 0, w - 40, 500 if ch.islower() else 700)
        widths[g] = (w, 0 if ch == " " else 40)
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(list(glyphs))
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(widths)
    fb.setupHorizontalHeader(ascent=900, descent=-250)
    fb.setupNameTable({"familyName": family, "styleName": "Regular", **names})
    fb.setupOS2(sTypoAscender=900, sTypoDescender=-250, usWinAscent=900, usWinDescent=250)
    fb.setupPost()
    if variable:
        fb.setupFvar([("wght", 200, 400, 800, "Weight")], [])
        wider = {}
        for g, glyph in glyphs.items():
            n = 4 if glyph.numberOfContours else 0
            shift = [(0, 0), (0, 0), (80, 0), (80, 0)][:n]
            wider[g] = [TupleVariation({"wght": (0, 1, 1)}, shift + [(0, 0), (80 if n else 0, 0), (0, 0), (0, 0)])]
        fb.setupGvar(wider)
    fb.font.flavor = "woff2"
    fb.save(OUT / name)


LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz "
build("variable.woff2", "Test Variable", LETTERS, {"copyright": "Copyright Example Foundry. All rights reserved.", "licenseDescription": "Commercial license required."}, True)
build("icons.woff2", "Test Icons", "\ue001", {"licenseDescription": "This Font Software is licensed under the SIL Open Font License, Version 1.1."}, False)
