"""The mock windows: the shell, the orchestrator pane in each state, and each key screen.

Everything is built from ov-1746's classes (base.css) plus layouts.css. Icons are
written [[name]] and become <svg><use> in build.py.
"""

from content import AGENTS, LANDED_TODAY, LANDED_YESTERDAY, OV1705_COMMITS, T


def st(kind, p=0):
    if kind == "done":
        return '<i class="st done">[[check]]</i>'
    if kind == "fail":
        return '<i class="st fail">[[x]]</i>'
    if kind == "run":
        return f'<i class="st run" style="--p:{p}%"></i>'
    return f'<i class="st {kind}"></i>'


def ref(tid):
    return f'<a class="ref" href="#">{tid}</a>'


# ---------------------------------------------------------------- the sidebar

NAV = [
    ("needs", "inbox", "Needs you", "4", "G then I"),
    ("board", "kanban", "Board", "", "G then B"),
    ("plan", "route", "Plan", "", "G then P"),
    ("landings", "git-merge", "Landings", "", "G then L"),
]


def sidebar(cur="board", agent=None, first_run=False):
    items = ['<a class="sb-item" href="#" title="Search or run a command (⌘K)">[[search]]<span class="sb-label">Search</span></a>']
    for key, icon, label, count, keys in NAV:
        if first_run:
            count = ""
        c = f'<span class="sb-count">{count}</span><span class="sb-rail-count">{count}</span>' if count else ""
        cur_attr = ' aria-current="page"' if key == cur else ""
        items.append(f'<a class="sb-item" href="#"{cur_attr} title="{label} ({keys})">[[{icon}]]<span class="sb-label">{label}</span>{c}</a>')
    if first_run:
        agents = ['<a class="sb-item" href="#">[[message-square]]<span class="sb-label">Orchestrator</span></a>']
    else:
        agents = ['<a class="sb-item" href="#" title="Orchestrator (⌘J)">[[message-square]]<span class="sb-label">Orchestrator</span></a>']
        for tid, label, kind, p in AGENTS:
            cur_attr = ' aria-current="page"' if tid == agent else ""
            agents.append(f'<a class="sb-item" href="#"{cur_attr} title="{tid} · {label}">{st(kind, p)}<span class="sb-label">{label}</span></a>')
        agents.append('<a class="sb-item" href="#" title="Shell on main">[[square-terminal]]<span class="sb-label">Shell · main</span></a>')
    return f"""
  <nav class="sidebar" aria-label="Workspace">
    <div class="sb-top">
      <div class="traffic" aria-hidden="true"><i></i><i></i><i></i></div>
      <button class="icon-btn" aria-label="Hide sidebar" title="Collapse sidebar (⌘\\)">[[panel-left]]</button>
    </div>
    <button class="ws-switch" title="Switch workspace (⌘O)"><span class="ws-name">Far Cooler</span>[[chevrons-up-down]]</button>
    <div class="sb-group">{''.join(items)}</div>
    <div class="sb-agents">
      <div class="sb-heading"><span>Agents</span></div>
      <div class="sb-group">{''.join(agents)}</div>
    </div>
    <div class="sb-foot">
      <a class="sb-item" href="#" title="Runner studio, connected directly">[[server]]<span class="sb-label">studio</span></a>
      <button class="icon-btn" aria-label="Settings" title="Settings, devices, account (⌘,)">[[settings-2]]</button>
    </div>
  </nav>"""


# ---------------------------------------------------------------- the orchestrator pane

