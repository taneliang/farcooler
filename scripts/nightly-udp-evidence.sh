#!/usr/bin/env bash
# ov-2199: run the burst tests and the reload test that stalled on the nightly
# Mac, many times each, and say what the system's UDP drop counter did.
# Evidence, not a gate: the step that runs it has continue-on-error.
#
# Totals also go out as annotations, readable on the run's page without a token.
# RUNS changes the loop size (default 50).
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
RUNS=${RUNS:-50}
log=$(mktemp -d "${TMPDIR:-/tmp}/udp-evidence.XXXXXX") || exit 1
trap 'rm -rf "$log"' EXIT

note() { # title, text
  local text=${2//'%'/%25}
  echo "::notice title=$1::${text//$'\n'/%0A}"
}

# Datagrams the system has dropped for a full socket buffer, since boot.
# Empty if this system words the counter some other way.
dropped() {
  if [ "$(uname)" = Darwin ]; then
    netstat -s -p udp | awk '/dropped due to full socket buffers/ { print $1 }'
  else
    awk '$1 == "Udp:" && $6 ~ /^[0-9]+$/ { print $6 }' /proc/net/snmp
  fi
}

counters() {
  echo "--- UDP counters $1"
  if [ "$(uname)" = Darwin ]; then
    netstat -s -p udp
    sysctl net.inet.udp.recvspace kern.ipc.maxsockbuf
  else
    grep '^Udp:' /proc/net/snmp
    sysctl net.core.rmem_default net.core.rmem_max
  fi
}

# `minus after before`, or `?` without both.
minus() { if [ -n "$1" ] && [ -n "$2" ]; then echo $(($1 - $2)); else echo '?'; fi; }

cargo test -p farcooler-rtc --test it --no-run 2>&1 | tee "$log/build" || exit 1
bin=$(sed -n 's/.*Executable.*(\(.*\))$/\1/p' "$log/build" | tail -1)
[ -x "$bin" ] || { echo "no test binary" >&2; exit 1; }

# name, test
loop() {
  local name=$1 test=$2 i ok=0 failed=0 before start took lost result first last
  local lossy=0 worst=0 slowest=0
  counters "before $name"
  first=$(dropped)
  for ((i = 1; i <= RUNS; i++)); do
    before=$(dropped)
    start=$SECONDS
    if "$bin" --exact "$test" --nocapture > "$log/run" 2>&1 && grep -q '^test result: ok. 1 passed' "$log/run"; then
      result=ok
      ok=$((ok + 1))
    else
      result=FAIL
      failed=$((failed + 1))
    fi
    took=$((SECONDS - start))
    lost=$(minus "$(dropped)" "$before")
    [ "$took" -le "$slowest" ] || slowest=$took
    if [ "$lost" != '?' ] && [ "$lost" -gt 0 ]; then
      lossy=$((lossy + 1))
      [ "$lost" -le "$worst" ] || worst=$lost
    fi
    echo "$name run $i: $result, ${took} s, $lost datagrams dropped"
    # What the burst test found the system to grant.
    [ "$name" = reload ] || [ "$i" != 1 ] || note "$name, the system's buffers" "$(grep -E 'UDP receive buffer|arrived' "$log/run")"
    if [ "$result" = FAIL ]; then
      cat "$log/run"
      [ "$failed" != 1 ] || note "$name first failure (run $i, $lost dropped)" \
        "$(grep -E -A6 'panicked|arrived|NOT CHECKED' "$log/run" | head -30)
$(grep -E 'WARN|ERROR' "$log/run" | tail -10)"
    fi
  done
  last=$(dropped)
  counters "after $name"
  note "$name" "$ok passed, $failed failed of $RUNS. Dropped for a full socket buffer: $(minus "$last" "$first") over the loop, in $lossy runs, at most $worst in one. Slowest run $slowest s."
}

# The reload test first: the burst tests overflow a default socket on purpose,
# so their drops are expected and are counted apart.
loop reload a_reloaded_page_keeps_its_connection::the_next_page_goes_on_with_every_byte_in_place
loop burst a_burst_waits_to_be_read::a_burst_sent_before_anything_reads_arrives_whole
loop shim a_burst_waits_to_be_read::a_burst_through_the_turn_shim_arrives_whole_each_way
