"""Which steps of a landing check a change reaches, and what one check leaves built for the next (ov-1878).

For --landing alone; CI runs every step on the landing's candidate. docs/landing-check.md has the rules.

select_rust(), select_web() and select_services() mark the steps that nothing in the change feeds. reuse()
swaps a web step's Rust build for the same build's output, kept by what it was built from. Unsure always
means run, or build.
"""
import functools
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess

WEB = "services/web/"
RUST_SKIP = "no Rust source, manifest or toolchain file changed (scripts/landing_reach.py); CI runs it"
WEB_RUST_SKIP = "no Rust the web client is built from changed (scripts/landing_reach.py); CI runs it"
CHECK_SKIP = "the change reaches nothing this browser check loads (scripts/landing_reach.py); CI runs it"
ENGINE_SKIP = ("the change reaches neither the Engine view's client nor the daemon's engine view "
               "(scripts/landing_reach.py); CI runs it")
SERVICE_SKIP = "nothing services/{} builds or tests from changed (scripts/landing_reach.py); CI runs it"
MODULE_SKIP = "no browser check that loads the web module runs (scripts/landing_reach.py); CI builds it"

# Where a file is no input of a Rust compile, unless a crate includes it or rust-select's READERS names it.
NOT_RUST = ("services/", "docs/", "reports/", ".claude/", "scripts/", ".github/", ".config/")
# And what is an input though it is under one of those: the steps' commands, and what protocol's build.rs runs.
VERSION = "scripts/version.sh"
RUST_ANYWAY = (".github/workflows/ci.yml", VERSION)
# Web paths any browser check may depend on in a way its script does not spell.
# Glacier's model (services/glacier-core, ov-1961) and the screens shared with services/native (services/native/src/shared,
# ov-2005) are imported by their package names, which no script spells as a path.
WEB_SHARED = ("services/glacier-core/", "services/native/src/shared/", "services/web/package.json", "services/web/package-lock.json", "services/web/scripts/",
              "services/web/tsconfig.json", "services/web/tsconfig.client.json", "services/web/public/",
              ".github/workflows/ci.yml", ".nvmrc")
# A browser script and, for a journey's walk, the stage it runs (services/web/test/browser/journey.mjs).
BROWSER_CHECK = re.compile(r"node (test/browser/[\w-]+\.mjs)(?: ([a-z]+)\b)?")
ENGINE_CHECK = ("test/browser/walk-ticket.mjs", "engine")
# The Rust that makes the page the Engine view's check draws: the client core's view, and the daemon test that writes it.
ENGINE_SOURCE = re.compile(r"crates/(?:client|daemon)/src/(?:\w+/)*engine_(?:view|page)")
# What each service's tests and bundle read outside its own folder; landing-policy-test.py lists their `../` paths.
SERVICES = {"relay": ("services/relay/", "services/common/", "test/fixtures/",
                      "services/web/src/web-push-worker.ts"),  # test/e2e/push-walk.mjs runs it
            "site": ("services/site/", "services/common/", "services/relay/wrangler.toml", "test/fixtures/")}
# Paths no other service reads. Anything else (a script the gate runs them with, a workflow) runs them.
NO_SERVICE = ("crates/", "proto/", "docs/", "reports/", ".claude/", ".cargo/", "services/", "test/", ".config/",
              "Cargo.toml", "Cargo.lock")


def _under(path, names):
    return any(path.startswith(n) if n.endswith("/") else path == n for n in names)


def _document(path):
    return "/" not in path and path.endswith(".md")


def _skip(step, why):
    step.skip = step.skip or why


def rust_untouched(changes, names):
    """Whether nothing a Rust compile reads changed. `names`: the crates rust-select's changed_area() found."""
    return bool(changes) and not names and all(
        (_under(path, NOT_RUST) or _document(path)) and not _under(path, RUST_ANYWAY) for _, path in changes)


