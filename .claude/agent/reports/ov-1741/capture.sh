#!/usr/bin/env bash
# usage (in services/web): capture.sh OUT_ROOT LOGDIR
out=$1; logs=$2
mkdir -p "$out" "$logs"
export WEB_WASM_DIR="$FARCOOLER_SCRATCH/wasm"
export WORK_VIEW_BIN="$FARCOOLER_SCRATCH/target/debug/examples/work_view_bin"
export PLAN_VIEW_BIN="$FARCOOLER_SCRATCH/target/debug/examples/plan_view_bin"
run() { local name=$1; shift; timeout 420 "$@" > "$logs/$name.log" 2>&1; echo "$name $?"; }
run screens node test/browser/screens-capture.mjs "$out/screens"
run shell node test/browser/shell-check.mjs "$out/shell"
run needs node test/browser/needs-capture.mjs "$out/needs"
run plan node test/browser/plan-capture.mjs "$out/plan"
run workflow node test/browser/workflow-cancelled-capture.mjs "$out/workflow"
run connect node test/browser/connect-capture.mjs "$out/connect"
run chat node test/browser/chat-check.mjs --screenshots "$out/chat"
run chatfiles node test/browser/chat-files-check.mjs "$out/chatfiles"
run split node test/browser/split-check.mjs "$out/split"
run ticket node test/browser/ticket-check.mjs "$out/ticket"
run work node test/browser/work-check.mjs "$out/work"
run board node test/browser/board-check.mjs "$out/board"
run planrender node test/browser/plan-render-check.mjs
run pins node test/browser/pins-check.mjs
[ -f "$FARCOOLER_SCRATCH/engine.json" ] && run engine node test/browser/engine-check.mjs "$FARCOOLER_SCRATCH/engine.json" "$out/engine"
[ -x "$FARCOOLER_SCRATCH/target/debug/examples/account_view_bin" ] && ACCOUNT_VIEW_BIN="$FARCOOLER_SCRATCH/target/debug/examples/account_view_bin" run account node test/browser/account-capture.mjs "$out/account"
exit 0
