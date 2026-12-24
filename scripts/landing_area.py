"""What a landing check of a large crate runs, and what it starts from (ov-1867, docs/landing-check.md).

Two parts, both for --landing alone. CI uses neither.

select() narrows a crate's tests from all of them to the changed modules'. The daemon's 4,400 tests took
385 s, and its 77 integration binaries another 80 s to link, for any edit to any of its 615 files.

take() and keep() carry the compiled third-party crates from one landing check to the next. Each check
runs in a fresh checkout, so it compiled about 400 of them in each of its target folders. Only units of
registry crates are kept, as scripts/dependency-seed.py does for builders and for its reasons: Cargo judges
a workspace crate by file times, a registry crate by version and flags. Builders' own seed has another
debug level, so its units are no use here.
"""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

# ---------------------------------------------------------------- tests

# Crates whose tests are selected by module. The others run whole: they are small.
CRATES = {"farcooler-daemon": "crates/daemon"}
# Always run: the built daemon answers over its socket.
SMOKE = {"farcooler-daemon": ("rpc_over_socket",)}
# A changed module's whole subtree runs up to this many tests (workflow_runtime has 739, watch 715).
SUBTREE_TESTS = 300
# The modules, and the integration tests, that name a changed module run when there are at most this many.
# More than that means a name everything uses, and is CI's.
DEPENDENTS = 8
# How long the chosen tests may take in all, one after another, by their last times (ov-1892): about 10 s beside each
# other, 30 s at four at once. The changed files' own tests come first, and the shortest first, so this drops the
# fewest. A test over LONG_SECONDS runs only for its own file: one of 45 s ran for every change that named its module.
# The rest is CI's.
TEST_SECONDS, LONG_SECONDS, RECENT_DAYS = 120, 10, 14
# The engine is one module with 860 tests that drive each other's code through Runtime, so its changed files' own tests
# miss most of what a change breaks (ov-2124: a change in coding/ broke a test in wire/, and main went red). A change in
# it also runs the tests of the engine modules that use the changed ones, nearest first, for up to ENGINE_SECONDS one
# after another: about 75 s at the gate's usual 16 threads. All of them take 4,100 s, or 275 s at 16.
ENGINE = {"farcooler-daemon": "workflow_runtime"}
ENGINE_SECONDS = 1100
# Linux takes at most 128 KiB in one argument, and the filter is in one (`bash -c <the step>`): the names over_budget()
# leaves out came to 248 KB for a change to every file. The rest of the step is under 3 KB.
FILTER_BYTES = 96 << 10
PASSED = re.compile(r"^ +(?:PASS|LEAK) \[ *([\d.]+)s\] +(?:\([^)]*\) +)?(\S+) (\S+)$", re.M)
TEST_ATTRIBUTE = re.compile(r"^\s*#\[(?:tokio::)?test\b", re.M)
DECLARATION = re.compile(
    r"^[ \t]*((?:#\[[^\n]*\]\s*)*)(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;", re.M)
PATH_ATTRIBUTE = re.compile(r'path\s*=\s*"([^"]+)"')


def module_files(source):
    """{file: module path} for every file lib.rs reaches through `mod name;`, #[path] included."""
    found, queue = {}, [(source / "lib.rs", "", source)]
    while queue:
        file, module, folder = queue.pop()
        if file in found:
            continue
        found[file] = module
        for attributes, name in DECLARATION.findall(file.read_text(errors="replace")):
            given = PATH_ATTRIBUTE.search(attributes)
            places = [file.parent / given[1]] if given else [folder / f"{name}.rs", folder / name / "mod.rs"]
            for place in (Path(os.path.normpath(p)) for p in places):
                if place.is_file():
                    inner = place.parent if place.name == "mod.rs" else place.parent / place.stem
                    queue.append((place, f"{module}::{name}".lstrip(":"), inner))
                    break
    return found


def _names(module):
    """Matches source that names `module` by its last part: `name::x`, or `name` in a `use`."""
    name = re.escape(module.split("::")[-1])
    return re.compile(rf"\b{name}::|^\s*(?:pub\s+)?use\s[^;]*\b{name}\b", re.M)


