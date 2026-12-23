# Copies MOCK_OUT's PNGs into the report at 256 colours: python3 -I src/shrink.py MOCK_OUT reports/ov-2081
# The flat colours are what the owner chooses by, so the 160 most used stay exact and only the rest share.
# An image where more than 1 pixel in 200 would be off by over 12 of 255 in any channel keeps its full colour.
import sys
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context
from pathlib import Path
from PIL import Image, ImageChops

def shrink(job):
    path, to = job
    image = Image.open(path).convert('RGB')
    counts = sorted(image.getcolors(1 << 24), reverse=True)
    exact = [colour for _, colour in counts[:160]]
    rest = [colour for _, colour in counts[160:]]
    if rest:
        strip = Image.new('RGB', (len(rest), 1)); strip.putdata(rest)
        shared = strip.quantize(96, method=Image.Quantize.MEDIANCUT, kmeans=4, dither=0).convert('RGB')
        exact += [colour for _, colour in shared.getcolors()]
    palette = Image.new('P', (1, 1)); palette.putpalette([v for colour in exact for v in colour])
    small = image.quantize(palette=palette, dither=Image.Dither.NONE)
    to.parent.mkdir(parents=True, exist_ok=True); small.save(to, optimize=True)
    r, g, b = ImageChops.difference(image, small.convert('RGB')).split()
    off = ImageChops.lighter(ImageChops.lighter(r, g), b).histogram()
    if sum(off[13:]) <= .005 * sum(off): return 0
    image.save(to, optimize=True)
    return 1

if __name__ == '__main__':
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    jobs = [(p, out / p.relative_to(src)) for p in src.rglob('*.png')]
    with ProcessPoolExecutor(6, mp_context=get_context('fork')) as pool: full = sum(pool.map(shrink, jobs))
    print(f'{len(jobs)} images, {full} kept in full colour')
