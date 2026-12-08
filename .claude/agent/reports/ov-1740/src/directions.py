"""The three directions: tokens (light and dark), layout moves, and the pitch.

Token names are the recommended set (README.md, "Tokens"); each direction only
changes values and a few layout rules, so the pages compare like for like.
"""

COMMON = {
    "font-ui": '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, Roboto, "Helvetica Neue", sans-serif',
    "font-mono": 'ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace',
    "w-regular": "400", "w-medium": "500", "w-strong": "600",
    "sp-1": "4px", "sp-2": "8px", "sp-3": "12px", "sp-4": "16px", "sp-5": "20px", "sp-6": "24px", "sp-8": "32px",
    "r-pill": "999px",
    "dur-1": "90ms", "dur-2": "150ms", "dur-3": "220ms",
    "ease-out": "cubic-bezier(.2, .8, .2, 1)",
    "label-tracking": "0", "label-case": "none",
}

DIRECTIONS = [
    {
        "slug": "a-glacier",
        "letter": "A",
        "name": "Glacier",
        "tagline": "A quiet instrument panel",
        "pitch": "Cool neutral greys with one glacier-teal accent that only marks the next action and live work. "
                 "The page and the orchestrator sit on two raised panels inset from the window, so the chrome "
                 "recedes and the work is what you see. 13 px text, 28 px rows: dense, but never cramped.",
        "recommended": True,
        "why": [
            "Densest direction that still reads comfortably in a long orchestrator conversation (13/20 body).",
            "Inset panels on a tinted window are how current macOS and Windows 11 apps look, so it feels native in Electron with no fake chrome.",
            "Teal is far from today's blue and from the red/amber/green state colours, so 'working' never reads as 'warning'.",
        ],
        "tradeoffs": [
            "Panel-on-window needs care in dark: three surface steps (app, panel, raised) must stay distinct at 1.1:1 or more.",
            "The 8 px gutter costs 16 px of width; under 1100 px the orchestrator pane folds to an overlay (see README, Layout).",
        ],
        "numbers": {"body": "13 / 20", "row": "28 (lists 36)", "radius": "4 · 6 · 8 · 12", "accent": "Glacier teal", "rows": "19"},
        "tokens": {
            "fs-xs": "11px", "fs-sm": "12px", "fs-body": "13px", "fs-mono": "12px", "fs-lg": "15px", "fs-title": "20px", "lh-body": "20px",
            "row-h": "28px", "row-h-list": "36px", "control-h": "28px", "control-h-sm": "24px",
            "page-head-h": "44px", "titlebar-h": "40px", "sidebar-w": "224px", "orch-w": "400px",
            "r-sm": "4px", "r-md": "6px", "r-lg": "8px", "r-xl": "12px", "win-radius": "10px",
        },
        "light": {
            "bg-app": "#ECEEF1", "bg-panel": "#FFFFFF", "bg-raised": "#FFFFFF", "bg-inset": "#F5F6F8",
            "bg-hover": "rgb(20 30 50 / .055)", "bg-selected": "rgb(20 30 50 / .085)",
            "border": "#E2E5E9", "border-strong": "#CDD1D7", "control-edge": "#8A919C",
            "text": "#15181D", "text-muted": "#535A66", "text-faint": "#646B77",
            "accent": "#0E7680", "accent-hover": "#0A6169", "accent-text": "#0B6B74", "accent-soft": "#E0F0F1", "on-accent": "#FFFFFF",
            "ok": "#1F8A55", "ok-text": "#16703F", "ok-soft": "#E1F2E8",
            "warn": "#C27A0E", "warn-text": "#8A5000", "warn-soft": "#FBEED8", "warn-edge": "#EBD1A4",
            "danger": "#C4372C", "focus": "#0E7680", "scrim": "rgb(15 20 30 / .28)",
            "bubble-me": "#EDF0F3", "bubble-me-text": "#15181D",
            "sidebar-bg": "transparent", "sidebar-rule": "transparent", "titlebar-bg": "#ECEEF1", "titlebar-rule": "transparent", "orch-bg": "#FFFFFF",
            "shadow-1": "0 1px 2px rgb(16 24 40 / .05)",
            "shadow-2": "0 4px 12px rgb(16 24 40 / .08), 0 1px 3px rgb(16 24 40 / .06)",
            "shadow-3": "0 16px 48px rgb(16 24 40 / .16), 0 2px 6px rgb(16 24 40 / .08)",
        },
        "dark": {
            "bg-app": "#0C0E11", "bg-panel": "#15181C", "bg-raised": "#1B1F24", "bg-inset": "#111418",
            "bg-hover": "rgb(220 230 245 / .06)", "bg-selected": "rgb(220 230 245 / .095)",
            "border": "#23282E", "border-strong": "#323840", "control-edge": "#646C78",
            "text": "#E4E7EB", "text-muted": "#A0A7B2", "text-faint": "#828995",
            "accent": "#3AB3BC", "accent-hover": "#5CC6CE", "accent-text": "#5CC6CE", "accent-soft": "rgb(58 179 188 / .14)", "on-accent": "#04282B",
            "ok": "#3DBE7C", "ok-text": "#62D497", "ok-soft": "rgb(61 190 124 / .13)",
            "warn": "#E2A33E", "warn-text": "#EDB55A", "warn-soft": "rgb(226 163 62 / .14)", "warn-edge": "rgb(226 163 62 / .35)",
            "danger": "#F0786B", "focus": "#5CC6CE", "scrim": "rgb(0 0 0 / .5)",
            "bubble-me": "#232830", "bubble-me-text": "#E4E7EB",
            "sidebar-bg": "transparent", "sidebar-rule": "transparent", "titlebar-bg": "#0C0E11", "titlebar-rule": "transparent", "orch-bg": "#15181C",
            "shadow-1": "0 1px 2px rgb(0 0 0 / .3)",
            "shadow-2": "0 6px 16px rgb(0 0 0 / .4), 0 0 0 1px rgb(255 255 255 / .03)",
            "shadow-3": "0 20px 60px rgb(0 0 0 / .55), 0 0 0 1px rgb(255 255 255 / .04)",
        },
        "layout": """
.frame { display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr) var(--orch-w); gap: 8px; padding: 0 8px 8px 0; min-height: 0; }
.page, .orch { border: 1px solid var(--border); border-radius: var(--r-lg); box-shadow: var(--shadow-1); overflow: hidden; }
.sidebar { padding-top: var(--sp-1); }
.toast { right: calc(var(--orch-w) + 32px); bottom: 24px; }
""",
        "density": "Comfortable-dense. Sidebar rows 28 px, list rows 36 px, controls 28 px (24 px small). 19 list rows fit in an 800 px window.",
        "motion": "90 ms hover fades, 150 ms popovers and the palette (fade + 4 px lift), 220 ms toasts. One ease-out curve. The working dot breathes every 2.4 s; reduced-motion stops it.",
        "elevation": "Three steps, almost all by surface colour: window (app), panels (1 px border + hairline shadow), popovers and the palette (soft shadow). No shadow is darker than 16% in light.",
        "icons": "Own 16 px line set, 1.5 px stroke, round caps, drawn on a 16 grid. Icons sit in faint grey and pick up the accent only when their row is current.",
    },
    {
        "slug": "b-paper",
        "letter": "B",
        "name": "Paper",
        "tagline": "A warm desk",
        "pitch": "Grows out of today's warm canvas: off-white paper, ink-blue accent, small uppercase labels and "
                 "flush panes divided by rules, like a well-set document. 14 px text and 32 px rows give the most "
                 "room to read, at the cost of fewer rows on screen.",
        "recommended": False,
        "why": [
            "Smallest step from what ships today (same warm family, same blue lineage), so other screens restyled only by tokens change least.",
            "Most readable for long orchestrator replies and for the phone.",
        ],
        "tradeoffs": [
            "Least dense: about 10% fewer rows than A and 25% fewer than C; feels more like a document app than a tool.",
            "Warm off-whites can look yellow next to native window chrome on Windows.",
            "Keeps a blue accent close to the one the owner already called fugly in context.",
        ],
        "numbers": {"body": "14 / 21", "row": "32 (lists 40)", "radius": "5 · 8 · 10 · 14", "accent": "Ink blue", "rows": "17"},
        "tokens": {
            "fs-xs": "11.5px", "fs-sm": "12.5px", "fs-body": "14px", "fs-mono": "12.5px", "fs-lg": "17px", "fs-title": "22px", "lh-body": "21px",
            "row-h": "32px", "row-h-list": "40px", "control-h": "32px", "control-h-sm": "26px",
            "page-head-h": "52px", "titlebar-h": "44px", "sidebar-w": "236px", "orch-w": "420px",
            "r-sm": "5px", "r-md": "8px", "r-lg": "10px", "r-xl": "14px", "win-radius": "10px",
            "label-tracking": ".06em", "label-case": "uppercase",
        },
        "light": {
            "bg-app": "#F1EEE7", "bg-panel": "#FAF8F4", "bg-raised": "#FFFFFF", "bg-inset": "#F3F0EA",
            "bg-hover": "rgb(60 50 30 / .06)", "bg-selected": "rgb(60 50 30 / .09)",
            "border": "#E5E0D6", "border-strong": "#D0C9BC", "control-edge": "#958E80",
            "text": "#23211D", "text-muted": "#5F5A51", "text-faint": "#6E685E",
            "accent": "#3552B0", "accent-hover": "#2B4494", "accent-text": "#3150AA", "accent-soft": "#E8ECF8", "on-accent": "#FFFFFF",
            "ok": "#2E7A50", "ok-text": "#256640", "ok-soft": "#E3F0E6",
            "warn": "#B26A12", "warn-text": "#875006", "warn-soft": "#F7ECD8", "warn-edge": "#E8CFA3",
            "danger": "#B3372B", "focus": "#3552B0", "scrim": "rgb(40 30 10 / .24)",
            "bubble-me": "#E8ECF8", "bubble-me-text": "#22356F",
            "sidebar-bg": "#F1EEE7", "sidebar-rule": "#E5E0D6", "titlebar-bg": "#F1EEE7", "titlebar-rule": "#E5E0D6", "orch-bg": "#FFFFFF",
            "shadow-1": "0 1px 2px rgb(60 45 20 / .06)",
            "shadow-2": "0 6px 18px rgb(60 45 20 / .10)",
            "shadow-3": "0 18px 50px rgb(60 45 20 / .18)",
        },
        "dark": {
            "bg-app": "#161513", "bg-panel": "#1C1B18", "bg-raised": "#24221F", "bg-inset": "#191816",
            "bg-hover": "rgb(255 245 225 / .055)", "bg-selected": "rgb(255 245 225 / .09)",
            "border": "#302E29", "border-strong": "#423F38", "control-edge": "#78726A",
            "text": "#ECE8E0", "text-muted": "#ABA597", "text-faint": "#8E887C",
            "accent": "#9CB0F0", "accent-hover": "#B6C5F5", "accent-text": "#A9BBF3", "accent-soft": "rgb(156 176 240 / .14)", "on-accent": "#17224A",
            "ok": "#7FCB9C", "ok-text": "#93D6AC", "ok-soft": "rgb(127 203 156 / .13)",
            "warn": "#E7B36A", "warn-text": "#EDC17F", "warn-soft": "rgb(231 179 106 / .13)", "warn-edge": "rgb(231 179 106 / .32)",
            "danger": "#F2A094", "focus": "#9CB0F0", "scrim": "rgb(0 0 0 / .5)",
            "bubble-me": "rgb(156 176 240 / .15)", "bubble-me-text": "#DCE4FF",
            "sidebar-bg": "#161513", "sidebar-rule": "#2A2824", "titlebar-bg": "#161513", "titlebar-rule": "#2A2824", "orch-bg": "#1F1E1B",
            "shadow-1": "0 1px 2px rgb(0 0 0 / .3)",
            "shadow-2": "0 6px 18px rgb(0 0 0 / .45)",
            "shadow-3": "0 20px 56px rgb(0 0 0 / .55)",
        },
        "layout": """
.frame { display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr) var(--orch-w); min-height: 0; }
.page-head h1 { font-size: var(--fs-title); }
.group-head { text-transform: uppercase; letter-spacing: .06em; font-size: var(--fs-xs); }
.sb-item[aria-current="page"] { background: var(--bg-raised); box-shadow: var(--shadow-1), 0 0 0 1px var(--border); }
.agents-strip { background: transparent; }
.card { box-shadow: none; }
""",
        "density": "Relaxed. Sidebar rows 32 px, list rows 40 px, controls 32 px. 17 list rows fit in an 800 px window.",
        "motion": "Same three durations as A, slightly slower toasts (240 ms). No lift on popovers: fade only, like paper sliding.",
        "elevation": "Flat panes split by warm rules. Only popovers, the palette and dialogs float; cards in the thread are bordered, not shadowed.",
        "icons": "Same line set at 1.5 px; labels are uppercase small caps-style, so icons carry less of the navigation.",
    },
    {
        "slug": "c-console",
        "letter": "C",
        "name": "Console",
        "tagline": "A tiled workbench",
        "pitch": "Editor-like tiling: flat surfaces split by single lines, a tab strip that puts each agent one key "
                 "away inside the pane, a status bar for the runner and the fleet, and monospace for ids, branches "
                 "and times. Dark-first, with an ember accent. The densest and most keyboard-forward option.",
        "recommended": False,
        "why": [
            "Most rows and most simultaneous context; agent tabs make 'see what agents are doing' one keystroke.",
            "Status bar is a natural home for connection, branch and fleet counts in a desktop app.",
        ],
        "tradeoffs": [
            "Reads as an IDE: cold for the conversational part, and 12.5 px is small for long replies.",
            "Flat tiling gives weak hierarchy in light; the theme is clearly built dark-first.",
            "A status bar and tab strip do not translate to phone; the phone layout diverges most from desktop.",
        ],
        "numbers": {"body": "12.5 / 18", "row": "24 (lists 30)", "radius": "3 · 4 · 5 · 8", "accent": "Ember", "rows": "22"},
        "tokens": {
            "fs-xs": "11px", "fs-sm": "11.5px", "fs-body": "12.5px", "fs-mono": "11.5px", "fs-lg": "14px", "fs-title": "16px", "lh-body": "18px",
            "row-h": "24px", "row-h-list": "30px", "control-h": "26px", "control-h-sm": "22px",
            "page-head-h": "36px", "titlebar-h": "36px", "sidebar-w": "208px", "orch-w": "420px",
            "r-sm": "3px", "r-md": "4px", "r-lg": "5px", "r-xl": "8px", "win-radius": "8px",
            "label-tracking": ".08em", "label-case": "uppercase",
        },
        "light": {
            "bg-app": "#F2F2F0", "bg-panel": "#FBFBFA", "bg-raised": "#FFFFFF", "bg-inset": "#F0F0EE",
            "bg-hover": "rgb(0 0 0 / .045)", "bg-selected": "rgb(0 0 0 / .075)",
            "border": "#E0E0DC", "border-strong": "#CBCBC6", "control-edge": "#8F8F89",
            "text": "#1E1E1C", "text-muted": "#5E5E5A", "text-faint": "#6C6C67",
            "accent": "#B8501A", "accent-hover": "#9C4113", "accent-text": "#A84914", "accent-soft": "#F9E9DF", "on-accent": "#FFFFFF",
            "ok": "#2F7D3B", "ok-text": "#26682F", "ok-soft": "#E3F0E4",
            "warn": "#9C7A00", "warn-text": "#7A5F00", "warn-soft": "#F6EFCF", "warn-edge": "#E2D39A",
            "danger": "#C0352B", "focus": "#B8501A", "scrim": "rgb(0 0 0 / .25)",
            "bubble-me": "#F0F0EE", "bubble-me-text": "#1E1E1C",
            "sidebar-bg": "#F2F2F0", "sidebar-rule": "#E0E0DC", "titlebar-bg": "#F2F2F0", "titlebar-rule": "#E0E0DC", "orch-bg": "#FBFBFA",
            "shadow-1": "0 0 #0000",
            "shadow-2": "0 4px 14px rgb(0 0 0 / .12)",
            "shadow-3": "0 18px 50px rgb(0 0 0 / .2)",
        },
        "dark": {
            "bg-app": "#141414", "bg-panel": "#1B1B1B", "bg-raised": "#232323", "bg-inset": "#171717",
            "bg-hover": "rgb(255 255 255 / .05)", "bg-selected": "rgb(255 255 255 / .085)",
            "border": "#2A2A2A", "border-strong": "#3A3A3A", "control-edge": "#6E6E6A",
            "text": "#D6D6D3", "text-muted": "#9A9A96", "text-faint": "#8A8A85",
            "accent": "#FF8A4C", "accent-hover": "#FFA273", "accent-text": "#FF9A62", "accent-soft": "rgb(255 138 76 / .13)", "on-accent": "#2A1104",
            "ok": "#6CC47C", "ok-text": "#84D292", "ok-soft": "rgb(108 196 124 / .12)",
            "warn": "#E5C547", "warn-text": "#EBD06A", "warn-soft": "rgb(229 197 71 / .12)", "warn-edge": "rgb(229 197 71 / .32)",
            "danger": "#F07A6E", "focus": "#FF9A62", "scrim": "rgb(0 0 0 / .55)",
            "bubble-me": "#202020", "bubble-me-text": "#D6D6D3",
            "sidebar-bg": "#141414", "sidebar-rule": "#2A2A2A", "titlebar-bg": "#141414", "titlebar-rule": "#2A2A2A", "orch-bg": "#1B1B1B",
            "shadow-1": "0 0 #0000",
            "shadow-2": "0 4px 14px rgb(0 0 0 / .45)",
            "shadow-3": "0 18px 50px rgb(0 0 0 / .6)",
        },
        "layout": """
.frame { display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr) var(--orch-w); min-height: 0; }
.win { grid-template-rows: var(--titlebar-h) minmax(0, 1fr) 24px; }
.statusbar { display: flex; align-items: center; gap: var(--sp-4); padding: 0 var(--sp-3); border-top: 1px solid var(--border); background: var(--bg-app); color: var(--text-muted); font: var(--fs-xs) var(--font-mono); }
.statusbar span { display: inline-flex; align-items: center; gap: 6px; }
.statusbar .dot { width: 6px; height: 6px; }
.statusbar .ic { width: 12px; height: 12px; }
.orch-tabs { display: flex; flex: none; height: 32px; border-bottom: 1px solid var(--border); background: var(--bg-app); }
.orch-tabs button { display: inline-flex; align-items: center; gap: 6px; padding: 0 var(--sp-3); border: 0; border-right: 1px solid var(--border); background: none; color: var(--text-muted); font-size: var(--fs-sm); }
.orch-tabs button[aria-selected="true"] { background: var(--bg-panel); color: var(--text); box-shadow: inset 0 1px 0 var(--accent); margin-bottom: -1px; }
.orch-tabs .dot { width: 6px; height: 6px; }
.orch-title { display: none; }
.orch-head { height: 32px; }
.msg.me { align-self: stretch; max-width: none; border-radius: 0; border-left: 2px solid var(--accent); background: var(--bg-inset); }
.card { border-radius: var(--r-md); }
.btn { box-shadow: none; }
.row-title { font-size: var(--fs-body); }
.agents-strip .strip-row b, .sb-meta, .row-time, .card-time, .strip-time { font-family: var(--font-mono); font-size: var(--fs-mono); }
.page-head h1 { font-size: var(--fs-lg); }
.toast { bottom: 36px; }
.win.phone { grid-template-rows: 52px minmax(0, 1fr) auto; }
""",
        "density": "Dense. Sidebar rows 24 px, list rows 30 px, controls 26 px (22 px small). 22 list rows fit in an 800 px window.",
        "motion": "Fastest: 80 ms hovers, 120 ms popovers, no lift. Tabs switch instantly. The working dot is the only thing that moves on its own.",
        "elevation": "Flat. Surfaces split by 1 px lines; no shadow below popovers. Selected tabs join the surface under them.",
        "icons": "Same line set, drawn at 14 px in the status bar; ids, branches and times are monospace instead of iconised.",
    },
]