ITEM = re.compile(r"^\s*pub(?:\([^)]*\))?\s+(?:async\s+|const\s+|unsafe\s+)*"
                  r"(?:fn|struct|enum|trait|type|const|static)\s+(\w+)", re.M)


def engine_users(texts, engine, changed):
    """{module: steps} for the modules of `engine` that use a `changed` one, itself 0 steps away.

    One module uses another when it names it (`review_agent::x`), when it has the name of something only that one
    declares `pub` (a method of Runtime is called without its module's name), or when it is written inside it. A name
    that two modules declare says nothing, so it is not followed. Macros, trait impls and what a file opened at run time
    ties together are not seen."""
    code = {m: re.sub(r"//.*", "", text) for m, text in texts.items() if m == engine or m.startswith(engine + "::")}
    declared = {}
    for module, text in code.items():
        for name in ITEM.findall(text):
            declared.setdefault(name, set()).add(module)
    owner = {name: next(iter(modules)) for name, modules in declared.items() if len(modules) == 1}
    # A module's last name can be an ordinary word (`tests`), so it has to stand where a path does.
    named = {m: _names(m) for m in code if m.rpartition("::")[2] not in ("tests", engine)}
    users = {}
    for module, text in code.items():
        words = set(re.findall(r"\w+", text))
        used = {owner[word] for word in words & owner.keys()} | {module.rpartition("::")[0]}
        used |= {m for m, names in named.items() if m.rpartition("::")[2] in words and names.search(text)}
        for other in used - {module}:
            users.setdefault(other, set()).add(module)
    steps = {module: 0 for module in changed if module in code}
    queue = list(steps)
    for module in queue:
        for user in sorted(users.get(module, ())):
            if user not in steps:
                steps[user] = steps[module] + 1
                queue.append(user)
    return steps


def test_times(repo, package):
    """{(test's name, whether it is an integration test): seconds}: `package`'s tests in recent landing checks.

    Read from the logs the engine keeps beside its landing trees (output-wf1-*/rust-*.log), the newest time of each.
    Nothing is written: a test left out for RECENT_DAYS has no time, so it runs and is timed again. An engine test keeps
    its last time however old: some 200 are left out of most checks, and would all come back on one day."""
    times, oldest = {}, time.time() - RECENT_DAYS * 86400
    if not TREE.fullmatch(Path(repo).resolve().name):
        return times  # not a landing tree: there are no logs to read
    logs = []
    for log in Path(repo).resolve().parent.glob("output-wf1-*/rust-*.log"):
        try:
            logs.append((log.stat().st_mtime, log))
        except OSError:
            continue  # the engine removed it meanwhile
    engine = ENGINE.get(package, "") + "::"
    for when, log in sorted(logs):
        try:
            text = log.read_text(errors="replace")
        except OSError:
            continue
        for seconds, binary, name in PASSED.findall(text):
            if binary in (package, f"{package}::it") and (when > oldest or name.startswith(engine)):
                times[name, binary != package] = float(seconds)
    return times


def over_budget(times, steps, limit, module=None):
    """The tests left to CI, when the chosen ones may take `limit` seconds in all. A test with no known time always runs.

    `steps` says how far a test is from the change: 0 in a changed file, None when it isn't chosen. The nearest come
    first, and of those the shortest. With `module`, which names a test's module, the modules as near get equal shares
    of the time instead: one with little to run then runs whole, whatever its tests took last time, and the few with
    minutes of tests lose their longest."""
    left, total, shares = set(), 0.0, {}
    chosen = []
    for seconds, test in sorted((seconds, test) for test, seconds in times.items()):
        if (far := steps(*test)) is not None:
            place = module(test[0]) if module else test
            shares[place] = shares.get(place, 0.0) + seconds
            chosen.append((far, shares[place], seconds, test))
    for far, _, seconds, test in sorted(chosen):
        if (far and seconds > LONG_SECONDS) or total + seconds > limit:
            left.add(test)
        else:
            total += seconds
    return left


