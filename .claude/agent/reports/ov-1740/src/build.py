#!/usr/bin/env python3
"""Builds the ov-1740 direction pages: index.html and one self-contained page
per direction, next to this folder. Run: python3 -I src/build.py (from the
report folder or anywhere). No network, no dependencies."""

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
APP = (HERE / "app.html").read_text()
APP = re.sub(r"\[\[([a-z-]+)\]\]", lambda m: f'<svg class="ic"><use href="#i-{m.group(1)}"/></svg>', APP)

OVERRIDES = {"c-console": {"dur-1": "80ms", "dur-2": "120ms", "dur-3": "180ms"}, "b-paper": {"dur-3": "240ms"}}


def decls(values):
    return "\n".join(f"  --{k}: {v};" for k, v in values.items())


def token_css(d):
    fixed = {**COMMON, **d["tokens"], **OVERRIDES.get(d["slug"], {})}
    return f"""
:root {{
{decls(fixed)}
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
  var embed = new URLSearchParams(location.search).has('embed');
  if (embed) document.documentElement.classList.add('embed');
  // Fit each mock window to its stage without reflowing it.
  function fit() {
    document.querySelectorAll('.stage').forEach(function (stage) {
      var win = stage.firstElementChild; if (!win) return;
      var w = win.offsetWidth, h = win.offsetHeight;
      var avail = stage.clientWidth;
      var s = Math.min(1, avail / w);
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
  // Command palette: ⌘K / Ctrl+K opens it in the desktop mock; Esc closes.
  function palette(on) { if (desk) desk.dataset.palette = on ? 'on' : 'off'; var b = document.getElementById('palette-toggle'); if (b) b.setAttribute('aria-pressed', String(on)); if (on && desk) { var i = desk.querySelector('.palette input'); i && i.focus({ preventScroll: true }); } }
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(!(desk && desk.dataset.palette === 'on')); }
    if (e.key === 'Escape') palette(false);
  });
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-open-palette]') || e.target.closest('#palette-toggle')) { palette(!(desk && desk.dataset.palette === 'on')); return; }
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

CHROME_CSS = """
* { box-sizing: border-box; }
html, body { margin: 0; }
body { background: var(--bg-app); color: var(--text); font: 14px/1.55 var(--font-ui); -webkit-font-smoothing: antialiased; }
a { color: var(--accent-text); }
.wrap { max-width: 1320px; margin: 0 auto; padding: 24px 16px 64px; }
.top { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; margin-bottom: 20px; }
.top h1 { margin: 0; font-size: 22px; letter-spacing: -.01em; }
.top .eyebrow { display: block; color: var(--text-faint); font-size: 12px; font-weight: 500; letter-spacing: .04em; }
.top .spacer { flex: 1; }
.toggle { display: inline-flex; padding: 2px; gap: 2px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-inset); }
.toggle button, .tool { height: 28px; padding: 0 12px; border: 0; border-radius: 6px; background: none; color: var(--text-muted); font: 500 13px var(--font-ui); cursor: pointer; }
.toggle button[aria-pressed="true"] { background: var(--bg-raised); color: var(--text); box-shadow: 0 1px 2px rgb(0 0 0 / .12); }
.tool { border: 1px solid var(--border); background: var(--bg-raised); }
.tool[aria-pressed="true"] { border-color: var(--accent); color: var(--accent-text); }
.lede { max-width: 72ch; color: var(--text-muted); margin: 0 0 20px; }
.stage { position: relative; width: 100%; }
.stage > .win { transform-origin: top left; position: absolute; left: 0; top: 0; }
.cols { display: grid; grid-template-columns: 410px minmax(0, 1fr); gap: 32px; margin-top: 32px; align-items: start; }
.cols .stage.phone { width: 390px; }
h2 { font-size: 15px; margin: 28px 0 10px; }
h2:first-child { margin-top: 0; }
.spec p, .spec li { color: var(--text-muted); }
.spec ul { padding-left: 18px; margin: 6px 0; }
.sw { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.sw div { display: flex; align-items: center; gap: 8px; font-size: 12px; min-width: 0; }
.sw i { width: 28px; height: 28px; flex: none; border-radius: 6px; box-shadow: inset 0 0 0 1px rgb(127 127 127 / .3); }
.sw span { display: grid; min-width: 0; }
.sw code { color: var(--text-faint); font: 11px var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scale { display: grid; gap: 6px; }
.scale div { display: flex; align-items: baseline; gap: 12px; }
.scale code, .spec code { color: var(--text-faint); font: 11.5px var(--font-mono); }
.bars { display: flex; align-items: end; gap: 10px; }
.bars span { display: grid; gap: 4px; justify-items: center; font: 11px var(--font-mono); color: var(--text-faint); }
.bars i { display: block; background: var(--accent-soft); border: 1px solid var(--accent); }
.radii { display: flex; gap: 12px; }
.radii i { width: 44px; height: 44px; border: 1.5px solid var(--border-strong); background: var(--bg-raised); display: block; }
.elev { display: flex; gap: 16px; }
.elev i { width: 90px; height: 56px; background: var(--bg-raised); border-radius: 8px; display: grid; place-items: center; font: 11px var(--font-mono); color: var(--text-faint); font-style: normal; }
.verdict { padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-raised); }
.verdict.rec { border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); }
.nav { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--border); font-size: 13px; }
html.embed body { background: transparent; overflow: hidden; }
html.embed .wrap > :not(.stage.desk) { display: none !important; }
html.embed .wrap { padding: 0; max-width: none; }
@media (max-width: 900px) { .cols { grid-template-columns: minmax(0, 1fr); } .cols .stage.phone { width: 100%; max-width: 390px; } }
"""

SWATCHES = ["bg-app", "bg-panel", "bg-raised", "bg-inset", "border", "border-strong", "text", "text-muted", "text-faint",
            "accent", "accent-text", "accent-soft", "ok", "warn", "danger", "focus"]


def direction_page(d, others):
    swatch_html = "".join(
        f'<div data-token="{t}"><i style="background:var(--{t})"></i><span>{t}<code></code></span></div>' for t in SWATCHES)
    toks = {**COMMON, **d["tokens"], **OVERRIDES.get(d["slug"], {})}
    scale = "".join(
        f'<div><span style="font-size:{toks[k]};font-weight:{w}">{label}</span><code>--{k} {toks[k]}</code></div>'
        for k, w, label in [("fs-title", 600, "Page title"), ("fs-lg", 600, "Section, palette input"),
                            ("fs-body", 400, "Body and list rows"), ("fs-sm", 400, "Secondary, metadata"),
                            ("fs-xs", 500, "Labels, keys, counts")])
    bars = "".join(f'<span><i style="width:{toks[k]};height:{toks[k]}"></i>{toks[k]}</span>' for k in ["sp-1", "sp-2", "sp-3", "sp-4", "sp-5", "sp-6", "sp-8"])
    radii = "".join(f'<span><i style="border-radius:{toks[k]}"></i><code>{k} {toks[k]}</code></span>' for k in ["r-sm", "r-md", "r-lg", "r-xl"])
    why = "".join(f"<li>{html.escape(x)}</li>" for x in d["why"])
    trade = "".join(f"<li>{html.escape(x)}</li>" for x in d["tradeoffs"])
    nav = " · ".join(f'<a href="{o["slug"]}.html">{o["letter"]} · {o["name"]}</a>' for o in others)
    rec = '<p class="verdict rec"><b>Recommended.</b> This is the direction the report builds on: tokens, components and the build plan in README.md use it.</p>' if d["recommended"] else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{d["letter"]} · {d["name"]} direction</title>
<style>{token_css(d)}{BASE}{d["layout"]}{CHROME_CSS}</style>
<script>{THEME_JS}</script>
</head>
<body>
{ICONS}
<div class="wrap">
  <div class="top">
    <div><span class="eyebrow">ov-1740 · Direction {d["letter"]}</span><h1>{d["name"]}: {d["tagline"].lower()}</h1></div>
    <span class="spacer"></span>
    <button class="tool" id="palette-toggle" aria-pressed="false" title="Or press ⌘K / Ctrl+K">Command palette</button>
    <div class="toggle" role="group" aria-label="Theme"><button data-set-theme="light">Light</button><button data-set-theme="dark">Dark</button></div>
    <a href="index.html">All directions</a>
  </div>
  <p class="lede">{html.escape(d["pitch"])}</p>
  {rec}
  <div class="stage desk">{APP}</div>
  <div class="cols">
    <div><h2>Phone, 390 px: the orchestrator is the screen</h2><div class="stage phone"></div></div>
    <div class="spec">
      <h2>Palette <small style="color:var(--text-faint);font-weight:400">(live values for the current theme)</small></h2>
      <div class="sw">{swatch_html}</div>
      <h2>Type scale</h2>
      <div class="scale">{scale}</div>
      <p>System UI faces (SF Pro on macOS, Segoe UI Variable on Windows), so text renders like the OS in Electron. Monospace for ids, branches and diffs.</p>
      <h2>Spacing</h2><div class="bars">{bars}</div>
      <h2>Radius</h2><div class="radii">{radii}</div>
      <h2>Elevation</h2>
      <div class="elev"><i style="box-shadow:var(--shadow-1);border:1px solid var(--border)">shadow-1</i><i style="box-shadow:var(--shadow-2)">shadow-2</i><i style="box-shadow:var(--shadow-3)">shadow-3</i></div>
      <p>{html.escape(d["elevation"])}</p>
      <h2>Motion</h2><p>{html.escape(d["motion"])}</p>
      <h2>Density</h2><p>{html.escape(d["density"])}</p>
      <h2>Icon style</h2><p>{html.escape(d["icons"])}</p>
      <h2>Why this one</h2><ul>{why}</ul>
      <h2>What it costs</h2><ul>{trade}</ul>
    </div>
  </div>
  <div class="nav"><a href="index.html">All directions</a> {nav} <a href="components.html">Recommended components</a></div>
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
        cards.append(f"""
    <article class="card{' rec' if d['recommended'] else ''}">
      <a class="shot" href="{d['slug']}.html" aria-label="Open direction {d['letter']}, {d['name']}"><iframe src="{d['slug']}.html?embed" title="{d['name']} preview" loading="lazy" tabindex="-1"></iframe></a>
      <div class="card-text">
        <h2><a href="{d['slug']}.html">{d['letter']} · {d['name']}</a>{' <span class="pill">Recommended</span>' if d['recommended'] else ''}</h2>
        <p class="tag">{html.escape(d['tagline'])}</p>
        <p>{html.escape(d['pitch'])}</p>
        <dl><dt>Body</dt><dd>{n['body']} px</dd><dt>Rows</dt><dd>{n['row']} px</dd><dt>Board rows at 800 px</dt><dd>{n['rows']}</dd><dt>Radius</dt><dd>{n['radius']}</dd><dt>Accent</dt><dd>{n['accent']}</dd></dl>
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
.cards {{ display: grid; gap: 24px; }}
.card {{ display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 24px; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-panel); }}
.card.rec {{ border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); }}
.shot {{ display: block; position: relative; aspect-ratio: 1280 / 800; border-radius: 8px; overflow: hidden; background: var(--bg-inset); }}
.shot iframe {{ position: absolute; inset: 0; width: 100%; height: 100%; border: 0; pointer-events: none; }}
.card h2 {{ margin: 4px 0 2px; font-size: 18px; }}
.card h2 a {{ color: var(--text); text-decoration: none; }}
.card .tag {{ margin: 0 0 8px; color: var(--accent-text); font-weight: 500; }}
.card p {{ color: var(--text-muted); }}
.pill {{ margin-left: 8px; padding: 2px 8px; border-radius: 999px; font-size: 11px; vertical-align: middle; color: var(--on-accent); background: var(--accent); }}
dl {{ display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 12px 0 0; font-size: 13px; }}
dt {{ color: var(--text-faint); }} dd {{ margin: 0; }}
.ask {{ padding: 14px 16px; border-radius: 10px; background: var(--bg-raised); border: 1px solid var(--border); margin-bottom: 24px; max-width: 80ch; }}
.ask b {{ color: var(--text); }}
@media (max-width: 860px) {{ .card {{ grid-template-columns: minmax(0, 1fr); }} }}
</style>
<script>{THEME_JS}</script>
</head>
<body>
<div class="wrap">
  <div class="top">
    <div><span class="eyebrow">ov-1740 · Far Cooler</span><h1>A calm design system: three directions</h1></div>
    <span class="spacer"></span>
    <div class="toggle" role="group" aria-label="Theme"><button data-set-theme="light">Light</button><button data-set-theme="dark">Dark</button></div>
  </div>
  <div class="ask">
    <p style="margin:0 0 6px"><b>Owner decision:</b> pick a direction for the shell and the orchestrator pane. I recommend <b>{rec['letter']} · {rec['name']}</b>.</p>
    <p style="margin:0;color:var(--text-muted)">Each page is the same window (title bar, sidebar, board, orchestrator pane with a question and a landing) drawn with that direction's tokens, at 1280 × 800 and at phone width, light and dark. Open one and press <kbd>⌘K</kbd> / <kbd>Ctrl K</kbd> for the command palette. These are static mockups, not the running app. The audit, recommended tokens, components, keyboard map, flows, Electron notes and build plan are in <code>README.md</code> beside this page; components are drawn in <a href="components.html">components.html</a>.</p>
  </div>
  <div class="cards">{''.join(cards)}</div>
  <div class="nav"><a href="components.html">Recommended tokens and components</a><span style="color:var(--text-faint)">Built by src/build.py · no network, system fonts, own icons</span></div>
