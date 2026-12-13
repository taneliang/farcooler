#!/bin/sh
# A stand-in C compiler for scripts/apple-check.sh (ov-1819, ov-1833).
#
# `cargo check` still runs dependencies' build scripts, and some compile C
# (ring, zstd-sys, libsqlite3-sys). Linux has no Apple SDK to compile it with.
# A check never links, so an empty object file is enough. Everything else, and
# the preprocessor probes cc-rs uses to tell which compiler it has, goes to
# clang: answering those too makes cc-rs take this for MSVC.
out=
prev=
compile=
for a in "$@"; do
  case "$a" in
    -E) exec clang "$@" ;;
    -c) compile=1 ;;
  esac
  [ "$prev" = -o ] && out="$a"
  prev="$a"
done
[ -n "$compile" ] && [ -n "$out" ] || exec clang "$@"
: > "$out"
