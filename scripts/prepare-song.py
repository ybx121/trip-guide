"""Prepare the Adobe CFF derivative by renaming it and trimming the glyph tables."""

import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

font = TTFont(sys.argv[1])
for record in font["name"].names:
    if record.nameID in (1, 3, 4, 6, 16, 18, 20, 21, 25):
        name = record.toUnicode()
        renamed = (name.replace("Source Han Serif SC", "Trip Guide Song")
                   .replace("SourceHanSerifSC", "TripGuideSong")
                   .replace("思源宋体", "旅行宋体"))
        record.string = renamed.encode(record.getEncoding())

cff = font["CFF "].cff
cff.fontNames = [name.replace("SourceHanSerifSC", "TripGuideSong") for name in cff.fontNames]
for top in cff.topDictIndex:
    for key in ("FamilyName", "FullName", "FontName"):
        value = getattr(top, key, None)
        if value:
            setattr(top, key, value.replace("Source Han Serif SC", "Trip Guide Song")
                    .replace("SourceHanSerifSC", "TripGuideSong"))
options = subset.Options()
options.name_IDs = ["*"]
subsetter = subset.Subsetter(options=options)
subsetter.populate(text=Path(sys.argv[3]).read_text(encoding="utf-8"))
subsetter.subset(font)
font.save(sys.argv[2])
