#!/bin/bash
rev=$1
EX=(':!reports' ':!.claude/agent/reports' ':!test/fixtures/landing-gate' ':!scripts/fixtures' ':!scripts/ov-1326-report.md' ':!scripts/rust-select-landings.json' ':!proto/baseline' ':!test/fixtures/plan-*.json' ':!crates/core/captures')
g() { local mode=$1; shift; if [ "$rev" = WORKTREE ]; then git grep -I --untracked $mode "$@" -- . "${EX[@]}"; else git grep -I $mode "$@" "$rev" -- . "${EX[@]}"; fi; }
cnt() { local lbl=$1; shift; local n f; n=$(g -c "$@" | awk -F: '{s+=$NF} END{print s+0}'); f=$(g -l "$@" | wc -l | tr -d ' '); printf '| %s | %s | %s |\n' "$lbl" "$n" "$f"; }
if [ "$rev" = WORKTREE ]; then files() { git ls-files -co --exclude-standard | while read -r p; do [ -e "$p" ] && echo "$p"; done; }; else files() { git ls-tree -r --name-only "$rev"; }; fi
echo "| Go source files (.go, go.mod, go.sum), whole tree incl. reports | $(files | grep -cE '(\.go|(^|/)go\.(mod|sum))$') | |"
cnt 'tailcat (any case)' -i -e tailcat
cnt 'DERP (derp, derper, derp_map, derp-hosts)' -i -w -E -e 'derp|derper|derp_map|derp-hosts'
cnt 'FARCOOLER_DERP_MAP' -e FARCOOLER_DERP_MAP
cnt 'node key (node_key, nodeKey, node-key, nodekey)' -i -E -e 'node[_-]?key'
cnt 'actions/setup-go' -e setup-go
cnt 'tunnel-e2e, tunnel-smoke, tunnel-helper' -E -e 'tunnel-(e2e|smoke|helper)'
cnt 'conn_blob, connBlob' -i -E -e 'conn_?blob'
cnt 'allowlist.rs' -e 'allowlist\.rs'
cnt 'runner pipe' -e 'runner pipe'
cnt 'pipe module (pipe::, PipeStream, argv_is_a_runner_pipe)' -E -e 'pipe::|PipeStream|argv_is_a_runner_pipe'
cnt 'Reach::Pipe' -E -e 'Reach::Pipe|Pipe \{ argv'
cnt 'tunnel trouble (SshError::Tunnel, pipeFailed, "tunnel" word)' -E -e 'SshError::Tunnel|Tunnel \{ code|pipeFailed|"tunnel": "(tunnel|io)"'
# Go toolchain commands in scripts and CI. Scoped to scripts/ and .github/ so
# English prose ("go build the file", "go install it") elsewhere is not counted.
gs() { local mode=$1; shift; if [ "$rev" = WORKTREE ]; then git grep -I --untracked $mode "$@" -- scripts .github "${EX[@]}"; else git grep -I $mode "$@" "$rev" -- scripts .github "${EX[@]}"; fi; }
GO_CMD='(^|[[:space:](;&|])go (build|mod|get|vet|test)( |$)'
printf '| %s | %s | %s |\n' 'go build / go mod in scripts (scripts/, .github/)' "$(gs -c -E -e "$GO_CMD" | awk -F: '{s+=$NF} END{print s+0}')" "$(gs -l -E -e "$GO_CMD" | wc -l | tr -d ' ')"
cnt 'farcooler-tunnel, tunnel_binary' -E -e 'farcooler-tunnel|tunnel_binary'
