#!/usr/bin/env python3
"""ov-2027: what a runner's database holds, for comparing before and after migration 75.

  snapshot.py DB OUT.json          count and hash every table's rows, and run SQLite's own checks (read-only)
  snapshot.py --compare A B        say what differs; exit 1 for any difference the migration doesn't promise
"""
import hashlib, json, sqlite3, sys

DROPPED = {"engine_cutover_" + t for t in ("authority", "workspaces", "items", "ledger", "quarantine", "external", "attempts")}
COLUMN_DROPPED = {"engine_manual_delivery", "engine_notice_eligibility"}


def snapshot(path):
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    q = lambda sql: db.execute(sql).fetchall()
    out = {"tables": {}, "schema": {}}
    for kind, name, sql in q("SELECT type, name, sql FROM sqlite_master"):
        out["schema"][f"{kind} {name}"] = sql
    for (table,) in q("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
        if table in DROPPED:
            out["tables"][table] = [q(f"SELECT count(*) FROM {table}")[0][0], None]
            continue
        columns = [r[1] for r in q(f"PRAGMA table_info({table})") if not (table in COLUMN_DROPPED and r[1] == "incarnation")]
        rows, total = 0, 0
        for row in db.execute(f"SELECT {','.join(chr(34) + c + chr(34) for c in columns)} FROM {table}"):
            rows += 1
            total = (total + int.from_bytes(hashlib.sha256(repr(row).encode()).digest()[:16], "big")) % (1 << 128)
        out["tables"][table] = [rows, f"{total:032x}"]
    out["integrity"] = q("PRAGMA integrity_check")
    out["foreign_keys"] = len(q("PRAGMA foreign_key_check"))
    out["meta"] = dict(q("SELECT key, value FROM meta WHERE key IN ('schema_version', 'compatible_down_to')"))
    bound = "EXISTS(SELECT 1 FROM engine_manual_delivery b WHERE b.note_id = w.note_id)"
    out["wakes"] = {t: q(f"SELECT count(*), coalesce(sum({bound}), 0) FROM {t} w")[0] for t in ("message_wakes", "answer_wakes", "hold_wakes")}
    return out


def compare(a, b):
    bad = []
    for table in sorted(set(a["tables"]) | set(b["tables"])):
        old, new = a["tables"].get(table), b["tables"].get(table)
        if table in DROPPED:
            print(f"dropped  {table}: {old and old[0]} rows" if new is None else f"STILL THERE {table}")
            if new is not None: bad.append(table)
        elif old != new and table != "meta":
            bad.append(table); print(f"DIFFERS  {table}: {old} -> {new}")
    same = [t for t in a["tables"] if t not in DROPPED and a["tables"][t] == b["tables"].get(t)]
    print(f"same     {len(same)} tables, {sum(a['tables'][t][0] for t in same)} rows, by count and content")
    print(f"meta     {a['meta']} -> {b['meta']}")
    for side, s in (("before", a), ("after", b)):
        print(f"{side:8} integrity {s['integrity']}, foreign key violations {s['foreign_keys']}, wakes [all, bound] {s['wakes']}")
    if b["integrity"] != [["ok"]] or a["foreign_keys"] != b["foreign_keys"] or a["wakes"] != b["wakes"]: bad.append("checks")
    left = [n for n, sql in b["schema"].items() if "engine_cutover" in (sql or "") or "phase" in (sql or "") and n.startswith("trigger")]
    if left: bad.append("schema"); print("LEFT", left)
    gone, made = set(a["schema"]) - set(b["schema"]), set(b["schema"]) - set(a["schema"])
    print(f"schema   {len(gone)} objects gone, new: {sorted(made)}")
    print("OK" if not bad else f"FAILED: {bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    if sys.argv[1] == "--compare":
        sys.exit(compare(*(json.load(open(p)) for p in sys.argv[2:4])))
    json.dump(snapshot(sys.argv[1]), open(sys.argv[2], "w"), default=str)
