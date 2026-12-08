"""The mark: Instrument Serif's U over a bar, the wordmark's underline gesture.

Writes three SVGs into OUT_DIR from the real glyph outline, so the icon is the
same letter the header sets rather than whatever serif a browser falls back to.

  icon.svg      app icons (apple-touch, 192, 512): the glyph as drawn
  favicon.svg   tab sizes: strokes thickened, bar heavier. At 16px the U's
                hairline stem is under half a pixel and greys out otherwise.
  maskable.svg  Android adaptive icon: shrunk inside the 80% safe circle

Run through build.sh, which supplies the font and renders the PNGs.
usage: python mark.py InstrumentSerif-Regular.ttf OUT_DIR
"""
import sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen

INK, PAPER = "#0A0B0D", "#F1F3F7"   # --text-1 light / --text-1 dark in tokens.css

font_path, out = sys.argv[1], sys.argv[2]
font = TTFont(font_path)
glyphs = font.getGlyphSet()
U = glyphs[font.getBestCmap()[ord("U")]]
pen, bounds = SVGPathPen(glyphs), BoundsPen(glyphs)
U.draw(pen)
U.draw(bounds)
x0, y0, x1, y1 = bounds.bounds   # font units, y up
PATH = pen.getCommands()


def mark(scale, bar_h, gap, stroke=0, size=512):
    w, h = (x1 - x0) * scale, (y1 - y0) * scale
    top = (size - (h + gap + bar_h)) / 2
    tx = size / 2 - scale * (x0 + x1) / 2
    ty = top + scale * y1
    st = f' stroke="{PAPER}" stroke-width="{stroke / scale:.1f}" stroke-linejoin="round"' if stroke else ""
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}">
  <rect width="{size}" height="{size}" fill="{INK}"/>
  <path transform="matrix({scale} 0 0 {-scale} {tx:.2f} {ty:.2f})" fill="{PAPER}"{st} d="{PATH}"/>
  <rect x="{size / 2 - w / 2:.2f}" y="{top + h + gap:.2f}" width="{w:.2f}" height="{bar_h}" fill="{PAPER}"/>
</svg>
"""


for name, svg in {
    "icon.svg": mark(0.52, 26, 30),
    "favicon.svg": mark(0.56, 40, 30, stroke=14),
    "maskable.svg": mark(0.38, 20, 22),
}.items():
    with open(f"{out}/{name}", "w") as f:
        f.write(svg)
