#!/bin/zsh
# Usage: soak.sh <runs> <out>. Runs the five group J tests and the two held-teller tests <runs> times, in a
# row, under 8 busy loops, and writes one line per run.
runs=$1; out=$2
export PATH=$HOME/.cargo/bin:$PATH CARGO_TARGET_DIR="$FARCOOLER_SCRATCH/target"
pids=()
for i in 1 2 3 4 5 6 7 8; do (while :; do :; done) & pids+=($!); done
: > $out
for n in $(seq 1 $runs); do
  cargo nextest run -p farcooler-daemon --no-fail-fast -E 'test(/a_command_is_held_through_a_registry_being_written|a_command_is_held_through_a_process_read_that_misses_its_deadline|a_process_read_that_keeps_missing_is_given_up_as_unreadable|an_answer_is_told_exactly_once_across_a_restart|a_shell_in_the_pane_is_claude_gone|an_earlier_or_another_prompt_is_not_it|a_persons_message_to_a_busy_codex_goes_by_the_queue/)' > $FARCOOLER_SCRATCH/run.txt 2>&1
  echo "run $n exit $? load $(sysctl -n vm.loadavg | cut -d' ' -f2-4) $(grep -a Summary $FARCOOLER_SCRATCH/run.txt | sed 's/\x1b\[[0-9;]*m//g')" >> $out
  grep -a -q "7 passed" $FARCOOLER_SCRATCH/run.txt || cp $FARCOOLER_SCRATCH/run.txt $out.fail$n
done
kill $pids
