#!/usr/bin/env python3
"""Builds the ov-1751 layout pages next to this folder, from ov-1746's Glacier system.

Run: python3 -I src/build.py (from anywhere). No network, no dependencies.
Reads ov-1746's tokens, components and icons from ../../ov-1740/src and adds only
layouts.css, the extra icons and the three tokens README.md names. It also writes
the per-screen specs into README.md between the screens markers.
"""

import html
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent
V2 = OUT.parent / "ov-1740" / "src"
sys.path.insert(0, str(HERE))
sys.path.insert(1, str(V2))

import importlib.util  # noqa: E402

_spec = importlib.util.spec_from_file_location("v2build", V2 / "build.py")
v2 = importlib.util.module_from_spec(_spec)  # ov-1746's build: token_css, THEME_JS, CHROME_CSS
_spec.loader.exec_module(v2)
from directions import DIRECTIONS  # noqa: E402
import markup as m  # noqa: E402
from specs import SCREENS  # noqa: E402

GLACIER = next(d for d in DIRECTIONS if d["slug"] == "a-glacier")
BASE = (V2 / "base.css").read_text()
LAYOUTS = (HERE / "layouts.css").read_text()
ICONS = (V2 / "icons.svg").read_text().replace("</svg>", (HERE / "icons-extra.svg").read_text() + "</svg>")

# The tokens this ticket found missing (README, "Tokens this needed"). The terminal
# values are today's (services/web/src/client/tokens.css), kept dark in both themes.
ADDED = """
:root {
  --sidebar-rail-w: 72px;
  --pane-rail-w: 48px;
  --terminal: #151b1c;
  --terminal-text: #e1e9e3;
  --terminal-positive: #98dfb0;
}
"""


def icons(text):
    return re.sub(r"\[\[([a-z0-9-]+)\]\]", lambda mm: f'<svg class="ic" aria-hidden="true"><use href="#i-{mm.group(1)}"/></svg>', text)


PAGE_CSS = """
.wrap { max-width: 1360px; }
.frames { display: grid; gap: 40px; margin-top: 32px; }
figure { margin: 0; }
figcaption { margin: 0 0 12px; max-width: 80ch; font-size: 13px; color: var(--text-muted); }
figcaption b { color: var(--text); font-weight: 600; }
.duo { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 40px; align-items: start; }
.strip { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 24px; align-items: start; }
.stage { position: relative; width: 100%; }
.stage > .win { transform-origin: top left; position: absolute; left: 0; top: 0; }
dl.spec { display: grid; grid-template-columns: 148px minmax(0, 1fr); gap: 8px 24px; max-width: 1040px; margin: 8px 0 0; font-size: 14px; }
dl.spec dt { color: var(--text-faint); }
dl.spec dd { margin: 0; color: var(--text); }
dl.spec ul { margin: 0; padding-left: 18px; }
.win.strip-pane { display: flex; }
.win.strip-pane .panel { flex: 1; margin: 8px; display: flex; }
.win.strip-pane .orch { flex: 1; }
.win.strip-pane .orch::before { display: none; }
@media (max-width: 960px) { .duo { grid-template-columns: minmax(0, 1fr); } dl.spec { grid-template-columns: minmax(0, 1fr); } }
"""

