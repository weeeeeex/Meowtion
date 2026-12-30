"""Extract a personal page-icon set, outside the project and the executable."""
from base64 import b64encode
from io import BytesIO
from pathlib import Path
import hashlib, json, re, sys
from PIL import Image
from fontTools.ttLib import TTFont

font, destination, *folders = map(Path,sys.argv[1:])
if hashlib.sha256(font.read_bytes()).hexdigest() != 'e37c7af6265ac4a0af6d57bc65e86109a776d9966e8343334557f63da482516f':
    raise SystemExit('Expected the macos-26-20260722-484daf4e CBDT build')
source = (Path(__file__).resolve().parents[1]/'ui/pageIcons.ts').read_text('utf8')
emoji = set(re.findall(r"'([^']+)':'[a-z_-]+'",source))
for folder in folders:
    for page in folder.rglob('*.md'):
        raw=page.read_text('utf-8-sig')[:2048]
        if not raw.startswith('---\n'): continue
        match=re.search(r'^icon: (.+)$',raw.split('\n---\n')[0],re.M)
        if match:
            key=match[1].strip(' \t\'"').replace('\ufe0f','')
            if key and not key.startswith('assets/'): emoji.add(key)

f=TTFont(font)
names=f.getBestCmap()
icons={}
for key in sorted(emoji):
    glyph='_'.join(names.get(ord(c),f'u{ord(c):04X}') for c in key)
    images=[]
    for strike in (2,7):
        data=f['CBDT'].strikeData[strike]
        if glyph not in data: raise SystemExit('Missing: '+ascii(key)+' '+glyph)
        image=Image.open(BytesIO(data[glyph].imageData)).convert('RGBA')
        assert image.getbbox() and image.size==((32,32) if strike==2 else (96,96))
        out=BytesIO()
        image.save(out,'WEBP',quality=95,method=6)
        images.append('data:image/webp;base64,'+b64encode(out.getvalue()).decode('ascii'))
    icons[key]=images
assert len(icons)>=54
destination.write_text(json.dumps(icons,separators=(',',':')),encoding='utf8')
print(len(icons),'icons, 32 + 96 px;',destination.stat().st_size,'bytes')
