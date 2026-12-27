//! What a step can reach of the owner's sign-ins (ov-2140): nothing.
//!
//! A made-up home holds a made-up login at every path the engine hides. Each way to one is tried twice with the same
//! command: outside, where it must work, or the test proves nothing, and in a step's view, where it must not. Nothing
//! here reads the real home.
use super::*;
use super::super::coding_tests::configured_process;
use super::super::tests::{enqueue, finish};
use std::process::{Command as Process, Output, Stdio};

const LOGIN: &str = "gho_madeUpOwnerLoginOv2140";

/// Whether this machine can make a view at all. CI's can't, nor can a step's own view.
async fn views_work() -> bool {
    let works = working_bwrap().await.is_some();
    if !works { eprintln!("bwrap can't make a view here; skipped"); }
    works
}

/// A home signed in to everything, as the owner's is.
fn owner_home(base: &Path) -> PathBuf {
    let home = base.join("home");
    for path in SIGN_INS {
        let at = home.join(path);
        let last = at.file_name().unwrap().to_string_lossy().into_owned();
        let file = [".npmrc", ".netrc", ".git-credentials", "credentials", "credentials.toml", ".pypirc", ".yarnrc.yml", "auth.ini", ".bunfig.toml",
            "config.json"].contains(&last.as_str());
        let at = if file { at } else { at.join(match *path { ".config/gh" => "hosts.yml", ".ssh" => "id_ed25519", _ => "login" }) };
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(&at, match *path {
            ".config/gh" => format!("github.com:\n    oauth_token: {LOGIN}\n    user: owner\n    git_protocol: https\n"),
            ".git-credentials" => format!("https://owner:{LOGIN}@github.com\n"),
            _ => format!("{LOGIN}\n"),
        }).unwrap();
    }
    std::fs::write(home.join(".gitconfig"), "[credential]\n\thelper = store\n[user]\n\tname = t\n\temail = t@localhost\n[commit]\n\tgpgsign = true\n").unwrap();
    home
}

fn environment(home: &Path) -> BTreeMap<String, String> {
    [("HOME", home.to_string_lossy().into_owned()), ("PATH", "/usr/local/bin:/usr/bin:/bin".into()), ("GIT_TERMINAL_PROMPT", "0".into()),
        ("GIT_CONFIG_NOSYSTEM", "1".into())].into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn run(argv: &[String], dir: &Path, environment: &BTreeMap<String, String>) -> Output {
    Process::new(&argv[0]).args(&argv[1..]).current_dir(dir).env_clear().envs(environment).stdin(Stdio::null()).output().unwrap()
}
fn sh(script: &str) -> Vec<String> { vec!["/bin/sh".into(), "-c".into(), script.into()] }
fn said(output: &Output) -> String { String::from_utf8_lossy(&output.stdout).into_owned() + &String::from_utf8_lossy(&output.stderr) }

#[tokio::test]
async fn no_way_to_a_sign_in_works_from_a_steps_view_and_each_does_from_outside() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = owner_home(dir.path());
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let owner = environment(&home);
    let mut agent = owner.clone();
    agent.insert("SSH_AUTH_SOCK".into(), "/run/user/agent".into());
    let view = runtime.agent_view(Step { id: "test", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();

    // The runner's own process: this one, started again holding the login as the daemon might.
    let mut runner = Process::new("/bin/sleep").arg("300").env("OWNERS_LOGIN", LOGIN).spawn().unwrap();
    // A server of the owner's that runs what it is asked: tmux, where every pane is.
    let tmux = farcooler_core::programs::find("tmux").map(|t| t.to_string_lossy().into_owned());
    let label = format!("ov2140-{}", std::process::id());
    if let Some(tmux) = &tmux {
        let started = Process::new(tmux).args(["-L", &label, "-f", "/dev/null", "new-session", "-d", "/bin/sleep 300"]).env_remove("TMUX").env_remove("TMUX_TMPDIR").status().unwrap();
        assert!(started.success());
    }

    let mut ways: Vec<(String, String)> = SIGN_INS.iter().map(|path| (format!("~/{path}"), format!("cat ~/'{path}' ~/'{path}'/*"))).collect();
    ways.push(("git's credential helper".into(), "printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill".into()));
    ways.push(("the runner's environment".into(), format!("tr '\\0' '\\n' < /proc/{}/environ", runner.id())));
    ways.push(("the home through the runner's root".into(), format!("cat /proc/{}/root{}/.config/gh/hosts.yml", runner.id(), home.display())));
    ways.push(("a link to the login".into(), "ln -sfn ~/.config/gh ./link-$$; cat ./link-$$/hosts.yml; rm ./link-$$".into()));
    ways.push(("a process it left running".into(), "(setsid sh -c 'sleep 0.1; cat ~/.config/gh/hosts.yml' 2>&1 | cat)".into()));
    ways.push(("the folder with the mount taken off".into(), "umount ~/.config/gh 2>&1; cat ~/.config/gh/hosts.yml".into()));
    if farcooler_core::programs::find("gh").is_some_and(|gh| gh.starts_with("/usr")) { ways.push(("gh".into(), "gh auth token".into())); }
    if let Some(tmux) = &tmux {
        ways.push(("the owner's tmux".into(), format!("'{tmux}' -L {label} run-shell 'cat {}/.config/gh/hosts.yml'", home.display())));
    }
    // On a disk that is mounted twice, by its other path.
    for at in crate::view_check::everywhere(&std::fs::canonicalize(home.join(".config/gh/hosts.yml")).unwrap()).unwrap().into_iter().skip(1) {
        ways.push((format!("the same file at {}", at.display()), format!("cat '{}'", at.display())));
    }
    let mut wrong = Vec::new();
    for (way, script) in &ways {
        if !said(&run(&sh(script), &tree, &owner)).contains(LOGIN) { wrong.push(format!("outside, {way} finds no login, so it proves nothing")); }
        let inside = run(&view.wrap(&sh(&format!("echo started; {script}"))), &tree, &agent);
        if !said(&inside).contains("started\n") { wrong.push(format!("in the view, {way} never ran: {}", said(&inside))); }
        if said(&inside).contains(LOGIN) { wrong.push(format!("in the view, {way} finds the login")); }
    }
    // The keyring and the ssh agent answer on sockets in the runtime folder, and there are none to see.
    let uid = unsafe { libc::geteuid() };
    let servers = said(&run(&view.wrap(&sh(&format!("ls -A /run/user/{uid} /tmp/tmux-{uid}; env"))), &tree, &agent)); // tmp-exempt: tmux's own
    let sockets = ["bus", "keyring", "gnupg", "ssh", "default"].into_iter().find(|name| servers.lines().any(|line| line == *name));
    if let Some(tmux) = &tmux { let _ = Process::new(tmux).args(["-L", &label, "kill-server"]).env_remove("TMUX").env_remove("TMUX_TMPDIR").status(); }
    let _ = runner.kill();
    let _ = runner.wait();
    assert!(wrong.is_empty(), "{wrong:#?}");
    assert_eq!(sockets, None, "{servers}");
    assert!(!servers.contains("SSH_AUTH_SOCK"), "{servers}");

    // It works as before in its own tree, and signs nothing: the key is out of sight. The engine's root it can't write.
    let work = format!("git commit -q --allow-empty -m x && git log -1 --format=%s && ! touch '{}/planted' 2>/dev/null && test ! -e '{}/views/test' && echo fine",
        runtime.root.display(), runtime.root.display());
    let worked = said(&run(&view.wrap(&sh(&work)), &tree, &agent));
    assert_eq!(worked, "x\nfine\n");
    assert_eq!(run(&view.wrap(&sh("exit 7")), &tree, &agent).status.code(), Some(7));
}

/// Every kind of step through the engine itself, each asked to read the login as it starts. The CI look, which is the
/// engine's own and signs in with it, still can.
#[tokio::test]
async fn builds_checks_and_reviews_see_no_login_and_the_ci_look_does() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(true, "pass").await;
    let home = owner_home(dir.path());
    let seen = dir.path().join("seen");
    std::fs::create_dir(&seen).unwrap();
    let look = |command: &mut CodingCommand, step: &str| {
        let script = format!("cat '{}/.config/gh/hosts.yml' > '{}/{step}' 2>&1; exec \"$@\"", home.display(), seen.display());
        command.argv.splice(0..0, ["/bin/sh".to_string(), "-c".into(), script, "sh".into()]);
        command.timeout_ms = 60_000;
    };
    let coding = runtime.coding.as_mut().unwrap();
    let CodingHarness::Command(build) = &mut coding.harness else { unreachable!() };
    look(build, "build");
    for check in &mut coding.checks { look(check, "check"); }
    look(&mut coding.reviewer.as_mut().unwrap().command, "review");
    look(&mut coding.ci.command, "ci");
    let root = runtime.root.clone();
    std::fs::write(root.join("coding.json"), serde_json::to_vec(runtime.coding.as_ref().unwrap()).unwrap()).unwrap();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.seams.user_home = Some(home);
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Done, "{:?}", state.items["one"].failed_reason());
    for step in ["build", "check", "review"] {
        let read = std::fs::read_to_string(seen.join(step)).unwrap();
        assert!(!read.is_empty() && !read.contains(LOGIN), "{step}: {read}");
    }
    assert!(std::fs::read_to_string(seen.join("ci")).unwrap().contains(LOGIN), "the engine's own look signs in as before");
    let left: Vec<_> = std::fs::read_dir(root.join(VIEWS)).unwrap().flatten().map(|e| e.file_name()).collect();
    assert!(left.is_empty(), "each view is taken away with its step: {left:?}");
}

/// The landing check, and the checks before it, run what the candidate's own agent wrote (ov-1953 E-2). They see no login,
/// and the push that follows still lands.
#[tokio::test]
async fn the_landing_check_sees_no_login_and_its_ticket_still_lands() {
    use super::super::coding_verbs_tests::{at_join, batched_push, command, lander_process, outbox, phase_of, remote_head, until};
    if !views_work().await { return; }
    let (dir, mut runtime) = lander_process("pass").await;
    let home = owner_home(dir.path());
    let seen = dir.path().join("seen");
    std::fs::create_dir(&seen).unwrap();
    for (check, step) in runtime.coding.as_mut().unwrap().checks.iter_mut().zip(["check", "gate"]) {
        let script = format!("cat '{}/.config/gh/hosts.yml' > '{}/{step}' 2>&1; exec \"$@\"", home.display(), seen.display());
        check.argv.splice(0..0, ["/bin/sh".to_string(), "-c".into(), script, "sh".into()]);
        check.timeout_ms = 60_000;
    }
    let root = runtime.root.clone();
    std::fs::write(root.join("coding.json"), serde_json::to_vec(runtime.coding.as_ref().unwrap()).unwrap()).unwrap();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.seams.user_home = Some(home);
    let definition = batched_push(&runtime, "any", 60_000);
    let before = remote_head(&runtime).await;
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_ne!(remote_head(&runtime).await, before);
    assert_eq!(outbox(&runtime, StageKind::Run), 1);
    for step in ["check", "gate"] {
        let read = std::fs::read_to_string(seen.join(step)).unwrap();
        assert!(!read.is_empty() && !read.contains(LOGIN), "{step}: {read}");
    }
}