def select_rust(plans, changes, names):
    """Skip the compiles when the change holds no input of one."""
    if rust_untouched(changes, names):
        for job in ("rust", "web"):
            for step in plans.get(job, ()):
                if step.run.lstrip().startswith(("cargo clippy ", "cargo check ", "cargo test ", "cargo nextest run ")):
                    _skip(step, RUST_SKIP)


# ---------------------------------------------------------------- what a browser check loads

LITERAL = re.compile(r"""(['"`])((?:\\.|(?!\1)[^\\\n$])+)\1""")
SUFFIXES = ("", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx")


@functools.lru_cache(maxsize=None)
def _named(repo, file, _stamp):
    """The files in `repo` that the quoted paths in `file` name."""
    web, found = os.path.join(repo, WEB), set()
    with open(file, errors="replace") as source:
        texts = {text for _, text in LITERAL.findall(source.read())}
    for text in texts:
        if "/" not in text or " " in text or len(text) > 200:
            continue
        for folder in (os.path.dirname(file), web):
            for suffix in SUFFIXES:
                path = os.path.normpath(os.path.join(folder, text + suffix))
                if path.startswith(repo + "/") and "/node_modules/" not in path and os.path.isfile(path):
                    found.add(path)
                    break
    return found


def loads(repo, script):
    """Every file in the repository that `script` (a path in services/web) loads, as repo paths.

    Follows each quoted path in a file that names one, from the file's own folder or from services/web, where
    the checks run: imports, esbuild entry points, stylesheets, fixtures. It over-counts and never parses.
    """
    repo = os.path.realpath(repo)
    seen, queue = set(), [os.path.join(repo, WEB, script)]
    while queue:
        file = queue.pop()
        if file not in seen:
            seen.add(file)
            if file.endswith((".ts", ".tsx", ".mjs", ".js")):
                queue += _named(repo, file, os.stat(file).st_mtime_ns) - seen
    return {os.path.relpath(file, repo) for file in seen}


def stage_parts(source, stage):
    """The parts a walk's `stage` names, as its source spells them (`  page: ['./a-part.mjs', ...],`), or []."""
    listed = re.search(rf"^  {re.escape(stage)}: \[(.*?)\]", source, re.M | re.S) if stage else None
    return [text for _, text in LITERAL.findall(listed[1])] if listed else []


def check_loads(repo, check):
    """What a (script, stage) check loads: the stage's own parts, not the walk's others. The whole script if unsure."""
    script, stage = check
    parts = stage_parts((Path(repo) / WEB / script).read_text(), stage)
    if not parts:
        return loads(repo, script)
    folder = os.path.dirname(script)
    found = {WEB + script} | loads(repo, f"{folder}/journey.mjs")
    for part in parts:
        found |= loads(repo, os.path.normpath(os.path.join(folder, part)))
    return found


def _web_whole(changes, script_users):
    """The first path that makes every browser check run: shared setup, a removed file, or one nobody reviewed."""
    for status, path in changes:
        if _under(path, WEB_SHARED) or (status.startswith("D") and path.startswith((WEB + "src/", WEB + "test/browser/"))):
            return path
        if path.startswith(("scripts/", ".github/")):
            users = script_users.get(path)
            if users is None or "web" in users:
                return path
        elif not (path.startswith(("services/", "crates/", "proto/", "test/", "docs/", "reports/", ".claude/", ".config/"))
                  or _document(path) or path in ("Cargo.toml", "Cargo.lock")):
            return path
    return None


def select_web(steps, repo, changes, web_rust, script_users):
    """Skip the web job's steps the change does not reach. Returns what it chose, for the gate to print.

    `web_rust`: whether Rust that the web client is built from changed (the wasm module, the view examples).
    """
    whole = _web_whole(changes, script_users) if changes else "a change that is not known"
    changed = {path for _, path in changes}
    ran = []
    for step in steps:
        if step.skip:
            continue
        run = step.run.strip()
        checks = BROWSER_CHECK.findall(run)
        if step.walk:  # web_walks chose these by what the walks serve and run (ov-1974)
            ran += [check for check in checks if check[1] != "dist"]
            continue
        if not web_rust and run.startswith(("cargo check ", "cargo test ")):
            _skip(step, WEB_RUST_SKIP)
        elif "--self-test" in run or not checks:
            continue
        elif ENGINE_CHECK in checks:
            # A daemon test writes its page: the dearest build in the job. So shared setup alone does not wake it.
            if changes and not changed & check_loads(repo, ENGINE_CHECK) and not any(ENGINE_SOURCE.match(p) for p in changed):
                _skip(step, ENGINE_SKIP)
        elif not whole and not (web_rust and ("WEB_WASM_DIR" in step.env or "cargo build " in run)) \
                and not any(changed & check_loads(repo, check) for check in checks):
            _skip(step, CHECK_SKIP)
        if not step.skip:
            ran += checks
    if not any(("WEB_WASM_DIR" in step.env or step.walk) and not step.skip for step in steps):
        for step in steps:
            if "test-module.sh" in step.run:
                _skip(step, MODULE_SKIP)
    names = ", ".join(f"{Path(script).stem} {stage}".strip() for script, stage in ran) or "none"
    return f"web browser checks: {f'all that apply, for {whole}: ' if whole else ''}{names} (ov-1878)"


def select_services(plans, changes, script_users):
    """Skip a service's whole job when neither it nor what it reads changed. Both ran for every change."""
    for name, reads in SERVICES.items():
        def reached(path):
            if _under(path, reads):
                return True
            if path in script_users:
                return script_users[path] is None or name in script_users[path]
            return not (_under(path, NO_SERVICE) or _document(path))
        if changes and not any(reached(path) for _, path in changes):
            for step in plans.get(name, ()):
                _skip(step, SERVICE_SKIP.format(name))


# ---------------------------------------------------------------- builds kept by what they were built from

KEEP = 6  # of each kind; a web module is 9 MB, an example about 60 MB
KINDS = ("web-module", "plan-view", "work-view", "engine-page")
PLAN_VIEW_ENV = "FARCOOLER_KEPT_PLAN_VIEW"  # read by services/web/scripts/run-tests.mjs
INCLUDE = re.compile(r'(?:include(?:_str|_bytes)?!\s*\(\s*|#\[path\s*=\s*)"([^"]+)"')


def source_digest(repo, crates):
    """A digest of everything a build of `crates` (names of folders under crates/) can read in this checkout.

    It leaves out only what is known not to be read, so a new kind of input changes the digest: other crates'
    source (never their manifests), and the folders in NOT_RUST, less what these crates include from there.
    The build stamp is left out on purpose: it changes with every commit, and no web check reads it.
    """
    repo = Path(repo)
    listed = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=repo,
                            capture_output=True, check=True).stdout.decode().split("\0")
    roots = tuple(f"crates/{name}/" for name in sorted(crates))
    included = set()
    for root in roots:
        for source in (repo / root).rglob("*.rs"):
            for target in INCLUDE.findall(source.read_text(errors="replace")):
                included.add(os.path.relpath(os.path.normpath(source.parent / target), repo))
    digest = hashlib.sha256(b"ov-1878 1\0")
    for path in sorted(set(filter(None, listed))):
        if path.startswith("crates/"):
            read = path.startswith(roots) or path.rsplit("/", 1)[-1] in ("Cargo.toml", "Cargo.lock", "build.rs")
        else:
            read = path == VERSION or not (_under(path, NOT_RUST) or _document(path))
        if (read or path in included) and (repo / path).is_file():
            digest.update(path.encode() + b"\0" + hashlib.sha256((repo / path).read_bytes()).digest())
    return digest.hexdigest()


