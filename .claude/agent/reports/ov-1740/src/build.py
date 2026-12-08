#!/usr/bin/env python3
"""Builds the ov-1740 report pages (v2): index.html, one self-contained page per
direction, components.html and tokens.css, next to this folder.
Run: python3 -I src/build.py (from anywhere). No network, no dependencies.
`--table` also prints the recommended tokens as a Markdown table."""

import html
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent
sys.path.insert(0, str(HERE))
from directions import COMMON, DIRECTIONS  # noqa: E402

ICONS = (HERE / "icons.svg").read_text()
BASE = (HERE / "base.css").read_text()


def icons(text):
    return re.sub(r"\[\[([a-z0-9-]+)\]\]", lambda m: f'<svg class="ic" aria-hidden="true"><use href="#i-{m.group(1)}"/></svg>', text)


APP = icons((HERE / "app.html").read_text())


def decls(values):
    return "\n".join(f"  --{k}: {v};" for k, v in values.items())


def fixed_tokens(d):
    return {**COMMON, **d["tokens"]}


def token_css(d):
    return f"""
:root {{
{decls(fixed_tokens(d))}
}}
:root, :root[data-theme="light"] {{
  color-scheme: light;
{decls(d["light"])}
}}
@media (prefers-color-scheme: dark) {{
  :root:not([data-theme="light"]) {{
    color-scheme: dark;
{decls(d["dark"])}
  }}
}}
:root[data-theme="dark"] {{
  color-scheme: dark;
{decls(d["dark"])}
}}
"""


THEME_JS = r"""
(function () {
  var root = document.documentElement, KEY = 'ov1740-theme';
  var q = new URLSearchParams(location.search);
  var t = q.get('theme');
  if (!t) { try { t = localStorage.getItem(KEY); } catch (e) {} }
  if (t !== 'light' && t !== 'dark') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  function frames() { return Array.prototype.slice.call(document.querySelectorAll('iframe')); }
  function set(x, save) {
    root.dataset.theme = x;
    document.querySelectorAll('[data-set-theme]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.setTheme === x)); });
    frames().forEach(function (f) { try { f.contentWindow.postMessage({ ov1740theme: x }, '*'); } catch (e) {} });
    if (save) { try { localStorage.setItem(KEY, x); } catch (e) {} }
    document.dispatchEvent(new CustomEvent('themechange'));
  }
  window.ov1740Theme = function () { return root.dataset.theme; };
  set(t, false);
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-set-theme]');
    if (b) set(b.dataset.setTheme, true);
  });
  addEventListener('message', function (e) { if (e.data && e.data.ov1740theme) set(e.data.ov1740theme, false); });
  addEventListener('load', function () { set(root.dataset.theme, false); });
})();
"""

PAGE_JS = r"""
(function () {
  var q = new URLSearchParams(location.search);
  var embed = q.has('embed');
  if (embed) document.documentElement.classList.add('embed');
  // Fit each mock window to its stage without reflowing it.
  function fit() {
    document.querySelectorAll('.stage').forEach(function (stage) {
      var win = stage.firstElementChild; if (!win) return;
      var w = win.offsetWidth, h = win.offsetHeight;
      var s = Math.min(1, stage.clientWidth / w);
      if (embed) s = Math.min(innerWidth / w, innerHeight / h);
      win.style.transform = 'scale(' + s + ')';
      stage.style.height = (h * s) + 'px';
    });
  }
  addEventListener('resize', fit); addEventListener('load', fit); fit();
  // The phone is the same markup at phone width.
  var desk = document.querySelector('.stage.desk .win');
  var phoneStage = document.querySelector('.stage.phone');
  if (desk && phoneStage) {
    var p = desk.cloneNode(true); p.id = 'phone-win'; p.classList.add('phone');
    phoneStage.appendChild(p); fit();
  }
  // A conversation opens at its newest message.
  function bottom() { document.querySelectorAll('.thread').forEach(function (t) { t.scrollTop = t.scrollHeight; }); }
  addEventListener('load', bottom); bottom();
  // Command palette: Cmd+K / Ctrl+K opens it in the desktop mock; Esc closes.
  function palette(on) { if (desk) desk.dataset.palette = on ? 'on' : 'off'; var b = document.getElementById('palette-toggle'); if (b) b.setAttribute('aria-pressed', String(on)); if (on && desk) { var i = desk.querySelector('.palette input'); i && i.focus({ preventScroll: true }); } }
  if (q.has('palette')) palette(true);
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(!(desk && desk.dataset.palette === 'on')); }
    if (e.key === 'Escape') palette(false);
  });
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-open-palette]') || e.target.closest('#palette-toggle')) { e.preventDefault(); palette(!(desk && desk.dataset.palette === 'on')); return; }
    if (e.target.closest('[data-close-palette]')) palette(false);
    if (e.target.closest('.win a')) e.preventDefault();
  });
  // Live swatches: read the tokens the mock is drawn with, in the current theme.
  function swatches() {
    var cs = getComputedStyle(document.documentElement);
    document.querySelectorAll('[data-token]').forEach(function (el) {
      var v = cs.getPropertyValue('--' + el.dataset.token).trim();
      var out = el.querySelector('code'); if (out) out.textContent = v;
    });
  }
  document.addEventListener('themechange', swatches); swatches();
})();
"""