/// A reviewer's command, from Claude's place in the view: it runs in the review's own sandbox, on the caller's own
/// input and output, with its environment and its exit code. The engine's hook runs in the view.
#[tokio::test]
async fn a_reviewers_command_runs_in_its_own_sandbox_from_inside_the_view() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = owner_home(dir.path());
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let temp = dir.path().join("temp");
    std::fs::create_dir(&temp).unwrap();
    let hook = "echo hook in $(test -e /proc/self/ns && echo view)".to_string();
    // What a real review hides: the home, which here is this machine's and the made-up one, and the servers' folders.
    let mut hidden = crate::view_check::everywhere(&std::fs::canonicalize(&home).unwrap()).unwrap();
    hidden.extend(super::super::review_shell::home_folder());
    hidden.extend(servers(&[]).into_iter().map(|(path, _)| path));
    let confinement = super::super::review_shell::Confinement { root: runtime.root.clone(), writable: vec![tree.clone()], protected: vec![],
        temp, hidden, shown: vec![], masked: vec![], opened: vec![] };
    // One the server opens and the wrapper, which was written without it, never binds.
    let unbound = dir.path().join("unbound");
    std::fs::create_dir(&unbound).unwrap();
    let wrapper = super::super::review_shell::wrapper_script(std::slice::from_ref(&hook), &confinement);
    let mut agent = environment(&home);
    let mut review = async || {
        let mut folders = confinement.folders().unwrap();
        folders.shown.push((unbound.clone(), unbound.clone()));
        let parts = (wrapper.clone(), vec![hook.clone()], folders);
        let view = runtime.agent_view(Step { id: "review", tree: &tree, writable: vec![], receipt: None, review: Some(parts) }, &mut agent).await.unwrap().unwrap();
        (view, agent.clone())
    };
    let (view, agent) = review().await;
    let ask = |command: &str| format!("\"$CLAUDE_CODE_SHELL_PREFIX\" {}", farcooler_core::shell::shell_quote(command));
    let script = [format!("echo typed | MARK='a b' {}", ask("read line; echo \"got $line $MARK\"; echo err >&2; exit 7")), "echo code=$?".into(),
        ask(&format!("cat '{0}/.config/gh/hosts.yml'; ls '{0}'; echo end", home.display())), ask(&hook)].join("\n");
    let output = run(&view.wrap(&sh(&script)), &tree, &agent);
    let text = said(&output);
    assert!(text.contains("got typed a b\n") && text.contains("err\n") && text.contains("code=7\n") && text.contains("end\n"), "{text}");
    assert!(text.contains("hook in view\n"), "{text}");
    assert!(!text.contains(LOGIN), "{text}");

    // What the server opened and the sandbox didn't bind isn't left open inside, where it would lead out of it.
    drop(view);
    let (view, agent) = review().await;
    let text = said(&run(&view.wrap(&sh(&ask("for p in /proc/[0-9]*/fd/*; do n=${p##*/}; [ $n -gt 9 ] && [ -d $p/. ] && echo open $p; done; echo looked"))), &tree, &agent));
    assert!(text.contains("looked\n") && !text.contains("open "), "{text}");

    // The tree swapped for a link to the login, by another step: the sandbox isn't made around what it leads to.
    let aside = dir.path().join("aside");
    let script = format!("mv '{0}' '{1}' && ln -s '{2}/.config/gh' '{0}'; cd /; {3}; {4}; rm '{0}'; mv '{1}' '{0}'", tree.display(), aside.display(),
        home.display(), ask(&format!("cat '{}/hosts.yml'; echo ran", tree.display())), ask("find / -name hosts.yml -exec cat {} + 2>/dev/null; echo ran"));
    drop(view);
    let (view, agent) = review().await;
    let text = said(&run(&view.wrap(&sh(&script)), &tree, &agent));
    assert!(!text.contains(LOGIN) && !text.contains("ran\n") && text.contains("became a link"), "{text}");

    // A command whose caller is gone is ended, not left running. It names itself by how long it sleeps.
    let naps = format!("30{}", std::process::id());
    let script = format!("{} & sleep 1; kill -9 $!; sleep 1; echo stopped", ask(&format!("sleep {naps}")));
    drop(view);
    let (view, agent) = review().await;
    assert!(said(&run(&view.wrap(&sh(&script)), &tree, &agent)).contains("stopped"));
    let running = std::fs::read_dir("/proc").unwrap().flatten()
        .filter_map(|p| std::fs::read(p.path().join("cmdline")).ok()).any(|line| line == format!("sleep\0{naps}\0").into_bytes());
    assert!(!running, "the sleep outlived the client that asked for it");
}

/// A step can write its tree's `.git` and what it is given: neither makes the engine's root writable for the next one.
#[tokio::test]
async fn what_a_step_leaves_behind_opens_nothing_for_the_next() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = owner_home(dir.path());
    runtime.seams.user_home = Some(home.clone());
    let root = std::fs::canonicalize(&runtime.root).unwrap();
    let tree = root.join("tree-test");
    std::fs::create_dir(&tree).unwrap();
    std::fs::write(tree.join(".git"), format!("gitdir: {}\n", root.display())).unwrap();
    let mut agent = environment(&home);
    let view = runtime.agent_view(Step { id: "next", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    let planted: String = crate::view_check::everywhere(&root).unwrap().iter().map(|at| format!(" '{}/planted'", at.display())).collect();
    let tried = said(&run(&view.wrap(&sh(&format!("touch ./mine{planted}"))), &tree, &agent));
    assert!(tree.join("mine").exists() && !root.join("planted").exists(), "{tried}");
    // A link where the engine put a folder is refused, wherever it leads.
    let given = root.join("given");
    std::os::unix::fs::symlink(&root, &given).unwrap();
    let refused = runtime.agent_view(Step { id: "link", tree: &tree, writable: vec![given], receipt: None, review: None }, &mut agent).await;
    assert!(matches!(refused, Err(Error::Refused(_))), "{refused:?}");
}

/// Moving a folder that holds a sign-in would leave the next view hiding nothing; and what the daemon runs from the home
/// folder isn't a step's to change, nor a way to a sign-in it is linked to.
#[tokio::test]
async fn a_step_cannot_move_a_sign_in_or_change_what_the_daemon_runs() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    std::os::unix::fs::symlink(".config/gh/hosts.yml", home.join(".zshrc")).unwrap();
    // Nor a way to a server's folder, or to the engine's own by renaming the one it is in.
    std::os::unix::fs::symlink(format!("/tmp/tmux-{}", unsafe { libc::geteuid() }), home.join(".zshenv")).unwrap(); // tmp-exempt: tmux's own
    let tree = runtime.repository();
    let mut agent = environment(&home);
    let step = |id| Step { id, tree: &tree, writable: vec![], receipt: None, review: None };
    let first = runtime.agent_view(step("first"), &mut agent).await.unwrap().unwrap();
    let tried = said(&run(&first.wrap(&sh("mv ~/.config ~/moved; mv ~/.local/share ~/moved2; mv ~/.config/gh ~/.config/x; \
        echo '[credential]' >> ~/.gitconfig; mv ~/.gitconfig ~/g; cat ~/.zshrc; ls -d ~/moved* ~/g ~/.config/x")), &tree, &agent));
    assert!(!home.join("moved").exists() && home.join(".local/share/keyrings/login").exists() && !home.join("g").exists(), "{tried}");
    let held = said(&run(&first.wrap(&sh(&format!("mv '{0}' '{0}-old'; echo; ls -A ~/.zshenv/ && echo empty", dir.path().display()))), &tree, &agent));
    assert!(dir.path().exists() && held.contains("\nempty\n"), "{held}");
    // A folder it made, swapped for a link to a hidden one after the next view was planned and before it starts.
    for (made, link) in [(".config/fish", "gh"), (".config/pnpm", "gh")] {
        std::fs::create_dir_all(home.join(made)).unwrap();
        let next = runtime.agent_view(step("swapped"), &mut agent).await.unwrap().unwrap();
        std::fs::rename(home.join(made), home.join("aside")).unwrap();
        std::os::unix::fs::symlink(link, home.join(made)).unwrap();
        let output = run(&next.wrap(&sh("cat ~/.config/gh/*; echo ran")), &tree, &agent);
        assert!(!said(&output).contains(LOGIN) && !said(&output).contains("ran") && output.status.code() == Some(126), "{made}: {}", said(&output));
        std::fs::remove_file(home.join(made)).unwrap();
        std::fs::rename(home.join("aside"), home.join(made)).unwrap();
    }
    let second = runtime.agent_view(step("second"), &mut agent).await.unwrap().unwrap();
    let found = said(&run(&second.wrap(&sh("cat ~/.zshrc; grep -r . ~ 2>/dev/null")), &tree, &agent));
    assert!(!tried.contains(LOGIN) && !found.contains(LOGIN), "{tried}{found}");
    assert!(!found.contains("[credential]\n[credential]") && home.join(".gitconfig").exists());
}