def composer(text="", focused=False, placeholder="Message the orchestrator", working=False):
    cls = "composer-box draft focus-within" if text else "composer-box"
    ta = f'<div class="ta typing">{text}</div>' if text else f'<textarea rows="2" placeholder="{placeholder}" aria-label="{placeholder}"></textarea>'
    send = '<button type="submit" class="send" aria-label="Send" title="Send (↵)">[[arrow-up]]</button>' if text else \
        '<button type="submit" class="send" aria-label="Send" title="Send (↵)" disabled>[[arrow-up]]</button>'
    if working:
        send = '<button type="button" class="send stop" aria-label="Stop" title="Stop (Esc)">[[square]]</button>'
    style = ' style="box-shadow: inset 0 0 0 1px var(--focus), 0 0 0 3px var(--accent-soft)"' if focused else ""
    return f"""
      <form class="composer" onsubmit="return false">
        <div class="{cls}"{style}>
          {ta}
          <div class="composer-bar">
            <button type="button" class="icon-btn" aria-label="Mention a ticket" title="Mention a ticket (@)">[[at-sign]]</button>
            <button type="button" class="icon-btn" aria-label="Attach a file" title="Attach a file">[[paperclip]]</button>
            {send}
          </div>
        </div>
      </form>"""


def question(primary=True):
    if not primary:
        # The page has this question open (Needs you): the thread keeps one line, not a second card.
        return f"""
        <div class="event">
          {st('ask')}
          <p>ov-1747's agent asks: run the dead-hold test 50 times?<span class="event-sub">Open on Needs you</span></p>
          <time>6m</time>
        </div>"""
    p = "primary"
    return f"""
        <section class="question" aria-label="Question from ov-1747's agent">
          <header class="q-head"><span>ov-1747's agent asks</span><time>6m</time></header>
          <p>Run the dead-hold test 50 times on studio to confirm the fix? It takes about 25 minutes and holds the gate runner, so <span class="ref">ov-1744</span>'s landing waits.</p>
          <div class="q-actions">
            <button class="btn {p}">Run 50 times</button>
            <button class="btn">Run 10</button>
            <button class="btn">Skip</button>
            <button class="btn ghost">Reply…</button>
          </div>
        </section>"""


LANDING_EVENT = f"""
        <div class="event">
          {st('done')}
          <p>{ref('ov-1748')} landed on main<span class="event-sub">1 commit · 2 files · +85 −1 · checks passed</span></p>
          <time>05:08</time>
        </div>"""

MORNING = f"""
        <p class="day">Today, 09:12</p>
        <div class="msg me"><p>Morning. What happened overnight?</p></div>
        <div class="msg them"><p>Four tickets landed: {ref('ov-1745')}, {ref('ov-1731')}, {ref('ov-1737')} and {ref('ov-1748')}. Main went red at 03:20 on a dead-hold test flake; {ref('ov-1748')} traced it to {ref('ov-1734')}, not {ref('ov-1745')}, and main is green again. {ref('ov-1744')} is in the gate now.</p></div>"""

SHELL_ASK = f"""
        <div class="msg me"><p>Good. Start the shell once the tokens land.</p></div>
        <div class="msg them"><p>{ref('ov-1742')} starts when {ref('ov-1741')} lands, and {ref('ov-1741')} is waiting for your review. That's the first thing on your list.</p></div>"""


def thread(state, primary=True, highlight=None):
    """The pane's thread in each state the ticket names, plus 'beside', the mix drawn next to the screens."""
    if state == "first":
        return """
        <div class="first">
          <p>I'm the orchestrator for this workspace. I plan tickets, start an agent on each, and land their work on main when the gate passes. Ask me anything, or start with one of these.</p>
          <div class="suggest">
            <button>[[route]]Plan this week from the open tickets</button>
            <button>[[plus]]Write a ticket from an idea</button>
            <button>[[git-merge]]What landed on main this week?</button>
          </div>
        </div>"""
    if state == "talk":
        return MORNING + f"""
        <div class="msg me"><p>Why did {ref('ov-1736')} fail the gate?</p></div>
        <div class="msg them"><p>The rust-tests job timed out in <code>relay::connect</code> after 30 s. That's the load problem {ref('ov-1725')} raised the limit for, not {ref('ov-1736')}'s change: its own tests passed on the first try. I'd retry it after {ref('ov-1744')} leaves the gate, when studio is quieter.</p></div>"""
    if state == "work":
        return MORNING + f"""
        <div class="msg me"><p>Start {ref('ov-1743')}.</p></div>
        <div class="event live">
          {st('run', 38)}
          <p>{ref('ov-1743')} is building<span class="event-sub">Step 3 of 8 · drawing the question card</span></p>
          <time>38m</time>
        </div>
        <p class="aside">Reading the gate log for ov-1744…</p>"""
    if state == "ask":
        return MORNING + SHELL_ASK + question(primary)
    if state == "land":
        return MORNING[:0] + f"""
        <p class="day">Today, 05:08</p>""" + LANDING_EVENT + f"""
        <div class="msg them"><p>Main is green again. The dead-hold test still needs a real fix, so I opened {ref('ov-1747')} and it's next on the line.</p></div>
        <div class="event">
          {st('fail')}
          <p>{ref('ov-1736')} failed the gate<span class="event-sub">rust-tests timed out in relay::connect · split from ov-1744</span></p>
          <time>05:31</time>
        </div>"""
    # beside: what the pane holds next to the key screens
    return MORNING + LANDING_EVENT + SHELL_ASK + question(primary) + """
        <p class="aside">Reading the gate log for ov-1744…</p>"""