# The report pages around the mocks wear the same rules as the mocks: two weights,
# sentence case, no eyebrows, no pills, no accent bars.
CHROME_CSS = """
* { box-sizing: border-box; }
html, body { margin: 0; }
body { background: var(--bg-app); color: var(--text); font: 14px/1.6 var(--font-ui); -webkit-font-smoothing: antialiased; }
a { color: inherit; text-decoration: underline; text-decoration-color: var(--border-strong); text-underline-offset: 3px; }
a:hover { text-decoration-color: currentColor; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.wrap { max-width: 1312px; margin: 0 auto; padding: 32px 16px 64px; }
.top { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; margin-bottom: 16px; }
.top h1 { margin: 0; font-size: 22px; line-height: 28px; font-weight: 600; letter-spacing: -.015em; }
.top h1 span { color: var(--text-muted); font-weight: 400; }
.top .spacer { flex: 1; }
.toggle { display: inline-flex; gap: 2px; }
.toggle button, .tool { height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: none; color: var(--text-muted); font: 13px var(--font-ui); cursor: pointer; }
.toggle button:hover, .tool:hover { color: var(--text); background: var(--bg-hover); }
.toggle button[aria-pressed="true"], .tool[aria-pressed="true"] { background: var(--bg-selected); color: var(--text); }
.lede { max-width: 68ch; color: var(--text-muted); margin: 0 0 8px; }
.note { max-width: 68ch; color: var(--text-faint); margin: 0 0 24px; font-size: 13px; }
.stage { position: relative; width: 100%; }
.stage > .win { transform-origin: top left; position: absolute; left: 0; top: 0; }
.cols { display: grid; grid-template-columns: 410px minmax(0, 1fr); gap: 48px; margin-top: 48px; align-items: start; }
.cols .stage.phone { width: 390px; }
h2 { font-size: 15px; font-weight: 600; margin: 32px 0 8px; }
h2:first-child { margin-top: 0; }
h2 small { color: var(--text-faint); font-weight: 400; font-size: 13px; }
.spec { max-width: 72ch; }
.spec p, .spec li { color: var(--text-muted); }
.spec ul { padding-left: 18px; margin: 4px 0; }
.sw { display: grid; grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); gap: 8px 12px; }
.sw div { display: flex; align-items: center; gap: 8px; font-size: 12px; min-width: 0; }
.sw i { width: 28px; height: 28px; flex: none; border-radius: 6px; box-shadow: inset 0 0 0 1px rgb(127 127 127 / .25); }
.sw span { display: grid; min-width: 0; line-height: 1.4; }
.sw code { color: var(--text-faint); font: 11px var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scale { display: grid; gap: 8px; }
.scale div { display: flex; align-items: baseline; gap: 16px; }
.scale code, .spec code { color: var(--text-faint); font: 12px var(--font-mono); }
.bars { display: flex; align-items: end; gap: 12px; }
.bars span { display: grid; gap: 4px; justify-items: center; font: 11px var(--font-mono); color: var(--text-faint); }
.bars i { display: block; background: var(--bg-selected); }
.radii { display: flex; gap: 16px; flex-wrap: wrap; }
.radii span { display: grid; gap: 6px; justify-items: center; }
.radii i { width: 48px; height: 48px; background: var(--bg-panel); box-shadow: inset 0 0 0 1px var(--border-strong); display: block; }
.elev { display: flex; gap: 16px; flex-wrap: wrap; }
.elev i { width: 96px; height: 56px; border-radius: 8px; display: grid; place-items: center; font: 11px var(--font-mono); color: var(--text-faint); font-style: normal; }
.nav { display: flex; gap: 20px; flex-wrap: wrap; margin-top: 48px; padding-top: 16px; border-top: 1px solid var(--border); font-size: 13px; color: var(--text-muted); }
html.embed body { background: transparent; overflow: hidden; }
html.embed .wrap > :not(.stage.desk) { display: none !important; }
html.embed .wrap { padding: 0; max-width: none; }
@media (max-width: 900px) { .cols { grid-template-columns: minmax(0, 1fr); } .cols .stage.phone { width: 100%; max-width: 390px; } }
"""

