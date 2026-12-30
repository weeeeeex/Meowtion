"""Run `python cat.py` with Pillow. Add `--preview file.png` for a dark size proof."""
from argparse import ArgumentParser
from io import BytesIO
from pathlib import Path
from struct import pack

from PIL import Image, ImageDraw, ImageOps


FOLDER = Path(__file__).resolve().parent
SIZES = (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
DISC_RADIUS = 0.48

# The master uses the plain face in ui/Mascot.tsx on a 100-unit square.
# For each small Windows scale, work directly in physical pixels. Keep a row
# of white between the whiskers and leave room above them for the eyes.
# Grid: stroke, left eye (x, y, radius), upper whisker, lower whisker.
MASTER = (3.8, (35, 40, 4.7),
          ((27, 47), (17.5, 44.5), (8, 44.5)),
          ((27, 53), (18, 53.5), (9, 56.5)))
TRAY = {
    16: (1.08, (5.5, 5.5, 0.95),
         ((3.9, 7.7), (2.9, 7.25), (1.85, 7.25)),
         ((3.9, 9.3), (3, 9.35), (2, 9.8))),
    20: (1.16, (7, 7, 1.08),
         ((5, 9.65), (3.55, 9.25), (2.1, 9.25)),
         ((5, 11.35), (3.65, 11.45), (2.3, 11.85))),
    24: (1.28, (8.5, 9, 1.28),
         ((6.25, 11.2), (4.35, 10.55), (2.45, 10.55)),
         ((6.25, 13.1), (4.45, 13.2), (2.65, 13.9))),
    32: (1.5, (11, 12.5, 1.65),
         ((8.5, 14.95), (5.75, 14.15), (3, 14.15)),
         ((8.5, 17.15), (5.9, 17.45), (3.3, 18.8))),
}

# Nose top, width scale, lip height, half width and curve depth. Extra
# depth keeps the two arcs distinct when each is only two pixels wide.
MUZZLE = {16: (7.0, 0.235, 9.45, 2.3, 1.13),
          20: (9.0, 0.28, 12.2, 2.55, 1.28),
          24: (11.0, 0.3, 14.3, 2.95, 1.3),
          32: (15.0, 0.34, 18.7, 3.25, 1.35)}


def face(size):
    """Return circles and Bézier paths for both the SVG and the rasterizer."""
    grid = size if size in TRAY else 100
    stroke, (x, y, r), upper, lower = TRAY.get(size, MASTER)
    if 32 < size < 64:
        stroke, r = 4.2, 4.9
    eyes = [(x, y, r), (grid - x, y, r)]
    cx = grid / 2
    top, scale, lip_y, half, depth = MUZZLE.get(size, (47.225, 1, 58.5, 9, 3.375))

    def nose_point(x, y):
        return cx + (x - 50) * scale, top + (y - 47.225) * scale

    # A zero stroke denotes a closed fill.
    nose = nose_point(44, 48.5)
    paths = [(0, nose, [
        (nose_point(44, 46.8), nose_point(56, 46.8), nose_point(56, 48.5)),
        (nose_point(56, 49.8), nose_point(51.5, 54.5), nose_point(50, 54.5)),
        (nose_point(48.5, 54.5), nose_point(44, 49.8), nose),
    ])]
    # On even pixel grids the stem straddles two columns. Widen it and
    # lift the junction so the smile still has a visible central notch.
    tiny = size <= 24
    lip = (cx, lip_y - 0.55 if tiny else lip_y)
    paths.append((max(stroke, 1.55), nose_point(50, 54), [(lip,)]))
    for sign in (-1, 1):
        tangent = cx + sign * half * 0.25 if tiny else cx
        paths.append((stroke, lip, [((tangent, lip_y + depth * 4 / 3.375),
                                     (cx + sign * half * 6.5 / 9, lip_y + depth * 5 / 3.375),
                                     (cx + sign * half, lip_y))]))
        for curve in (upper, lower):
            a, b, c = [(px if sign == -1 else grid - px, py) for px, py in curve]
            paths.append((stroke, a, [(b, c)]))
    return grid, eyes, paths


def svg():
    grid, eyes, paths = face(256)
    lines = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {grid} {grid}" width="256" height="256">',
             f'  <circle cx="50" cy="50" r="{grid * DISC_RADIUS:g}" fill="#fff"/>',
             '  <g fill="#000" stroke-linecap="round" stroke-linejoin="round">']
    for x, y, r in eyes:
        lines.append(f'    <circle cx="{x:g}" cy="{y:g}" r="{r:g}"/>')
    for stroke, start, segments in paths:
        d = 'M%g %g' % start
        for segment in segments:
            d += ' ' + 'LQC'[len(segment) - 1] + ' '.join('%g %g' % p for p in segment)
        attrs = f' fill="none" stroke="#000" stroke-width="{stroke:g}"' if stroke else ''
        lines.append(f'    <path{attrs} d="{d if stroke else d + " Z"}"/>')
    return '\n'.join(lines + ['  </g>', '</svg>', ''])