def closure(metadata, name, *, dev):
    """The folders under crates/ of `name` and every workspace crate it is built from."""
    members = {p["name"]: p for p in metadata["packages"]}
    seen, queue = set(), [(name, dev)]
    while queue:
        crate, with_dev = queue.pop()
        if crate in seen:
            continue
        seen.add(crate)
        queue += [(d["name"], False) for d in members[crate]["dependencies"]
                  if d["name"] in members and (with_dev or d.get("kind") != "dev")]
    return {Path(members[c]["manifest_path"]).parent.name for c in seen}


def _kept_crates(repo):
    """{kind: the crates/ folders it is built from}."""
    metadata = json.loads(subprocess.run(
        ["cargo", "metadata", "--locked", "--offline", "--no-deps", "--format-version", "1"],
        cwd=repo, capture_output=True, text=True, check=True).stdout)
    # An example may name a dev-dependency, the daemon among them; these two did not when this was written.
    example = {}
    for kind, name in (("plan-view", "plan_view_bin"), ("work-view", "work_view_bin")):
        source = (repo / f"crates/client/examples/{name}.rs").read_text()
        example[kind] = closure(metadata, "farcooler-client", dev=bool(re.search(r"farcooler_(?!client\b)", source)))
    folders = {Path(p["manifest_path"]).parent.name: p["name"] for p in metadata["packages"]}
    linked = set(re.findall(r'path = "\.\./([\w-]+)"', (repo / "crates/web/Cargo.toml").read_text()))
    module = {"web"}.union(*(closure(metadata, folders[f], dev=False) for f in linked if f in folders))
    return {"web-module": module, **example, "engine-page": closure(metadata, "farcooler-daemon", dev=True)}