def mark(html, tid):
    """The ref the open ticket came from stays marked while that ticket is open beside the thread."""
    hl = f'<a class="ref open-ref" href="#" aria-current="true">{tid}</a>'
    i = html.rfind(ref(tid))
    return html if i < 0 else html[:i] + hl + html[i + len(ref(tid)):]


def pane(state="beside", primary=True, draft="", focused=False, highlight=None, sheet=False):
    cls = "orch sheet" if sheet else "orch"
    toggle = '<button class="icon-btn flush-end" aria-label="Dock the orchestrator" title="Dock (⌘⇧J)">[[panel-right]]</button>' if sheet else \
        '<button class="icon-btn flush-end" aria-label="Collapse the orchestrator" title="Collapse (⌘⇧J)">[[panel-right]]</button>'
    return f"""
    <aside class="{cls}" aria-label="Orchestrator">
      <header class="orch-head">
        <h2 class="orch-title">Orchestrator</h2>
        {toggle}
      </header>
      <div class="thread" role="log" aria-label="Conversation">{mark(thread(state, primary), highlight) if highlight else thread(state, primary)}
      </div>{composer(draft, focused, working=state == "work")}
    </aside>"""


def pane_rail(glyph="ask"):
    return f"""
    <aside class="orch-rail" aria-label="Orchestrator, collapsed">
      <button class="icon-btn" aria-label="Open the orchestrator" title="Orchestrator (⌘J opens, ⌘⇧J docks)">[[message-square]]</button>
      <button class="icon-btn" aria-label="1 question waiting" title="ov-1747's agent asks a question">{st(glyph)}</button>
    </aside>"""


# ---------------------------------------------------------------- pages

def head(title, right="", tabs=None):
    t = ""
    if tabs:
        t = '<div class="tabs" role="tablist" aria-label="Filter">' + "".join(
            f'<button role="tab" aria-selected="{"true" if i == 0 else "false"}">{x}</button>' for i, x in enumerate(tabs)) + "</div>"
    return f"""
      <header class="page-head">
        <div class="head-line"><h1>{title}</h1>{t}</div>
        {right}
      </header>"""


def row(tid, time="", current=False, meta="", focus=False):
    title, kind, p = T[tid]
    cur = ' aria-current="true"' if current else ""
    f = " focus-ring" if focus else ""
    right = f'<span class="row-meta">{meta}<span class="row-time">{time}</span></span>' if meta else f'<span class="row-time">{time}</span>'
    return f'<a class="row{f}" href="#" role="listitem"{cur}>{st(kind, p)}<span class="row-id">{tid}</span><span class="row-title">{title}</span>{right}</a>'


def group(label, count, rows):
    return f'<div class="group-head">{label}<span class="group-count">{count}</span></div>' + "".join(rows)