def without(spared, room, keep=()):
    """(what a filter takes away from the unit tests, from the integration tests, the modules left out whole).

    `spared` holds (name, whether it is an integration test). The names of one module's tests share one term. When the
    terms are over `room` bytes, the modules with the longest lists are left out whole, so that the fewest are. Those
    in `keep`, integration modules, never are."""
    groups = {}
    for name, apart in sorted(spared):
        module, _, test = name.rpartition("::")
        groups.setdefault((module, apart), []).append(test)
    def term(module, tests):
        return f"test(/^{module + '::' if module else ''}{tests}$/)"
    terms = {(module, apart): term(module, f"({'|'.join(tests)})") for (module, apart), tests in groups.items()}
    whole, size = set(), sum(len(text) + 3 for text in terms.values())
    for module, apart in sorted(terms, key=lambda group: (-len(terms[group]), group)):
        if size <= room:
            break
        if not module or (apart and module.split("::")[0] in keep):
            continue
        shorter = term(module, "[^:]+")
        size -= len(terms[module, apart]) - len(shorter)
        terms[module, apart] = shorter
        whole.add((module, apart))
    def less(integration):
        ours = [terms[group] for group in sorted(terms) if group[1] == integration]
        return f" - ({' | '.join(ours)})" if ours else ""
    return less(False), less(True), whole