def _take(kept, into):
    # install replaces the file. Cargo hard-links an example to its unit, and cp would write through the link.
    return f"mkdir -p {into} && install -m 755 {shlex.quote(str(kept))}/* {into}/\n"


def _leave(kept, files):
    """Shell that keeps `files`, whole or not at all, and never fails the step that built them."""
    new = shlex.quote(str(kept.parent / ".new.XXXXXX"))
    return (f'{{ new=$(mktemp -d {new}) && cp -L {files} "$new"/ && mv "$new" {shlex.quote(str(kept))}; }} '
            "|| echo 'landing_reach: this build was not kept'\n")


def _cargo_line(run, name):
    """The one line of `run` that has Cargo build `name`, or None."""
    found = [line for line in run.splitlines(keepends=True) if re.search(rf"\bcargo (?:build|test) .*\b{name}", line)]
    return found[0] if len(found) == 1 and not found[0].rstrip().endswith("\\") else None


def _is_npm_test(step):
    return step.run.rstrip().endswith("npm test") and (step.cwd or "").rstrip("/") == "services/web"


def page_ahead(repo, root):
    """The command by which a daemon's landing check leaves the Engine view's page for the web checks after it.

    None when the page is kept already. Its own tests have just built the test that writes the page, so this takes
    seconds; the next web check would compile the daemon for it, over a minute. It never fails the gate: that
    test is the engine view's, which this check leaves to CI unless the change reaches it."""
    repo = Path(repo)
    try:
        kept = Path(root) / "kept/engine-page" / source_digest(repo, _kept_crates(repo)["engine-page"])
        kept.parent.mkdir(parents=True, exist_ok=True)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return None
    if kept.is_dir():
        return None
    return ('fixture="$RUNNER_TEMP/engine-fixture.json"\n'
            'if FARCOOLER_ENGINE_FIXTURE="$fixture" cargo test --locked -p farcooler-daemon -p farcooler-cli '
            '--lib ov1486_a_board && test -s "$fixture"; then\n' + _leave(kept, '"$fixture"') +
            "else echo 'landing_reach: no page was kept'; fi\n")


