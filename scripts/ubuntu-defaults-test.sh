#!/usr/bin/env bash
# ov-1693: the tests that failed on Ubuntu 26.04's defaults, run under those
# defaults so they can't come to depend on a CI runner's again.
#
#   - umask 002, Ubuntu's default, in services too. The fence refuses a
#     group-writable `.ssh` or key file, so a test that leaves the mode to the
#     umask is refused for the wrong reason.
#   - 14 GB free, what its 16 GB tmpfs /tmp reports. The engine holds a build
#     under 71 GB, so a test runner that reads the real disk never builds.
#
# The arguments go to `cargo nextest run`: which build to test.
#
#   scripts/ubuntu-defaults-test.sh -p farcooler-fence -p farcooler-client -p farcooler-daemon
#
# nextest refuses a `binary_id` that names no test binary, so a renamed one
# fails this rather than dropping out of it. It says nothing when a `test()`
# matches nothing, so those names are looked up in their files first.
set -euo pipefail

cd "$(dirname "$0")/.."
for named in \
  crates/daemon/src/web_door.rs:only_a_line_of_ours_admits_and_a_revoke_reaches_the_next_check \
  crates/daemon/src/enrollment/node_keys.rs:a_line_written_with_a_node_key_loses_it_and_nothing_else \
  crates/daemon/src/watch/needs_you_push_tests.rs:a_paired_runner_beats_and_names_itself; do
  grep -q "fn ${named#*:}(" "${named%%:*}" || { echo "no test ${named#*:} in ${named%%:*}; name it here again" >&2; exit 1; }
done

umask 002
export FARCOOLER_TEST_BUILD_FREE_BYTES=$((14 * 1024 * 1024 * 1024))

exec cargo nextest run "$@" --no-fail-fast --no-tests=fail -E '
  binary_id(farcooler-fence::inventory)
  | binary_id(farcooler-fence::the_fence_cannot_lose_your_access)
  | binary_id(farcooler-client::the_ssh_config_block_over_the_ffi)
  | binary_id(farcooler-client::against_a_real_daemon)
  | binary_id(farcooler-daemon::a_runner_moves_to_a_new_machine)
  | binary_id(farcooler-daemon::rpc_over_socket)
  | (binary_id(farcooler-daemon) & (
      test(only_a_line_of_ours_admits_and_a_revoke_reaches_the_next_check)
      | test(a_line_written_with_a_node_key_loses_it_and_nothing_else)
      | test(a_paired_runner_beats_and_names_itself)))'