def page_needs(primary=True):
    p = "primary" if primary else ""
    open_item = f"""
        <div class="ask-open">
          <a class="row" href="#" role="listitem" aria-current="true">{st('ask')}<span class="row-id">ov-1747</span><span class="row-title">Run the dead-hold test 50 times on studio?</span><span class="row-time">6m</span></a>
          <div class="ask-body">
            <p class="muted sm">Decision on <a class="ref" href="#" title="Open the ticket (↵)">ov-1747 · {T['ov-1747'][0]}</a></p>
            <p>The fix makes the hold wait for tmux to reap its child before the test checks it. On a loaded host the old test failed about one run in eight, so 50 clean runs would show the fix holds. It takes about 25 minutes on studio and holds the gate runner, so <span class="ref">ov-1744</span>'s landing waits.</p>
            <div class="q-actions">
              <button class="btn {p}">Run 50 times</button>
              <button class="btn">Run 10</button>
              <button class="btn">Skip</button>
              <button class="btn ghost">Reply…</button>
            </div>
          </div>
        </div>"""
    rows = [
        f'<a class="row" href="#" role="listitem">{st("ask")}<span class="row-id">ov-1742</span><span class="row-title">Asks to run <span class="mono">npm --prefix services/web install lucide-static</span></span><span class="row-time">14m</span></a>',
        f'<a class="row" href="#" role="listitem">{st("ask")}<span class="row-id">ov-1741</span><span class="row-title">Ready for review: Glacier tokens and components</span><span class="row-meta"><span class="diff">+1,140 −612</span><span class="row-time">52m</span></span></a>',
    ]
    signin = f'<a class="row" href="#" role="listitem">{st("ask")}<span class="row-id">studio</span><span class="row-title">Claude sign-in expires in 2 days; new agents will stop starting</span><span class="row-time">3h</span></a>'
    return f"""
    <main class="page">{head('Needs you')}
      <div class="list" role="list">
        {open_item}
        {''.join(rows)}
        <div class="group-head">Runner<span class="group-count">1</span></div>
        {signin}
      </div>
    </main>"""


def page_board(focus_row=None):
    return f"""
    <main class="page">{head('Board', '<button class="btn ghost flush-end" title="New ticket (C)">[[plus]]New ticket</button>', ['Active', 'Backlog', 'Done'])}
      <div class="list" role="list">
        {group('Needs you', 3, [row('ov-1747', '6m', focus=focus_row == 'ov-1747'), row('ov-1742', '14m'), row('ov-1741', '52m')])}
        {group('In progress', 3, [row('ov-1744', '22m'), row('ov-1743', '38m'), row('ov-1751', '1h')])}
        {group('Up next', 3, [row('ov-1738', '1d'), row('ov-1739', '1d'), row('ov-1726', '2d')])}
        {group('Landed today', 4, [row('ov-1748', '4h'), row('ov-1731', '7h'), row('ov-1737', '7h'), row('ov-1745', '7h')])}
      </div>
    </main>"""


def ticket_head(cur_tab="Activity", wide=False):
    tabs = ["Activity", "Terminal", "Brief", "Changes 6"] if not wide else ["Activity", "Terminal", "Changes 6"]
    tab_html = "".join(f'<button role="tab" aria-selected="{"true" if t.startswith(cur_tab) else "false"}">{t}</button>' for t in tabs)
    return f"""
      <header class="page-head">
        <div class="crumb"><a href="#" title="Back (⌘[)">Board</a><span class="sep">/</span><h1>ov-1743</h1></div>
        <div class="head-actions">
          <button class="btn ghost" title="Stop the agent">Stop</button>
          <button class="icon-btn flush-end" aria-label="More" title="Open worktree, browse files, workflow runs, copy link">[[ellipsis]]</button>
        </div>
      </header>
      {TICKET_TITLE}
      <div class="t-meta">
        <span class="state" title="Claude Code · Opus 5.5">{st('run', 38)}Building · step 3 of 8</span><span>ov-1743-orch-pane</span><span>started 38m ago</span>
      </div>
      <div class="t-tabs"><div class="tabs" role="tablist" aria-label="Ticket">{tab_html}</div></div>"""


TICKET_TITLE = '<h2 class="t-title">Web: the orchestrator pane, its questions and landings</h2>'