def select(repo, package, changes, times=None):
    """The nextest arguments for `package`'s share of `changes`.

    {"targets": [...], "filter": str, "modules": [...], "tests": [...], "left": [...], "spared": [...]}. Runs the tests in each
    changed file; under a changed module, or beside it by name (`x_tests` for `x`); in the few modules and
    integration tests that name it; for a change in the ENGINE, in the engine modules that use it; and SMOKE. Less what
    over_budget() leaves out, by `times` (test_times); `spared` names those. `left` says what else was found and left to CI. A
    changed file this can't place (a manifest, a build script, a fixture nothing here includes by name) selects nothing
    by itself: it ran all 4,400 tests, for 340 s (ov-1892).
    The check still compiles and lints everything, and CI runs every test before the landing reaches main.
    """
    root = Path(repo) / CRATES[package]
    source, prefix = root / "src", CRATES[package] + "/"
    files = module_files(source)
    texts = {module: file.read_text(errors="replace") for file, module in files.items()}
    counts = {module: len(TEST_ATTRIBUTE.findall(text)) for module, text in texts.items()}
    # One integration binary, `it` (ov-1884): each of its modules is a file beside tests/it/main.rs.
    integration = {file.stem: file.read_text(errors="replace") for file in sorted((root / "tests/it").glob("*.rs"))
                   if file.stem != "main"}
    changed, tests, left, binaries = set(), set(SMOKE.get(package, ())), [], False
    edited = set()  # the integration modules whose own files changed
    def unplaced(path):
        left.append(f"{path}: which tests it reaches is not known")
    for status, path in changes:
        if not path.startswith(prefix):
            continue
        file, inside = Path(repo) / path, path[len(prefix):]
        if inside in ("Cargo.toml", "build.rs"):
            unplaced(path)
        elif file in files:
            changed.add(files[file])
        elif not path.endswith(".rs"):
            # A removed file too: what opens it at run time still compiles, and only its tests show that it is gone.
            named = re.compile(rf'"[^"\n]*\b{re.escape(file.name)}"')
            readers = {m for m, text in texts.items() if named.search(text)}
            readers_tests = {t for t, text in integration.items() if named.search(text)}
            if not (readers or readers_tests or path.endswith(".md")):
                unplaced(path)
            changed |= readers
            tests |= readers_tests
        elif status.startswith("D"):
            continue  # Its `mod` line went too, and that file is in the change.
        elif inside.startswith("tests/"):
            parts = inside.split("/")
            if len(parts) == 2:
                unplaced(path)  # A test binary of its own, beside tests/it/.
            elif len(parts) == 3:
                tests.add(file.stem)  # main.rs is not a module and drops out below
                edited.add(file.stem)
            else:  # tests/it/common/mod.rs: every module that declares or uses it
                names = {parts[2], file.stem} - {"mod"}
                used = re.compile(rf"\b(?:mod\s+|crate::)(?:{'|'.join(map(re.escape, sorted(names)))})\b")
                edited |= names
                tests |= (names & set(integration)) | {t for t, text in integration.items() if used.search(text)}
        elif inside.startswith("src/bin/") or inside == "src/main.rs":
            binaries = True
        else:
            unplaced(path)
    changed.discard("")  # lib.rs holds declarations, not tests
    engine = ENGINE.get(package, "")
    steps = engine_users(texts, engine, changed)
    inside_engine = lambda module: bool(steps) and (module == engine or module.startswith(engine + "::"))
    whole, own = set(), set()
    for module in changed:
        subtree = [m for m in texts if m == module or m.startswith(module + "::")]
        number = sum(counts[m] for m in subtree)
        if number <= SUBTREE_TESTS:
            whole.add(module)
        else:
            own.add(module)
            if module == engine:
                continue  # steps has what uses it
            left.append(f"{module}: {number} tests below it, over {SUBTREE_TESTS}; only its changed files' run")
        parent, _, name = module.rpartition("::")
        beside = re.compile(rf"^{re.escape(parent + '::' if parent else '')}{re.escape(name)}_(?:\w+_)?tests$")
        whole |= {m for m in texts if beside.match(m)}
        if name in ("tests", "mod") or name.endswith("_tests"):
            continue
        names = _names(module)
        users = {m for m, text in texts.items() if counts[m] and name in text and m not in subtree
                 and not (inside_engine(module) and inside_engine(m)) and names.search(text)}
        if len(users) <= DEPENDENTS:
            own |= users
        else:
            left.append(f"{module}: named by {len(users)} modules with tests, over {DEPENDENTS}")
        if not parent:
            uses = re.compile(rf"\b{package.replace('-', '_')}::(?:{re.escape(name)}\b|\{{[^}}]*\b{re.escape(name)}\b)")
            users = {t for t, text in integration.items() if name in text and uses.search(text)}
            if len(users) <= DEPENDENTS:
                tests |= users
            else:
                left.append(f"{module}: used by {len(users)} integration tests, over {DEPENDENTS}")
    if steps:
        for module in texts:  # beside a changed one by name, or a user of a changed module outside the engine
            if inside_engine(module) and (module in own or any(module == w or module.startswith(w + "::") for w in whole)):
                steps.setdefault(module, 1)
        own |= {m for m in steps if counts[m]}
        if apart := sorted(m for m in texts if inside_engine(m) and counts[m] and m not in steps):
            left.append(f"{engine}: nothing seen in these uses the change: {', '.join(apart)}")
    whole = {m for m in whole if not any(m.startswith(other + "::") for other in whole)}
    own = {m for m in own if not any(m == other or m.startswith(other + "::") for other in whole)}
    chosen = sorted(tests & set(integration))
    ours = edited | set(SMOKE.get(package, ()))
    def home(test):
        """The module whose file holds a unit test: `a::b` for `a::b::tests::t`, where `tests` is written inside b.rs."""
        while test and test not in texts:
            test = test.rpartition("::")[0]
        return test
    # The logs also name tests since moved, renamed or deleted, and those would use up the limits: 885 of the engine's
    # did after its modules moved (ov-1996).
    words = {}
    def exists(test, apart):
        text, place = (integration, test.split("::")[0]) if apart else (texts, home(test))
        if (place, apart) not in words:
            words[place, apart] = set(re.findall(r"\w+", text.get(place, "")))
        return test.rpartition("::")[2] in words[place, apart]
    times = {test: seconds for test, seconds in (times or {}).items() if exists(*test)}
    def of_changed(test, apart):
        return test.split("::")[0] in ours & set(chosen) if apart else home(test) in changed
    def of_engine(test, apart):
        return not apart and inside_engine(home(test))
    def of_reached(test, apart):
        return test.split("::")[0] in chosen if apart else (
            home(test) in own or any(test.startswith(f"{m}::") for m in whole))
    def near(test, apart):
        if of_engine(test, apart):
            return None
        return 0 if of_changed(test, apart) else 1 if of_reached(test, apart) else None
    def near_engine(test, apart):
        return steps.get(home(test)) if of_engine(test, apart) else None
    spared = over_budget(times, near, TEST_SECONDS) | over_budget(times, near_engine, ENGINE_SECONDS, home)
    terms = [f"test(/^{m}::/)" for m in sorted(whole)]
    for module in sorted(own):
        children = sorted(m[len(module) + 2:] for m in texts
                          if m.startswith(module + "::") and "::" not in m[len(module) + 2:])
        below = f" - test(/^{module}::({'|'.join(children)})::/)" if children else ""
        terms.append(f"(test(/^{module}::/){below})")
    targets = ["--lib"] if terms else []
    targets += ["--bins"] if binaries else []
    targets += ["--test", "it"] if chosen else []
    def expression(units, apart):
        return " | ".join(["not (kind(lib) | kind(test))"]
                          + ([f"(kind(test) & test(/^({'|'.join(chosen)})::/){apart})"] if chosen else [])
                          + ([f"(kind(lib) & ({' | '.join(terms)}){units})"] if terms else []))
    units, apart, dropped = without(spared, FILTER_BYTES - len(expression("", "")), SMOKE.get(package, ()))
    for module, integration in sorted(dropped):
        left.append(f"{module}: none of its own tests run, because the filter was over {FILTER_BYTES} bytes")
    spared |= {test for test in times if (test[0].rpartition("::")[0], test[1]) in dropped
               and (of_changed(*test) or of_reached(*test))}
    return {"targets": targets, "filter": expression(units, apart), "modules": sorted(whole | own),
            "tests": chosen, "left": sorted(left), "spared": sorted(test for test, _ in spared)}


