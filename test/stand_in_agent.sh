#!/bin/sh
# The agent the client's in-process tests run instead of a real one
# (`FARCOOLER_STAND_IN_AGENT`), with the agent's name and arguments after it.
# It runs in the pane's worktree: it says it ran there, and does what a test
# wrote there in `.stand-in`. Committed rather than written by a test, so no
# pane ever execs a file another test process still holds open for writing.
touch .stand-in-ran
if [ -f .stand-in ]; then
  . ./.stand-in
fi
exec sleep 60
