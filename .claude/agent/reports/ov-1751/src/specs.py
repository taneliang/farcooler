"""What each key screen is for, where the eye lands, what is left off, how the
orchestrator pane behaves beside it, and what moves, merges or goes from today's
client. build.py draws these on each page and writes them into README.md."""

SCREENS = {
    "index": {
        "lede": "Where things live on Far Cooler's key screens, and how the orchestrator sits beside each, in ov-1746's Glacier tokens and components. Static mockups at 1280 × 800, light and dark, and at phone width. The build tickets (ov-1742 the shell, ov-1743 the pane) copy these layouts. The reasoning, the token notes and the critique pass are in README.md.",
        "shell": "<b>The shell is the same on every screen.</b> Sidebar (232): workspace switcher, Search, the four views, the agents with their status glyphs, the runner. One panel: the page (584 at 1280; it gets every extra pixel) and the orchestrator (456, sized to its thread). Exactly one accent fill in the window.",
    },
    "needs": {
        "title": "Needs you",
        "lede": "Everything an agent is blocked on, answered without leaving the page.",
        "for": "Answering what blocks the agents, oldest first, one after another, without opening anything.",
        "eye": "The open item's recommended answer: the window's one accent fill, inside the page's one filled card.",
        "off": [
            "The kind as an eyebrow on every card (“ASKS TO RUN”, “DECISION”). Rows say it in their own words (“Asks to run npm …”, “Ready for review: …”); the open item names its kind once, in faint text.",
            "The “where” line (workspace · key · title): the row's id says it, and the open item's faint line gives the title.",
            "A Details button on every card: Enter opens the ticket, and the open item's faint line links to it.",
            "The runner's name on each item while there is only one runner. Items that belong to the runner, not a ticket (Claude sign-in), group under Runner.",
            "A border and a frame around every card. Only the open item is filled.",
        ],
        "pane": "<b>Shown.</b> A question also sits in the thread where it was asked. While the page has it open, the thread's copy shrinks to one line (“… · Open on Needs you”), so the window has one card and one primary. Answering in either place clears both.",
        "today": [
            "<b>Moves:</b> cards become 36 px rows with one open at a time (J / K move it, 1–9 answer it, R replies). “Yours”, “Everyone else” and “On other runners” stay as group heads, shown only when the list splits.",
            "<b>Merges in:</b> the Engine's “Drafts waiting for approval” (they need you, so they belong here, with Approve as the primary); the detail sheet's “Waiting on you” row (now the ticket's own question, drawn inline in its Activity).",
            "<b>Goes:</b> the Plan's Needs You section and its two counts (“N need you”, “N tickets need you”), which quoted an item to the orchestrator instead of answering it; the footer's count button. The count stays on the sidebar item and in the tab title.",
        ],
        "phone": "The same list; rows grow to 48 px and drop the id, and the open item's buttons are 40 px.",
    },
    "board": {
        "title": "Board",
        "lede": "Every ticket in the workspace, by what you would do about it.",
        "for": "Scanning the state of every ticket at a glance, and opening one.",
        "eye": "The Needs you group at the top, by its amber glyphs. Nothing on the page is filled, so the window's accent stays on the pane's question.",
        "off": [
            "Seven fixed lanes. Five of them usually say “No tickets”. Four groups in the order you act on them: Needs you, In progress, Up next, Landed today. Backlog and Done (with Canceled) are tabs.",
            "The Unread tag and Mark Board Read. What changed while you were away is in the thread and the Needs you group; if the owner misses it, a semibold title brings it back without a token.",
            "Refresh. The board updates by itself (today it polls every 5 s; keep that, just don't show it).",
            "Agent names on rows. The glyph's fill is the agent's progress; its name is in the tooltip and in the sidebar.",
        ],
        "pane": "<b>Shown.</b> The Board is the screen the pane was sized against: the list takes the width, the pane keeps its measure.",
        "today": [
            "<b>Moves:</b> lanes become groups in one list; cards become rows with a glyph, id, title and age. “New Terminal” leaves the page head (palette, and Start work on a ticket); “New ticket” is a ghost button.",
            "<b>Merges in:</b> the Plan's four-stage pipeline (Needs You, Building, Reviewing, Landing). It said the same states again; the Board's groups say them once.",
            "<b>Goes:</b> the empty-lane cards, the 32 px title, the crumb (runner · repository: the sidebar says both).",
        ],
        "phone": "One list; rows are 48 px without the id. Backlog and Done stay as tabs at the top.",
    },
    "ticket": {
        "title": "A ticket open",
        "lede": "One ticket and the agent working it: what it's for, what it is doing now, its terminal and its changes.",
        "for": "Following one ticket's agent closely: reading what it did, answering it, typing into its terminal, reviewing its changes.",
        "eye": "The state line under the title (the glyph and “Building · step 3 of 8”), then the newest line of activity at the bottom, which is where the conversation is anchored.",
        "off": [
            "Two header bars and the agent's name three times. One head: the crumb (Board / ov-1743), Stop, and a ⋯ menu (Open worktree, Browse files, Workflow runs, Rename, Close terminal, Copy link).",
            "The status pill. The glyph and one sentence say it.",
            "Five buttons along the top (Activity and Notes, Open Agent, Open Worktree, Files, Changes). They become four tabs: Activity, Terminal, Brief, Changes; the rest go in ⋯.",
            "Tool calls in full, and “Thought for N s” rows. Each tool call is one line (Read, Edited, Ran) with its output only when it failed or you open it; the terminal has the rest.",
            "Labels. They are in the Brief beside the intent, not in the head.",
        ],
        "pane": "<b>Shown</b> on Activity, Brief and Changes. <b>Collapsed</b> to its rail on the Terminal tab, because a terminal wants 110 columns and your typing is going to the agent, not the orchestrator; ⌘J opens it over the terminal and leaving the tab docks it again. Above 1440 px the Brief sits beside the Activity (window page).",
        "today": [
            "<b>Merges:</b> the board's ticket page and the detail sheet (two layouts with different names for the same sections: “Acceptance criteria” and “Done When”) become one page. The agent's chat and its raw terminal, which lived on the Terminals page behind a Chat / Raw switch, become this page's Activity and Terminal tabs. Notes join the Activity as their own lines (“Note · progress”).",
            "<b>Moves:</b> the Review screen becomes the Changes tab (its diff layout is not redrawn here; it keeps today's two columns). Workflow runs for this ticket move to ⋯. Add Note becomes the composer: with an agent running it messages the agent, with none it adds a note, and its placeholder says which.",
            "<b>Goes:</b> “Back to Board” as a link row (the crumb and ⌘[ do it), the management bar's Rename and Close Terminal (into ⋯), the read-only badge (the composer is absent instead).",
        ],
        "phone": "Full screen with a back arrow; the tabs scroll sideways. The terminal fits 50 columns, so Activity is the default there.",
    },
    "plan": {
        "title": "Plan",
        "lede": "The line: what is running, what runs next and what it waits on, and what was decided for you.",
        "for": "Seeing and changing the order of work: what runs now, what runs next, and why each thing is waiting.",
        "eye": "Running now, at the top: the agent slots in use and the step each is on.",
        "off": [
            "Landing cards and groups: they have their own page now.",
            "The Needs You section and the facts line: the sidebar count and Needs you say it once.",
            "The Agents roster as a separate block. An agent is a slot in Running now; its role is the first word of its line.",
            "The pipeline's four stages: the Board says state, and the Plan says order.",
            "The three footer lists (Waiting for a builder, Not started, Done). The Board's tabs and Next, in order show them.",
            "Role glyphs and per-agent cards.",
        ],
        "pane": "<b>Shown.</b> Order is easiest to change by saying it (“put ov-1738 ahead of ov-1739”), so the pane is the Plan's editor. Reorder opens today's drag dialog for doing it by hand.",
        "today": [
            "<b>Merges in:</b> the Engine's capacity line (“3 of 4 agent slots”) and its Stations (now the Running now rows); the Agents roster.",
            "<b>Moves:</b> Initiatives keep their progress and “Next:” line, without the meter: the count says it. Decided for you stays last, two at a time, with Keep all.",
            "<b>Goes:</b> landings (to Landings), the Needs You list and facts (to Needs you), the pipeline (to the Board).",
        ],
        "phone": "The same list. It's for reading the line on the go; Reorder is desktop only.",
    },
    "landings": {
        "title": "Landings",
        "lede": "The gate, what waits for it, what failed and why, and what landed, in one place.",
        "for": "Seeing a landing: what's in the gate and how far it is, what's queued, what failed and how to retry it, and what reached main.",
        "eye": "The gate card at the top, the page's one filled card: ov-1744, step CI of five.",
        "off": [
            "Phase words and “N min in this step” as separate lines: the row's time is time in step, and the steps are one line of small glyphs.",
            "The Engine's Cancel landing, Close landing, Settle as landed / not landed and Resolve step. They're rare repairs, so they go in a row's ⋯ menu; Retry stays on the failed row, because it's the common one.",
            "Diff counts in colour. They're neutral, as in ov-1746.",
            "The “Earlier landings” fold: days are groups, and the list scrolls.",
        ],
        "pane": "<b>Shown.</b> Each landing and failed gate also posts one line to the thread; clicking it opens this page at that row, expanded.",
        "today": [
            "<b>New page.</b> It merges four places that showed landings: the Plan's landing cards and groups, the Plan's Landing pipeline stage, the Engine's Landing groups and its Earlier landings fold.",
            "<b>Moves:</b> “Split after a gate failed” and “Failed job” become the failed row's one reason; GitHub CI's status becomes the gate's CI step.",
            "<b>Goes:</b> nothing that isn't somewhere here or in ⋯.",
        ],
        "phone": "The gate card, then the groups; an opened landing shows its commits and Open changes.",
    },
    "orchestrator": {
        "title": "The orchestrator pane",
        "lede": "The pane's states, how it sits beside each screen, and when it takes over.",
        "for": "Talking to the orchestrator, and the one place where questions, agent starts and landings arrive as they happen.",
        "eye": "The question card when there is one: the only filled card in the thread, with the window's one accent button. Otherwise the newest message, at the bottom.",
        "off": [
            "Chat / Raw Terminal and Close Split in the head. The orchestrator's raw terminal opens from its sidebar row; the head holds only its title and the collapse button.",
            "The Working strip with Stop. The faint last line says what it is doing, and the send button becomes Stop while it works.",
            "A list of agents at the top of the pane: the sidebar has it.",
            "Toasts for anything that is already a line in the thread.",
        ],
        "pane": "<b>Docked</b> at 456 px beside every key screen from 1100 px up. <b>Collapsed</b> to a 48 px rail when you choose (⌘⇧J, remembered) and on a ticket's Terminal tab. <b>Overlaid</b> as a sheet when opened from the rail. <b>Takes over</b> the panel on a workspace's first run and on the phone, where it is home.",
        "today": [
            "<b>Moves:</b> the side pane (titled “Orchestrator” or “Split Pane”) becomes the pane, open by default from 1100 px. Split Pane for other terminals goes: a ticket's terminal is its Terminal tab.",
            "<b>Merges in:</b> the chat's ask cards (now question cards with answer buttons; today they say to answer from Needs You or the terminal), and the landings and agent starts that today are only on the Plan and the Engine.",
            "<b>Goes:</b> “No orchestrator is available for this workspace yet.” becomes the first-run state, which says what the orchestrator does and offers three asks.",
        ],
        "phone": "Home screen: the thread from the newest exchange, the composer above the tab bar.",
    },
    "window": {
        "lede": "How the shell behaves from 1100 to 1600 px, how the pane collapses and overlays, a ticket opened beside the orchestrator, and where keyboard focus goes.",
        "rules": """
  <ul class="spec" style="max-width:80ch">
    <li><b>1280 px and up:</b> sidebar 232 | page | pane 456. The page gets every pixel above 1280; the pane never grows, so its thread stays near 62 characters. Above 1440 px a ticket puts its Brief beside its Activity.</li>
    <li><b>1100 to 1279 px:</b> the sidebar folds to a 72 px rail (icons, agent glyphs, the Needs you count; the traffic lights sit centred at its top). ⌘\\ opens the full sidebar over the page; it closes when you pick something.</li>
    <li><b>Below 1100 px</b> (not drawn; ov-1746's rule stands): the pane starts collapsed and opens as the overlay sheet.</li>
    <li><b>Pane collapsed</b> (⌘⇧J, remembered per window, and automatic on a Terminal tab): a 48 px rail with one glyph for its most urgent state. ⌘J or a click opens it as an overlay sheet; the dock button pins it again.</li>
    <li><b>Opening a ticket from the thread</b> replaces the page, never the pane. The pane keeps its scroll and marks the ref you came from until you leave the ticket. ⌘[ goes back.</li>
    <li><b>Focus:</b> three F6 regions (sidebar, page, pane). Tab order inside: sidebar (one stop, arrows inside) → page head controls → the list or the activity (one stop, J / K inside) → the pane's thread (one stop, J / K between cards) → the composer. ⌘J toggles between the composer and wherever you were. On load, focus starts in the page. A focused question takes 1–9; Enter on a row opens it.</li>
  </ul>""",
    },
}
