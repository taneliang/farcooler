#!/bin/bash
# Print every live tmux pane of this Mac's canary runner, to compare before and
# after a move (ov-1606). Read only: it lists panes and changes nothing.
#
#   scripts/mac-runner-panes.sh > panes-before.txt
#   (the move)
#   scripts/mac-runner-panes.sh > panes-after.txt
#   diff panes-before.txt panes-after.txt && echo "Same panes"
#
# It covers the runner's own server (farcooler-<install id>) and each engine
# agent's server (farcooler-workflow-<session>). Those are found from running
# tmux processes: their socket folder keeps thousands of dead sockets.
set -euo pipefail

runtime="$HOME/Library/Application Support/com.farcooler.FarCoolerCanary"
servers=("farcooler-$(cat "$runtime/install-id")")
while IFS= read -r server; do
    servers+=("$server")
done < <(/bin/ps -axo command= | /usr/bin/sed -n 's/^[^ ]*tmux -L \(farcooler-workflow-[^ ]*\) .*/\1/p' | /usr/bin/sort -u)

for server in "${servers[@]}"; do
    # A server that has gone prints nothing; the diff shows its panes missing.
    tmux -L "$server" list-panes -a -F "$server #{pane_id} pid #{pane_pid} #{pane_current_command}" 2>/dev/null || true
done | /usr/bin/sort
