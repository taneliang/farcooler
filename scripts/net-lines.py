#!/usr/bin/env python3
"""Net code lines per week, on the basis of reports/ov-1979 (ov-2006). No limit: it is tracked, not gated.

  scripts/net-lines.py                 the last 4 whole weeks, as a table
  scripts/net-lines.py --weeks 8       more of them
  scripts/net-lines.py --story         one sentence for the Less code theme's story
  scripts/net-lines.py --self-test     check the rule on a scratch repository

A week ends Monday 00:00 UTC, on the date shown. A week's lines are `git diff --numstat` between the last
commits on the ref before each end, so fetch first. Code is the files named by CODE, without vendored
crates, reports/ and .claude/.
"""

import argparse
import datetime as dt
import os
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
CODE = (".rs", ".ts", ".tsx", ".mjs", ".js", ".py", ".sh", ".swift", ".kt", ".css", ".proto")
LEFT_OUT = ("crates/rtc/vendor", "reports", ".claude")


def git(repo, *args, env=None):
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True,
                          env=env).stdout


def week_ends(now, weeks):
    """The `weeks + 1` latest week ends at or before `now`, oldest first."""
    last = (now - dt.timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    return [last - dt.timedelta(weeks=n) for n in range(weeks, -1, -1)]


def changed(repo, old, new):
    """(added, removed) code lines from `old` to `new`. A moved file counts only what changed in it."""
    out = git(repo, "diff", "--numstat", "-z", "-M", old, new, "--", ".",
              *(f":(exclude){path}" for path in LEFT_OUT))
    fields = iter(out.split("\0"))
    added = removed = 0
    for field in fields:
        if not field:
            continue
        plus, minus, path = field.split("\t", 2)
        if not path:  # A rename: the old and new paths follow as their own fields.
            next(fields)
            path = next(fields)
        if plus != "-" and path.endswith(CODE):
            added += int(plus)
            removed += int(minus)
    return added, removed


def rows(repo, ref, now, weeks):
    """[(week end, added, removed)], oldest first. A week that began before the history did is left out."""
    ends = week_ends(now, weeks)
    at = [git(repo, "rev-list", "-1", "--first-parent", f"--before={end.isoformat()}", ref).strip()
          for end in ends]
    return [(end, *changed(repo, old, new)) for end, old, new in zip(ends[1:], at, at[1:]) if old]


def day(end):
    return f"{end:%b} {end.day}"


def table(data):
    lines = ["| Week ending | Added | Removed | Net |", "|---|---:|---:|---:|"]
    lines += [f"| {day(end)} | {a:,} | {r:,} | {a - r:+,} |" for end, a, r in data]
    return "\n".join(lines)


def story(data):
    weeks = ", ".join(f"{day(end)} {(a - r) / 1000:+.1f}k" for end, a, r in data)
    return f"Net code lines in the weeks ending {weeks}."


def self_test():
    with tempfile.TemporaryDirectory() as scratch:
        repo = pathlib.Path(scratch)
        env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
               "GIT_COMMITTER_EMAIL": "t@t"}
        git(repo, "init", "-q", "-b", "main", env=env)

        def commit(date, files, moves=()):
            for old, new in moves:
                git(repo, "mv", old, new, env=env)
            for name, count in files.items():
                path = repo / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("".join(f"{name} {n}\n" for n in range(count)))
            git(repo, "add", "-A", env=env)
            git(repo, "commit", "-q", "-m", date, env={**env, "GIT_AUTHOR_DATE": date, "GIT_COMMITTER_DATE": date})

        commit("2026-11-01T12:00:00Z", {"a.rs": 10})
        commit("2026-11-03T12:00:00Z", {"b.ts": 7, "notes.md": 100, "reports/x.py": 100,
                                        ".claude/y.sh": 100, "crates/rtc/vendor/z.rs": 100})
        commit("2026-11-08T23:59:00Z", {"a.rs": 4})  # The last minute of the week ending Nov 9.
        commit("2026-11-09T00:01:00Z", {}, moves=[("b.ts", "moved.ts")])
        commit("2026-11-10T12:00:00Z", {"c.py": 3})
        commit("2026-11-16T12:00:00Z", {"later.rs": 50})  # Past the last whole week.

        got = rows(repo, "main", dt.datetime(2026, 11, 18, 9, tzinfo=dt.timezone.utc), 4)
        want = [("Nov 9", 7, 6), ("Nov 16", 3, 0)]
        found = [(day(end), a, r) for end, a, r in got]
        if found != want:
            sys.exit(f"net-lines self-test: got {found}, want {want}")
        sentence = "Net code lines in the weeks ending Nov 9 +0.0k, Nov 16 +0.0k."
        if story(got) != sentence:
            sys.exit(f"net-lines self-test: got {story(got)!r}, want {sentence!r}")
    print("net-lines self-test: ok")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--weeks", type=int, default=4)
    parser.add_argument("--ref", default="origin/main")
    parser.add_argument("--story", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    data = rows(ROOT, args.ref, dt.datetime.now(dt.timezone.utc), args.weeks)
    print(story(data) if args.story else table(data))


if __name__ == "__main__":
    main()
