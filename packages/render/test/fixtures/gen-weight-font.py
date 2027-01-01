# Builds weight-font.woff2, a tiny variable font for tests: every letter is a box whose advance equals the weight
# (units per em 1000), so text at 100px is exactly weight / 10 px wide per letter. Made here, free of any licence.
# Run once: python3 packages/render/test/fixtures/gen-weight-font.py (needs fonttools and brotli).
import os
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib.tables.TupleVariation import TupleVariation

letters = [chr(c) for c in range(ord('a'), ord('z') + 1)]
names = ['.notdef', 'space', *letters]


def box(width):
    pen = TTGlyphPen(None)
    pen.moveTo((0, 0)); pen.lineTo((0, 700)); pen.lineTo((width, 700)); pen.lineTo((width, 0)); pen.closePath()
    return pen.glyph()


fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder(names)
fb.setupCharacterMap({32: 'space', **{ord(c): c for c in letters}})
fb.setupGlyf({n: box(150) if n != 'space' else TTGlyphPen(None).glyph() for n in names})
fb.setupHorizontalMetrics({n: (200, 0) for n in names})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupNameTable({'familyName': 'Lakar Weight Test', 'styleName': 'Regular'})
fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
fb.setupPost()
fb.setupFvar([('wght', 200, 200, 800, 'Weight')], [])
# Box corners 2 and 3, then the phantom advance point, move right by 600 units at weight 800.
axes = {'wght': (0.0, 1.0, 1.0)}
fb.setupGvar({n: [TupleVariation(axes, ([(0, 0), (0, 0), (600, 0), (600, 0)] if n != 'space' else []) + [(0, 0), (600, 0), (0, 0), (0, 0)])] for n in names})
fb.font.flavor = 'woff2'
fb.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'weight-font.woff2'))