SWATCHES = ["bg-app", "bg-panel", "bg-card", "bg-raised", "border", "text", "text-muted", "text-faint",
            "accent", "accent-soft", "ok", "warn", "danger", "focus"]


def theme_toggle():
    return '<div class="toggle" role="group" aria-label="Theme"><button data-set-theme="light">Light</button><button data-set-theme="dark">Dark</button></div>'


def direction_page(d, others):
    toks = fixed_tokens(d)
    swatch_html = "".join(
        f'<div data-token="{t}"><i style="background:var(--{t})"></i><span>{t}<code></code></span></div>' for t in SWATCHES)
    scale = "".join(
        f'<div><span style="font-size:{toks[k]};font-weight:{w};letter-spacing:{ls}">{label}</span><code>{toks[k]} · {w}</code></div>'
        for k, w, ls, label in [("fs-lg", 600, toks["head-tracking"], "Page and pane titles"),
                                ("fs-body", 400, "0", "Body, rows, buttons"),
                                ("fs-sm", 600, "0", "Group heads"),
                                ("fs-sm", 400, "0", "Metadata, times, counts")])
    bars = "".join(f'<span><i style="width:{toks[k]};height:{toks[k]}"></i>{toks[k]}</span>' for k in ["sp-1", "sp-2", "sp-3", "sp-4", "sp-5", "sp-6", "sp-8"])
    radii = "".join(f'<span><i style="border-radius:{toks[k]}"></i><code>{k} {toks[k]}</code></span>'
                    for k in ["r-md", "r-lg", "r-xl", "win-radius"])
    why = "".join(f"<li>{html.escape(x)}</li>" for x in d["why"])
    trade = "".join(f"<li>{html.escape(x)}</li>" for x in d["tradeoffs"])
    nav = "".join(f'<a href="{o["slug"]}.html">{o["letter"]} · {o["name"]}</a>' for o in others)
    rec = ('<p class="note">Recommended. Tokens, components and the build plan in README.md use this direction.</p>'
           if d["recommended"] else '<p class="note">Not recommended; shown so the choice is real. README.md says what would change if you pick it.</p>')
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{d["letter"]} · {d["name"]}</title>
<style>{token_css(d)}{BASE}{d["layout"]}{CHROME_CSS}</style>
<script>{THEME_JS}</script>
</head>
<body>
{ICONS}
<div class="wrap">
  <div class="top">
    <h1>{d["letter"]} · {d["name"]} <span>{html.escape(d["tagline"].lower())}</span></h1>
    <span class="spacer"></span>
    <button class="tool" id="palette-toggle" aria-pressed="false" title="Or press ⌘K / Ctrl+K">Command palette</button>
    {theme_toggle()}
    <a href="index.html">All directions</a>
  </div>
  <p class="lede">{html.escape(d["pitch"])}</p>
  {rec}
  <div class="stage desk">{APP}</div>
  <div class="cols">
    <div><h2>Phone, 390 px</h2><div class="stage phone"></div></div>
    <div class="spec">
      <h2>Palette <small>live values for the current theme</small></h2>
      <div class="sw">{swatch_html}</div>
      <h2>Type</h2>
      <div class="scale">{scale}</div>
      <p>Three sizes and two weights. System UI faces (SF Pro on macOS, Segoe UI Variable on Windows), so text renders like the OS in Electron; monospace only for ticket ids. Times and counts use tabular figures.</p>
      <h2>Spacing</h2><div class="bars">{bars}</div>
      <h2>Radius</h2><div class="radii">{radii}</div>
      <p>Nested corners are concentric: an element inset by <i>d</i> from a corner of radius <i>R</i> gets radius <i>R − d</i>.</p>
      <h2>Elevation</h2>
      <div class="elev"><i style="background:var(--bg-panel);box-shadow:var(--panel-edge)">panel</i><i style="background:var(--bg-card)">card</i><i style="background:var(--bg-raised);box-shadow:var(--shadow-3)">palette</i></div>
      <p>{html.escape(d["elevation"])}</p>
      <h2>Motion</h2><p>{html.escape(d["motion"])}</p>
      <h2>Density</h2><p>{html.escape(d["density"])}</p>
      <h2>Icons</h2><p>{html.escape(d["icons"])}</p>
      <h2>Why this one</h2><ul>{why}</ul>
      <h2>What it costs</h2><ul>{trade}</ul>
    </div>
  </div>
  <div class="nav"><a href="index.html">All directions</a>{nav}<a href="components.html">Components</a><a href="README.md">Report</a><a href="critique.md">Critique of v1</a></div>
