"""Each gate self-test's seconds in a landing check's log folders, and how long the set took: times.py <folder>..."""
import glob, json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../scripts"))
sys.dont_write_bytecode = True
import gate_self_tests
known = gate_self_tests.commands()
for folder in sys.argv[1:]:
    rows = [json.loads(l) for t in glob.glob(folder + "/*-timings.jsonl") for l in open(t)]
    rows = [r for r in rows if not r["result"].startswith("skipped")
            and (r["run"].strip() in known or r["run"].startswith(gate_self_tests.LIFETIME))]
    if not rows:
        print(os.path.basename(folder), "no gate self-test ran")
        continue
    span = max(r["end_monotonic"] for r in rows) - min(r["start_monotonic"] for r in rows)
    # One after another, other steps ran between them, so their own seconds are the fair "before".
    print(f"{os.path.basename(folder)}: {len(rows)} steps, summed {sum(r['seconds'] for r in rows):.0f} s, first start to last end {span:.0f} s")
    first = min(r["start_monotonic"] for r in rows)
    for r in sorted(rows, key=lambda r: r["start_monotonic"]):
        print(f"  {r['start_monotonic'] - first:5.0f} +{r['seconds']:4.0f} s  {r['result'][:24]}  {r['run'].strip()[:95]}")