# ---------------------------------------------------------------- compiled third-party crates

# Beside the engine's landing trees (<runner>/workflow/tree-wf1-<hex>), because a target moves in and out by
# rename, and rename fails between mounts, even two bind mounts of one disk. ~/.cache was another mount here.
# Nothing but a landing check uses it, and it never holds a workspace crate. Losing it costs one cold check.
STORE = "landing-deps"
TREE = re.compile(r"tree-wf1[-:][0-9a-f]{64}")
STORE_MAX_GB = 8  # old versions pile up as Cargo.lock moves: past this the next check starts cold
STORE_ENV = "FARCOOLER_LANDING_DEPS"  # another folder, for a trial gate
PROFILES = ("debug", "release")


def _store(repo, target, store):
    """The folder this checkout's units are kept in. ValueError, with nothing moved, when there is none to use."""
    repo = Path(repo).resolve()
    if not (store or os.environ.get(STORE_ENV)):
        if not TREE.fullmatch(repo.name):
            # A person's own checkout: its target/ is theirs to keep whole.
            raise ValueError("this checkout is not an engine landing tree")
        store = repo.parent / STORE
    store = Path(store or os.environ[STORE_ENV])
    store.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = store.lstat()
    if store.resolve() != store or info.st_uid != os.getuid() or info.st_mode & 0o777 != 0o700:
        raise ValueError(f"{store} is not a private folder of this user")
    # Asked of the kernel: st_dev is the same on two bind mounts of one disk.
    probe, moved = Path(target) / f".landing-deps-{os.getpid()}", store / f"probe-{os.getpid()}"
    probe.mkdir()
    try:
        probe.rename(moved)
    except OSError as error:
        probe.rmdir()
        raise ValueError(f"cannot rename from {target} to {store}: {error.strerror}") from error
    moved.rmdir()
    return store


def _alive(folder):
    """Whether the gate that made `taken-<pid>` still runs."""
    try:
        os.kill(int(folder.name.rpartition("-")[2]), 0)
    except (ValueError, ProcessLookupError):
        return False
    except PermissionError:
        pass
    return True


def _inputs(repo):
    """What third-party units are compiled by: a store from another toolchain or Cargo is not used."""
    return (Path(repo) / "rust-toolchain").read_text().strip()


def _profiles(target):
    """target/debug and those nested up to three folders down (target/rust-lints/apple-check/<triple>/debug)."""
    queue, found = [(Path(target), 0)], []
    while queue:
        folder, depth = queue.pop()
        for entry in sorted(folder.iterdir()):
            if not entry.is_dir() or entry.is_symlink():
                continue
            if entry.name in PROFILES:
                found.append(entry)
            elif depth < 3:
                queue.append((entry, depth + 1))
    return found


TAKEN = ".landing-deps-taken.json"


