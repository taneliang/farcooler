#!/usr/bin/env python3
"""Tiles shots.mjs's pictures (ov-2283), one sheet for each device and look: sheets.py SHOTS OUT"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

shots, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
SCREENS = ['home', 'needs', 'board', 'landings', 'landing-opened', 'plan', 'runner', 'account', 'device', 'activity', 'terminal', 'brief', 'changes', 'ticket-quiet', 'ticket-menu', 'chat',
           'needs-empty', 'board-empty', 'landings-empty', 'home-empty', 'needs-loading', 'board-loading', 'landings-loading', 'plan-loading', 'ticket-loading', 'orchestrator-loading', 'needs-lost', 'board-waits', 'chat-lost', 'welcome']
# How many across, and how wide each is.
SIZES = {'phone': (10, 260), 'duo-folded': (10, 260), 'duo-open': (6, 420), 'ipad-11': (8, 320), 'ipad-13': (6, 420), 'mac': (6, 420)}
font = ImageFont.load_default(15)
for size, (across, width) in SIZES.items():
    for look in ('light', 'dark'):
        first = Image.open(shots / f'{size}-home-{look}.png')
        height = round(first.height * width / first.width)
        down = -(-len(SCREENS) // across)
        sheet = Image.new('RGB', (across * (width + 12) + 12, down * (height + 34) + 12), (128, 128, 128))
        draw = ImageDraw.Draw(sheet)
        for i, screen in enumerate(SCREENS):
            x, y = 12 + i % across * (width + 12), 30 + i // across * (height + 34)
            sheet.paste(Image.open(shots / f'{size}-{screen}-{look}.png').convert('RGB').resize((width, height), Image.LANCZOS), (x, y))
            draw.text((x, y - 21), screen, fill='white', font=font)
        sheet.save(out / f'{size}-{look}.jpg', quality=72, optimize=True)
        print(size, look, sheet.size)
