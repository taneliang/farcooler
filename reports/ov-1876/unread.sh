#!/usr/bin/env bash
# The proof behind LANDING_UNREAD: put garbage in every file it names, then run the gate's self-tests.
#   reports/ov-1876/unread.sh <scratch folder>
# gate-test-fixture-test.py and lane-gate-lifetime-test.py are left out: they run lane-gate.py --self-test again.
set -euo pipefail
here=$(git rev-parse --show-toplevel); tree=$(mktemp -d "$1/unread.XXXXXX"); trap 'rm -rf "$tree"' EXIT
git clone -q --shared "$here" "$tree/repo"; cd "$tree/repo"
export PYTHONDONTWRITEBYTECODE=1 HEAVY_LOCK_HELD=1
python3 - <<'P'
import sys; sys.path.insert(0, "scripts")
import landing_policy as p
for name in p.LANDING_UNREAD:
    assert open(name).read()
    open(name, "w").write("{{{ garbage\n")
skip = ("gate-test-fixture-test.py", "lane-gate-lifetime-test.py")
open("../commands", "w").write("".join(c + "\n" for c in sorted([*p.SELF_TESTS, *p.LANDING_SELF_TESTS]) if not c.endswith(skip)))
P
git status --short
git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qam garbage
failed=0
while read -r command; do
  code=0; bash -c "$command" > ../log 2>&1 < /dev/null || code=$?
  echo "exit $code  $command"; [ "$code" = 0 ] || { failed=1; tail -30 ../log; }
done < ../commands
exit "$failed"
