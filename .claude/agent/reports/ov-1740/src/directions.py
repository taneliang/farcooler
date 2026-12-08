"""The three directions (v2): tokens (light and dark), layout moves, and the pitch.

Token names are the recommended set (README.md, "Tokens"); each direction only
changes values and a few layout rules, so the pages compare like for like.
critique.md says what changed from v1 and why.
"""

COMMON = {
    "font-ui": '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, Roboto, "Helvetica Neue", sans-serif',
    "font-mono": 'ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace',
    "w-regular": "400", "w-strong": "600",
    "sp-1": "4px", "sp-2": "8px", "sp-3": "12px", "sp-4": "16px", "sp-5": "20px", "sp-6": "24px", "sp-8": "32px",
    "dur-1": "90ms", "dur-2": "150ms", "dur-3": "220ms",
    "ease-out": "cubic-bezier(.2, .8, .2, 1)",
    "head-tracking": "-0.01em",
}

DIRECTIONS = [
    {
        "slug": "a-glacier",
        "letter": "A",
        "name": "Glacier",
        "tagline": "A quiet instrument panel",
        "pitch": "Cool greys, one surface for the work and nothing else raised. The sidebar sits on the window; the board "
                 "and the orchestrator share a single white panel split by one hairline. Colour is reserved: amber and "
                 "green glyphs say what needs you and what landed, and teal appears once, on the action you're being asked "
                 "to take. 13 px text, 36 px rows, a thread set to about 62 characters a line.",
        "recommended": True,
        "why": [
            "It has the clearest hierarchy of the three: one panel, one focal card, one accent fill. The eye lands on the question first.",
            "Densest direction that still reads well in a long conversation (13/20 body, thread measure set to about 62 characters).",
            "A panel inset on a tinted window is how current macOS and Windows 11 apps are built, so it feels native in Electron with no fake chrome.",
        ],
        "tradeoffs": [
            "The panel needs a distinct dark surface step: window #0E1012, panel #16181B, card #1D2024. Checked by eye on two displays, not only by ratio.",
            "The 8 px gutter costs 16 px of width; under 1100 px the orchestrator folds to an overlay (README, Layout).",
        ],
        "numbers": {"body": "13 / 20", "row": "28 (lists 36)", "radius": "6 · 8 · 12 · window 16", "accent": "Glacier teal", "rows": "20"},
        "tokens": {
            "fs-sm": "12px", "fs-body": "13px", "fs-lg": "15px", "fs-mono": "12px", "lh-body": "20px",
            "row-h": "28px", "row-h-list": "36px", "control-h": "28px",
            "page-head-h": "48px", "sidebar-w": "232px", "orch-w": "456px", "id-w": "56px",
            "frame-gap": "8px", "page-pad": "24px", "list-inset": "8px", "thread-pad": "24px", "thread-gap": "20px", "composer-inset": "12px",
            "r-sm": "4px", "r-md": "6px", "r-lg": "8px", "r-xl": "12px", "row-r": "6px", "panel-radius": "8px", "win-radius": "16px",
        },
        "light": {
            "bg-app": "#EDEFF2", "bg-panel": "#FFFFFF", "bg-raised": "#FFFFFF", "bg-card": "#F4F5F7",
            "bg-hover": "rgb(16 24 36 / .045)", "bg-selected": "rgb(16 24 36 / .07)", "bg-pressed": "rgb(16 24 36 / .1)", "bg-on-card": "rgb(16 24 36 / .07)",
            "border": "#E5E7EB", "border-strong": "#D3D7DC", "control-edge": "#8A919C",
            "text": "#15181C", "text-muted": "#545B65", "text-faint": "#656C76",
            "accent": "#0E7480", "accent-hover": "#0A5F69", "accent-text": "#0B6A75", "accent-soft": "rgb(14 116 128 / .16)", "on-accent": "#FFFFFF",
            "ok": "#23895A", "ok-text": "#18703F", "warn": "#C47D12", "warn-text": "#8A5000", "danger": "#C93A2F", "on-status": "#FFFFFF",
            "focus": "#0E7480", "scrim": "rgb(15 20 30 / .24)", "bubble-me": "#F1F3F5",
            "sidebar-bg": "transparent", "sidebar-rule": "transparent", "head-rule": "transparent", "orch-bg": "transparent",
            "composer-edge": "transparent", "traffic": "#D3D7DC", "win-edge": "rgb(16 24 40 / .14)",
            "panel-edge": "0 0 0 1px rgb(16 24 40 / .05), 0 1px 2px rgb(16 24 40 / .05)",
            "shadow-1": "0 1px 2px rgb(16 24 40 / .05)",
            "shadow-2": "0 4px 12px rgb(16 24 40 / .08), 0 0 0 1px rgb(16 24 40 / .06)",
            "shadow-3": "0 16px 48px rgb(16 24 40 / .16), 0 0 0 1px rgb(16 24 40 / .06)",
        },
        "dark": {
            "bg-app": "#0E1012", "bg-panel": "#16181B", "bg-raised": "#1F2226", "bg-card": "#1D2024",
            "bg-hover": "rgb(230 236 245 / .05)", "bg-selected": "rgb(230 236 245 / .08)", "bg-pressed": "rgb(230 236 245 / .11)", "bg-on-card": "rgb(230 236 245 / .08)",
            "border": "#24272B", "border-strong": "#30343A", "control-edge": "#646C78",
            "text": "#E5E7EA", "text-muted": "#A2A8B0", "text-faint": "#80868F",
            "accent": "#3DB0B9", "accent-hover": "#5AC2CA", "accent-text": "#5AC2CA", "accent-soft": "rgb(61 176 185 / .24)", "on-accent": "#04282B",
            "ok": "#3DBE7C", "ok-text": "#62D497", "warn": "#E0A23F", "warn-text": "#EDB55A", "danger": "#EE7A6D", "on-status": "#0E1012",
            "focus": "#5AC2CA", "scrim": "rgb(0 0 0 / .5)", "bubble-me": "#202327",
            "sidebar-bg": "transparent", "sidebar-rule": "transparent", "head-rule": "transparent", "orch-bg": "transparent",
            "composer-edge": "transparent", "traffic": "#2E3237", "win-edge": "rgb(255 255 255 / .1)",
            "panel-edge": "0 0 0 1px rgb(255 255 255 / .04)",
            "shadow-1": "0 1px 2px rgb(0 0 0 / .3)",
            "shadow-2": "0 6px 16px rgb(0 0 0 / .4), 0 0 0 1px rgb(255 255 255 / .05)",
            "shadow-3": "0 20px 60px rgb(0 0 0 / .55), 0 0 0 1px rgb(255 255 255 / .06)",
        },
        "layout": "",
        "density": "Comfortable-dense. Sidebar rows 28 px, list rows 36 px, controls 28 px. About 20 list rows fit in an 800 px window.",
        "motion": "90 ms hover fades, 150 ms for the palette and popovers (fade and a 4 px drop), 220 ms for toasts. One ease-out curve. Nothing moves on its own: no pulsing dots, no typing indicator. Reduced motion turns all of it off.",
        "elevation": "Two surfaces and one float. The window, the panel (white in light; one step up in dark, edged by a hairline), and popovers and the palette, which are the only things with a real shadow. Cards in the thread are a fill, not a border or a shadow.",
        "icons": "Lucide (ISC), 16 px, 2 px stroke on its 24 px grid. Icons are faint grey and darken with their row; they never take the accent. Status is drawn as glyphs on the same 16 px box: ring, filling ring, ring with a centre, filled disc.",
    },
    {
        "slug": "b-paper",
        "letter": "B",
        "name": "Paper",
        "tagline": "A warm desk",
        "pitch": "Grows out of today's warm canvas: off-white paper, flush panes divided by fine rules, an ink-blue accent "
                 "used once. The orchestrator sits on the whitest sheet so the conversation reads as the page you're on. "
                 "14 px text and 40 px rows give the most room to read, at the cost of fewer rows on screen.",
        "recommended": False,
        "why": [
            "Smallest step from what ships today (same warm family), so other screens restyled only by tokens change least.",
            "Most readable for long orchestrator replies and on the phone.",
        ],
        "tradeoffs": [
            "Least dense: about 10% fewer rows than A and 30% fewer than C; feels more like a document app than a tool.",
            "Warm off-whites can look yellow beside native window chrome on Windows.",
            "Rules do the separating, so it has more lines than A by design: five against A's one.",
        ],
        "numbers": {"body": "14 / 22", "row": "32 (lists 40)", "radius": "6 · 8 · 12 · window 12", "accent": "Ink blue", "rows": "18"},
        "tokens": {
            "fs-sm": "12px", "fs-body": "14px", "fs-lg": "17px", "fs-mono": "12.5px", "lh-body": "22px",
            "row-h": "32px", "row-h-list": "40px", "control-h": "32px",
            "page-head-h": "56px", "sidebar-w": "240px", "orch-w": "480px", "id-w": "64px",
            "frame-gap": "0px", "page-pad": "24px", "list-inset": "0px", "thread-pad": "24px", "thread-gap": "16px", "composer-inset": "12px",
            "r-sm": "4px", "r-md": "6px", "r-lg": "8px", "r-xl": "12px", "row-r": "0px", "panel-radius": "0px", "win-radius": "12px",
            "dur-3": "240ms",
        },
        "light": {
            "bg-app": "#F2EFE9", "bg-panel": "#FBFAF7", "bg-raised": "#FFFFFF", "bg-card": "#F4F1EB",
            "bg-hover": "rgb(60 50 30 / .05)", "bg-selected": "rgb(60 50 30 / .08)", "bg-pressed": "rgb(60 50 30 / .11)", "bg-on-card": "rgb(60 50 30 / .08)",
            "border": "#E6E1D8", "border-strong": "#D2CBBE", "control-edge": "#958E80",
            "text": "#24211C", "text-muted": "#5F5A51", "text-faint": "#6B655B",
            "accent": "#3552B0", "accent-hover": "#2B4494", "accent-text": "#3150AA", "accent-soft": "rgb(53 82 176 / .16)", "on-accent": "#FFFFFF",
            "ok": "#2E7A50", "ok-text": "#256640", "warn": "#B26A12", "warn-text": "#875006", "danger": "#B3372B", "on-status": "#FFFFFF",
            "focus": "#3552B0", "scrim": "rgb(40 30 10 / .22)", "bubble-me": "#F1EEE7",
            "sidebar-bg": "#F2EFE9", "sidebar-rule": "#E6E1D8", "head-rule": "#E6E1D8", "orch-bg": "#FFFFFF",
            "composer-edge": "#E6E1D8", "traffic": "#D8D2C6", "win-edge": "rgb(60 45 20 / .16)",
            "panel-edge": "none",
            "shadow-1": "0 1px 2px rgb(60 45 20 / .06)",
            "shadow-2": "0 6px 18px rgb(60 45 20 / .10)",
            "shadow-3": "0 18px 50px rgb(60 45 20 / .18)",
        },
        "dark": {
            "bg-app": "#161513", "bg-panel": "#1B1A18", "bg-raised": "#262421", "bg-card": "#252320",
            "bg-hover": "rgb(255 245 225 / .05)", "bg-selected": "rgb(255 245 225 / .08)", "bg-pressed": "rgb(255 245 225 / .11)", "bg-on-card": "rgb(255 245 225 / .08)",
            "border": "#2C2A26", "border-strong": "#3D3A34", "control-edge": "#78726A",
            "text": "#ECE8E0", "text-muted": "#ABA597", "text-faint": "#8C867A",
            "accent": "#9CB0F0", "accent-hover": "#B6C5F5", "accent-text": "#A9BBF3", "accent-soft": "rgb(156 176 240 / .22)", "on-accent": "#17224A",
            "ok": "#7FCB9C", "ok-text": "#93D6AC", "warn": "#E7B36A", "warn-text": "#EDC17F", "danger": "#F2A094", "on-status": "#161513",
            "focus": "#9CB0F0", "scrim": "rgb(0 0 0 / .5)", "bubble-me": "#262421",
            "sidebar-bg": "#161513", "sidebar-rule": "#2C2A26", "head-rule": "#2C2A26", "orch-bg": "#1F1E1B",
            "composer-edge": "#2C2A26", "traffic": "#35322D", "win-edge": "rgb(255 245 225 / .1)",
            "panel-edge": "none",
            "shadow-1": "0 1px 2px rgb(0 0 0 / .3)",
            "shadow-2": "0 6px 18px rgb(0 0 0 / .45)",
            "shadow-3": "0 20px 56px rgb(0 0 0 / .55)",
        },
        "layout": """
.question { background: var(--bg-panel); box-shadow: inset 0 0 0 1px var(--border); }
""",
        "density": "Relaxed. Sidebar rows 32 px, list rows 40 px, controls 32 px. About 18 list rows fit in an 800 px window.",
        "motion": "Same durations as A, toasts at 240 ms. Popovers fade without moving, like a sheet laid down.",
        "elevation": "Flat panes split by warm rules. Only popovers, the palette and dialogs float. The question card is the one outlined thing in the thread.",
        "icons": "Lucide (ISC) at 16 px, as in A. Labels are sentence case, the same weight as A: no small caps or tracked capitals.",
    },
    {
        "slug": "c-console",
        "letter": "C",
        "name": "Console",
        "tagline": "A tiled workbench",
        "pitch": "Editor-like tiling: flat surfaces split by single lines, a tab per agent inside the orchestrator pane "
                 "(so the sidebar drops its Agents list), a status bar for the runner and the fleet, and monospace for ids. "
                 "Dark-first, with an ember accent used once. The densest and most keyboard-forward option.",
        "recommended": False,
        "why": [
            "Most rows and most context at once; agent tabs put each agent one keystroke away in the pane.",
            "The status bar is a natural home for connection and branch in a desktop app.",
        ],
        "tradeoffs": [
            "Reads as an IDE: cold for the conversational part, and 12.5 px is small for long replies.",
            "Flat tiling gives weaker hierarchy in light; the theme is clearly built dark-first.",
            "The status bar and tab strip don't translate to phone; the phone layout diverges most from desktop.",
        ],
        "numbers": {"body": "12.5 / 18", "row": "24 (lists 28)", "radius": "4 · 6 · 8 · window 10", "accent": "Ember", "rows": "26"},
        "tokens": {
            "fs-sm": "11.5px", "fs-body": "12.5px", "fs-lg": "14px", "fs-mono": "11.5px", "lh-body": "18px",
            "row-h": "24px", "row-h-list": "28px", "control-h": "24px",
            "page-head-h": "36px", "sidebar-w": "208px", "orch-w": "440px", "id-w": "56px",
            "frame-gap": "0px", "page-pad": "16px", "list-inset": "0px", "thread-pad": "16px", "thread-gap": "16px", "composer-inset": "8px",
            "r-sm": "2px", "r-md": "4px", "r-lg": "6px", "r-xl": "8px", "row-r": "0px", "panel-radius": "0px", "win-radius": "10px",
            "dur-1": "80ms", "dur-2": "120ms", "dur-3": "180ms",
        },
        "light": {
            "bg-app": "#F2F2F0", "bg-panel": "#FBFBFA", "bg-raised": "#FFFFFF", "bg-card": "#F2F2F0",
            "bg-hover": "rgb(0 0 0 / .04)", "bg-selected": "rgb(0 0 0 / .07)", "bg-pressed": "rgb(0 0 0 / .1)", "bg-on-card": "rgb(0 0 0 / .07)",
            "border": "#E0E0DC", "border-strong": "#CBCBC6", "control-edge": "#8F8F89",
            "text": "#1E1E1C", "text-muted": "#5E5E5A", "text-faint": "#6A6A65",
            "accent": "#B8501A", "accent-hover": "#9C4113", "accent-text": "#A84914", "accent-soft": "rgb(184 80 26 / .16)", "on-accent": "#FFFFFF",
            "ok": "#2F7D3B", "ok-text": "#26682F", "warn": "#9C7A00", "warn-text": "#7A5F00", "danger": "#C0352B", "on-status": "#FFFFFF",
            "focus": "#B8501A", "scrim": "rgb(0 0 0 / .25)", "bubble-me": "#F0F0EE",
            "sidebar-bg": "#F2F2F0", "sidebar-rule": "#E0E0DC", "head-rule": "#E0E0DC", "orch-bg": "#FBFBFA",
            "composer-edge": "#E0E0DC", "traffic": "#D4D4D0", "win-edge": "rgb(0 0 0 / .16)",
            "panel-edge": "none",
            "shadow-1": "0 0 #0000",
            "shadow-2": "0 4px 14px rgb(0 0 0 / .12)",
            "shadow-3": "0 18px 50px rgb(0 0 0 / .2)",
        },
        "dark": {
            "bg-app": "#141414", "bg-panel": "#1A1A1A", "bg-raised": "#242424", "bg-card": "#212121",
            "bg-hover": "rgb(255 255 255 / .045)", "bg-selected": "rgb(255 255 255 / .08)", "bg-pressed": "rgb(255 255 255 / .11)", "bg-on-card": "rgb(255 255 255 / .08)",
            "border": "#292929", "border-strong": "#383838", "control-edge": "#6E6E6A",
            "text": "#D8D8D5", "text-muted": "#9C9C98", "text-faint": "#858581",
            "accent": "#FF8A4C", "accent-hover": "#FFA273", "accent-text": "#FF9A62", "accent-soft": "rgb(255 138 76 / .22)", "on-accent": "#2A1104",
            "ok": "#6CC47C", "ok-text": "#84D292", "warn": "#E5C547", "warn-text": "#EBD06A", "danger": "#F07A6E", "on-status": "#141414",
            "focus": "#FF9A62", "scrim": "rgb(0 0 0 / .55)", "bubble-me": "#222222",
            "sidebar-bg": "#141414", "sidebar-rule": "#292929", "head-rule": "#292929", "orch-bg": "#1A1A1A",
            "composer-edge": "#292929", "traffic": "#333333", "win-edge": "rgb(255 255 255 / .1)",
            "panel-edge": "none",
            "shadow-1": "0 0 #0000",
            "shadow-2": "0 4px 14px rgb(0 0 0 / .45)",
            "shadow-3": "0 18px 50px rgb(0 0 0 / .6)",
        },
        "layout": """
.win { grid-template-rows: minmax(0, 1fr) 24px; }
.sidebar { grid-row: 1; }
.sb-agents { display: none; }
.win:not(.phone) .sb-foot .sb-item { display: none; }
.sb-foot .icon-btn { margin-left: calc(var(--sp-2) - (var(--control-h) - 16px) / 2); }
.win:not(.phone) .statusbar { grid-column: 1 / -1; display: flex; align-items: center; gap: var(--sp-4); padding: 0 var(--sp-4); border-top: 1px solid var(--border); color: var(--text-faint); font-size: var(--fs-sm); }
.statusbar span { display: inline-flex; align-items: center; gap: 6px; }
.statusbar .ic { width: 12px; height: 12px; }
.win:not(.phone) .orch-head { display: none; }
.win:not(.phone) .orch-tabs { display: flex; flex: none; height: var(--page-head-h); border-bottom: 1px solid var(--border); background: var(--bg-app); }
.orch-tabs button { display: inline-flex; align-items: center; gap: var(--sp-2); padding: 0 var(--sp-3) 0 var(--thread-pad); border: 0; border-right: 1px solid var(--border); background: none; color: var(--text-muted); }
.orch-tabs button + button { padding-left: var(--sp-3); }
.orch-tabs button .ic { color: var(--text-faint); }
.orch-tabs button[aria-selected="true"] { background: var(--orch-bg); color: var(--text); margin-bottom: -1px; }
.question { margin: 0; border-radius: var(--r-lg); box-shadow: inset 0 0 0 1px var(--border); background: var(--bg-panel); }
.msg.me { border-radius: var(--r-lg); }
.ref, .event-sub, time { font-family: var(--font-mono); font-size: var(--fs-mono); }
""",
        "density": "Dense. Sidebar rows 24 px, list rows 28 px, controls 24 px. About 26 list rows fit in an 800 px window.",
        "motion": "Fastest: 80 ms hovers, 120 ms popovers, no movement. Tabs switch instantly. Nothing moves on its own.",
        "elevation": "Flat. Surfaces split by 1 px lines; only popovers have a shadow. The selected tab joins the surface under it.",
        "icons": "Lucide (ISC) at 16 px, 12 px in the status bar. Ids, refs and times are monospace instead of iconised.",
    },
]