ACTIVITY = f"""
        <div class="act">[[file-text]]<p class="tool">Read <code>chat-draw.ts</code>, <code>chat-rows.ts</code> and ov-1746's pane markup</p><time>36m</time></div>
        <div class="act">{st('done')}<p>Step 2 of 8 done: the core sends a question as its own row, with the recommended answer marked<span class="event-sub">Note · progress</span></p><time>21m</time></div>
        <p class="say">The question card needs the answer buttons in one row, so I'm putting the recommended answer first and the rest after it in the runner's order. "Reply…" stays a ghost button at the end.</p>
        <div class="act">[[pencil]]<p class="tool">Edited <code>chat-draw.ts</code>, <code>chat.css</code>, <code>question.test.ts</code></p><time>9m</time></div>
        <div class="act">[[square-terminal]]<div><p class="tool">Ran <code>npm test -- chat</code></p><div class="act-out">✓ 41 passed  ✗ 1 failed
  question card › keeps its answers on one row at 456 px</div></div><time>4m</time></div>
        <p class="say">One layout test fails: with four answers the row wraps at 456 px. I'll let "Reply…" wrap to its own line rather than shrink the buttons.</p>
        <p class="aside">Editing chat.css…</p>"""

BRIEF = """
        <h3>Intent</h3>
        <p>The pane says what the agents are doing, and questions and landings arrive in the conversation that caused them, so the happy paths no longer go through other pages.</p>
        <h3>Done when</h3>
        <ul>
          <li>A question shows as a card with answer buttons; the recommended one is the screen's primary</li>
          <li>A landing shows as one line with its commit, line and check counts, and opens its changes</li>
          <li>No toast repeats anything already in the thread</li>
          <li>The five flows in ov-1740 §4 run at their "after" step counts in a browser check</li>
        </ul>
        <h3>Constraints</h3>
        <p>ov-1746's tokens and components only. Layouts from ov-1751.</p>
        <h3>Waiting on</h3>
        <p class="muted">Nothing. Starts after ov-1741 lands for the shared components.</p>"""

TERMINAL = """<span class="g">✓</span> chat › question card › renders the recommended answer as primary
<span class="g">✓</span> chat › question card › answers by number on a focused card
<span class="g">✓</span> chat › landing line › opens the landing's changes
<span class="g">✓</span> chat › landing line › never raises a toast
  ✗ chat › question card › keeps its answers on one row at 456 px

    Expected row count: 1
    Received row count: 2

      at question.test.ts:88:31

Tests:  1 failed, 41 passed, 42 total
Time:   3.84 s

⏺ One layout test fails: with four answers the row wraps
  at 456 px. I'll let "Reply…" wrap to its own line rather
  than shrink the buttons.

⏺ Update(services/web/src/client/chat.css)
  ⎿  Updated chat.css with 3 additions and 1 removal

> <span class="cur"></span>"""


def ticket_composer():
    return """
      <form class="composer t-composer" onsubmit="return false">
        <div class="composer-box one-line">
          <textarea rows="1" placeholder="Message ov-1743's agent" aria-label="Message ov-1743's agent"></textarea>
          <div class="composer-bar">
            <button type="button" class="icon-btn" aria-label="Attach a file" title="Attach a file">[[paperclip]]</button>
            <button type="submit" class="send" aria-label="Send" disabled>[[arrow-up]]</button>
          </div>
        </div>
      </form>"""


def page_ticket(tab="Activity", wide=False):
    if wide:
        body = f"""
      <div class="t-split">
        <div class="brief">{BRIEF}</div>
        <div class="t-body"><div class="activity">{ACTIVITY}</div>{ticket_composer()}</div>
      </div>"""
    elif tab == "Terminal":
        body = f"""
      <div class="term-bar"><span>tmux · ov-1743 · 112 × 38</span><span class="head-spacer"></span><span>Typing goes to the agent</span></div>
      <div class="term">{TERMINAL}</div>"""
    else:
        body = f'<div class="activity">{ACTIVITY}</div>{ticket_composer()}'
    return f"""
    <main class="page ticket">{ticket_head(tab, wide)}
      {body}
    </main>"""