</div>
</body>
</html>
"""


def main():
    for d in DIRECTIONS:
        others = [o for o in DIRECTIONS if o is not d]
        (OUT / f"{d['slug']}.html").write_text(direction_page(d, others))
    (OUT / "index.html").write_text(index_page())
    print("wrote", ", ".join(sorted(p.name for p in OUT.glob("*.html"))))


if __name__ == "__main__":
    main()


def recommended_tokens():
    """tokens.css for the recommended direction: the file the tokens ticket starts from."""
    d = next(d for d in DIRECTIONS if d["recommended"])
    head = (f"/* ov-1740 recommended tokens: direction {d['letter']} · {d['name']}.\n"
            "   Generated by src/build.py from src/directions.py; the build ticket copies this into\n"
            "   services/web/src/client/tokens.css and maps today's names onto it (README, Tokens). */\n")
    return head + token_css(d)


def token_table():
    d = next(d for d in DIRECTIONS if d["recommended"])
    rows = ["| Token | Light | Dark |", "|---|---|---|"]
    for k in d["light"]:
        rows.append(f"| `--{k}` | `{d['light'][k]}` | `{d['dark'][k]}` |")
    fixed = {**COMMON, **d["tokens"]}
    rows2 = ["| Token | Value |", "|---|---|"] + [f"| `--{k}` | `{v}` |" for k, v in fixed.items()]
    return "\n".join(rows) + "\n\n" + "\n".join(rows2) + "\n"


if __name__ == "__main__":
    (OUT / "tokens.css").write_text(recommended_tokens())
    if "--table" in sys.argv:
        print(token_table())


def components_page():
    d = next(d for d in DIRECTIONS if d["recommended"])
    body = (HERE / "components.html").read_text()
    body = re.sub(r"\[\[([a-z-]+)\]\]", lambda m: f'<svg class="ic"><use href="#i-{m.group(1)}"/></svg>', body)
    css = (HERE / "components.css").read_text()
    toc = " ".join(f'<a href="#{i}">{t}</a>' for i, t in [
        ("button", "Button"), ("input", "Input"), ("menu", "Menu"), ("list-row", "List row"), ("tabs", "Tabs"),
        ("dialog", "Dialog"), ("toast", "Toast"), ("palette", "Command palette"), ("sidebar-item", "Sidebar item"),
        ("status-badge", "Status badge"), ("empty-state", "Empty and loading")])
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
    <div><span class="eyebrow">ov-1740 · Direction {d['letter']} · {d['name']}</span><h1>Recommended components</h1></div>
    <span class="spacer"></span>
    <div class="toggle" role="group" aria-label="Theme"><button data-set-theme="light">Light</button><button data-set-theme="dark">Dark</button></div>
    <a href="index.html">All directions</a>
  </div>
  <p class="lede">The eleven components the shell and the orchestrator pane are built from, with their states, drawn from <code>tokens.css</code>. Hover, focus and pressed are pinned here so they can be compared; the real ones respond to the pointer and the keyboard.</p>
  <nav class="toc">{toc}</nav>
  {body}
</div>
</body>
</html>
"""


if __name__ == "__main__":
    (OUT / "components.html").write_text(components_page())
