#!/usr/bin/env python3
"""An agent's own cargo, inside the machine's CPU budget (ov-1925).

Each Build or Review used to run its cargo at full width, outside the budget landing checks share
(scripts/machine_budget.py, ov-1887): with five build slots, load reached 23.8 on carson's 12 threads on Dec 17. Now
the runner puts a `cargo` first on such a step's PATH (crates/daemon/src/workflow_runtime/build/machine_limits.rs). In a
tree that has this script it runs here, and a cargo that compiles holds its slots while it runs. Its compilers take
tokens from the same budget as every landing check's, and a nextest run's test threads follow the slots it got.
However many builders run, they never compile more at once than the budget has; one alone may use all of it.

    cargo_budget.py SHIM_DIR [cargo arguments...]

A cargo that compiles nothing (`cargo metadata`, `cargo fmt`) runs as it would, and so does one inside a step that
holds slots already (scripts/heavy, a landing check) or on CI.
"""
import os
import shlex
import signal
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import machine_budget  # noqa: E402

# The subcommands that compile, with their aliases; `cargo nextest`, `cargo llvm-cov` and the like are plugins.
COMPILES = {"build", "b", "check", "c", "test", "t", "bench", "run", "r", "clippy", "doc", "d", "rustc", "rustdoc",
            "fix", "install", "nextest", "llvm-cov", "mutants", "miri"}
# cargo's options that take a value as the next argument, before the subcommand.
VALUED = {"-C", "-Z", "--config", "--color", "--explain"}


def subcommand(args):
    """The subcommand `cargo args` runs, or None (`cargo --version`)."""
    after_flag = False
    for arg in args:
        if after_flag:
            after_flag = False
        elif arg in VALUED:
            after_flag = True
        elif not arg.startswith(("-", "+")):
            return arg
    return None


def real_cargo(shim, path=None):
    """The first cargo on PATH that isn't the runner's shim in `shim`."""
    for folder in (os.environ.get("PATH", "") if path is None else path).split(os.pathsep):
        candidate = os.path.join(folder or ".", "cargo")
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK) and not _same(folder, shim):
            return candidate
    return None


def _same(a, b):
    try:
        return os.path.samefile(a or ".", b)
    except OSError:
        return False


def run(cmd, extra):
    """Run `cmd` to its end with `extra` added to the environment, passing on what would stop it."""
    child = subprocess.Popen(cmd, env={**os.environ, **extra})
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda n, _f: child.send_signal(n))
    while True:
        try:
            rc = child.wait()
            break
        except KeyboardInterrupt:
            pass  # the terminal sent it to cargo too; wait for cargo to finish
    return 128 - rc if rc < 0 else rc


def main(argv):
    if not argv:
        print("usage: cargo_budget.py SHIM_DIR [cargo arguments...]", file=sys.stderr)
        return 2
    shim, args = argv[0], argv[1:]
    cargo = real_cargo(shim)
    if cargo is None:
        print("cargo: no cargo on PATH besides the runner's", file=sys.stderr)
        return 127
    say = lambda m, **k: print(m, file=sys.stderr, **k)
    # Lent tokens are not capped below the budget's own size: a builder alone keeps all of it (ov-1925).
    budget = machine_budget.open_budget(say) if subcommand(args) in COMPILES else None
    if budget is None:
        os.execv(cargo, [cargo, *args])
    try:
        with machine_budget.step(budget, shlex.join(["cargo", *args]), dict(os.environ), say=say) as extra:
            return run([cargo, *args], extra)
    finally:
        budget.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
