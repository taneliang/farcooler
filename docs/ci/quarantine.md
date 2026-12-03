# Flaky-test quarantine (ov-1229)

`.config/quarantine.txt` lists tests that flake and are being fixed. Each line names a test, the ticket
that tracks its fix and an expiry date (the format is documented at the top of that file). It starts empty.

**Adding a test** is a one-line edit, made when the flake's ticket is filed. Nothing opens a PR, branch or ticket for you.

**What a listed test gets.** CI's full Rust run and the lane gate both run
`python3 scripts/quarantine.py run -- cargo nextest run --profile ci ...`. A listed test that fails is rerun,
up to twice. If a rerun passes, the run prints `flaky (quarantined): <binary> <test> ... (<ticket>)` and stays green. If it fails
every rerun, the run fails as before. A test that is not listed gets no rerun. With an empty list the command runs unchanged.

**Name resolution.** Names are checked where a build exists. `quarantine.py run` resolves every listed
`<binary-id> <test-name>` against `cargo nextest list --workspace --message-format json` before testing, in CI's Rust job and
in the lane gate, and refuses to run on a name that is not there. That is what nextest will run, so every way of declaring a
test is covered: inline modules, file modules (`mod x;`), `#[path = "..."]` modules (also inside an inline module),
integration tests and custom `[[test]]`/`[[bin]]` targets, and macro-generated tests. Doctests are not in
nextest's inventory and cannot be quarantined.

**Expiry.** An entry's date is a deadline for its ticket, in UTC.

| When | What happens |
| --- | --- |
| From 5 days before | The heartbeat (`python3 scripts/quarantine.py --warn`), the lint and the landing check warn, naming the test, its ticket and the date. Nothing fails. |
| On and after the date, in a landing check | It fails a change that touches the quarantined test's crate (`crates/<dir>/`) or `.config/quarantine.txt`. Every other change passes with the warning, and the test keeps its reruns. |
| On and after the date, in CI on main and on pull requests | It fails. CI runs on every push, so main is red until the entry is fixed, removed or renewed. |

`scripts/lane-gate.py` scopes the check: it writes the changed paths to a file and names it in `QUARANTINE_CHANGED_FILES`.
With that variable unset, as in CI or a bare `--lint`, every expired entry fails. A crate that can't be found blocks.

**The lint.** `scripts/quarantine.py --lint` (the wire job, no build) fails on a malformed line, a duplicate or a blocking
expired entry. With no inventory it does not judge names, so it never rejects a valid inventory-only entry; give it
`--inventory FILE` (nextest's JSON) or `--nextest` to match names too. `--source` is the fallback source scan: it follows
`mod x;` and `#[path]` from each Cargo target's root and needs the exact binary id and full name to be a test function. It cannot see
macro-generated tests, `[[test]]` paths or `#[path]` inside an inline module.

**Removing an entry** when the fix lands is a one-line deletion.

**Renewing an entry.** The orchestrator renews, on behalf of the ticket named on the line. A builder or reviewer working
another ticket never does; they report the warning and carry on. Renew on the first warning, not on the day:

1. Check the ticket. If the fix has landed, remove the line instead.
2. If it hasn't, record why on that ticket, with the new date:
   `farcooler task note <ticket> --kind decision --body "<why it needs until YYYY-MM-DD>" --actor manager`. Pick a date
   no more than two weeks out.
3. Change only the date on that line of `.config/quarantine.txt`, in a commit that names the ticket, and land it like any
   other change. A change to the list is checked strictly, so renew or remove every entry that has already expired in the
   same commit.

`python3 scripts/quarantine-test.py` is the self-test: the lint's cases, expiry under a fake clock, and real nextest runs of a scratch crate
(a flake that passes on rerun, one that fails every rerun, an unlisted failure, a flake beside a real failure).
