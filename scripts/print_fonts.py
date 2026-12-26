#!/usr/bin/env python3
"""Makes the fonts of the PDF export: packages/ui/fonts/Print*.woff.

The PDF writer needs TrueType outlines without hinting or substitutions, one
file per style. Inter comes from the npm package inter-ui 4.1.1 (its static
web fonts), JetBrains Mono from JetBrainsMono-Regular.woff2 beside the result.
Both are under the SIL Open Font License, whose texts are in the same folder.

    pip install fonttools brotli
    python3 scripts/print_fonts.py SOURCE.woff2 packages/ui/fonts/PrintInter-Regular.woff
"""
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

LETTERS = (
    "U+0020-007E,U+00A0-024F,U+0259,U+02B0-02FF,U+0300-036F,U+0370-03FF,U+0400-052F,U+1E00-1EFF,"
    "U+2000-206F,U+2070-209F,U+20A0-20CF,U+2100-218F,U+2190-21FF,U+2200-22FF,U+2300-23FF,"
    "U+2500-25FF,U+2600-27BF,U+FB00-FB04"
)
source, out = sys.argv[1:3]
options = subset.Options()
options.layout_features = ["kern", "mark", "mkmk"]
options.hinting = False
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
options.notdef_outline = True
options.glyph_names = False
options.drop_tables += ["GSUB", "STAT", "MVAR", "HVAR", "avar", "meta", "DSIG"]
font = TTFont(source)
assert "glyf" in font, f"{source} has no TrueType outlines"
cut = subset.Subsetter(options)
cut.populate(unicodes=subset.parse_unicodes(LETTERS))
cut.subset(font)
font.flavor = "woff"
font.save(out)
