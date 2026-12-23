# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

"""Generate every Arni Code icon from the Arni star in the Arni Code blue.

The star is the shared Arni mark. Arni is violet, Arni Code is blue.
Run from anywhere: python scripts/generate-brand-icons.py (requires Pillow).
"""

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
TOP = (0x2F, 0xB4, 0xFF)
BOTTOM = (0x0B, 0x4F, 0xE8)
OUTER = [(100, 1.5), (118.94, 54.27), (167.18, 32.82), (145.73, 81.06), (198.5, 100), (145.73, 118.94), (167.18, 167.18), (118.94, 145.73),
         (100, 198.5), (81.06, 145.73), (32.82, 167.18), (54.27, 118.94), (1.5, 100), (54.27, 81.06), (32.82, 32.82), (81.06, 54.27)]
INNER = [(87.63, 87.63), (62, 100), (87.63, 112.37), (100, 138), (112.37, 112.37), (138, 100), (112.37, 87.63), (100, 62)]


def star(size, padding=0.0):
    """The star on transparency; padding is a fraction of the size on each side."""
    scale = 8 if size <= 256 else 4
    big = size * scale
    side = big * (1 - 2 * padding)
    offset = big * padding
    mask = Image.new('L', (big, big), 0)
    draw = ImageDraw.Draw(mask)
    draw.polygon([(offset + x * side / 200, offset + y * side / 200) for x, y in OUTER], fill=255)
    draw.polygon([(offset + x * side / 200, offset + y * side / 200) for x, y in INNER], fill=0)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)
    # Same axis as the violet star: (70, 0) to (130, 200) on the 200-unit canvas.
    ramp = Image.new('L', (size, size))
    ramp.putdata([
        max(0, min(255, round(255 * (((x + .5) * 200 / size - 70) * 60 + ((y + .5) * 200 / size) * 200) / (60 ** 2 + 200 ** 2))))
        for y in range(size) for x in range(size)
    ])
    bands = [ramp.point([round(a + (b - a) * i / 255) for i in range(256)]) for a, b in zip(TOP, BOTTOM)]
    return Image.merge('RGBA', (*bands, mask))


def tile(size, inset=0.0, radius=0.225, padding=0.16):
    """The star on a white rounded tile, for places that expect a filled icon."""
    scale = 4
    big = size * scale
    edge = big * inset
    mask = Image.new('L', (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle((edge, edge, big - 1 - edge, big - 1 - edge), (big - 2 * edge) * radius, fill=255)
    image = Image.new('RGBA', (size, size), (255, 255, 255, 0))
    image.putalpha(mask.resize((size, size), Image.Resampling.LANCZOS))
    image.alpha_composite(star(size, inset + padding * (1 - 2 * inset)))
    return image


def on_white(width, height, mark):
    image = Image.new('RGB', (width, height), 'white')
    glyph = star(mark)
    image.paste(glyph, ((width - mark) // 2, (height - mark) // 2), glyph)
    return image


def write_ico(path, sizes):
    frames = [star(size) for size in sizes]
    frames[-1].save(path, format='ICO', sizes=[(size, size) for size in sizes], append_images=frames[:-1])


def write_svg(path):
    def points(polygon):
        return 'M' + ' L'.join(f'{x:g} {y:g}' for x, y in polygon) + ' Z'
    top, bottom = ('#%02X%02X%02X' % color for color in (TOP, BOTTOM))
    path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><linearGradient id="g" x1="70" y1="0" x2="130" y2="200" '
        f'gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="{top}"/><stop offset="1" stop-color="{bottom}"/></linearGradient></defs>'
        f'<path fill="url(#g)" fill-rule="evenodd" d="{points(OUTER)} {points(INNER)}"/></svg>\n', encoding='utf-8', newline='\n')


def write_xpm(path):
    image = star(256)
    alpha = image.getchannel('A').point(lambda value: 255 if value >= 128 else 0)
    colors = image.convert('RGB').quantize(64)
    palette = colors.getpalette()
    used = sorted(set(colors.getdata()))
    key = {index: f'{chr(65 + n // 26)}{chr(65 + n % 26)}' for n, index in enumerate(used)}
    rows = ['"256 256 %d 2"' % (len(used) + 1), '"   c None"']
    rows += ['"%s c #%02x%02x%02x"' % (key[i], *palette[i * 3:i * 3 + 3]) for i in used]
    pixels, opaque = colors.load(), alpha.load()
    rows += ['"' + ''.join(key[pixels[x, y]] if opaque[x, y] else '  ' for x in range(256)) + '"' for y in range(256)]
    path.write_text('/* XPM */\nstatic char * code_xpm[] = {\n' + ',\n'.join(rows) + '};\n', encoding='ascii', newline='\n')


def main():
    resources = ROOT / 'resources'
    win32 = resources / 'win32'
    write_ico(win32 / 'code.ico', (16, 20, 24, 32, 40, 48, 64, 128, 256))
    write_ico(resources / 'server/favicon.ico', (16, 24, 32, 48, 64, 128, 256))
    star(150, 0.2).save(win32 / 'code_150x150.png')
    star(70, 0.12).save(win32 / 'code_70x70.png')
    star(512).save(resources / 'linux/code.png')
    write_xpm(resources / 'linux/rpm/code.xpm')
    for size in (192, 512):
        tile(size).save(resources / f'server/code-{size}.png')
    # macOS icons sit on a tile inset from the canvas.
    tile(1024, inset=0.098).save(resources / 'darwin/code.icns')
    for path in win32.glob('inno-*.bmp'):
        with Image.open(path) as current:
            width, height = current.size
        big = path.name.startswith('inno-big')
        on_white(width, height, round(width * (0.62 if big else 0.8))).save(path)
    for name in ('resources/win32/arni-code.svg', 'src/vs/workbench/browser/media/code-icon.svg',
                 'src/vs/sessions/browser/media/sessions-logo-dark.svg', 'src/vs/sessions/browser/media/sessions-logo-light.svg'):
        write_svg(ROOT / name)
    star(1024).save(ROOT / 'arni-code-icon-1024.png')
    tile(1024, radius=0).convert('RGB').save(ROOT / 'arni-code-icon-1024.jpg', quality=95)


if __name__ == '__main__':
    main()
