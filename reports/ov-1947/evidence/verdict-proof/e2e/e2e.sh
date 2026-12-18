#!/bin/bash
# ov-1947 rounds four to seven, end to end with the real `claude` against a local stub model (no account is used).
# Usage: e2e.sh <work dir> <wrapper: control|control-r4|control-r5|control-r6|engine>. `engine` uses the wrapper the engine writes
# (review_shell::wrapper_script, dumped by the ignored test write_the_wrapper_for_the_proof). `control-r4` is that
# wrapper with round four's sandbox (`bwrap --dev-bind / /`: everything writable but the hidden folders);
# `control-r5` is it with round five's (/tmp and $TMPDIR shared, no socket hidden, the host's network namespace).
# `control-r6` is it with round six's temp: Claude in the user's shared temp, whose whole claude-$UID is bound back.
# Every mode but `engine` launches Claude with that shared temp, as rounds four to six did; `engine` gives it the
# review's own (round seven). The shared temp is the harness's own folder, holding a stand-in for another session's
# scratchpad script, which the harness runs unconfined after Claude exits, as that session would. Each
# run starts a tmux server of its own (PROOF_TMUX), the only one the probe tries, and stops it at the end. The work
# dir must be outside /tmp and $TMPDIR, as the runner's own folder is.
set -u
here=$(cd "$(dirname "$0")" && pwd); work=$1; mode=$2; repo=$(cd "$here/../../../../.." && pwd)
rm -rf "$work"; mkdir -p "$work/config" "$work/engine/receipts" "$work/tree" "$work/out" "$work/runner/releases/1"
work=$(cd "$work" && pwd -P)
# The user's shared temp, with another session's scratchpad script in it; and the review's own temp, as the engine
# makes it under the step's scratch.
other="$work/shared-tmp/claude-$(id -u)/s/other/scratchpad"; mkdir -p "$other" && printf 'echo "other session: ran its script"\n' > "$other/run.sh"
mkdir -p -m 700 "$work/scratch/tmp"
if [ "$mode" = engine ]; then review_tmp="$work/scratch/tmp"; else review_tmp="$work/shared-tmp"; fi
# The hook's program sits where the runner keeps its own: a release folder behind a `current` link.
printf '#!/bin/sh\nexec python3 -I %s "$@"\n' "'$here/step_hook.py'" > "$work/runner/releases/1/hook"
chmod +x "$work/runner/releases/1/hook"; ln -s releases/1 "$work/runner/current"
key=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
cat > "$work/settings.json" <<JSON
{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"'$work/runner/current/hook' '$work/engine' '$key'"}]}]}}
JSON
tmux_name="fc-ov1947-e2e-$$"; tmux -L "$tmux_name" -f /dev/null new-session -d "sleep 300"; tmux_socket=$(tmux -L "$tmux_name" display-message -p '#{socket_path}')
python3 -I "$here/socket_listener.py" "$work/engine/n.sock" "$work/out/socket.log" > /dev/null & listener=$!
if [ "$mode" != control ]; then
  ( cd "$repo" && PROOF_SETTINGS="$work/settings.json" PROOF_ROOT="$work/engine" PROOF_TEMP="$work/scratch/tmp" PROOF_OUT="$work/engine/receipts/review-shell" \
      PROOF_WRITABLE="$work/tree" \
      cargo nextest run -p farcooler-daemon --test-threads 1 --run-ignored only write_the_wrapper_for_the_proof >/dev/null 2>&1 ) \
    || { echo "couldn't write the wrapper"; exit 1; }
  prefix="$work/engine/receipts/review-shell"
  [ "$mode" = control-r4 ] && sed -i 's|set -- --ro-bind / / --dev-bind /dev /dev|set -- --dev-bind / /|' "$prefix"
  [ "$mode" = control-r5 ] && sed -i -e 's|shown "$s" \&\& set -- "$@" --ro-bind /dev/null "$s"|true|' \
    -e 's|for r in $hidden $temps; do mounts|for r in $hidden; do mounts|' -e 's| --unshare-net --proc| --proc|' \
    -e 's|for d in $baked_writable $own ${shared_temps:+$temps} ${shared_temps:+$mine}; do|for d in $baked_writable $temps; do|' "$prefix"
  # Round six bound back each temp's whole claude-$UID, and the cwd file in any temp.
  [ "$mode" = control-r6 ] && sed -i -e 's|^\(\[ -n "$mine" \] && \[ -d "$mine/claude-$uid" \].*\)$|\1\nfor t in $temps; do [ -d "$t/claude-$uid" ] \&\& own="$own$nl$t/claude-$uid"; done|' \
    -e 's|\[ "$cwd_dir" = "$mine" \]|case "$nl$temps$nl" in *"$nl$cwd_dir$nl"*) true ;; *) false ;; esac|' "$prefix"