def reuse(steps, repo, root):
    """Have the web steps take their Rust builds from `root`/kept, or leave them there. Returns the kinds taken.

    The caller holds the build cache's lock (landing_policy.build_cache_lock), so nobody else writes here.
    """
    repo, taken, kept = Path(repo), [], {}
    steps = [s for s in steps if not s.skip and (
        "test-module.sh" in s.run or "work_view_bin" in s.run or "engine-fixture.json" in s.run or _is_npm_test(s))]
    if not steps:
        return taken
    try:
        crates = _kept_crates(repo)
        for kind in KINDS:
            folder = Path(root) / "kept" / kind
            folder.mkdir(parents=True, exist_ok=True)
            kept[kind] = folder / source_digest(repo, crates[kind])
            for old in folder.glob(".new.*"):  # a gate that was killed
                shutil.rmtree(old, ignore_errors=True)
            for old in sorted(folder.iterdir(), key=lambda f: f.stat().st_mtime, reverse=True)[KEEP:]:
                if old != kept[kind]:
                    shutil.rmtree(old, ignore_errors=True)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"lane-gate: kept web builds not used ({error})", flush=True)
        return taken

    def have(kind):
        if not kept[kind].is_dir():
            return False
        os.utime(kept[kind])  # the last used stay
        taken.append(kind)
        return True
    for step in steps:
        if step.run.strip() == '../../crates/web/test-module.sh "$MODULE_DIR"':
            if have("web-module"):
                step.run = _take(kept["web-module"], '"$MODULE_DIR"')
            else:
                # The checks judge neither the module's size nor its speed: CI builds and measures the shipped one.
                step.env = {**step.env, "CARGO_PROFILE_RELEASE_LTO": "off", "CARGO_PROFILE_RELEASE_OPT_LEVEL": "1",
                            "CARGO_PROFILE_RELEASE_CODEGEN_UNITS": "16"}
                step.run = "set -e\n" + step.run + _leave(kept["web-module"], '"$MODULE_DIR"/*')
        elif _is_npm_test(step):
            step.env = {**step.env, PLAN_VIEW_ENV: str(kept["plan-view"])}
            have("plan-view")
        elif line := _cargo_line(step.run, "work_view_bin"):
            place = '"${CARGO_TARGET_DIR:-../../target}"/debug/examples'
            step.run = "set -e\n" + step.run.replace(line, _take(kept["work-view"], place) if have("work-view") else
                                                     line + _leave(kept["work-view"], place + "/work_view_bin"))
        elif line := _cargo_line(step.run, "ov1486_a_board"):
            page = f'cp {shlex.quote(str(kept["engine-page"]))}/engine-fixture.json "$fixture"\n'
            step.run = "set -e\n" + step.run.replace(line, page if have("engine-page") else line + 'test -s "$fixture"\n'
                                                     + _leave(kept["engine-page"], '"$fixture"'))
    return taken


# ---------------------------------------------------------------- the browser walks a change reaches (ov-1974)

# A walk step's script and stage, or the runner connect walk (ci.yml's web-walks and web-workday jobs).
WALK_RUN = re.compile(r"node (test/browser/walk-[\w-]+\.mjs) ([a-z]+)\b|node (test/e2e/connect-walk\.mjs)")
CONNECT = ("test/e2e/connect-walk.mjs", None)
# What every walk serves: the canary dist/ that services/web/build.sh makes, with the wasm module in it. Rust the
# module is built from is added by the caller (its crates' folders), and so is every walk's own stage.
CLIENT = ("services/web/src/", "services/web/build.sh", "services/web/wrangler.toml", "services/web/scripts/",
          "services/web/package.json", "services/web/package-lock.json", "services/web/tsconfig.json",
          "services/web/tsconfig.client.json", "services/web/public/", "services/common/", "services/glacier-core/",
          "services/native/src/shared/", ".nvmrc", VERSION, "Cargo.toml", "Cargo.lock", "rust-toolchain", ".cargo/", "proto/",
          "crates/web/test-module.sh")
# The runner's side of what the runner stages and the connect walk do: the RPC and the door a browser uses
# (sessions, session keys, enrollment, step-up, panes, pushes), joining and connecting, and the binaries' own
# entry points. ov-1948 and ov-1944 broke walk-device's runner stage from crates/daemon/src/rpc and enrollment.
# The workday's ticket runtime is not here: a change to it alone leaves walk-ticket runner to CI.
RUNNER_DOOR = re.compile(
    r"crates/(?:daemon/(?:src/(?:rpc|enrollment|step_up|sessions|client_last_used|first_key|web_door|web_pane|join_relay"
    r"|runner_key|caller_|access|person_access|boot_session|push|wire|main\.rs|lib\.rs|bin/)"
    r"|examples/web_workday_runner\.rs|Cargo\.toml|build\.rs)"
    r"|cli/(?:src/(?:join|clients|runner_connect|runner_proof|runner_cmd|runner_move|local_web|web_pane|daemon_link"
    r"|standalone_|main\.rs)|Cargo\.toml)"
    r"|protocol/|transport/|rtc/|store/|ceremony/)")
