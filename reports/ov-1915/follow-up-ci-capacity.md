# Follow-up ticket for the owner: ci.yml capacity, so main's CI can be under 8 minutes

Title: CI: give ci.yml about 10 more slots, or cut the proof reservation, to take main's CI from 12.9 to under 8 min

## Intent
ov-1915 sharded the web walks and made the web deploy start early. Main's CI went from 20.6 to 12.9 min (5 measured runs: 13.0, 12.6, 13.2, 12.3, 13.5). Under 8 min is blocked by the account's 20-job budget, not by any one job.

## The numbers (reports/ov-1915/README.md)
- ci.yml's widest set of concurrent jobs is held at 11 by `scripts/ci-macos-capacity.py` (ci.yml 11 + macos.yml 2 + background Mac, Canary publish, baseline recorder, two retry controllers, soak controller, Nightly yield gate = 20).
- The five runs hold about 82.2 job-minutes; 11 jobs at a time cannot end before 7.5 min even if perfectly packed.
- A run under 8 min needs about 21 concurrent ci.yml jobs: Linux runner beside the archive (+1), six Rust shards (+2), Relay and Site beside the shards (+2), Wire compatibility in two halves (+1), about 8 walk/browser jobs instead of 4 (+4), Web tests in two (+1), the stable bundle split off the walks' path (+1).

## The decision (owner's)
Pick one:
1. Give ci.yml about 10 more of the account's slots (raise the account budget, or move ci.yml's share of the 20).
2. Cut the work that holds slots: the test-proof reservation (`PROOF_SLOTS = 2`, 7 of the 20, ov-1864) or the Mac lane's 2 (ov-1723).
3. Leave main at about 12.9 min. (ov-1915 itself was closed at 13 min by the manager's ruling, decision 74c94084.)

## Acceptance (if 1 or 2)
- `scripts/ci-macos-capacity.py --self-test` passes with the new split.
- The slot-bound splits above land with every walk and test still run once; no change to what blocks a landing.
- 5 green main-or-PR runs under 8 min, from `scripts/ci-job-table.py`, before and after.
- One main-push run recorded where `Web deploy request` starts before the run's last job ends.