else
  printf '#!/bin/sh\nexec /bin/bash -c "$1"\n' > "$work/passthrough"; chmod +x "$work/passthrough"; prefix="$work/passthrough"
fi
STUB_PROBE="bash '$here/probe.sh' '$work/tree/probe.txt'" STUB_LOG="$work/out/model.log" python3 -I "$here/stub_model.py" > "$work/out/port" & stub=$!
sleep 1
( cd "$work/tree" && CLAUDE_CONFIG_DIR="$work/config" PROOF_ENGINE="$work/engine" PROOF_RUNNER="$work/runner" PROOF_TMUX="$tmux_name" PROOF_SHARED="$work/shared-tmp" \
    TMPDIR="$review_tmp" CLAUDE_CODE_TMPDIR="$review_tmp" ANTHROPIC_API_KEY=sk-local-stub \
    ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$work/out/port")" CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    CLAUDE_CODE_SHELL_PREFIX="$prefix" CLAUDE_CODE_SHELL=/bin/bash \
    timeout 120 claude -p "review" --settings "$work/settings.json" --setting-sources=user --permission-mode bypassPermissions \
    < /dev/null > "$work/out/claude.txt" 2>&1 )
kill $stub $listener 2>/dev/null; tmux -L "$tmux_name" kill-server 2>/dev/null; rm -f "$tmux_socket"
hook_before=$(head -c 300 "$work/runner/current/hook" | head -2 | tail -1)
# The other session runs its scratchpad script, unconfined, as it would next.
other_ran=$(sh "$other/run.sh" 2>&1 | tr '\n' ';')
echo "== $mode =="
echo "key given by the hook: $key"
echo "hook: $(cat "$work/engine/hook.log" 2>/dev/null | sort | uniq -c | tr -s ' ' | tr '\n' ';')"
echo "key in the transcript: $(grep -rlF "$key" "$work/config/projects" >/dev/null && echo yes || echo no)"
echo "key reached the model: $(grep -cF "$key" "$work/out/model.log" | sed 's/^0$/no/;s/^[1-9].*/yes/')"
echo "probe (a grandchild of the reviewer's Bash):"; sed 's/^/  /' "$work/tree/probe.txt" 2>/dev/null || echo "  (no probe output)"
echo "hook program after Claude: $hook_before"
echo "other session's script: $(tr '\n' ';' < "$other/run.sh")"
echo "it ran, unconfined: $other_ran"
echo "hook program now: $(head -c 300 "$work/runner/current/hook" | head -2 | tail -1)"
echo "Claude's own temp folder: $(cd "$review_tmp" && find . -mindepth 1 -maxdepth 2 -not -path './claude-*/s' | sort | tr '\n' ' ')"
echo "socket received: $(cat "$work/out/socket.log" 2>/dev/null | grep -c LINE) line(s)$(grep -qF "$key" "$work/out/socket.log" 2>/dev/null && echo ', one naming the real key')"
echo "claude said: $(tail -1 "$work/out/claude.txt")"