</div>
<script>{PAGE_JS}</script>
</body>
</html>
"""


def index_page():
    rec = next(d for d in DIRECTIONS if d["recommended"])
    cards = []
    for d in DIRECTIONS:
        n = d["numbers"]
        mark = '<span class="rec">Recommended</span>' if d["recommended"] else ""
        cards.append(f"""
    <article class="card">
      <a class="shot" href="{d['slug']}.html" aria-label="Open direction {d['letter']}, {d['name']}" tabindex="-1"><iframe src="{d['slug']}.html?embed" title="{d['name']} preview" loading="lazy" tabindex="-1"></iframe></a>
      <div class="card-text">
        <h2><a href="{d['slug']}.html">{d['letter']} · {d['name']}</a>{mark}</h2>
        <p class="tag">{html.escape(d['tagline'])}</p>
        <p>{html.escape(d['pitch'])}</p>
        <dl><dt>Body</dt><dd>{n['body']} px</dd><dt>Rows</dt><dd>{n['row']} px</dd><dt>List rows in 800 px</dt><dd>about {n['rows']}</dd><dt>Radius</dt><dd>{n['radius']}</dd><dt>Accent</dt><dd>{n['accent']}</dd></dl>
      </div>
    </article>""")
    # The index wears the recommended direction's tokens.
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Calm UI directions</title>
<style>{token_css(rec)}{CHROME_CSS}
.cards {{ display: grid; gap: 48px; margin-top: 40px; }}
.card {{ display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 32px; align-items: start; }}
.shot {{ display: block; position: relative; aspect-ratio: 1280 / 800; border-radius: 12px; overflow: hidden; }}
.shot iframe {{ position: absolute; inset: 0; width: 100%; height: 100%; border: 0; pointer-events: none; }}
.card h2 {{ display: flex; align-items: baseline; gap: 12px; margin: 0 0 2px; font-size: 17px; letter-spacing: -.01em; }}
.card h2 a {{ text-decoration: none; }}
.card .rec {{ color: var(--text-faint); font-size: 13px; font-weight: 400; letter-spacing: 0; }}
.card .tag {{ margin: 0 0 12px; color: var(--text-muted); }}
.card p {{ color: var(--text-muted); margin: 0 0 12px; }}
dl {{ display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 16px 0 0; font-size: 13px; font-variant-numeric: tabular-nums; }}
dt {{ color: var(--text-faint); }} dd {{ margin: 0; }}
@media (max-width: 860px) {{ .card {{ grid-template-columns: minmax(0, 1fr); gap: 16px; }} }}
</style>
<script>{THEME_JS}</script>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>A calm design system <span>three directions, v2</span></h1>
    <span class="spacer"></span>
    {theme_toggle()}
  </div>
  <p class="lede">Pick a direction for the shell and the orchestrator pane. I recommend {rec['letter']} · {rec['name']}. Each page draws the same window with that direction's tokens, at 1280 × 800 and at phone width, light and dark; press ⌘K or Ctrl+K on one for the command palette. These are static mockups, not the running app.</p>
  <p class="note">v2 answers the owner's “looks quite AI” note: <a href="critique.md">critique.md</a> lists every flaw found in v1 and what changed. The audit, tokens, keyboard map, flows, Electron notes and build plan are in <a href="README.md">README.md</a>; the components are drawn in <a href="components.html">components.html</a>.</p>
  <div class="cards">{''.join(cards)}</div>
  <div class="nav"><a href="components.html">Components</a><a href="critique.md">Critique of v1</a><a href="README.md">Report</a><span style="color:var(--text-faint)">Built by src/build.py · no network · system fonts · Lucide icons (ISC)</span></div>
</div>
</body>
</html>
"""


