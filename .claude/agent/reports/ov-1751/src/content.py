"""The mockups' content: Far Cooler's own board on studio, the morning of Dec 8.

Ticket ids, titles, landing times and the landed tickets' commit and line counts
are real (git log on main). Line counts for tickets that have not landed, step
numbers and the conversation are written for the mock, in the voice the agents use.
"""

NOW = "09:40"

# Tickets: id -> (title, glyph, progress%)
T = {
    "ov-1747": ("Tests: the dead-hold test stops flaking on a loaded host", "ask", 0),
    "ov-1742": ("Web: the Glacier shell, sidebar and keyboard map", "ask", 0),
    "ov-1741": ("Web: Glacier tokens and components", "ask", 0),
    "ov-1743": ("Web: the orchestrator pane, its questions and landings", "run", 38),
    "ov-1751": ("Design: the layout of the key screens and the orchestrator", "run", 75),
    "ov-1744": ("Gate: one compile serves the binaries and the tests", "run", 60),
    "ov-1736": ("Tests: lock tests never touch the real gate lock", "fail", 0),
    "ov-1738": ("Engine: give the long-board test the gate's ten minutes", "todo", 0),
    "ov-1739": ("Web: a long typed message arrives as typed, not as a paste", "todo", 0),
    "ov-1726": ("Cache: prune local crates in Cargo 1.100's layout", "todo", 0),
    "ov-1748": ("Main's red is a dead-hold test flake from ov-1734, not ov-1745", "done", 0),
    "ov-1745": ("Landing: retry candidates' CI like main's", "done", 0),
    "ov-1731": ("Tests: the hold keeps reaping after its agent exits", "done", 0),
    "ov-1737": ("Tests: the many-accounts connect test passes under load", "done", 0),
    "ov-1705": ("Tests: keep the Chrome prompt fixture where selection maps it", "done", 0),
    "ov-1746": ("Design: polish the calm UI directions (v2)", "done", 0),
    "ov-1725": ("Tests: relay tests get 30 s so the gate passes under load", "done", 0),
}

# Landed, newest first: id, time, commits, files, plus, minus (real, from git on main)
LANDED_TODAY = [
    ("ov-1748", "05:08", 1, 2, 85, 1),
    ("ov-1731", "03:06", 1, 3, 140, 6),
    ("ov-1737", "03:05", 1, 1, 8, 7),
    ("ov-1745", "02:50", 1, 8, 209, 10),
]
LANDED_YESTERDAY = [
    ("ov-1746", "23:16", 3, 29, 2940, 2927),
    ("ov-1725", "22:16", 6, 18, 671, 138),
    ("ov-1705", "21:48", 3, 38, 773, 147),
]
OV1705_COMMITS = [
    ("770b446d0", "Keep the Chrome prompt fixture where the test selection can map it"),
    ("5f2601aad", "Send the trust remedy to a folder that covers the build"),
    ("7871670b3", "Name Claude Code's new first-run prompts"),
]

AGENTS = [  # sidebar Agents: the terminals that are agents, in start order, then shells
    ("ov-1744", "Lander · ov-1744", "run", 60),
    ("ov-1747", "Dead-hold test flake", "ask", 0),
    ("ov-1742", "The Glacier shell", "ask", 0),
    ("ov-1743", "The orchestrator pane", "run", 38),
    ("ov-1751", "Key screen layouts", "run", 75),
]