PAGE_JS = r"""
(function () {
  // ?frame=N shows only the Nth mock window at 1:1 (for screenshots and review).
  var q = new URLSearchParams(location.search), only = q.get('frame');
  if (only !== null) {
    var wins = document.querySelectorAll('.stage > .win'), win = wins[+only];
    var sprite = document.querySelector('body > svg'); if (win) { document.body.innerHTML = ''; document.body.appendChild(sprite); document.body.appendChild(win); document.body.style.cssText = 'margin:0;padding:0;background:var(--bg-app)'; win.style.borderRadius = '0'; win.style.boxShadow = 'none'; }
  }
  if (q.has('measure')) addEventListener('load', function () {
    // Left text edges of the pieces this ticket adds, for the 4 px grid check (README, Critique).
    var sel = ['.page-head h1', '.crumb', '.group-head', '.row .st', '.row .row-id', '.row .row-title', '.ask-body p', '.t-title', '.t-meta', '.t-tabs .tabs button', '.act', '.say', '.term', '.term-bar', '.lane-head', '.slot .st', '.slot > span:nth-child(3)', '.gate-steps', '.commits code', '.orch-title', '.msg.them p', '.question p', '.first p', '.brief h3', '.t-composer textarea'];
    var out = {};
    sel.forEach(function (s) { var e = document.querySelector(s); if (!e) return; var r = e.getBoundingClientRect(), cs = getComputedStyle(e); out[s] = Math.round((r.left + parseFloat(cs.paddingLeft || 0)) * 10) / 10; });
    var pre = document.createElement('pre'); pre.id = 'measure'; pre.textContent = JSON.stringify(out); document.body.appendChild(pre);
  });
  function fit() {
    document.querySelectorAll('.stage').forEach(function (stage) {
      var win = stage.firstElementChild; if (!win) return;
      var w = win.offsetWidth, h = win.offsetHeight;
      var s = Math.min(1, stage.clientWidth / w);
      win.style.transform = 'scale(' + s + ')';
      stage.style.height = (h * s) + 'px';
    });
  }
  function bottom() { document.querySelectorAll('.thread, .activity').forEach(function (t) { t.scrollTop = t.scrollHeight; }); }
  addEventListener('resize', fit); addEventListener('load', function () { fit(); bottom(); }); fit(); bottom();
  document.addEventListener('click', function (e) { if (e.target.closest('.win a')) e.preventDefault(); });
})();
"""

NAV = [("index.html", "Overview"), ("needs.html", "Needs you"), ("board.html", "Board"), ("ticket.html", "A ticket"),
       ("plan.html", "Plan"), ("landings.html", "Landings"), ("orchestrator.html", "Orchestrator pane"),
       ("window.html", "Window and focus"), ("README.md", "Report")]


def nav(cur):
    return '<div class="nav">' + "".join(
        f'<a href="{h}"{" aria-current=\"page\"" if h == cur else ""}>{t}</a>' for h, t in NAV) + "</div>"


def frame(win_html, caption=""):
    cap = f"<figcaption>{caption}</figcaption>" if caption else ""
    return f'<figure>{cap}<div class="stage">{win_html}</div></figure>'


def spec_dl(s):
    rows = []
    for key, label in [("for", "What it's for"), ("eye", "The eye lands on"), ("off", "Left off"),
                       ("pane", "The orchestrator"), ("today", "From today's client")]:
        v = s[key]
        if isinstance(v, list):
            v = "<ul>" + "".join(f"<li>{x}</li>" for x in v) + "</ul>"
        rows.append(f"<dt>{label}</dt><dd>{v}</dd>")
    return '<dl class="spec">' + "".join(rows) + "</dl>"


def page(slug, title, lede, body):
    return icons(f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)} · Glacier layouts</title>
<style>{v2.token_css(GLACIER)}{ADDED}{BASE}{LAYOUTS}{v2.CHROME_CSS}{PAGE_CSS}</style>
<script>{v2.THEME_JS}</script>
</head>
<body>
{ICONS}
<div class="wrap">
  <div class="top">
    <h1>{html.escape(title)} <span>Glacier layouts, ov-1751</span></h1>
    <span class="spacer"></span>
    {v2.theme_toggle()}
  </div>
  <p class="lede">{lede}</p>
  {body}
  {nav(slug + ".html")}