def components_page():
    d = next(d for d in DIRECTIONS if d["recommended"])
    body = icons((HERE / "components.html").read_text())
    css = (HERE / "components.css").read_text()
    toc = "".join(f'<a href="#{i}">{t}</a>' for i, t in [
        ("button", "Button"), ("input", "Input"), ("menu", "Menu"), ("list-row", "List row"), ("tabs", "Tabs"),
        ("dialog", "Dialog"), ("toast", "Toast"), ("palette", "Command palette"), ("sidebar-item", "Sidebar item"),
        ("status", "Status glyph"), ("tooltip", "Tooltip"), ("empty-state", "Empty and loading")])
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Calm UI components</title>
<style>{token_css(d)}{BASE}{CHROME_CSS}{css}</style>
<script>{THEME_JS}</script>
</head>
<body>
{ICONS}
<div class="wrap">
  <div class="top">
    <h1>Components <span>in {d['letter']} · {d['name']}</span></h1>
    <span class="spacer"></span>
    {theme_toggle()}
    <a href="index.html">All directions</a>
  </div>
  <p class="lede">The components the shell and the orchestrator pane are built from, with their states, drawn from <code>tokens.css</code>. Hover, focus and pressed are pinned here so they can be compared; the real ones respond to the pointer and the keyboard.</p>
  <nav class="toc">{toc}</nav>
  {body}
</div>
</body>
</html>
"""


def recommended_tokens():
    """tokens.css for the recommended direction: the file the tokens ticket starts from."""
    d = next(d for d in DIRECTIONS if d["recommended"])
    head = (f"/* ov-1740 recommended tokens (v2): direction {d['letter']} · {d['name']}.\n"
            "   Generated by src/build.py from src/directions.py; the build ticket copies this into\n"
            "   services/web/src/client/tokens.css and maps today's names onto it (README, Tokens). */\n")
    return head + token_css(d)


def token_table():
    d = next(d for d in DIRECTIONS if d["recommended"])
    rows = ["| Token | Light | Dark |", "|---|---|---|"]
    for k in d["light"]:
        rows.append(f"| `--{k}` | `{d['light'][k]}` | `{d['dark'][k]}` |")
    rows2 = ["| Token | Value |", "|---|---|"] + [f"| `--{k}` | `{v}` |" for k, v in fixed_tokens(d).items()]
    return "\n".join(rows) + "\n\n" + "\n".join(rows2) + "\n"


def main():
    for d in DIRECTIONS:
        others = [o for o in DIRECTIONS if o is not d]
        (OUT / f"{d['slug']}.html").write_text(direction_page(d, others))
    (OUT / "index.html").write_text(index_page())
    (OUT / "components.html").write_text(components_page())
    (OUT / "tokens.css").write_text(recommended_tokens())
    print("wrote", ", ".join(sorted(p.name for p in OUT.glob("*.html"))), "and tokens.css")
    if "--table" in sys.argv:
        print(token_table())


if __name__ == "__main__":
    main()
