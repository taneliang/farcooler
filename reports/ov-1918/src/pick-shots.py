"""Copy the screenshots the punch list cites from a full audit run into ../shots/, smaller.

    python3 -I pick-shots.py RUN_DIR

Each is scaled to at most 720 px wide and cut to 128 colours, as ov-1741's report did, so the report stays small.
A crop is (source, box, scale): a part of a screenshot enlarged so a few pixels' misalignment can be seen.
"""
import sys
from pathlib import Path

from PIL import Image

run = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / 'shots'
out.mkdir(exist_ok=True)

WHOLE = [
    'board-mouse-light-1280', 'board-mouse-dark-390', 'board-mouse-light-768', 'first-landing-touch-light-390',
    'needs-open-item-mouse-light-1280', 'needs-open-item-touch-light-390', 'needs-mouse-light-1024',
    'plan-mouse-light-1280', 'plan-touch-light-390',
    'landings-empty-touch-light-390', 'landings-row-open-mouse-light-1280', 'landings-gate-mouse-dark-1280',
    'pane-collapsed-mouse-light-1280', 'pane-composer-focus-mouse-light-768',
    'search-empty-touch-light-390', 'search-query-mouse-light-1280', 'search-no-match-mouse-dark-1280',
    'settings-mouse-light-1280', 'settings-mouse-dark-390', 'runner-sheet-touch-light-390', 'help-keys-mouse-light-1280',
    'ticket-activity-mouse-light-1280', 'ticket-activity-touch-light-390', 'ticket-terminal-mouse-dark-1280',
    'ticket-brief-mouse-light-1280', 'ticket-long-title-mouse-light-390', 'new-terminal-dialog-mouse-dark-1280',
    'terminal-agent-mouse-light-1280', 'terminal-agent-touch-light-390',
    'error-runner-degraded-mouse-light-1280', 'reconnecting-mouse-light-390', 'reconnecting-mouse-light-1280',
    'loading-boot-mouse-light-1280', 'offline-later-mouse-light-390', 'error-runner-gone-reload-mouse-light-1280',
    'signin-make-passkey-mouse-dark-1280', 'signin-make-passkey-mouse-light-390', 'signin-add-runner-mouse-light-1280',
    'signin-enroll-cli-touch-light-390', 'signin-compare-code-mouse-light-390', 'connect-ask-mouse-dark-390',
    'connect-connecting-mouse-light-1280',
]
CROPS = [
    ('rail-768', 'pane-composer-focus-mouse-light-768', (0, 0, 80, 200), 3),
    ('rail-foot-768', 'pane-composer-focus-mouse-light-768', (0, 900, 80, 1024), 3),
    ('rail-1024', 'needs-mouse-light-1024', (0, 0, 80, 200), 3),
    ('tabbar-390', 'plan-touch-light-390', (0, 780, 390, 844), 2),
    ('phone-head-390', 'plan-touch-light-390', (0, 50, 390, 130), 2),
    ('touch-tabs-390', 'first-landing-touch-light-390', (0, 40, 390, 110), 2),
    ('pane-rail-1280', 'pane-collapsed-mouse-light-1280', (1180, 0, 1280, 160), 3),
    ('activity-rows-1280', 'ticket-activity-mouse-light-1280', (240, 630, 810, 740), 2),
    ('landing-row-1280', 'landings-row-open-mouse-light-1280', (232, 55, 816, 150), 2),
    ('pane-seat-1280', 'board-mouse-light-1280', (820, 640, 1272, 790), 2),
]


def small(im, width=720):
    if im.width > width:
        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    return im.convert('RGB').quantize(colors=128, method=Image.Quantize.MEDIANCUT)


for name in WHOLE:
    src = run / f'{name}.png'
    if not src.exists():
        print(f'missing {src.name}')
        continue
    im = Image.open(src)
    # Touch shots are at device scale 2: back to CSS pixels.
    if '-touch-' in name:
        w = int(name.rsplit('-', 1)[1])
        im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    small(im).save(out / f'{name}.png', optimize=True)

for label, name, box, scale in CROPS:
    im = Image.open(run / f'{name}.png')
    if '-touch-' in name:
        w = int(name.rsplit('-', 1)[1])
        im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    part = im.crop(box)
    part = part.resize((part.width * scale, part.height * scale), Image.NEAREST)
    small(part, 900).save(out / f'crop-{label}.png', optimize=True)
print(f'{len(list(out.iterdir()))} files in {out}')