def _units(profile):
    """The names of the units in a profile folder, in either of Cargo's layouts."""
    return sorted(p.relative_to(profile).as_posix() for pattern in ("build/*/*", ".fingerprint/*")
                  for p in profile.glob(pattern))


def _as_taken(target, profile):
    """Whether nothing was compiled in `profile` since take() put it there.

    Then it has no crate of ours, which strip_workspace can't tell from a layout it does not know. A check that
    left out the Apple check, or every compile, so dropped those units, and the next one started cold (ov-1878)."""
    try:
        units = json.loads((Path(target) / TAKEN).read_text())[profile.relative_to(target).as_posix()]
    except (OSError, ValueError, KeyError):
        return False
    return bool(units) and units == _units(profile)


def take(repo, target, say=print, store=None):
    """Move the last landing check's third-party units into a cold target. Any problem means a cold start."""
    try:
        kept = _store(repo, target, store)
        if not (kept / "units").is_dir():
            return say("lane-gate: compiled dependencies: none kept; this check starts cold (ov-1867)")
        if (kept / "toolchain").read_text() != _inputs(repo):
            shutil.rmtree(kept / "units")
            return say("lane-gate: compiled dependencies: another toolchain's; this check starts cold (ov-1867)")
        # One rename claims it, so a second gate starts cold instead of sharing.
        mine = kept / f"taken-{os.getpid()}"
        (kept / "units").rename(mine)
        moved = {}
        for profile in _profiles(mine):
            place = Path(target) / profile.relative_to(mine)
            if (place / "build").exists() or (place / ".fingerprint").exists():
                continue  # a build has started there
            place.parent.mkdir(parents=True, exist_ok=True)
            if place.is_dir():
                place.rmdir()  # only an empty one
            profile.rename(place)
            moved[place.relative_to(target).as_posix()] = _units(place)
        (Path(target) / TAKEN).write_text(json.dumps(moved))
        shutil.rmtree(mine)
        say(f"lane-gate: compiled dependencies: {len(moved)} target folder(s) from the last landing check (ov-1867)")
    except (OSError, ValueError) as error:
        say(f"lane-gate: compiled dependencies not used ({error}); this check starts cold where they are missing")


def _path_packages(repo):
    """Names of every crate built from a folder: the workspace's, and the patched copies in vendor/."""
    out = subprocess.run(["cargo", "metadata", "--locked", "--offline", "--format-version", "1"],
                         cwd=repo, capture_output=True, text=True, check=True).stdout
    return {p["name"] for p in json.loads(out)["packages"] if p["source"] is None}


def keep(repo, target, say=print, store=None):
    """Strip the target to its third-party units and keep those for the next check. Never fails the gate."""
    fresh = None
    try:
        kept = _store(repo, target, store)
        if (kept / "units").exists():
            return say("lane-gate: compiled dependencies: another landing check's are kept already")
        spec = importlib.util.spec_from_file_location("gate_dependency_seed",
                                                      Path(__file__).resolve().parent / "dependency-seed.py")
        seed = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(seed)
        ours = _path_packages(repo)
        for left in kept.glob("taken-*"):  # a gate that was killed
            if not _alive(left):
                shutil.rmtree(left, ignore_errors=True)
        fresh = kept / f"taken-{os.getpid()}"
        fresh.mkdir()
        size = 0
        for profile in _profiles(target):
            idle = _as_taken(target, profile)
            try:
                seed.strip_workspace(profile, ours)
            except SystemExit:  # a layout it can't read, or no crate of ours in it: not vouched for
                if not idle:
                    continue
            size += seed.allocated(profile)
            place = fresh / profile.relative_to(target)
            place.parent.mkdir(parents=True, exist_ok=True)
            profile.rename(place)
        if not size or size > STORE_MAX_GB << 30:
            shutil.rmtree(fresh)
            return say(f"lane-gate: compiled dependencies: {size / (1 << 30):.1f} GB, not kept")
        (kept / "toolchain").write_text(_inputs(repo))
        fresh.rename(kept / "units")
        say(f"lane-gate: compiled dependencies: kept {size / (1 << 30):.1f} GB for the next landing check")
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        if fresh is not None:
            shutil.rmtree(fresh, ignore_errors=True)
        say(f"lane-gate: compiled dependencies not kept ({error}); the next check starts cold")
