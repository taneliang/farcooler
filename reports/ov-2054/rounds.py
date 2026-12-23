#!/usr/bin/env python3
"""ov-2054: review rounds and review cost per ticket, for the last tickets that landed through the reviews.

    python3 rounds.py [--db PATH] [--tickets 10] [--until MS | --since MS]

Reads the board read-only. `--until` counts back from a time (the 10 before); `--since` counts forward from one (the
first 10 whose first build started after it). A round is a commit that at least one agent review rejected, so it reads
the same before ov-2054, when each commit had at most one rejection, and after. Cost is list price, from the usage in
Claude's own transcripts of the engine's reviewers and builders in the ticket's worktree (subagents included), at the
rates in crates/core/src/usage.rs. It counts only transcripts still on disk, and no other harness.

"More" is what ov-2054's rule would have added before it: for each rejection, the reviews after it in the order that the
ticket's files called for in the end. It is an upper bound, since a change may only have earned them later.
"""
import argparse
import glob
import json
import os
import re
import sqlite3
import statistics

AGENT_REVIEW = {"Execute": {"Review": "Agent"}}

ORDER = ["code", "design", "architecture", "security"]
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../..")


def which(effect):
    """The review an effect ran, from the options its step pins: the code review pins none."""
    options = " ".join(effect["operation"]["arguments"][2:])
    return next((name for name in ORDER[1:] if f"{name} review" in options), "code")


def rates():
    text = open(os.path.join(ROOT, "crates/core/src/usage.rs")).read()
    rows = re.findall(r'\("(claude-[\w-]+)", rate\(([\d., ]+)\)\)', text)
    return {model: [float(n) for n in numbers.split(",")] for model, numbers in rows}


def spend(tree, prices):
    """List price in dollars of the engine's reviewers and builders in this worktree: (reviews, builds)."""
    folder = os.path.expanduser("~/.claude/projects/" + re.sub(r"[^A-Za-z0-9]", "-", tree))
    totals = {"You are reviewing ticket": 0.0, "You are working on ticket": 0.0}
    for main_log in glob.glob(folder + "/*.jsonl"):
        opening = None
        calls = {}
        for log in [main_log, *glob.glob(main_log[:-6] + "/**/*.jsonl", recursive=True)]:
            for line in open(log, errors="replace"):
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                message = entry.get("message") or {}
                if opening is None and entry.get("type") == "user":
                    opening = json.dumps(message.get("content"))[:200]
                if entry.get("type") == "assistant" and message.get("usage"):
                    calls[message["id"]] = message  # a reply is logged once per block, with the usage repeated
        kind = next((k for k in totals if opening and k in opening), None)
        for message in calls.values() if kind else ():
            u = message["usage"]
            rate = prices.get(message["model"].split("[")[0])
            if not rate:
                continue
            hour = (u.get("cache_creation") or {}).get("ephemeral_1h_input_tokens", 0)
            counts = [u["input_tokens"], u.get("cache_creation_input_tokens", 0) - hour, hour, u.get("cache_read_input_tokens", 0), u["output_tokens"]]
            totals[kind] += sum(n * price for n, price in zip(counts, rate)) / 1e6
    return tuple(totals.values())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=os.path.expanduser("~/.local/share/farcoolercanary/farcooler.db"))
    ap.add_argument("--tickets", type=int, default=10)
    ap.add_argument("--until", type=int)
    ap.add_argument("--since", type=int)
    args = ap.parse_args()
    db = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)

    effects, first_build = {}, {}
    for payload, in db.execute("SELECT payload FROM workflow_outbox"):
        e = json.loads(payload)
        if e["kind"] == {"Execute": "Build"}:
            first_build[e["item"]] = min(e["created_ms"], first_build.get(e["item"], e["created_ms"]))
        if e["kind"] == AGENT_REVIEW and not e["item"].startswith("group-"):
            effects[e["id"]] = e
    tickets, landed = {}, {}
    for payload, in db.execute("SELECT payload FROM workflow_events ORDER BY revision"):
        event = json.loads(payload)
        command = event["command"]
        if not isinstance(command, dict):
            continue
        body = command.get("Observe") or command.get("Resolve")
        effect = body and effects.get(body["effect"])
        if not effect:
            continue
        outcome = body["outcome"]
        kind = outcome if isinstance(outcome, str) else next(iter(outcome))
        tickets.setdefault(effect["item"], []).append(
            {"commit": effect["candidate"], "outcome": kind, "review": which(effect), "tree": (effect.get("tree") or {}).get("path"), "from": effect["created_ms"], "to": event["now_ms"]})
    for key, at in db.execute("SELECT key, status_since FROM tasks WHERE status = 'done'"):
        landed[key] = at
    chosen = [k for k in tickets if k in landed and (args.until is None or landed[k] <= args.until)
              and (args.since is None or first_build.get(k, 0) >= args.since)]
    chosen.sort(key=landed.get, reverse=args.since is None)
    chosen = sorted(chosen[:args.tickets], key=landed.get)

    rows, prices = [], rates()
    for key in chosen:
        runs = tickets[key]
        rejected = [r for r in runs if r["outcome"] == "ReviewRejected"]
        called = {r["review"] for r in runs}
        more = sum(1 for r in rejected for later in ORDER[ORDER.index(r["review"]) + 1:] if later in called)
        spent = [spend(tree, prices) for tree in {r["tree"] for r in runs if r["tree"]}]
        answered = sum(r["outcome"] in ("Passed", "ReviewRejected") for r in runs)
        rows.append((key, len({r["commit"] for r in rejected}), len(rejected), answered, more, sum(s[0] for s in spent), sum(s[1] for s in spent)))
    print("| Ticket | Rounds | Rejections | Verdicts | More | Review cost | Build cost |\n|---|---|---|---|---|---|---|")
    for key, *n in rows:
        print("| {} | {} | {} | {} | {} | ${:.2f} | ${:.2f} |".format(key, *n))
    if rows:
        columns = list(zip(*[r[1:] for r in rows]))
        for name, f in [("Median", statistics.median), ("Mean", statistics.mean)]:
            print("| **{}** | {:.1f} | {:.1f} | {:.1f} | {:.1f} | ${:.2f} | ${:.2f} |".format(name, *[f(c) for c in columns]))


if __name__ == "__main__":
    main()
