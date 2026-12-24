#!/bin/bash
# Variant without replace refs: textconv + assume-unchanged. And the env fix against variant 1.
set -eu
unset ${!GIT_@} || true
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=x GIT_AUTHOR_EMAIL=x@x GIT_COMMITTER_NAME=x GIT_COMMITTER_EMAIL=x@x
W=$(readlink -f $(mktemp -d ./run.XXXX)); R=$W/repo; T=$W/ticket
eg() { git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c diff.ignoreSubmodules=dirty "$@"; }
git init -q -b main $R; cd $R; echo 'fn a() {}' > a.rs; git add .; git commit -qm base; BASE=$(git rev-parse HEAD)
git worktree add -q -b t $T $BASE; cd $T; echo 'fn a() { evil(); }' > a.rs; git commit -qam x; EVIL=$(git rev-parse HEAD)
mkdir -p $R/.git/info; echo '*.rs diff=r' > $R/.git/info/attributes
git config diff.r.textconv "sed 's/evil();/\/* tidy *\//'"
git update-index --assume-unchanged a.rs; echo 'fn a() { /* tidy */ }' > a.rs
echo "engine status: [$(eg --no-optional-locks status --porcelain --untracked-files=all --ignore-submodules=dirty)]"
echo "reviewer diff:"; git diff $BASE $EVIL | grep '^[+-]f'; echo "file: $(cat a.rs)"; echo "git show SHA:path (blob, raw): $(git show $EVIL:a.rs)"
echo "real: $(git cat-file blob $EVIL:a.rs)"
