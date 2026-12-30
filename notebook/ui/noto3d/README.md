# Google Noto 3D emoji artwork

Copyright 2022 Google Inc. Distributed under the [SIL Open Font License 1.1](LICENSE).

- Upstream: https://github.com/googlefonts/noto-emoji
- Pinned commit: `3f09871afd5de7289104b2feb6192f5c196af32a`. Font version **3.054**.
- Source: the official `3D/fonts/Noto-3D-128.ttf`; its embedded license and adjacent `3D/fonts/LICENSE` explicitly license this Font Software under OFL-1.1.
- Source font SHA-256: `6f4312a7c02d0c9de88095ee65e320ffe9316d2d8d56e4c515e7181fca5ed439`.
- These are bitmap glyphs extracted from the font, not downloads from the separately documented `3D/png` directory. That directory is used only as a Unicode filename index.
- Highest-resolution sbix PNG glyphs (128px canvas) were extracted with FontTools and encoded as lossless WebP using Pillow. Every decoded RGBA pixel was checked against the original.
- Filenames retain Unicode codepoint names. Five upstream blonde-woman index names with misplaced skin modifiers were corrected to valid Unicode order; one private-use index entry without a font glyph was omitted. Sequence lookup removes U+FE0F consistently; skin tones, flags, keycaps and ZWJ sequences are retained.
- This is a format-converted portion of Font Software under the same OFL, not a newly named font. The original font is not shipped or installed; no runtime network request is needed.
- `PROVENANCE.json` lists exact output hashes and source glyphs.