</div>
<script>{PAGE_JS}</script>
</body>
</html>
""")


def screen_page(slug, desk, phone_html, extra=""):
    s = SCREENS[slug]
    body = spec_dl(s) + f"""
  <div class="frames">
    <div class="duo">
      {frame(desk, '<b>1280 × 800.</b> Use the Light / Dark switch above for the other theme.')}
      {frame(phone_html, '<b>Phone, 390 px.</b> ' + s['phone'])}
    </div>
    {extra}
  </div>"""
    return page(slug, s["title"], s["lede"], body)


def strip_pane(state, caption, **kw):
    return frame(f'<div class="win strip-pane" style="--fw:472px;--fh:800px"><div class="panel">{m.pane(state, **kw)}</div></div>', caption)


def build():
    pages = {}

    pages["needs"] = screen_page(
        "needs",
        m.window(m.page_needs(), "needs", pane_html=m.pane(primary=False)),
        m.phone(m.page_needs(), "needs", m.phone_title("Needs you")))

    pages["board"] = screen_page(
        "board",
        m.window(m.page_board(), "board"),
        m.phone(m.page_board(), "board", m.phone_title("Board")))

    pages["ticket"] = screen_page(
        "ticket",
        m.window(m.page_ticket("Activity"), "board", agent="ov-1743"),
        m.phone(m.page_ticket("Activity"), "board", m.phone_ticket()),
        extra=f"""<div class="duo">
      {frame(m.window(m.page_ticket("Terminal"), "board", pane_mode="rail", agent="ov-1743"),
             '<b>The Terminal tab, 1280.</b> The pane folds to its 48 px rail so the terminal gets 110 columns; the amber dot says a question is waiting. ⌘J opens the pane over the terminal as a sheet; leaving the tab docks it again.')}
      {frame(m.phone(m.page_ticket("Terminal"), "board", m.phone_ticket()),
             '<b>Phone, Terminal tab.</b> Full width, 50 columns at 11 px; the agent is better read on Activity here.')}
    </div>""")

    pages["plan"] = screen_page(
        "plan",
        m.window(m.page_plan(), "plan"),
        m.phone(m.page_plan(), "plan", m.phone_title("Plan")))

    pages["landings"] = screen_page(
        "landings",
        m.window(m.page_landings(), "landings"),
        m.phone(m.page_landings(), "landings", m.phone_title("Landings")))

    s = SCREENS["orchestrator"]
    states = "".join([
        strip_pane("talk", "<b>Talking.</b> You asked, it answered. Nothing else on screen, the composer waits.", draft="Retry it once ov-1744 lands", focused=True),
        strip_pane("work", "<b>An agent working.</b> One live line per started agent, updated in place: its glyph fills and its step changes. The faint last line is the orchestrator's own work; the send button is Stop while it works."),
        strip_pane("ask", "<b>A question.</b> The only filled card, with the one accent button. Answered here or on Needs you; either clears both."),
        strip_pane("land", "<b>A landing.</b> One line per landing or failed gate, with counts; it opens the landing on the Landings page. No toast."),
        strip_pane("first", "<b>Empty, first run.</b> What it does in two sentences, and three asks that fill the workspace."),
    ])
    first = m.window("", None, pane_mode="only", first_run=True, pane_html=m.pane("first"))
    phone_home = m.phone(m.pane("ask"), "orch")
    body = spec_dl(s) + f"""
  <div class="frames">
    <div class="strip">{states}</div>
    <div class="duo">
      {frame(first, '<b>Taking over, 1280.</b> On a workspace with no tickets there is nothing for the page to show, so the pane takes the whole panel at its own measure. The first ticket the orchestrator writes brings the Board back and the pane docks.')}
      {frame(phone_home, '<b>Phone, home.</b> The orchestrator is the phone’s home screen; the thread opens at the newest exchange.')}
    </div>
  </div>"""
    pages["orchestrator"] = page("orchestrator", s["title"], s["lede"], body)

    pages["window"] = page("window", "Window behaviour and focus", SCREENS["window"]["lede"], window_body())
    pages["index"] = page("index", "Key screens and the orchestrator", SCREENS["index"]["lede"], index_body())

    for slug, text in pages.items():
        (OUT / f"{slug}.html").write_text(text)
    write_readme_specs()
    print("wrote", ", ".join(f"{s}.html" for s in pages))


def window_body():
    w = SCREENS["window"]
    focus_extra = """
  <div class="anno" style="left:4px;top:4px;width:224px;height:792px"><b style="top:520px">1 · Sidebar: one stop, arrows inside</b></div>
  <div class="anno end" style="left:236px;top:12px;width:576px;height:40px"><b style="right:150px;top:8px">2 · Page head</b></div>
  <div class="anno bottom" style="left:236px;top:56px;width:576px;height:732px"><b>3 · List: one stop, J / K inside</b></div>
  <div class="anno end" style="left:816px;top:56px;width:452px;height:620px"><b>4 · Thread: one stop, J / K between cards</b></div>
  <div class="anno end bottom" style="left:816px;top:680px;width:452px;height:108px"><b>5 · Composer, ⌘J</b></div>"""
    frames = [
        (m.window(m.page_board(), "board", w=1100, rail=True),
         "<b>1100 px.</b> Below 1280 the sidebar folds to a 72 px rail (icons, agent glyphs, the Needs you count) and the pane stays docked at 456. The page keeps 564 px, close to its 584 at 1280. ⌘\\ opens the full sidebar over the page."),
        (m.window(m.page_board(), "board"),
         "<b>1280 px, the reference.</b> Sidebar 232, page 584, pane 456. Every screen page is drawn at this size."),
        (m.window(m.page_ticket(wide=True), "board", w=1600, agent="ov-1743"),
         "<b>1600 px.</b> Extra width goes to the page, never the pane (its thread keeps its 62-character measure). Above 1440 a ticket puts its Brief beside its Activity, so the Brief tab goes away."),
        (m.window(m.page_board(), "board", pane_mode="rail"),
         "<b>Pane collapsed, 1280.</b> ⌘⇧J folds the pane to a 48 px rail with one glyph: the orchestrator’s most urgent state (a question here). The page takes the width: 992 px. The choice is remembered."),
        (m.window(m.page_ticket("Activity"), "board", w=1100, rail=True, pane_mode="overlay", pane_html=m.pane(sheet=True), agent="ov-1743"),
         "<b>Pane overlaid, 1100 px.</b> From the rail, ⌘J or a click opens the pane over the page as a sheet: same width, a real shadow because it floats, the page dimmed but not blocked. Esc or a click on the page closes it; the dock button pins it."),
        (m.window(m.page_ticket("Activity"), "board", agent="ov-1743", pane_html=m.pane("work", highlight="ov-1743")),
         "<b>A ticket opened alongside the orchestrator, 1280.</b> Clicking ov-1743 in the thread opens the ticket in the page; the pane stays as it was, scrolled where you were, and marks the ref you came from. ⌘[ goes back to the Board. The sidebar marks the ticket’s agent, not Board."),
        (m.window(m.page_board(focus_row="ov-1747"), "board", extra=focus_extra),
         "<b>Keyboard focus.</b> Tab order and F6 regions, drawn over the Board. F6 / ⇧F6 cycle sidebar → page → pane; inside each, Tab walks the stops in the numbered order. Each list is one stop with J / K inside. ⌘J jumps to the composer from anywhere and back again."),
    ]
    return f"""<div class="frames">{''.join(frame(h, c) for h, c in frames)}</div>
  <h2 style="margin-top:48px">Rules</h2>{w['rules']}"""


def index_body():
    cards = []
    for slug in ["needs", "board", "ticket", "plan", "landings", "orchestrator"]:
        s = SCREENS[slug]
        cards.append(f'<li><a href="{slug}.html">{s["title"]}</a>: {s["for"]}</li>')
    return f"""
  <h2>The screens</h2>
  <ul class="spec" style="max-width:80ch">{''.join(cards)}<li><a href="window.html">Window behaviour and focus</a>: 1100 to 1600 px, the pane collapsed and overlaid, a ticket opened beside it, and keyboard focus.</li></ul>
  <h2>The shell, at 1280</h2>
  <div class="frames">{frame(m.window(m.page_board(), "board"), SCREENS['index']['shell'])}</div>"""


def write_readme_specs():
    readme = OUT / "README.md"
    if not readme.exists():
        return
    parts = []
    for slug in ["needs", "board", "ticket", "plan", "landings", "orchestrator"]:
        s = SCREENS[slug]
        parts.append(f"### {s['title']} · [{slug}.html]({slug}.html)\n")
        for key, label in [("for", "For"), ("eye", "The eye lands on"), ("off", "Left off"),
                           ("pane", "The orchestrator"), ("today", "From today's client")]:
            v = s[key]
            if isinstance(v, list):
                parts.append(f"**{label}:**\n" + "\n".join(f"- {strip(x)}" for x in v) + "\n")
            else:
                parts.append(f"**{label}:** {strip(v)}\n")
        parts.append(f"**Phone:** {strip(s['phone'])}\n")
    text = readme.read_text()
    a, b = "<!-- screens:start -->", "<!-- screens:end -->"
    if a in text and b in text:
        text = text[:text.index(a) + len(a)] + "\n\n" + "\n".join(parts) + "\n" + text[text.index(b):]
        readme.write_text(text)


def strip(x):
    x = re.sub(r"<kbd>(.*?)</kbd>", r"\1", x)
    x = re.sub(r"<code>(.*?)</code>", r"`\1`", x)
    x = re.sub(r"<b>(.*?)</b>", r"**\1**", x)
    return re.sub(r"<[^>]+>", "", x)


if __name__ == "__main__":
    build()