def page_plan():
    return f"""
    <main class="page">{head('Plan', '<button class="btn ghost flush-end" title="Reorder the line">Reorder</button>')}
      <div class="scroll plan">
        <div class="lane-head">Running now <span class="faint">3 of 4 agent slots</span></div>
        <div class="slot two">{st('run', 60)}<span class="row-id">ov-1744</span><span>{T['ov-1744'][0]}<span class="sub">Lander · in the gate, CI on the candidate · 14m in this step</span></span><span class="row-time">22m</span></div>
        <div class="slot two">{st('run', 38)}<span class="row-id">ov-1743</span><span>{T['ov-1743'][0]}<span class="sub">Builder · step 3 of 8, drawing the question card</span></span><span class="row-time">38m</span></div>
        <div class="slot two">{st('run', 75)}<span class="row-id">ov-1751</span><span>{T['ov-1751'][0]}<span class="sub">Designer · step 6 of 8, the critique pass</span></span><span class="row-time">1h</span></div>
        <div class="lane-head">Next, in order <span class="faint">5</span></div>
        <div class="slot two">{st('ask')}<span class="row-id">ov-1747</span><span>{T['ov-1747'][0]}<span class="sub">Waits on you: run the test 50 times?</span></span><span class="row-time"></span></div>
        <div class="slot two">{st('ask')}<span class="row-id">ov-1741</span><span>{T['ov-1741'][0]}<span class="sub">Waits on your review, then lands</span></span><span class="row-time"></span></div>
        <div class="slot two">{st('todo')}<span class="row-id">ov-1742</span><span>{T['ov-1742'][0]}<span class="sub">Starts when ov-1741 lands</span></span><span class="row-time"></span></div>
        <div class="slot two">{st('todo')}<span class="row-id">ov-1738</span><span>{T['ov-1738'][0]}<span class="sub">Starts when a slot frees</span></span><span class="row-time"></span></div>
        <div class="slot two">{st('todo')}<span class="row-id">ov-1739</span><span>{T['ov-1739'][0]}<span class="sub">Starts when a slot frees</span></span><span class="row-time"></span></div>
        <div class="lane-head">Initiatives <span class="faint">2</span></div>
        <div class="slot two"><span class="tick">[[route]]</span><span class="row-id"></span><span>Calm UI<span class="sub">Next: ov-1742, the shell</span></span><span class="row-time">4 of 9</span></div>
        <div class="slot two"><span class="tick">[[route]]</span><span class="row-id"></span><span>The gate under load<span class="sub">Waiting on you: ov-1747's test run</span></span><span class="row-time">7 of 10</span></div>
        <div class="lane-head">Decided for you <span class="faint">2 since yesterday · Keep all</span></div>
        <div class="slot two"><span class="tick">[[check]]</span><span class="row-id">ov-1748</span><span>Not reverting ov-1745: the flake is ov-1734's test<span class="sub">Kept in 6e7f20a86</span></span><span class="row-time">4h</span></div>
        <div class="slot two"><span class="tick">[[check]]</span><span class="row-id">ov-1746</span><span>Lucide for icons: ISC, not tied to a product<span class="sub">Kept in 759a6744a</span></span><span class="row-time">10h</span></div>
      </div>
    </main>"""


def landed_row(tid, tm, commits, files, plus, minus, current=False):
    title = T[tid][0]
    cur = ' aria-current="true"' if current else ""
    return (f'<a class="row" href="#" role="listitem"{cur}>{st("done")}<span class="row-id">{tid}</span><span class="row-title">{title}</span>'
            f'<span class="row-meta"><span class="diff">+{plus:,} −{minus:,}</span><span class="row-time">{tm}</span></span></a>')