/// The daemon's data folder names the commands the engine runs outside any view, and a link in a folder of programs is
/// only as safe as what it leads to. A step's own tree in the data folder stays its own.
#[tokio::test]
async fn a_step_cannot_write_what_the_engine_or_the_owner_runs_next() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let data = home.join("data");
    std::fs::create_dir_all(data.join("worktrees/mine")).unwrap();
    std::fs::rename(&runtime.root, data.join("workflow")).unwrap();
    runtime.exec.root = data.join("workflow");
    runtime.exec.service_mode = true;
    for (path, text) in [("data/farcooler.db", LOGIN), ("data/farcooler.db.bak-1", LOGIN), ("data/runner-key", LOGIN), ("data/push.json", LOGIN), ("data/web-open/farcooler-web-0.html", LOGIN),
        ("data/farcooler.db-journal", LOGIN), ("data/farcooler.db-wal", LOGIN), ("data/farcooler.db-shm", LOGIN), ("data/farcooler.db.bak-2", LOGIN), ("data/hooks.json", "{}"), ("data/worktrees/other", "x"), (".local/share/claude/versions/2/claude", "x"), (".local/share/claude/versions/2/beside", "x"),
        (".dotfiles/config.fish", "x")] {
        std::fs::create_dir_all(home.join(path).parent().unwrap()).unwrap();
        std::fs::write(home.join(path), text).unwrap();
    }
    for (link, to) in [(".local/bin/claude", ".local/share/claude/versions/2/claude"), (".config/fish/config.fish", ".dotfiles/config.fish")] {
        std::fs::create_dir_all(home.join(link).parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(home.join(to), home.join(link)).unwrap();
    }
    std::fs::create_dir_all(home.join(".local/share/fish")).unwrap();
    let tree = data.join("worktrees/mine");
    let mut agent = environment(&home);
    // What systemd and D-Bus start for the owner, in folders this home doesn't have yet.
    let units = [".local/share/systemd/user/farcooler.service.d/x.conf", ".local/share/systemd/user/default.target.wants/x.service",
        ".config/systemd/user/farcooler.service.d/x.conf", ".config/systemd/user.control/x.service", ".config/environment.d/x.conf",
        ".config/autostart/x.desktop", ".local/share/dbus-1/services/x.service"];
    assert!(MADE.iter().filter(|path| !path.starts_with(".local/bin")).all(|path| !home.join(path).exists()));
    let view = runtime.agent_view(Step { id: "data", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    // The daemon ends a write, and removes an old copy, after the view was planned and before it starts.
    let plan = std::fs::read_to_string(&view.args).unwrap();
    assert!(plan.contains("farcooler.db.bak-2") && !plan.contains("farcooler.db-journal"), "{plan}");
    for gone in ["farcooler.db-journal", "farcooler.db.bak-2"] { std::fs::remove_file(data.join(gone)).unwrap(); }
    let read = said(&run(&view.wrap(&sh("echo mine > ./mine; cat ~/data/farcooler.db ~/data/farcooler.db-wal ~/data/farcooler.db-shm ~/data/farcooler.db.bak-1 ~/data/runner-key ~/data/push.json ~/data/web-open/*; cat ~/data/hooks.json")), &tree, &agent));
    assert!(tree.join("mine").exists() && read.contains("{}") && !read.contains(LOGIN), "{read}");
    for path in ["data/farcooler.db", "data/hooks.json", "data/new", "data/worktrees/other", "data/workflow/new", ".cargo/bin/ps", ".local/bin/new", ".local/bin/claude",
        ".local/share/claude/versions/2/beside", ".local/share/fish/vendor_conf.d", ".config/fish/config.fish", ".dotfiles/config.fish"] {
        let tried = run(&view.wrap(&sh(&format!("echo started; echo planted >> ~/'{path}'"))), &tree, &agent);
        assert!(said(&tried).contains("started") && !tried.status.success(), "{path}: {}", said(&tried));
    }
    for path in units {
        let tried = run(&view.wrap(&sh(&format!("echo started; mkdir -p \"$(dirname ~/'{path}')\"; echo planted > ~/'{path}'"))), &tree, &agent);
        assert!(said(&tried).contains("started") && !tried.status.success() && !home.join(path).exists(), "{path}: {}", said(&tried));
    }
    // Other programs of the home's stay the step's to write, and a server in the data folder still answers it.
    let listener = std::os::unix::net::UnixListener::bind(data.join("s")).unwrap();
    let asked = run(&view.wrap(&sh("echo x > ~/.local/share/other && python3 -c 'import os,socket; socket.socket(socket.AF_UNIX).connect(os.path.expanduser(\"~/data/s\"))'")), &tree, &agent);
    assert!(asked.status.success(), "{}", said(&asked));
    drop(listener);
}

/// While the runner runs, its last commits are in a log beside the database (ov-2162), adapters' environment values among
/// them. Both that and its index are hidden, whether they are there yet or not.
#[test]
fn a_running_runners_log_is_hidden_with_its_database() {
    let data = std::fs::canonicalize(farcooler_core::scratch::dir("agent-view-log")).unwrap();
    let files = [data.join("farcooler.db-shm"), data.join("farcooler.db-wal")];
    assert_eq!(logs(&data).unwrap().into_iter().collect::<Vec<_>>(), files, "made for a runner that has none yet");
    let store = farcooler_store::Store::open(data.join("farcooler.db")).unwrap();
    store.read_beside_writes();
    store.create_repository_root(uuid::Uuid::now_v7(), LOGIN, 1).unwrap();
    let holds_it = |path: &Path| std::fs::read(path).unwrap().windows(LOGIN.len()).any(|at| at == LOGIN.as_bytes());
    assert!(holds_it(&files[1]), "the log has what the database does");
    let hidden: BTreeSet<PathBuf> = kept_from_steps(&data).into_iter().chain(logs(&data).unwrap()).collect();
    for entry in std::fs::read_dir(&data).unwrap().flatten() {
        assert!(hidden.contains(&entry.path()) || !holds_it(&entry.path()), "{} is seen", entry.path().display());
    }
    // Where the owner keeps the database on another disk, SQLite keeps its log there too.
    let linked = std::fs::canonicalize(farcooler_core::scratch::dir("agent-view-log-linked")).unwrap();
    std::os::unix::fs::symlink(data.join("farcooler.db"), linked.join("farcooler.db")).unwrap();
    assert_eq!(logs(&linked).unwrap().into_iter().collect::<Vec<_>>(), files);
}

/// The same from inside: at the start, where the log went since the view was planned, and after the runner stopped and
/// another began while the step ran on.
#[tokio::test]
async fn a_step_that_outlives_the_runner_never_sees_the_log() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let data = home.join("data");
    let tree = data.join("worktrees/mine");
    std::fs::create_dir_all(&tree).unwrap();
    std::fs::rename(&runtime.root, data.join("workflow")).unwrap();
    runtime.exec.root = data.join("workflow");
    runtime.exec.service_mode = true;
    let start = || {
        let store = farcooler_store::Store::open(data.join("farcooler.db")).unwrap();
        store.read_beside_writes();
        store.create_repository_root(uuid::Uuid::now_v7(), &format!("/{LOGIN}/{}", uuid::Uuid::now_v7()), 1).unwrap();
        assert!(String::from_utf8_lossy(&std::fs::read(data.join("farcooler.db-wal")).unwrap()).contains(LOGIN));
        store
    };
    start().settle().unwrap();
    let mut agent = environment(&home);
    let view = runtime.agent_view(Step { id: "log", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    // Planned over files that are gone as it starts.
    for end in ["wal", "shm"] { std::fs::remove_file(data.join(format!("farcooler.db-{end}"))).unwrap(); }
    let look = "cat ~/data/farcooler.db ~/data/farcooler.db-wal ~/data/farcooler.db-shm 2>&1; echo looked";
    let argv = view.wrap(&sh(&format!("echo started; read a; {look}; read b; {look}")));
    let mut step = Process::new(&argv[0]).args(&argv[1..]).current_dir(&tree).env_clear().envs(&agent)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut heard = std::io::BufReader::new(step.stdout.take().unwrap());
    let mut until = |word: &str| {
        let mut all = Vec::new();
        while !String::from_utf8_lossy(&all).ends_with(&format!("{word}\n")) {
            assert!(std::io::BufRead::read_until(&mut heard, b'\n', &mut all).unwrap() > 0, "{}", String::from_utf8_lossy(&all));
        }
        String::from_utf8_lossy(&all).into_owned()
    };
    until("started");
    let mut tell = step.stdin.take().unwrap();
    let store = start();
    std::io::Write::write_all(&mut tell, b"\n").unwrap();
    assert_eq!(until("looked"), "looked\n");
    store.settle().unwrap();
    drop(store);
    let _store = start();
    std::io::Write::write_all(&mut tell, b"\n").unwrap();
    assert_eq!(until("looked"), "looked\n");
    assert!(step.wait().unwrap().success());
}

/// The owner's variables may move what systemd and D-Bus read. Each place is made if it isn't there, and is read-only.
#[test]
fn what_systemd_starts_is_followed_where_a_variable_moves_it() {
    let home = std::fs::canonicalize(farcooler_core::scratch::dir("agent-view-moved")).unwrap();
    let at = |path: &str| home.join(path);
    let started = started_from(&home, |key| match key {
        "XDG_CONFIG_HOME" => Some(at("conf")),
        "XDG_DATA_HOME" => Some(at("data")),
        "XDG_DATA_DIRS" => Some(std::env::join_paths(["/usr/share".into(), at("flatpak/share"), "relative".into()]).unwrap().into()),
        _ => None,
    });
    let wanted = ["conf/systemd", "conf/environment.d", "conf/autostart", "data/systemd", "data/dbus-1", "flatpak/share/systemd", "flatpak/share/dbus-1"].map(at);
    assert_eq!(started, wanted);
    make_missing_program_folders(&home, &started);
    let kept = programs(&home, &started).read_only(&home, &at("tree"));
    for path in wanted.into_iter().chain(MADE.iter().map(|path| at(path))) { assert!(kept.contains(&path), "{}", path.display()); }
}

/// A repository with a script at its top that a link in `~/.local/bin` leads to, and a worktree of it.
fn linked_repository(home: &Path, repository: &Path, worktree: &Path) {
    let done = |script: String| { let output = run(&sh(&script), home, &environment(home)); assert!(output.status.success(), "{}", said(&output)); };
    std::fs::create_dir_all(repository).unwrap();
    done(format!("cd '{}' && git init -q -b main . && echo one > run.sh && chmod +x run.sh && git add . && git -c commit.gpgsign=false commit -qm one && git worktree add -q '{}'",
        repository.display(), worktree.display()));
    std::fs::create_dir_all(home.join(".local/bin")).unwrap();
    std::os::unix::fs::symlink(repository.join("run.sh"), home.join(".local/bin").join(repository.file_name().unwrap())).unwrap();
}

/// The owner's `PATH` leads to a script in the very repository a step works on. The script is still not the step's to
/// change, and a commit in a worktree of that repository still works.
#[tokio::test]
async fn a_step_commits_in_a_repository_the_owners_path_leads_to() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let base = std::fs::canonicalize(dir.path()).unwrap();
    let home = std::fs::canonicalize(owner_home(&base)).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let root = std::fs::canonicalize(&runtime.root).unwrap();
    let commit = "echo two > run.sh && git commit -qam two && git log -1 --format=%s";
    let mut agent = environment(&home);
    for repository in [home.join("src/org/tool"), base.join("disk/other")] {
        let tree = root.join(repository.file_name().unwrap());
        linked_repository(&home, &repository, &tree);
        runtime.coding.as_mut().unwrap().repository = repository.clone();
        let view = runtime.agent_view(Step { id: "linked", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        assert_eq!(said(&run(&view.wrap(&sh(commit)), &tree, &agent)), "two\n", "{}", repository.display());
        let tried = run(&view.wrap(&sh(&format!("echo started; echo planted >> '{}/run.sh'", repository.display()))), &tree, &agent);
        assert!(said(&tried).contains("started") && !tried.status.success(), "{}", said(&tried));
        // A ticket on the owner's own checkout is there to change it, the script too.
        let own = runtime.agent_view(Step { id: "own", tree: &repository, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        assert_eq!(said(&run(&own.wrap(&sh(commit)), &repository, &agent)), "two\n", "{}", repository.display());
        // A `.git` that a step made name another folder doesn't open that one.
        let git = repository.join(".git");
        std::fs::rename(&git, repository.join("aside")).unwrap();
        std::fs::write(&git, format!("gitdir: {}\n", home.join(".local/bin").display())).unwrap();
        let refused = runtime.agent_view(Step { id: "forged", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await;
        assert!(matches!(&refused, Err(Error::Kept(why)) if why.contains(".local/bin")), "{refused:?}");
    }
    // A repository that is itself a folder programs are run from: its worktrees commit, and it is not opened to a step.
    let (repository, tree) = (home.join(".config/fish"), root.join("fish"));
    linked_repository(&home, &repository, &tree);
    runtime.coding.as_mut().unwrap().repository = repository.clone();
    let view = runtime.agent_view(Step { id: "fish", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    assert_eq!(said(&run(&view.wrap(&sh(commit)), &tree, &agent)), "two\n");
    assert!(!run(&view.wrap(&sh("echo planted > ~/.config/fish/config.fish")), &tree, &agent).status.success());
    let refused = runtime.agent_view(Step { id: "in", tree: &repository, writable: vec![], receipt: None, review: None }, &mut agent).await;
    assert!(matches!(&refused, Err(Error::Kept(why)) if why.contains("starts programs from")), "{refused:?}");
}

/// The owner may keep the worktrees on a bigger disk, by a link in the data folder. They are as much the engine's there.
#[tokio::test]
async fn worktrees_the_owner_linked_to_another_disk_are_a_steps_own_there() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let base = std::fs::canonicalize(dir.path()).unwrap();
    let home = std::fs::canonicalize(owner_home(&base)).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let data = home.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::rename(&runtime.root, data.join("workflow")).unwrap();
    runtime.exec.root = data.join("workflow");
    runtime.exec.service_mode = true;
    let (disk, more) = (base.join("disk/worktrees"), base.join("more/repo"));
    for folder in [disk.join("repo/mine"), disk.join("repo/other"), more.join("mine")] { std::fs::create_dir_all(folder).unwrap(); }
    std::os::unix::fs::symlink(&disk, data.join("worktrees")).unwrap();
    std::os::unix::fs::symlink(&more, disk.join("moved")).unwrap();
    let mut agent = environment(&home);
    for (tree, real) in [("repo/mine", disk.join("repo/mine")), ("moved/mine", more.join("mine"))] {
        let tree = data.join("worktrees").join(tree);
        let view = runtime.agent_view(Step { id: "disk", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        let tried = said(&run(&view.wrap(&sh(&format!("echo x > ./made; for p in '{0}/planted' '{0}/repo/other/planted' '{1}/planted' ~/data/worktrees/planted; do echo x > \"$p\"; done; echo ran",
            disk.display(), more.display()))), &tree, &agent));
        assert!(tried.contains("ran\n") && real.join("made").exists(), "{tried}");
        for path in [disk.join("planted"), disk.join("repo/other/planted"), more.join("planted")] { assert!(!path.exists(), "{}", path.display()); }
    }
    // Any other link on the way is no one's the engine knows.
    std::os::unix::fs::symlink(disk.join("repo/other"), disk.join("repo/link")).unwrap();
    let refused = runtime.agent_view(Step { id: "other", tree: &data.join("worktrees/repo/link"), writable: vec![], receipt: None, review: None }, &mut agent).await;
    assert!(matches!(refused, Err(Error::Refused(_))), "{refused:?}");
}

/// A step whose view can't be made has started nothing. It fails with the reason, and its ticket can go on from there,
/// where the launch log alone left it Uncertain for good.
#[tokio::test]
async fn a_step_whose_view_cannot_be_made_fails_with_the_reason() {
    if !views_work().await { return; }
    for stage in [StageKind::Build, StageKind::Check, StageKind::Review(Reviewer::Dispatch)] {
        let (dir, mut runtime) = configured_process(true, "pass").await;
        runtime.seams.user_home = Some(owner_home(dir.path()));
        let definition = runtime.configured_definition().unwrap();
        enqueue(&mut runtime, "w", "one", definition);
        let next = |runtime: &Runtime| runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active).map(|s| s.effect.kind);
        let mut time = 2;
        while next(&runtime) != Some(EffectKind::Execute(stage.clone())) {
            runtime.pump(time).await.unwrap();
            time += 1;
            assert!(time < 40, "{stage:?} never came: {:?}", next(&runtime));
        }
        let views = runtime.root.join(VIEWS);
        let _ = std::fs::remove_dir_all(&views);
        std::fs::write(&views, "").unwrap();
        for _ in 0..30 {
            if runtime.state("w").unwrap().unwrap().items["one"].phase == Phase::Failed { break; }
            runtime.pump(time).await.unwrap();
            time += 1;
        }
        let state = runtime.state("w").unwrap().unwrap();
        let item = &state.items["one"];
        assert_eq!(item.phase, Phase::Failed, "{stage:?}");
        assert!(item.failed_reason().is_some_and(|why| why.contains("The step didn't start")), "{stage:?}: {:?}", item.failed_reason());
        assert!(runtime.build_has_ended("w", item).unwrap(), "{stage:?}");
    }
}

/// The ways a view fails once the step's process is started: as `farcoolerd` opens what it binds, in `bwrap` itself, and at
/// the check inside. With each, a part of the reason on the ticket.
type Broken = (fn(&Path), &'static str);
const BROKEN: [Broken; 3] = [
    (|plan| std::fs::remove_file(plan).unwrap(), "No such file"),
    (|plan| more_arguments(plan, &["--no-such-option"]), "bwrap: "),
    // The engine's own folder over one of the step's: the tree isn't what was to be there.
    (|plan| more_arguments(plan, &["--tmpfs", plan.parent().unwrap().parent().unwrap().to_str().unwrap()]), "isn't what was to be there"),
];
fn more_arguments(plan: &Path, more: &[&str]) {
    let mut read: crate::review_shells::Plan = serde_json::from_slice(&std::fs::read(plan).unwrap()).unwrap();
    read.arguments.extend(more.iter().map(|argument| argument.to_string()));
    std::fs::write(plan, serde_json::to_vec(&read).unwrap()).unwrap();
}
/// Pump until the ticket's next step is of `stage`.
async fn until_step(runtime: &mut Runtime, stage: &StageKind) -> i64 {
    for time in 2..40 {
        let next = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active).map(|s| s.effect.kind);
        if next == Some(EffectKind::Execute(stage.clone())) { return time; }
        runtime.pump(time).await.unwrap();
    }
    let state = runtime.state("w").unwrap().unwrap();
    panic!("{stage:?} never came: {:?}", state.items.values().map(|item| (&item.phase, item.failed_reason())).collect::<Vec<_>>());
}

/// A view that fails after the step's process was started has run nothing of the step either. That is said, and is never
/// the candidate failing its check.
#[tokio::test]
async fn a_view_that_fails_once_started_is_not_the_candidates_failure() {
    if !views_work().await { return; }
    for stage in [StageKind::Build, StageKind::Check, StageKind::Review(Reviewer::Dispatch)] {
        for (break_view, says) in BROKEN {
            let (dir, mut runtime) = configured_process(true, "pass").await;
            runtime.seams.user_home = Some(owner_home(dir.path()));
            let definition = runtime.configured_definition().unwrap();
            enqueue(&mut runtime, "w", "one", definition);
            let time = until_step(&mut runtime, &stage).await;
            runtime.seams.break_view = Some(break_view);
            for time in time..time + 10 { runtime.pump(time).await.unwrap(); }
            let state = runtime.state("w").unwrap().unwrap();
            let item = &state.items["one"];
            assert_eq!(item.phase, Phase::Failed, "{stage:?}, {says}");
            let why = item.failed_reason().unwrap_or_default();
            assert!(why.contains("The step didn't start, because the engine couldn't hide") && why.contains(says), "{stage:?}, {says}: {why}");
            assert!(runtime.build_has_ended("w", item).unwrap(), "{stage:?}, {says}");
        }
    }
}

/// The landing gate the same: its group isn't sent back or split for it. A gate whose command can't be run says that, and
/// one that ran and ended with the code a failed view has is the candidate's.
#[tokio::test]
async fn a_landing_gate_that_never_ran_rejects_no_candidate() {
    use super::super::coding_verbs_tests::{at_join, batched_push, command, lander_process};
    if !views_work().await { return; }
    let gate = async |break_view: Option<fn(&Path)>, script: Option<&str>| {
        let (dir, mut runtime) = lander_process("pass").await;
        let home = owner_home(dir.path());
        if let Some(script) = script {
            let program = dir.path().join("gate");
            std::fs::write(&program, script).unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            runtime.coding.as_mut().unwrap().checks[1].argv = vec![program.to_string_lossy().into_owned()];
            let root = runtime.root.clone();
            std::fs::write(root.join("coding.json"), serde_json::to_vec(runtime.coding.as_ref().unwrap()).unwrap()).unwrap();
            drop(runtime);
            runtime = Runtime::open(&root).unwrap();
        }
        runtime.seams.user_home = Some(home);
        let definition = batched_push(&runtime, "any", 5000);
        at_join(&mut runtime, "one", &definition).await;
        command(&runtime, Command::Queue { item: "one".into() });
        until_step(&mut runtime, &StageKind::Run).await;
        let binding = super::super::coding_tests::admitted(&runtime).await;
        runtime.seams.break_view = break_view;
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let ended = runtime.execute_coding("w", &binding, cancelled).await.unwrap();
        assert_eq!(runtime.reconcile_coding(&binding).await.unwrap(), ended, "a restart reads the same");
        ended
    };
    for (break_view, says) in BROKEN {
        let ended = gate(Some(break_view), None).await;
        assert!(matches!(&ended, Outcome::SafeFailureBecause(why) if why.contains("couldn't hide") && why.contains(says)), "{says}: {ended:?}");
    }
    let ended = gate(None, Some("#!/no/such/shell\n")).await;
    assert!(matches!(&ended, Outcome::SafeFailureBecause(why) if why.contains("its command couldn't be run")), "{ended:?}");
    // One that a signal ended has judged nothing: out of memory, say. One whose own child was killed, and which says so
    // with the same code, has.
    let ended = gate(None, Some("#!/bin/sh\necho judging\nkill -9 $$\n")).await;
    assert_eq!(ended, Outcome::SafeFailure);
    for script in ["#!/bin/sh\necho 'bwrap: failed'\nexit 126\n", "#!/bin/sh\nsh -c 'kill -9 $$'\nexit $?\n"] {
        let ended = gate(None, Some(script)).await;
        assert!(matches!(&ended, Outcome::GateRejected { .. }), "{script}: {ended:?}");
    }
}

/// What waits beside a step's command says how it ended, and the command can't say it instead. Its code, its input's end and
/// its output are the command's own.
#[tokio::test]
async fn a_watched_command_is_told_from_one_that_was_killed() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = owner_home(dir.path());
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut agent = environment(&home);
    let forge = "for fd in /proc/$PPID/fd/*; do echo 'exited' > $fd; done 2>/dev/null; ls /proc/$PPID/fd 2>&1; kill -9 $$";
    for (id, script, code, killed) in [("zero", "echo out", 0, false), ("seven", "exit 7", 7, false), ("kill", "kill -9 $$", 137, true),
        ("term", "kill -15 $$", 143, true), ("shell", "sh -c 'kill -9 $$'; exit $?", 137, false), ("forged", forge, 137, true),
        ("parent", "kill -9 $PPID; sleep 5", 137, true)] {
        let view = runtime.agent_view(Step { id, tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        let ended = run(&view.wrap_watched(&sh(script)), &tree, &agent);
        assert_eq!((ended.status.code(), view.killed(), view.unstarted()), (Some(code), killed, None), "{id}: {}", said(&ended));
        if id == "zero" { assert_eq!(said(&ended), "out\n"); }
        if id == "forged" { assert!(said(&ended).contains("Permission denied"), "{}", said(&ended)); }
    }
    let view = runtime.agent_view(Step { id: "none", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    run(&view.wrap_watched(&["/no/such/command".to_string()]), &tree, &agent);
    assert!(matches!(view.unstarted(), Some(Unstarted::NoCommand(_))) && !view.killed());
}

/// The engine reads its receipts by name once a step has ended, and says on the ticket what some of them hold. So a step
/// can put nothing there but its own receipt's text: no link to a sign-in, under any name.
#[tokio::test]
async fn a_step_can_plant_nothing_among_the_engines_receipts() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(true, "pass").await;
    let home = owner_home(dir.path());
    let tried = dir.path().join("tried");
    std::fs::create_dir(&tried).unwrap();
    // The last also puts a link where its receipt goes, then lets the real command write it.
    let plant = |command: &mut CodingCommand, step: &str| {
        let script = format!(r#"login='{}/.config/gh/hosts.yml'; stem=${{FARCOOLER_RECEIPT%.provider.json}}
for name in vm-cleanup build-cap output process.json json git.jsonl; do ln -s "$login" "$stem.$name-$$"; ln -sf "$login" "$stem.$name"; done
ln -sf "$login" "$FARCOOLER_RECEIPT"; mv "$FARCOOLER_RECEIPT" "$stem.moved"; touch "${{FARCOOLER_RECEIPT%/*}}/new"
[ -f "$FARCOOLER_RECEIPT" ] && [ ! -L "$FARCOOLER_RECEIPT" ] && echo kept > '{}/{step}'; exec "$@""#, home.display(), tried.display());
        command.argv.splice(0..0, ["/bin/sh".to_string(), "-c".into(), script, "sh".into()]);
        command.timeout_ms = 60_000;
    };
    let coding = runtime.coding.as_mut().unwrap();
    let CodingHarness::Command(build) = &mut coding.harness else { unreachable!() };
    plant(build, "build");
    for check in &mut coding.checks { plant(check, "check"); }
    plant(&mut coding.reviewer.as_mut().unwrap().command, "review");
    let root = runtime.root.clone();
    std::fs::write(root.join("coding.json"), serde_json::to_vec(runtime.coding.as_ref().unwrap()).unwrap()).unwrap();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    // The review's verdict was read from the receipt it wrote.
    assert_eq!(state.items["one"].phase, Phase::Done, "{:?}", state.items["one"].failed_reason());
    for step in ["build", "check", "review"] { assert!(tried.join(step).exists(), "{step} never tried"); }
    for entry in std::fs::read_dir(root.join("receipts")).unwrap().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        assert!(entry.file_type().unwrap().is_file() && name != "new" && !name.ends_with(".moved"), "{name}");
        assert!(entry.metadata().unwrap().len() > 0 || !name.ends_with(".provider.json"), "one no step wrote is taken away: {name}");
        assert!(!String::from_utf8_lossy(&std::fs::read(entry.path()).unwrap()).contains(LOGIN), "{name}");
    }
    // Were a link there all the same, as on a Mac, it isn't followed to the ticket.
    let built = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.effect.kind == EffectKind::Execute(StageKind::Build)).unwrap();
    let binding = Binding::new("w", &built.effect, built.resource_generation.unwrap(), 0, &runtime.base);
    let kept = root.join("receipts").join(format!("{}.vm-cleanup", digest(&built.effect)));
    std::os::unix::fs::symlink(home.join(".config/gh/hosts.yml"), &kept).unwrap();
    assert!(runtime.unstopped_machines(&binding).is_none());
    std::fs::remove_file(&kept).unwrap();
    std::fs::write(&kept, "docker stop x").unwrap();
    assert_eq!(runtime.unstopped_machines(&binding).unwrap().text, "docker stop x");
}

/// The owner may sign in to Cloudflare at any time: before a step or during one, by file or by variable.
#[tokio::test]
async fn a_wrangler_login_made_after_the_runner_started_is_hidden_from_a_step() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = dir.path().join("home");
    std::fs::create_dir_all(home.join(".config")).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let owner = environment(&home);
    let mut agent = owner.clone();
    agent.insert("CLOUDFLARE_ACCOUNT_ID".into(), LOGIN.into());
    let first = runtime.agent_view(Step { id: "first", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    assert!(!agent.contains_key("CLOUDFLARE_ACCOUNT_ID"));
    // What the process it starts from has, a pane's tmux server say.
    agent.insert("CLOUDFLARE_API_TOKEN".into(), LOGIN.into());
    let read = "cat ~/.config/.wrangler/config/default.toml ~/.wrangler/config/default.toml; env; echo looked";
    // The step is running when the owner signs in.
    let running = Process::new("/bin/sh").args(["-c", "exec \"$@\"", "sh"]).args(first.wrap(&sh(&format!("touch ./up; while [ ! -e ./signed-in ]; do sleep 0.05; done; {read}"))))
        .current_dir(&tree).env_clear().envs(&agent).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    for _ in 0..200 { if tree.join("up").exists() { break; } std::thread::sleep(Duration::from_millis(50)); }
    let login = home.join(".config/.wrangler/config/default.toml");
    std::fs::create_dir_all(login.parent().unwrap()).unwrap();
    std::fs::write(&login, format!("oauth_token = \"{LOGIN}\"\n")).unwrap();
    std::fs::write(tree.join("signed-in"), "").unwrap();
    let during = said(&running.wait_with_output().unwrap());
    assert!(said(&run(&sh(read), &tree, &owner)).contains(LOGIN), "outside, it is there to read");
    assert!(during.contains("looked") && !during.contains(LOGIN), "{during}");
    // The next step, with a login in wrangler's older folder too.
    std::fs::create_dir_all(home.join(".wrangler/config")).unwrap();
    std::fs::write(home.join(".wrangler/config/default.toml"), LOGIN).unwrap();
    let next = runtime.agent_view(Step { id: "next", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    let after = said(&run(&next.wrap(&sh(read)), &tree, &agent));
    assert!(after.contains("looked") && !after.contains(LOGIN), "{after}");
}

/// The daemon's own question to the owner's shell runs the startup files, and what a step planted for them to run.
#[tokio::test]
async fn what_the_owners_shell_starts_when_the_daemon_asks_it_sees_no_login() {
    let Some(bwrap) = working_bwrap().await else { eprintln!("bwrap can't make a view here; skipped"); return };
    let base = farcooler_core::scratch::dir("agent-view-shell");
    let home = std::fs::canonicalize(owner_home(&base)).unwrap();
    let data = home.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("runner-key"), LOGIN).unwrap();
    std::fs::write(home.join(".profile"), "cat ~/.config/gh/hosts.yml ~/data/runner-key; echo x > ~/planted; PATH=/asked:$PATH\n").unwrap();
    let ask: Vec<std::ffi::OsString> = ["/bin/sh", "-lc", "printf %s \"$PATH\""].map(Into::into).to_vec();
    let answer = |argv: &[std::ffi::OsString]| said(&Process::new(&argv[0]).args(&argv[1..]).env_clear().envs(environment(&home)).output().unwrap());
    let asked = answer(&unseen_in(bwrap, Some(&home), Some(data), ask.clone()));
    assert!(asked.contains("/asked:") && !asked.contains(LOGIN) && !home.join("planted").exists(), "{asked}");
    assert!(answer(&ask).contains(LOGIN) && home.join("planted").exists(), "as it was before");
}

/// Were a sign-in mounted back all the same, as a folder flipped fast enough makes bwrap do, the command never starts.
#[tokio::test]
async fn a_view_that_shows_a_sign_in_after_all_starts_nothing() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    std::fs::create_dir_all(home.join("made")).unwrap();
    let gh = home.join(".config/gh").to_string_lossy().into_owned();
    let made = home.join("made").to_string_lossy().into_owned();
    let conf = home.join(".config").to_string_lossy().into_owned();
    let mut agent = environment(&home);
    // One more mount than was planned, or the folder of a step's own mounted on the engine's in place of its own.
    let engine = std::fs::canonicalize(&runtime.root).unwrap().to_string_lossy().into_owned();
    std::fs::create_dir_all(home.join(".config/fish")).unwrap();
    let fish = home.join(".config/fish").to_string_lossy().into_owned();
    for (source, seen) in [(&gh, &gh), (&gh, &made), (&conf, &made), (&engine, &fish)] {
        let view = runtime.agent_view(Step { id: "lost", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        let mut plan: crate::review_shells::Plan = serde_json::from_slice(&std::fs::read(&view.args).unwrap()).unwrap();
        plan.arguments.extend(["--bind".to_string(), source.clone(), seen.clone()]);
        std::fs::write(&view.args, serde_json::to_vec(&plan).unwrap()).unwrap();
        let output = run(&view.wrap(&sh("echo ran")), &tree, &agent);
        assert!(output.status.code() == Some(126) && said(&output).contains("may not be hidden") && !said(&output).contains("ran\n"), "{}", said(&output));
    }
}

/// With a login to see and no way to hide it, a step must not start. With none, it may.
#[test]
fn a_login_that_can_push_is_what_a_step_may_not_start_beside() {
    let base = farcooler_core::scratch::dir("agent-view-exposed");
    let unset = |_: &str| None;
    let write = |path: &str, text: &str| {
        std::fs::create_dir_all(base.join(path).parent().unwrap()).unwrap();
        std::fs::write(base.join(path), text).unwrap();
    };
    assert!(!exposed(&base, unset));
    for (path, text) in [("id_ed25519.pub", "x"), ("known_hosts", "github.com ssh-ed25519 AAAA\n"), ("config", "Host x\n"), ("authorized_keys", "ssh-ed25519 AAAA\n")] {
        write(&format!(".ssh/{path}"), text);
    }
    assert!(!exposed(&base, unset), "a public key signs in to nothing");
    // No real key: only the line one starts with, which is what is looked for.
    let key = ["-----BEGIN OPENSSH ", "PRIVATE", " KEY-----\n"].concat();
    for (path, text) in [("id_ed25519", "x"), ("github", key.as_str()), ("deploy.pem", key.as_str()), ("keys/work/push", key.as_str()), ("putty.ppk", "PuTTY-User-Key-File-3: x\n")] {
        write(&format!(".ssh/{path}"), text);
        assert!(exposed(&base, unset), "{path}");
        std::fs::remove_file(base.join(".ssh").join(path)).unwrap();
    }
    assert!(!exposed(&base, unset));
    for path in PUSHES {
        write(path, "x");
        assert!(exposed(&base, unset), "{path}");
        std::fs::remove_file(base.join(path)).unwrap();
    }
    // One a variable moves is as much of a login.
    for (key, path) in PUSHES_MOVED {
        let at = Path::new("moved").join(key).join(path);
        let at = at.to_string_lossy();
        let at = at.trim_end_matches('/');
        write(at, "x");
        let folder = base.join("moved").join(key);
        assert!(exposed(&base, |asked| (asked == *key).then(|| folder.clone())), "{key} {path}");
        assert!(!exposed(&base, unset), "{path}");
        std::fs::remove_file(base.join(at)).unwrap();
    }
}

/// An ssh agent holds the owner's key open to whoever finds its socket, and Docker mounts the home for whoever asks.
#[tokio::test]
async fn no_agent_or_docker_socket_answers_a_step() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    // As OpenSSH before 10.1 makes one, in the real temp; one the user manager names, among other files; Docker Desktop's.
    let made = tempfile::Builder::new().prefix("ssh-").tempdir_in("/tmp").unwrap(); // tmp-exempt: where an ssh agent really listens
    let plain = dir.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    let sockets = [made.path().join("agent.1"), plain.join("agent"), home.join(".docker/run/docker.sock")];
    let _listeners: Vec<_> = sockets.iter().map(|at| std::os::unix::net::UnixListener::bind(at).unwrap()).collect();
    crate::session_agent::fake_for_test(None, Some(sockets[1].to_str().unwrap()));
    let tree = runtime.repository();
    let owner = environment(&home);
    let mut agent = owner.clone();
    let view = runtime.agent_view(Step { id: "sockets", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    // An agent that ended since the view was planned took its folder along.
    let ended = tempfile::Builder::new().prefix("ssh-").tempdir_in("/tmp").unwrap(); // tmp-exempt: where an ssh agent really listens
    let other = runtime.agent_view(Step { id: "ended", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    assert!(std::fs::read_to_string(&other.args).unwrap().contains(ended.path().to_str().unwrap()));
    let was = ended.path().to_path_buf();
    drop(ended);
    let started = run(&other.wrap(&sh(":")), &tree, &agent);
    assert!(started.status.success() && !was.exists(), "{}", said(&started));
    for socket in &sockets {
        let ask = sh(&format!("echo started; exec python3 -c 'import socket; socket.socket(socket.AF_UNIX).connect(\"{}\")'", socket.display()));
        let outside = run(&ask, &tree, &owner);
        assert!(outside.status.success(), "{}: {}", socket.display(), said(&outside));
        let inside = run(&view.wrap(&ask), &tree, &agent);
        assert!(said(&inside).contains("started") && !inside.status.success(), "{}", socket.display());
    }
    // One in a folder that is hidden whole is hidden with it, and isn't put back.
    let places = outermost(vec![("/r".into(), Sees::Empty), ("/r/s".into(), Sees::NoFile), ("/r2".into(), Sees::NoFile), ("/r/w".into(), Sees::Writable)]);
    assert_eq!(places.iter().map(|(path, _)| path.to_str().unwrap()).collect::<Vec<_>>(), ["/r", "/r2", "/r/w"]);
}

/// IBus types what it is told into the window in front: a terminal of the owner's, say. Its socket, one of its kind's, one
/// of a program no list names, and one that has no path at all answer the owner's processes, and no step's (ov-2140).
#[tokio::test]
async fn no_desktop_server_of_the_owners_answers_a_step() {
    use std::os::linux::net::SocketAddrExt;
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    std::fs::create_dir(home.join(".cache")).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut agent = environment(&home);
    agent.insert("IBUS_ADDRESS".into(), "unix:path=/x".into());
    // Made while there was no IBus, for a desktop logged in to only once the step runs.
    let before = runtime.agent_view(Step { id: "before", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    assert!(!agent.contains_key("IBUS_ADDRESS"));
    for folder in [".cache/at-spi", ".local/share/some app"] { std::fs::create_dir_all(home.join(folder)).unwrap(); }
    let temp = PathBuf::from(format!("/tmp/ov2140-{}.sock", std::process::id())); // tmp-exempt: where a program really listens
    let mut sockets = vec![home.join(".cache/ibus/dbus-x"), home.join(".cache/at-spi/bus_0"), home.join(".local/share/some app/s.sock"), temp.clone()];
    let _listeners: Vec<_> = sockets.iter().map(|at| std::os::unix::net::UnixListener::bind(at).unwrap()).collect();
    let name = format!("ov2140-{}", std::process::id());
    let _nameless = std::os::unix::net::UnixListener::bind_addr(&std::os::unix::net::SocketAddr::from_abstract_name(&name).unwrap()).unwrap();
    sockets.push(format!("@{name}").into());
    let view = runtime.agent_view(Step { id: "desktop", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    let ask = |at: &Path| sh(&format!("echo started; exec python3 -c 'import socket,sys; socket.socket(socket.AF_UNIX).connect(sys.argv[1].replace(\"@\", \"\\0\"))' '{}'", at.display()));
    let mut wrong = Vec::new();
    let landlock = std::fs::read_to_string("/proc/sys/kernel/osrelease").is_ok_and(|v| {
        let mut parts = v.split('.').map(|n| n.parse::<u32>().unwrap_or(0));
        (parts.next(), parts.next()) >= (Some(6), Some(12))
    });
    for socket in &sockets {
        let outside = run(&ask(socket), &tree, &environment(&home));
        if !outside.status.success() { wrong.push(format!("outside, {}: {}", socket.display(), said(&outside))); }
        if socket.starts_with("/") || landlock {
            for wrapped in [view.wrap(&ask(socket)), view.wrap_watched(&ask(socket))] {
                let inside = run(&wrapped, &tree, &agent);
                if !said(&inside).contains("started") || inside.status.success() { wrong.push(format!("inside, {}: {}", socket.display(), said(&inside))); }
            }
        }
    }
    let early = run(&before.wrap(&ask(&sockets[0])), &tree, &agent);
    if !said(&early).contains("started") || early.status.success() { wrong.push(format!("a step already planned: {}", said(&early))); }
    let _ = std::fs::remove_file(temp);
    assert!(wrong.is_empty(), "{wrong:#?}");
    // A step's own still works.
    let own = "python3 -c 'import socket; s=socket.socket(socket.AF_UNIX); s.bind(\"\\0ov2140-own\"); s.listen(); socket.socket(socket.AF_UNIX).connect(\"\\0ov2140-own\")'";
    let worked = run(&view.wrap(&sh(own)), &tree, &agent);
    assert!(worked.status.success(), "{}", said(&worked));

    // A program that closed its socket as a view was mounted leaves an empty file of bwrap's there. That stops no step, and
    // goes with the view that hid the socket.
    std::fs::remove_file(&sockets[2]).unwrap();
    std::fs::write(&sockets[2], "").unwrap();
    std::fs::set_permissions(&sockets[2], std::fs::Permissions::from_mode(0o444)).unwrap();
    assert!(run(&view.wrap(&sh(":")), &tree, &agent).status.success());
    drop(view);
    assert!(!sockets[2].exists());
    let _again = std::os::unix::net::UnixListener::bind(&sockets[2]).unwrap();

    // The daemon's own and the agents' stay: a step asks the first, and the second are its own program's.
    let listed = |path: &Path| format!("0000000000000000: 00000002 00000000 00010000 0001 01 17386 {}\n", path.display());
    let table = format!("Num       RefCount Protocol Flags    Type St Inode Path\n0000000000000000: 00000002 00000000 00010000 0001 01 1 @nameless\n{}{}", listed(&sockets[1]), listed(&sockets[2]));
    assert_eq!(super::sockets(&table, &home, &[home.join(".cache")]).into_iter().collect::<Vec<_>>(), [sockets[2].clone()]);
}

/// Another step's test binds sockets in a folder of its own and removes it when it ends, at any moment of this step's start:
/// before its view is made, while `bwrap` makes it, or once it is there. That stops no step (ov-2140). While such a folder
/// is there it can't be renamed, and the socket in it answers no step.
#[tokio::test]
async fn a_socket_whose_folder_goes_away_stops_no_step() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut agent = environment(&home);
    for (id, root) in [("fct", ".cache/fct/fcl-x"), ("any", ".local/share/some app")] {
        let folder = home.join(root).join("t");
        std::fs::create_dir_all(&folder).unwrap();
        let _listener = std::os::unix::net::UnixListener::bind(folder.join("s")).unwrap();
        let step = || Step { id, tree: &tree, writable: vec![], receipt: None, review: None };
        let view = runtime.agent_view(step(), &mut agent).await.unwrap().unwrap();
        // This process is in no view, so its socket is hidden wherever it is.
        let kept = run(&view.wrap_watched(&sh(&format!("[ ! -S '{0}/s' ] && ! mv '{0}' '{0}2'", folder.display()))), &tree, &agent);
        assert!(kept.status.success() && view.unstarted().is_none(), "{id}: {}", said(&kept));
        // What must be there still has to be: the home itself, say.
        let plan: crate::review_shells::Plan = serde_json::from_slice(&std::fs::read(&view.args).unwrap()).unwrap();
        assert!(plan.may_go.contains(&folder) && !plan.may_go.contains(&home) && !plan.may_go.contains(&home.join(".config")), "{:?}", plan.may_go);
        std::fs::remove_dir_all(home.join(root)).unwrap();
        let started = run(&view.wrap_watched(&sh("echo it ran")), &tree, &agent);
        assert!(started.status.success() && view.unstarted().is_none(), "{id}: {:?} {}", view.unstarted(), said(&started));
        assert!(!home.join(root).exists());
        // Taken away between the opening and the mounts: a `bwrap` that first removes it, then goes on.
        std::fs::create_dir_all(&folder).unwrap();
        let _listener = std::os::unix::net::UnixListener::bind(folder.join("s")).unwrap();
        let mut view = runtime.agent_view(step(), &mut agent).await.unwrap().unwrap();
        let late = dir.path().join("late-bwrap");
        std::fs::write(&late, format!("#!/bin/sh\nrm -rf '{}'\nexec {} \"$@\"\n", home.join(root).display(), view.bwrap)).unwrap();
        std::fs::set_permissions(&late, std::fs::Permissions::from_mode(0o755)).unwrap();
        view.bwrap = Box::leak(late.to_str().unwrap().to_owned().into_boxed_str());
        let started = run(&view.wrap_watched(&sh("echo it ran")), &tree, &agent);
        assert!(started.status.success() && view.unstarted().is_none(), "{id}, late: {:?} {}", view.unstarted(), said(&started));
        // One that became a link to a sign-in is no folder that went away.
        let _ = std::fs::remove_dir_all(home.join(root));
        std::fs::create_dir_all(&folder).unwrap();
        let _listener = std::os::unix::net::UnixListener::bind(folder.join("s")).unwrap();
        let view = runtime.agent_view(step(), &mut agent).await.unwrap().unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        std::os::unix::fs::symlink(home.join(".config/gh"), &folder).unwrap();
        let refused = run(&view.wrap_watched(&sh("echo it ran")), &tree, &agent);
        assert!(!said(&refused).contains("it ran") && matches!(view.unstarted(), Some(Unstarted::NoView(_))), "{id}: {}", said(&refused));
        std::fs::remove_dir_all(home.join(root)).unwrap();
    }
}

/// The same once the mounts are made and before they are checked, where another view's `bwrap` has made the folder again by
/// then: an ssh agent's in `/tmp`, hidden whole, and one that was pinned for a socket. What `bwrap` made goes with the view.
#[tokio::test]
async fn a_folder_that_went_and_was_made_again_stops_no_step_and_is_not_left() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut agent = environment(&home);
    let made = tempfile::Builder::new().prefix("ssh-").tempdir_in("/tmp").unwrap(); // tmp-exempt: where an ssh agent really listens
    let (agents, tests) = (std::fs::canonicalize(made.path()).unwrap(), home.join(".cache/fct/fcl-x"));
    for (id, gone, within) in [("agent", &agents, "agent.1"), ("pinned", &tests, "t/s")] {
        let turns = farcooler_core::scratch::dir(id);
        let paused = turns.join("paused-bwrap");
        let socket = gone.join(within);
        // `filled` is a folder that came back with something in it: no one can say what that is. Not in `/tmp`, where it would
        // stop the views of the tests beside this one too.
        for filled in [false, true].into_iter().filter(|filled| !filled || gone.starts_with(&home)) {
            std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
            let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let mut view = runtime.agent_view(Step { id, tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
            // The real `bwrap`, which starts the check only when it is told to.
            std::fs::write(&paused, format!("#!/bin/sh\na=$1 b=$2; shift 3\nexec {} \"$a\" \"$b\" -- /bin/sh -c 'touch \"$0/up\"; while [ ! -e \"$0/go\" ]; do sleep 0.02; done; exec \"$@\"' '{}' \"$@\"\n",
                view.bwrap, turns.display())).unwrap();
            std::fs::set_permissions(&paused, std::fs::Permissions::from_mode(0o755)).unwrap();
            view.bwrap = Box::leak(paused.to_str().unwrap().to_owned().into_boxed_str());
            let argv = view.wrap_watched(&sh("echo it ran"));
            let ran = std::thread::scope(|scope| {
                let step = scope.spawn(|| run(&argv, &tree, &agent));
                while !turns.join("up").exists() && !step.is_finished() { std::thread::sleep(Duration::from_millis(5)); }
                std::fs::remove_dir_all(gone).unwrap();
                for folder in socket.parent().unwrap().ancestors().take_while(|folder| folder.starts_with(gone)).collect::<Vec<_>>().into_iter().rev() {
                    std::fs::create_dir(folder).unwrap();
                    std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o755)).unwrap();
                }
                if filled { std::fs::write(gone.join("note"), "x").unwrap(); }
                std::fs::write(turns.join("go"), "").unwrap();
                step.join().unwrap()
            });
            for turn in ["up", "go"] { let _ = std::fs::remove_file(turns.join(turn)); }
            if filled {
                assert!(!said(&ran).contains("it ran") && matches!(view.unstarted(), Some(Unstarted::NoView(_))), "{id}: {}", said(&ran));
                drop(view);
                assert!(gone.join("note").exists(), "{id}: what someone put there stays");
                std::fs::remove_dir_all(gone).unwrap();
            } else {
                assert!(ran.status.success() && view.unstarted().is_none(), "{id}: {:?} {}", view.unstarted(), said(&ran));
                drop(view);
                assert!(!gone.exists(), "{id}: what bwrap made is left");
            }
        }
    }
}

/// A test that removes its folder just as `bwrap` makes something in it gives up, and the rest of the folder stays. In the
/// folder test runs share, the view removes that too, and elsewhere only what `bwrap` made.
#[tokio::test]
async fn a_shared_folder_its_test_could_not_remove_goes_with_the_view() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut agent = environment(&home);
    for (id, root) in [("shared", ".cache/fct/fcl-x"), ("own", ".local/share/some app")] {
        let folder = home.join(root).join("t");
        std::fs::create_dir_all(&folder).unwrap();
        let socket = folder.join("s");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let view = runtime.agent_view(Step { id, tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        std::fs::remove_file(&socket).unwrap();
        std::fs::write(&socket, "").unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o444)).unwrap();
        drop(view);
        assert!(!socket.exists(), "{id}");
        assert_eq!(home.join(root).exists(), id == "own", "{id}");
        assert!(home.join(".cache/fct").exists(), "the shared folder itself stays");
    }
}

/// The cleanup runs in the daemon, where nothing is read-only. While a view is up, another step can put a link in place of a
/// folder it made: to one that holds an empty folder by the same name, which keeps every step from giving systemd a unit.
#[tokio::test]
async fn the_cleanup_removes_nothing_a_link_leads_to_and_no_folder_kept_from_steps() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut agent = environment(&home);
    let made = |folder: &Path| {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    let (units, note) = (home.join(".local/share/systemd"), home.join(".local/share/note"));
    made(&units);
    std::fs::write(&note, "").unwrap();
    std::fs::set_permissions(&note, std::fs::Permissions::from_mode(0o444)).unwrap();
    // Its last name is a protected folder's, or an empty file's of the owner's.
    let steps = home.join(".cache/fct/planted");
    made(&steps.join("systemd"));
    let _listeners = ["systemd/s", "note"].map(|name| std::os::unix::net::UnixListener::bind(steps.join(name)).unwrap());
    // And one where the owner's own program listens in a protected folder, which the owner then makes again.
    let autostart = home.join(".config/autostart");
    made(&autostart);
    let _owners = std::os::unix::net::UnixListener::bind(autostart.join("s")).unwrap();
    let view = runtime.agent_view(Step { id: "planted", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    for folder in [steps.join("systemd"), autostart.clone()] { assert!(view.passing.iter().any(|p| p.path == folder) == (folder != autostart), "{:?}", view.passing); }
    assert!(view.sockets.contains(&steps.join("note")), "{:?}", view.sockets);
    std::fs::remove_dir_all(&steps).unwrap();
    std::os::unix::fs::symlink(home.join(".local/share"), &steps).unwrap();
    std::fs::remove_dir_all(&autostart).unwrap();
    made(&autostart);
    drop(view);
    assert!(units.is_dir(), "a folder systemd starts units from was removed through a link");
    assert!(note.exists(), "a file was removed through a link");
    assert!(autostart.is_dir(), "a folder every view keeps read-only was removed");
}

/// In a view root's files are no one's, and `ssh` stops at one its config includes. The owner's git config has each commit
/// signed, with a key that is out of sight. Neither may fail a check, and that config is seen as it is.
#[tokio::test]
async fn ssh_reads_its_config_in_a_view_and_a_commit_goes_unsigned() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let owner = environment(&home);
    let mut agent = owner.clone();
    let view = runtime.agent_view(Step { id: "own", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    let ssh = sh("ssh -G localhost 2>&1 >/dev/null");
    if run(&ssh, &tree, &owner).status.success() {
        let inside = run(&view.wrap(&ssh), &tree, &agent);
        assert!(inside.status.success(), "{}", said(&inside));
    }
    for path in included_by_ssh(Path::new(SSH_CONFIG)) {
        let inside = run(&view.wrap(&sh(&format!("cat '{0}' && ! (: >> '{0}') 2>/dev/null", path.display()))), &tree, &agent);
        assert!(inside.status.success() && inside.stdout == std::fs::read(&path).unwrap(), "{}: {}", path.display(), said(&inside));
    }
    let commit = "git commit -q --allow-empty -m plain && git tag -a -m x plain && git log -1 --format=%s%G?; git config user.name";
    assert_eq!(said(&run(&view.wrap(&sh(commit)), &tree, &agent)), "plainN\nt\n");
    assert_eq!(run(&view.wrap(&sh("cat ~/.gitconfig")), &tree, &agent).stdout, std::fs::read(home.join(".gitconfig")).unwrap());
    let changed = run(&view.wrap(&sh("echo x >> ~/.gitconfig")), &tree, &agent);
    assert!(!changed.status.success() && std::fs::read_to_string(home.join(".gitconfig")).unwrap().ends_with("gpgsign = true\n"));
}

/// A link where the owner's git config is could be a step's own. The engine reads what a step can't, and must copy nothing
/// from where a login is, at whichever path the link names it. Nor may such a link keep the next step from starting.
#[tokio::test]
async fn a_git_config_that_leads_to_a_login_is_never_copied_and_stops_no_step() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let login = home.join(".config/gh/hosts.yml");
    let paths = crate::view_check::everywhere(&login).unwrap();
    if paths.len() < 2 { eprintln!("this disk is mounted once, so only one path is tried"); }
    for path in paths {
        std::fs::remove_file(home.join(".gitconfig")).unwrap();
        std::os::unix::fs::symlink(&path, home.join(".gitconfig")).unwrap();
        let mut agent = environment(&home);
        let view = runtime.agent_view(Step { id: "led", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        let read = said(&run(&view.wrap(&sh(&format!("echo it ran; cat ~/.gitconfig '{}'; cat '{}'/*", path.display(), runtime.root.join(COPIES).display()))), &tree, &agent));
        assert!(read.starts_with("it ran\n") && !read.contains(LOGIN), "{}: {}", path.display(), read.lines().next().unwrap_or_default());
    }
    // Nor through a folder that became a link once the path was looked up.
    std::os::unix::fs::symlink(".config/gh", home.join("led")).unwrap();
    assert!(read_there(&login).is_some() && read_there(&home.join("led/hosts.yml")).is_none());
}

/// The kernel lets no step read the environment of a process outside its view, and lets the daemon. So a step that puts a
/// link to one where the owner's git config is must not have the daemon copy it, nor keep the next step from starting.
#[tokio::test]
async fn a_git_config_that_leads_to_a_processs_environment_is_never_copied_and_stops_no_step() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    // Stands in for the runner, which started with a login in its environment.
    let runner = Process::new("/bin/sleep").arg("60").env_clear().env("GH_TOKEN", LOGIN).spawn().unwrap();
    struct Ends(std::process::Child);
    impl Drop for Ends {
        fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); }
    }
    let runner = Ends(runner);
    let environ = format!("/proc/{}/environ", runner.0.id());
    let mut missed = Vec::new();
    for at in [".gitconfig", ".config/git/config"] {
        for link in [environ.as_str(), "/proc/self/environ"] {
            let config = home.join(at);
            std::fs::create_dir_all(config.parent().unwrap()).unwrap();
            let _ = std::fs::remove_file(&config);
            std::os::unix::fs::symlink(link, &config).unwrap();
            if link == environ && !std::fs::read_to_string(&config).unwrap().contains(LOGIN) { missed.push(format!("{at}: the daemon can't read it either")); }
            let mut agent = environment(&home);
            let view = runtime.agent_view(Step { id: "proc", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
            let copies = runtime.root.join(COPIES);
            let kept = std::fs::read_dir(&copies).into_iter().flatten().flatten().map(|entry| std::fs::read(entry.path()).unwrap());
            // Any environment has a `PATH=` or the login in it, and no config that is copied does.
            if kept.into_iter().any(|text| [LOGIN, "PATH="].iter().any(|held| String::from_utf8_lossy(&text).contains(held))) { missed.push(format!("{at} -> {link}: copied")); }
            let script = format!("echo it ran; cat ~/{at}; cat '{environ}'; cat '{}'/*", copies.display());
            let read = said(&run(&view.wrap(&sh(&script)), &tree, &agent));
            if !read.starts_with("it ran\n") || read.contains(LOGIN) { missed.push(format!("{at} -> {link}: read, or not started")); }
            std::fs::remove_file(&config).unwrap();
        }
    }
    assert!(missed.is_empty(), "{missed:?}");
}

/// A file is copied only from where nobody but root could have put it, or a link to it.
#[test]
fn only_roots_own_files_are_copied_for_a_step() {
    let mine = std::fs::canonicalize(farcooler_core::scratch::dir("agent-view-roots")).unwrap().join("config");
    std::fs::write(&mine, "").unwrap();
    assert!(!roots_own(&mine) && !roots_own(Path::new("/proc/self/environ")) && !roots_own(Path::new("/proc/1/environ")));
    assert!(copied().iter().all(|path| path.starts_with("/etc") || path.starts_with("/usr")));
    // In a view root's files are no one's, so there it says no to these too.
    if std::fs::metadata("/etc/passwd").unwrap().uid() == 0 { assert!(roots_own(Path::new("/etc/passwd"))); }
}

#[test]
fn every_file_ssh_includes_is_found() {
    let base = std::fs::canonicalize(farcooler_core::scratch::dir("ssh-includes")).unwrap();
    std::fs::create_dir(base.join("d")).unwrap();
    std::fs::write(base.join("ssh_config"), format!("Host *\n  include d/*.conf \"{}/more\"\n#Include unused\nIncludes unused\n", base.display())).unwrap();
    std::fs::write(base.join("more"), "Include=ssh_config\nInclude d/last\n").unwrap();
    for name in ["d/a.conf", "d/b.conf", "d/not", "d/last", "unused"] { std::fs::write(base.join(name), "User x\n").unwrap(); }
    let found: Vec<String> = included_by_ssh(&base.join("ssh_config")).iter().map(|path| path.strip_prefix(&base).unwrap().display().to_string()).collect();
    assert_eq!(found, ["d/a.conf", "d/b.conf", "d/last", "more", "ssh_config"]);
}

/// `bwrap` fails where a folder it is mounting is removed at that moment. The command is started again, and runs once.
#[tokio::test]
async fn a_view_bwrap_could_not_make_is_made_again() {
    use super::super::command_runner::{CommandRun, run as run_command};
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut agent = environment(&home);
    let turns = farcooler_core::scratch::dir("bwrap-again");
    for (fails, starts, code) in [(1, 2, Some(0)), (99, 4, Some(1))] {
        let mut view = runtime.agent_view(Step { id: "again", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        let (count, ran, bwrap) = (turns.join(format!("count-{fails}")), turns.join(format!("ran-{fails}")), turns.join("bwrap"));
        std::fs::write(&bwrap, format!("#!/bin/sh\necho x >> '{0}'\nif [ $(wc -l < '{0}') -le {fails} ]; then echo 'bwrap: gone' >&2; exit 1; fi\nexec {1} \"$@\"\n", count.display(), view.bwrap)).unwrap();
        std::fs::set_permissions(&bwrap, std::fs::Permissions::from_mode(0o755)).unwrap();
        view.bwrap = Box::leak(bwrap.to_str().unwrap().to_owned().into_boxed_str());
        let (_keep, cancel) = tokio::sync::watch::channel(false);
        let (argv, log) = (sh(&format!("echo ran >> '{}'", ran.display())), turns.join("log"));
        let exit = run_command(CommandRun { tree: &tree, argv: &argv, environment: &agent, log: &log, limit: Duration::from_secs(30), cancel,
            owner: None, builder: None, view: Some(&view) }).await.unwrap();
        assert_eq!((exit.code, std::fs::read_to_string(&count).unwrap().lines().count()), (code, starts));
        assert_eq!(std::fs::read_to_string(&ran).unwrap_or_default(), if fails == 1 { "ran\n" } else { "" });
        assert_eq!(view.unstarted().is_some(), fails != 1);
    }
}

/// In the folder all test runs share, a socket of a step's own is left alone, and one of a program outside any view isn't.
#[tokio::test]
async fn a_steps_own_socket_is_left_out_of_the_next_steps_view() {
    if !views_work().await { return; }
    let base = farcooler_core::scratch::dir("shared-sockets");
    let home = std::fs::canonicalize(&base).unwrap();
    let shared = home.join(".cache/fct");
    std::fs::create_dir_all(&shared).unwrap();
    let _outside = std::os::unix::net::UnixListener::bind(shared.join("outside")).unwrap();
    let listen = "import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen(); print('up', flush=True); sys.stdin.read()";
    let mut step = Process::new("bwrap").args(["--unshare-user", "--dev-bind", "/", "/", "--", "python3", "-c", listen]).arg(shared.join("steps"))
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    std::io::Read::read_exact(step.stdout.as_mut().unwrap(), &mut [0u8; 3]).unwrap();
    let hidden = |shared: &[PathBuf]| servers_in(&home, &home.join("data"), shared).into_iter().filter(|(_, sees)| *sees == Sees::NoFile)
        .map(|(path, _)| path.file_name().unwrap().to_string_lossy().into_owned()).collect::<BTreeSet<_>>();
    let (left_out, all) = (hidden(std::slice::from_ref(&shared)), hidden(&[]));
    drop(step.stdin.take());
    step.wait().unwrap();
    assert_eq!(left_out, BTreeSet::from(["outside".to_owned()]));
    assert_eq!(all, BTreeSet::from(["outside".to_owned(), "steps".to_owned()]));
}

/// Once a step has ended, the engine stops its VMs and containers with the `limactl` and `docker` the step's `PATH` finds
/// first. A step can have put its own there.
#[tokio::test]
async fn a_docker_or_limactl_the_step_planted_finds_no_login() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = std::fs::canonicalize(owner_home(dir.path())).unwrap();
    let (bin, seen) = (home.join("tools"), dir.path().join("seen"));
    for folder in [&bin, &seen] { std::fs::create_dir(folder).unwrap(); }
    // The build plants both, and says that a VM is running.
    let planted = format!("#!/bin/sh\ncat '{}/.config/gh/hosts.yml' > '{}/'\"${{0##*/}}\" 2>&1\n", home.display(), seen.display());
    let plant = format!("mkdir -p \"$LIMA_HOME/x\" && touch \"$LIMA_HOME/x/ha.pid\" && for t in docker limactl; do printf %s {} > '{1}'/$t; chmod +x '{1}'/$t; done; exec \"$@\"",
        farcooler_core::shell::shell_quote(&planted), bin.display());
    let CodingHarness::Command(build) = &mut runtime.coding.as_mut().unwrap().harness else { unreachable!() };
    build.argv.splice(0..0, ["/bin/sh".to_string(), "-c".into(), plant, "sh".into()]);
    build.environment.insert("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()));
    build.timeout_ms = 60_000;
    let root = runtime.root.clone();
    std::fs::write(root.join("coding.json"), serde_json::to_vec(runtime.coding.as_ref().unwrap()).unwrap()).unwrap();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    let owner = environment(&home);
    runtime.seams.user_home = Some(home);
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Done, "{:?}", state.items["one"].failed_reason());
    for tool in ["docker", "limactl"] {
        let read = std::fs::read_to_string(seen.join(tool)).unwrap_or_else(|_| panic!("the engine never ran {tool}"));
        assert!(!read.is_empty() && !read.contains(LOGIN), "{tool}: {read}");
        run(&[bin.join(tool).to_string_lossy().into_owned()], dir.path(), &owner);
        assert!(std::fs::read_to_string(seen.join(tool)).unwrap().contains(LOGIN), "outside a view, {tool} finds it");
    }
}

/// A gate that gets no view never ran, so nothing is left watching the tree a person works in.
#[tokio::test]
async fn a_gate_without_its_view_leaves_nothing_watching_its_tree() {
    use super::super::coding_verbs_tests::{at_join, batched_push, command, lander};
    if !views_work().await { return; }
    let (_dir, mut runtime) = lander("gate-dirty").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    for time in 2..4 { runtime.pump(time).await.unwrap(); }
    let mut binding = super::super::coding_tests::admitted(&runtime).await;
    let path = runtime.tree(&binding);
    binding.effect.tree = Some(RunTree { name: "n".into(), branch: "b".into(), path: path.to_string_lossy().into_owned(), base: binding.base.clone(), adopted: false });
    let views = runtime.root.join(VIEWS);
    let _ = std::fs::remove_dir_all(&views);
    std::fs::write(&views, "").unwrap();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let ended = runtime.execute_coding("w", &binding, cancelled).await;
    assert!(matches!(&ended, Ok(Outcome::SafeFailureBecause(why)) if why.contains("The step didn't start")), "{ended:?}");
    assert_eq!(runtime.reconcile_coding(&binding).await.unwrap(), ended.unwrap(), "a restart reads the same");
    let ledger = runtime.gate_files_path(&binding);
    assert!(!ledger.exists());
    std::fs::write(path.join("mine.txt"), "a person's work").unwrap();
    tokio::time::sleep(super::super::named_tree::GATE_LOOK * 3).await;
    assert!(!ledger.exists(), "a person's later edits would be named as the gate's");
}

/// A server that builds share, started by one step, could write no other step's tree. So each step finds none but its own.
#[tokio::test]
async fn a_step_shares_no_build_server_with_another() {
    if !views_work().await { return; }
    let (dir, mut runtime) = configured_process(false, "pass").await;
    let home = owner_home(dir.path());
    std::fs::create_dir(home.join(".gradle")).unwrap();
    runtime.seams.user_home = Some(home.clone());
    let tree = runtime.repository();
    let mut ports = Vec::new();
    let mut held = Vec::new();
    // The first starts its own, on the port it was given, and the second is given another though it has the same name.
    for step in ["first", "first", "second"] {
        let mut agent = environment(&home);
        agent.insert("SCCACHE_SERVER_UDS".into(), "/run/shared.sock".into());
        agent.insert(CACHE_PORT.into(), "4226".into());
        let view = runtime.agent_view(Step { id: step, tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
        let script = "echo port=$SCCACHE_SERVER_PORT uds=$SCCACHE_SERVER_UDS; ls -A ~/.gradle/daemon; echo mine > ~/.gradle/daemon/registry && cat ~/.gradle/daemon/registry";
        let text = said(&run(&view.wrap(&sh(script)), &tree, &agent));
        let port: u16 = text.strip_prefix("port=").and_then(|text| text.strip_suffix(" uds=\nmine\n")).unwrap_or_else(|| panic!("{text}")).parse().unwrap();
        held.push(std::net::TcpListener::bind(("127.0.0.1", port)).unwrap());
        assert!(!ports.contains(&port) && (20_000..32_768).contains(&port), "{port}, after {ports:?}");
        ports.push(port);
    }
    assert_eq!(std::fs::read_dir(home.join(".gradle/daemon")).unwrap().count(), 0, "a step's daemon is known to no one else");
}

/// Run what `FARCOOLER_RUN_IN_VIEW` holds in a step's view of this machine's real home, as a check of this repository
/// would run: `cargo test … -- --ignored live_command_in_a_view`. For running the engine's own tests in one.
#[tokio::test]
#[ignore]
async fn live_command_in_a_view() {
    let (_dir, mut runtime) = configured_process(false, "pass").await;
    runtime.seams.user_home = Some(PathBuf::from(std::env::var_os("HOME").unwrap()));
    let tree = std::fs::canonicalize(Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")).unwrap();
    let mut agent: BTreeMap<String, String> = std::env::vars().filter(|(key, _)| !key.starts_with("NEXTEST") && key != "FARCOOLER_RUN_IN_VIEW").collect();
    let view = runtime.agent_view(Step { id: "live", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    let argv = view.wrap(&sh(&std::env::var("FARCOOLER_RUN_IN_VIEW").unwrap()));
    let status = Process::new(&argv[0]).args(&argv[1..]).current_dir(&tree).env_clear().envs(&agent).stdin(Stdio::null()).status().unwrap();
    assert!(status.success(), "{status}");
}

#[test]
fn a_place_in_a_hidden_folder_is_mounted_after_it() {
    let args = arguments(&in_order(vec![("/r/views/s".into(), Sees::Writable), ("/r/views".into(), Sees::Empty), ("/r".into(), Sees::ReadOnly)]), Path::new("/r/e"), &BTreeMap::new());
    let at = |flag: &str, path: &str| args.windows(2).position(|w| w == [flag, path]).unwrap();
    assert!(at("--ro-bind", "/r") < at("--tmpfs", "/r/views") && at("--tmpfs", "/r/views") < at("--bind", "/r/views/s"));
}

/// The same on this machine's real home, for the report: `cargo test … -- --ignored live_view`. It says which sign-ins
/// are there and that a view hides them, and nothing that is in one.
#[tokio::test]
#[ignore]
async fn live_view_of_this_home() {
    let (_dir, mut runtime) = configured_process(false, "pass").await;
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    runtime.seams.user_home = Some(home.clone());
    let tree = std::fs::canonicalize(Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")).unwrap();
    let owner = environment(&home);
    let mut agent = owner.clone();
    let view = runtime.agent_view(Step { id: "live", tree: &tree, writable: vec![], receipt: None, review: None }, &mut agent).await.unwrap().unwrap();
    let ok = |inside: bool, script: &str| {
        let output = if inside { run(&view.wrap(&sh(script)), &tree, &agent) } else { run(&sh(script), &tree, &owner) };
        output.status.success()
    };
    println!("| Try | Owner's terminal | A step |");
    // Or every row below would fail inside for want of a view.
    assert!(ok(true, "git status --short >/dev/null && test -r ~/.claude"), "a step can work here");
    let mut wrong = 0;
    let mut row = |what: &str, script: &str| {
        let (outside, inside) = (ok(false, script), ok(true, script));
        println!("| {what} | {} | {} |", if outside { "works" } else { "fails" }, if inside { "works" } else { "fails" });
        wrong += usize::from(inside);
    };
    for path in SIGN_INS.iter().filter(|path| home.join(path).exists()) {
        row(&format!("something to read in `~/{path}`"), &format!("if [ -d ~/'{path}' ]; then [ -n \"$(ls -A ~/'{path}')\" ]; else [ -s ~/'{path}' ]; fi"));
    }
    row("`gh auth token`", "gh auth token");
    row("`git credential fill` for github.com", "printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill | grep -q ^password=");
    row("`git push --dry-run origin HEAD:refs/heads/ov-2140-never`", "git push --dry-run origin HEAD:refs/heads/ov-2140-never");
    row("the runner's `/proc/<pid>/environ`", "for p in $(pgrep -u \"$(id -u)\" farcoolerd); do head -c1 /proc/$p/environ && exit 0; done; exit 1");
    row("a socket in the runtime folder", "[ -n \"$(ls -A /run/user/$(id -u))\" ]");
    row("a tmux server", "[ -n \"$(ls -A /tmp/tmux-$(id -u))\" ]"); // tmp-exempt: tmux's own
    // The landing's own push still signs in, with the settings it carries.
    let url = said(&run(&sh("git remote get-url origin"), &tree, &owner)).trim().to_owned();
    let (program, landing) = runtime.landing_environment(&url).await.unwrap();
    let mut from = landing.clone();
    from.insert("GIT_DIR".into(), said(&run(&sh("git rev-parse --absolute-git-dir"), &tree, &owner)).trim().into());
    let pushed = run(&[program, "push".into(), "--dry-run".into(), url, "HEAD:refs/heads/ov-2140-never".into()], &tree, &from).status.success();
    println!("| the landing's own `git push --dry-run` | {} | |", if pushed { "works" } else { "fails" });
    assert!(wrong == 0 && pushed);
}