# The connect walk drives the relay under `wrangler dev` with the CLI's connect and move.
CONNECT_READS = ("services/relay/", "services/common/", "test/fixtures/")
# A Rust file only a test compiles reaches no binary a walk runs.
TEST_ONLY = re.compile(r"(?:_tests\.rs$|/tests?/|/benches/)")
FAKE_DAEMON = "--example fake_daemon"
DIST = "./build.sh --channel canary --build"
NOT_REACHED = "the change reaches nothing this walk loads or runs (scripts/landing_reach.py, ov-1974); CI runs it"


def walk_of(step):
    """(script, stage) of the walk a step runs, CONNECT for the connect walk, or None for a build."""
    found = WALK_RUN.search(step.run)
    if not found:
        return None
    return CONNECT if found[3] else (found[1], found[2])


def _client_path(path, module):
    if TEST_ONLY.search(path) and path.startswith("crates/"):
        return False
    return _under(path, CLIENT) or any(path.startswith(f"crates/{name}/") for name in module)


def walk_reach(repo, changes, walks, module):
    """{walk: the first changed path that reaches it} for the walks in `walks` the change reaches.

    `module`: the folders under crates/ the wasm module is built from, or None when unknown (then any Rust
    file reaches the client). Every walk but the connect walk serves the client, so a change to it reaches
    them all; that is what broke main for ov-1933 (crates/client), ov-1944 and ov-1948 (services/web/src). A
    walk's own stage reaches it by what its parts load, as for the browser checks (check_loads).
    """
    reached = {}
    for walk in walks:
        script, stage = walk
        try:
            own = set() if walk == CONNECT else check_loads(repo, walk)
        except OSError:  # unsure means run
            reached[walk] = f"{script}, which can't be read"
            continue
        for status, path in changes:
            if path.endswith(".md"):  # words for people; no walk reads them
                continue
            removed = status.startswith("D") and path.startswith((WEB + "src/", WEB + "test/browser/"))
            if walk == CONNECT:
                hit = _under(path, CONNECT_READS) or bool(RUNNER_DOOR.match(path)) and not TEST_ONLY.search(path)
            else:
                hit = (removed or path in own or (_client_path(path, module) if module is not None
                                                  else path.startswith(("crates/", "proto/")) or _under(path, CLIENT))
                       or (stage == "runner" and bool(RUNNER_DOOR.match(path)) and not TEST_ONLY.search(path)))
            if hit:
                reached[walk] = path
                break
    return reached


def _without_walk(run):
    """`run` with its walk command taken out (a `node` line and its continuations), keeping the builds."""
    kept, inside = [], False
    for line in run.splitlines(keepends=True):
        bare = line.strip()
        if inside or re.search(r"\bnode test/", bare):
            inside = bare.endswith("\\")
            continue
        if bare and not bare.startswith("#"):
            kept.append(line)
    return "".join(kept)


def select_walks(steps, reached):
    """Skip the walk steps no reached walk needs. A skipped walk's builds stay when a later walk runs them."""
    stages = {stage for _, stage in reached}
    runs = [step for step in steps if step.walk and not step.skip]
    for i, step in enumerate(runs):
        walk = walk_of(step)
        if walk is None:
            if FAKE_DAEMON in step.run and not stages & {"daemon", "engines"}:
                _skip(step, NOT_REACHED)
            continue
        if walk in reached:
            continue
        later = any(walk_of(s) in reached for s in runs[i + 1:])
        builds = _without_walk(step.run) if later and re.search(r"^\s*cargo build ", step.run, re.M) else ""
        if builds:
            step.run = builds
            step.name += " (its builds only: the walk is not reached)"
        else:
            _skip(step, NOT_REACHED)