def page_landings():
    gate_steps = "".join(
        f'<span class="{"on" if s == "CI" else ""}">{st("done") if i < 3 else (st("run", 50) if s == "CI" else st("todo"))}{s}</span>'
        for i, s in enumerate(["Rebase", "Build", "Tests", "CI", "Merge"]))
    commits = "".join(f'<div><code>{h}</code><span>{s}</span><span class="row-time"></span></div>' for h, s in OV1705_COMMITS)
    y = [landed_row(*x) for x in LANDED_YESTERDAY[:2]]
    open_landing = f"""
        <div class="landing-open">
          {landed_row(*LANDED_YESTERDAY[2], current=True)}
          <div class="commits">{commits}
            <div class="acts"><button class="btn">Open changes</button><button class="btn ghost">[[external-link]]View on GitHub</button></div>
          </div>
        </div>"""
    return f"""
    <main class="page">{head('Landings')}
      <div class="list" role="list">
        <div class="gate">
          <div class="slot">{st('run', 60)}<span class="row-id">ov-1744</span><span class="row-title">{T['ov-1744'][0]}</span><span class="row-time">14m</span></div>
          <div class="gate-steps">{gate_steps}</div>
        </div>
        <div class="group-head">Waiting to land<span class="group-count">1</span></div>
        <div class="after">{st('ask')}<span class="row-id">ov-1741</span><span class="row-title">{T['ov-1741'][0]}</span><span class="wait">after your review</span></div>
        <div class="group-head">Failed<span class="group-count">1</span></div>
        <div class="after">{st('fail')}<span class="row-id">ov-1736</span><span class="row-title">{T['ov-1736'][0]}</span><span class="wait">rust-tests timed out <button class="btn ghost flush-end" title="Retry the landing">[[rotate-ccw]]Retry</button></span></div>
        <div class="group-head">Today<span class="group-count">4</span></div>
        {''.join(landed_row(*x) for x in LANDED_TODAY)}
        <div class="group-head">Yesterday<span class="group-count">3</span></div>
        {''.join(y)}{open_landing}
      </div>
    </main>"""


PAGES = {"needs": page_needs, "board": page_board, "plan": page_plan, "landings": page_landings}


# ---------------------------------------------------------------- the window

def window(page_html, cur="board", w=1280, h=800, rail=False, pane_mode="docked", pane_html=None, agent=None,
           first_run=False, extra="", cls=""):
    """pane_mode: docked | rail | overlay | only | none."""
    panel_cls = {"docked": "panel", "rail": "panel pane-rail", "overlay": "panel pane-overlay",
                 "only": "panel pane-only", "none": "panel pane-none"}[pane_mode]
    if pane_html is None:
        pane_html = pane()
    if pane_mode == "rail":
        side = pane_rail()
    elif pane_mode == "overlay":
        side = pane_rail() + pane_html
    elif pane_mode == "none":
        side = ""
    else:
        side = pane_html
    sb = "sb-rail" if rail else ""
    return f"""<div class="win {sb} {cls}" style="--fw:{w}px;--fh:{h}px">{sidebar(cur, agent, first_run)}
  <div class="{panel_cls}">{page_html}{side}
  </div>{extra}
</div>"""


PHONE_TABS = [("needs", "inbox", "Needs you", "4"), ("board", "kanban", "Board", ""),
              ("orch", "message-square", "Orchestrator", ""), ("landings", "git-merge", "Landings", "")]


def phone(body, cur="board", top=None):
    tabs = "".join(
        f'<a href="#"{" aria-current=\"page\"" if k == cur else ""}>[[{i}]]<span>{l}</span>{f"<span class=\"phone-count\">{c}</span>" if c else ""}</a>'
        for k, i, l, c in PHONE_TABS)
    if top is None:
        top = '<button class="ws-switch"><span class="ws-name">Far Cooler</span>[[chevrons-up-down]]</button><button class="icon-btn" aria-label="Search">[[search]]</button>'
    return f"""<div class="win ph">
  <header class="phonetop">{top}</header>
  <div class="panel">{body}</div>
  <nav class="phonebar" aria-label="Sections">{tabs}</nav>
</div>"""


def phone_title(t):
    return f'<div class="crumb"><span>{t}</span></div><button class="icon-btn" aria-label="Search">[[search]]</button>'


def phone_ticket():
    return f'<div class="crumb"><button class="icon-btn" aria-label="Back">[[arrow-left]]</button><span>ov-1743</span></div><button class="icon-btn" aria-label="More">[[ellipsis]]</button>'