def bezier(points, t):
    while len(points) > 1:
        points = [((1 - t) * ax + t * bx, (1 - t) * ay + t * by)
                  for (ax, ay), (bx, by) in zip(points, points[1:])]
    return points[0]


def draw_icon(size):
    grid, eyes, paths = face(size)
    width = size * min(64, 4096 // size)
    scale = width / grid
    bounds = (size, size)
    # Average coverage separately for the disc: no filter halo in transparent pixels.
    alpha = Image.new('L', (width, width))
    pad = round(width * (0.5 - DISC_RADIUS))
    ImageDraw.Draw(alpha).ellipse((pad, pad, width - pad - 1, width - pad - 1), 255)
    alpha = alpha.resize(bounds, Image.Resampling.BOX)
    ink = Image.new('L', (width, width), 255)
    pen = ImageDraw.Draw(ink)

    def point(x, y):
        return round(x * scale - 0.5), round(y * scale - 0.5)

    def dot(x, y, radius):
        pen.ellipse((round((x - radius) * scale), round((y - radius) * scale),
                     round((x + radius) * scale) - 1, round((y + radius) * scale) - 1), 0)

    for eye in eyes:
        dot(*eye)
    for stroke, start, segments in paths:
        points = [point(*start)]
        anchor = start
        for segment in segments:
            steps = 1 if len(segment) == 1 else 64
            points.extend(point(*bezier((anchor, *segment), i / steps)) for i in range(1, steps + 1))
            anchor = segment[-1]
        if stroke:
            pen.line(points, fill=0, width=round(stroke * scale), joint='curve')
            dot(*start, stroke / 2)
            dot(*anchor, stroke / 2)
        else:
            pen.polygon(points, fill=0)
    ink = ink.resize(bounds, Image.Resampling.LANCZOS)
    # Average away subpixel rounding differences between mirrored strokes.
    ink = Image.blend(ink, ImageOps.mirror(ink), 0.5)
    return Image.merge('RGBA', (ink, ink, ink, alpha))


def proof(images, path):
    sheet = Image.new('RGB', (944, 508), '#1c1c1e')
    pen = ImageDraw.Draw(sheet)

    def place(size, cx, cy, zoom=1):
        icon = images[size]
        side = size * zoom
        if zoom > 1:
            icon = icon.resize((side, side), Image.Resampling.NEAREST)
        sheet.paste(icon, (cx - side // 2, cy - side // 2), icon)

    for x, size in zip((44, 108, 176, 252, 337, 432, 544, 684, 846), SIZES):
        place(size, x, 88)
        pen.text((x - 9, 168), str(size), '#d9d8d5')
    pen.line((24, 204, 920, 204), '#38383a')
    for x, size in zip((88, 230, 390, 566), TRAY):
        place(size, x, 351, 6)
        pen.text((x - 22, 469), f'{size} / 6x', '#d9d8d5')
    place(256, 797, 343)
    pen.text((788, 469), '256', '#d9d8d5')
    sheet.save(path)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--preview', type=Path)
    args = parser.parse_args()
    images = {size: draw_icon(size) for size in SIZES}
    (FOLDER / 'cat.svg').write_text(svg(), encoding='utf-8', newline='\n')
    # Write the PNG payloads directly so the ICO retains every optical size.
    directory = bytearray(pack('<HHH', 0, 1, len(SIZES)))
    payload = bytearray()
    # Tauri decodes only entry zero for the live window. Explorer selects the
    # closest size from the entire directory, including the hand-tuned 16 px cat.
    for size, image in reversed(images.items()):
        stream = BytesIO()
        image.save(stream, format='PNG')
        data = stream.getvalue()
        if size in TRAY:
            (FOLDER / f'tray{size}.png').write_bytes(data)
        if size == 256:
            (FOLDER / 'icon.png').write_bytes(data)
        offset = 6 + len(SIZES) * 16 + len(payload)
        directory.extend(pack('<BBBBHHII', size % 256, size % 256, 0, 0, 1, 32, len(data), offset))
        payload.extend(data)
    (FOLDER / 'icon.ico').write_bytes(directory + payload)
    with Image.open(FOLDER / 'icon.ico') as ico:
        assert ico.ico.sizes() == {image.size for image in images.values()}
        for image in images.values():
            assert ico.ico.getimage(image.size).tobytes() == image.tobytes()
            assert image.getpixel((0, 0))[3] == 0
            assert image.getpixel((image.width // 2, image.height // 6)) == (255, 255, 255, 255)
    print('Verified ICO frames:', *SIZES)
    if args.preview:
        proof(images, args.preview)


if __name__ == '__main__':
    main()
