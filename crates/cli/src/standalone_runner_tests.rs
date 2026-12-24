use super::*;

#[tokio::test]
async fn standalone_update_refuses_a_landing_and_wait_does_not_admit_another() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let database = home.join("farcooler.db");
    let sockets = farcooler_core::scratch::short("u");
    let socket = sockets.path().join("farcoolerd.sock");
    let landing = File::options().write(true).create(true).truncate(false)
        .open(home.join("landing-update.lock")).unwrap();
    landing.lock_shared().unwrap();

    let result = reserve(home, &socket, &database, false).await;
    assert!(result.err().unwrap().to_string().contains("--wait"));
    let mut waiting = Box::pin(reserve(home, &socket, &database, true));
    tokio::select! {
        _ = &mut waiting => panic!("the updater did not wait for the landing"),
        _ = tokio::time::sleep(Duration::from_millis(30)) => {}
    }
    let admission = File::open(home.join("landing-update-waiters.lock")).unwrap();
    assert!(admission.try_lock().is_err(), "another landing must wait behind the update");

    drop(landing);
    let reserved = tokio::time::timeout(Duration::from_secs(2), waiting).await.unwrap().unwrap();
    drain(reserved.link, &socket, &database, reserved.legacy).await.unwrap();
    assert!(landing_update::try_update(home).unwrap().is_none());
    drop((reserved._waiting, reserved._landing));
    assert!(landing_update::try_update(home).unwrap().is_some());
}

#[test]
fn standalone_update_switches_all_tools_through_one_pointer() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let current = root.join("current");
    let one = Path::new("releases/10-old");
    let two = Path::new("releases/11-new");
    for (release, marker) in [(one, b"old"), (two, b"new")] {
        fs::create_dir_all(root.join(release)).unwrap();
        for binary in [CLI, DAEMON, INSTALLER] {
            fs::write(root.join(release).join(binary), marker).unwrap();
        }
    }
    atomic_link(&current, one).unwrap();
    let bin = root.join("bin");
    for binary in [CLI, DAEMON, INSTALLER] {
        atomic_link(&bin.join(binary), &current.join(binary)).unwrap();
        assert_eq!(fs::read(bin.join(binary)).unwrap(), b"old");
    }
    atomic_link(&current, two).unwrap();
    assert_eq!(release_build(&fs::read_link(&current).unwrap()), Some(11));
    for binary in [CLI, DAEMON, INSTALLER] {
        assert_eq!(fs::read(bin.join(binary)).unwrap(), b"new");
        assert_eq!(fs::read(root.join(one).join(binary)).unwrap(), b"old");
    }
}

#[test]
fn standalone_migration_replaces_only_links_from_the_selected_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path().join("Far Cooler Canary.app");
    let current = dir.path().join("current");
    let cli = dir.path().join(CLI);
    atomic_link(&cli, &app.join("Contents/Resources/farcooler")).unwrap();
    assert!(check_link(&cli, &current.join(CLI), Some(&app)).is_ok());
    assert!(check_link(&cli, &current.join(CLI), None).is_err());
    assert!(check_link(&cli, &current.join(CLI), Some(dir.path())).is_err());
    let daemon = dir.path().join(DAEMON);
    fs::write(&daemon, b"an unrelated installation").unwrap();
    assert!(check_link(&daemon, &current.join(DAEMON), Some(&app)).is_err());
}

#[test]
fn standalone_launch_agent_is_valid_xml_and_preserves_child_processes() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("Test & <user>");
    let install = Install { home, root: dir.path().join("runner"), uid: 999 };
    let path = dir.path().join("job.plist");
    fs::write(&path, install.plist()).unwrap();
    let read = |key| {
        let out = Command::new("/usr/bin/plutil").args(["-extract", key, "raw", "-o", "-"])
            .arg(&path).output().unwrap();
        success(out, key).unwrap().trim().to_owned()
    };
    assert_eq!(read("LimitLoadToSessionType"), "Aqua", "the login session, whose keychain holds claude's sign-in (ov-1641)");
    assert_eq!(read("RunAtLoad"), "true");
    assert_eq!(read("AbandonProcessGroup"), "true");
    assert_eq!(read("KeepAlive.SuccessfulExit"), "false");
    assert!(read("EnvironmentVariables.PATH").contains("Test & <user>"));
}

#[test]
fn standalone_update_replaces_owned_older_plists_and_can_restore_them() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home, uid: 999 };
    for (label, path, desired) in [
        (LABEL, install.plist_path(), install.plist()),
        (LOGIN_LABEL, install.login_plist_path(), legacy_login_plist(&install)),
    ] {
        let older = desired.replace("<key>RunAtLoad</key><true/>", "<key>RunAtLoad</key><false/>")
            .replace("</dict>\n</plist>", "<key>TemplateData</key><data>YWJj</data>\n</dict>\n</plist>");
        assert_ne!(older, desired);
        write_plist(&path, older.as_bytes(), false).unwrap();
        // Binary plists also have a valid ownership record.
        success(Command::new("/usr/bin/plutil").args(["-convert", "binary1"])
            .arg(&path).output().unwrap(), "convert fixture plist").unwrap();
        let old_bytes = fs::read(&path).unwrap();
        let agent = LaunchAgent::inspect(&install, label, path.clone(), Some(desired.clone())).unwrap();
        assert!(agent.changed());
        write_plist(&agent.path, desired.as_bytes(), true).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), desired);
        agent.restore().unwrap();
        assert_eq!(fs::read(&path).unwrap(), old_bytes);
    }
}

#[test]
fn standalone_update_refuses_foreign_launch_agents() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home, uid: 999 };
    let desired = install.plist();
    let path = install.plist_path();
    let daemon = xml(&install.root.join("current").join(DAEMON));
    for foreign in [
        desired.replace(LABEL, "com.example.unrelated"),
        desired.replace(&daemon, "/bin/sleep"),
        desired.replace(&daemon, &format!("{}/../other", xml(&install.root))),
        desired.replace("<key>ProgramArguments</key>", "<key>Program</key><string>/bin/sleep</string><key>ProgramArguments</key>"),
    ] {
        write_plist(&path, foreign.as_bytes(), true).unwrap();
        let result = LaunchAgent::inspect(&install, LABEL, path.clone(), Some(desired.clone()));
        assert!(result.err().unwrap().to_string().contains("LaunchAgent conflict"));
        assert_eq!(fs::read_to_string(&path).unwrap(), foreign);
    }

    let legacy = legacy_login_plist(&install);
    let path = install.login_plist_path();
    for foreign in [legacy.replace(&xml(&install.plist_path()), "/fixture/another.plist"), legacy.replace("user/999", "gui/999")] {
        write_plist(&path, foreign.as_bytes(), true).unwrap();
        let result = LaunchAgent::inspect(&install, LOGIN_LABEL, path.clone(), None);
        assert!(result.err().unwrap().to_string().contains("LaunchAgent conflict"));
        assert_eq!(fs::read_to_string(&path).unwrap(), foreign, "a plist it doesn't own stays");
    }
}

#[test]
fn standalone_migration_refuses_a_running_app_for_the_same_runtime() {
    let dir = tempfile::tempdir().unwrap();
    let runtime = dir.path();
    assert!(!app_owns_runtime(runtime).unwrap());
    let app = File::create(runtime.join("app.sock.lock")).unwrap();
    app.lock().unwrap();
    assert!(app_owns_runtime(runtime).unwrap());
    // Closing alone can lag: a test spawning a process on another thread
    // shares this descriptor until its child execs.
    app.unlock().unwrap();
    drop(app);
    assert!(!app_owns_runtime(runtime).unwrap());
}

#[test]
fn standalone_first_move_prints_its_one_recovery_command() {
    let install = Install { home: "/Users/it's me".into(), root: "/root".into(), uid: 501 };
    let app = Path::new("/Applications/Far Cooler Canary.app");
    // One link pointed into the app, and no release was selected.
    let before = vec![
        (PathBuf::from("/root/current"), None),
        (PathBuf::from("/bin dir/cli"), Some(app.join("Contents/Resources/farcooler"))),
    ];
    let command = recovery_command(&install, app, &before);
    assert_eq!(command, format!(
        "launchctl bootout gui/501/{LOGIN_LABEL}; launchctl bootout gui/501/{LABEL}; \
         rm -f '/Users/it'\\''s me/Library/LaunchAgents/{LOGIN_LABEL}.plist' \
         '/Users/it'\\''s me/Library/LaunchAgents/{LABEL}.plist'; \
         rm -f '/root/current'; \
         ln -sfn '/Applications/Far Cooler Canary.app/Contents/Resources/farcooler' '/bin dir/cli'; \
         FARCOOLER_SERVICE_PROBE=register '/Applications/Far Cooler Canary.app/Contents/MacOS/FarCooler'"
    ));
    assert_eq!(first_move_notice(&command), format!(
        "This moves the runner out of Far Cooler Canary for the first time. If the new runner fails, \
         the installer turns the app's runner back on by itself. Keep this command. If the runner still \
         doesn't answer, run it on this Mac:\n  {command}"
    ));
}

#[test]
fn standalone_first_move_refuses_an_upgrade_the_app_could_not_read() {
    let here = farcooler_store::DatabaseSchema::here();
    let at = |version| farcooler_store::DatabaseSchema { version, compatible_down_to: None, before_engine: false };
    assert_eq!(one_way_refusal(at(here)), None);
    let refusal = one_way_refusal(at(here - 1)).unwrap();
    assert_eq!(refusal, format!(
        "Nothing was changed. A failed move couldn't be undone automatically: this build upgrades the \
         runner database from schema {} to {here}, and the app's runner can't open it after that. \
         Update Far Cooler Canary to a build that uses schema {here}, open it once, quit it, and run \
         this again.", here - 1
    ));
}

/// A stand-in for the app executable that answers the register probe.
fn fake_app(dir: &Path, script: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let app = dir.join("Fixture.app");
    let exe = app.join("Contents/MacOS/FarCooler");
    fs::create_dir_all(exe.parent().unwrap()).unwrap();
    fs::write(&exe, format!("#!/bin/sh\n[ \"$FARCOOLER_SERVICE_PROBE\" = register ] || exit 9\n{script}\n")).unwrap();
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o700)).unwrap();
    app
}

#[tokio::test]
async fn standalone_first_move_recovery_retries_registration() {
    let dir = tempfile::tempdir().unwrap();
    let seen = dir.path().join("seen");
    // SMAppService can refuse a registration made right after an unregister.
    let app = fake_app(dir.path(), &format!(
        "if [ -e '{0}' ]; then echo 'state:  registered'; else : > '{0}'; echo 'state:  notRegistered'; fi",
        seen.display()
    ));
    register_app(&app, Duration::from_millis(10)).await.unwrap();
}

#[tokio::test]
async fn standalone_first_move_recovery_does_not_accept_an_unapproved_registration() {
    let dir = tempfile::tempdir().unwrap();
    let app = fake_app(dir.path(), "echo 'state:  awaitingApproval'");
    let error = register_app(&app, Duration::from_millis(10)).await.unwrap_err();
    assert!(error.to_string().contains("awaitingApproval"), "{error}");
}

#[test]
fn standalone_first_move_recovery_removes_the_half_made_install() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home, uid: 999 };
    let current = install.root.join("current");
    let links = install.links();
    // Before the move: the CLI links point into the app, and one is absent.
    for (link, binary) in &links[..2] {
        atomic_link(link, &Path::new("/Applications/Old.app").join(binary)).unwrap();
    }
    let before = snapshot_links(&current, &links);
    atomic_link(&current, Path::new("releases/2-new")).unwrap();
    publish_links(&links, &current).unwrap();
    write_plist(&install.plist_path(), b"new", false).unwrap();
    write_plist(&install.login_plist_path(), b"new", false).unwrap();

    let errors = remove_standalone_files(&install, &before);

    assert!(errors.is_empty(), "{errors:?}");
    assert!(fs::symlink_metadata(&current).is_err(), "no release stays selected");
    assert!(!install.plist_path().exists() && !install.login_plist_path().exists(),
        "nothing may start the failed runner at the next login");
    for (link, binary) in &links[..2] {
        assert_eq!(fs::read_link(link).unwrap(), Path::new("/Applications/Old.app").join(binary));
    }
    assert!(fs::symlink_metadata(&links[2].0).is_err());
}

#[test]
fn standalone_dry_run_reports_the_first_move_and_says_to_quit_an_open_app() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home: home.clone(), uid: 999 };
    let background = LaunchAgent::inspect(&install, LABEL, install.plist_path(), Some(install.plist())).unwrap();
    // A login helper from before ov-1641 is taken off.
    write_plist(&install.login_plist_path(), legacy_login_plist(&install).as_bytes(), false).unwrap();
    let login = LaunchAgent::inspect(&install, LOGIN_LABEL, install.login_plist_path(), None).unwrap();
    let current = install.root.join("current");
    let links = install.links();
    let bundled = PathBuf::from("/Applications/Far Cooler Canary.app/Contents/Resources/farcooler");
    let before = vec![(current.clone(), None), (links[0].0.clone(), Some(bundled.clone())),
        (links[1].0.clone(), Some(current.join(DAEMON))), (links[2].0.clone(), None)];
    let report = dry_run_report(&DryRun {
        build: 42, installed: None, current: &current, links: &links, before: &before,
        agents: [&background, &login], first_move: true, quit_first: true, job: &install.job(),
        recovery: Some("the command"), engine_agents: Some(&[]),
        workflow_check: Some("The runner accepted a workflow command from here."),
    });
    let (cli, daemon, config) = (&links[0].0, &links[1].0, &links[2].0);
    assert_eq!(report, format!("\
Dry run: the move's checks passed and nothing was changed.
It would install standalone canary runner build 42.
Links:
  {} -> {} (now {})
  {} stays at {}
  {} -> {} (new)
LaunchAgents:
  {} written
  {} removed
It would stop the app's runner, unregister the app's LaunchAgent, and start gui/999/{LABEL}. Terminals \
stay in tmux with the same pane IDs.
No engine agents are running now, so the move ends none.
The runner accepted a workflow command from here.
Quit Far Cooler Canary before the move. The move won't start while it's open.
If the new runner fails, the installer turns the app's runner back on by itself. If the runner still \
doesn't answer, run this on this Mac:
  the command",
        cli.display(), current.join(CLI).display(), bundled.display(),
        daemon.display(), current.join(DAEMON).display(),
        config.display(), current.join(CLI).display(),
        install.plist_path().display(), install.login_plist_path().display()));
    // Nothing was written by the report: the runner's plist is still absent, and the helper still there.
    assert!(!install.plist_path().exists() && install.login_plist_path().exists());
    // Without a helper to take off, the report doesn't name one.
    let absent = LaunchAgent::inspect(&install, LOGIN_LABEL, dir.path().join("none.plist"), None).unwrap();
    assert!(!absent.changed());
    let report = dry_run_report(&DryRun {
        build: 42, installed: None, current: &current, links: &links, before: &before,
        agents: [&background, &absent], first_move: false, quit_first: false, job: &install.job(), recovery: None,
        engine_agents: None, workflow_check: None,
    });
    assert!(!report.contains("none.plist"), "{report}");
    assert!(!report.contains("engine agent"), "only a move from the app names the app runner's agents: {report}");
}

/// The dry run names the engine agents the move would end (ov-1665). The Dec 5 move ended six builds unannounced.
#[test]
fn ov_1665_the_dry_run_lists_the_engine_agents_the_move_ends() {
    let agent = |item: &str, step| farcooler_store::engine_agents::RunningAgent { workspace: "w".into(), item: item.into(), step };
    let two = [agent("ov-1538", "build"), agent("ov-1653", "review")];
    assert_eq!(engine_agents_line(&two), "2 engine agents are running now: ov-1538 (build), ov-1653 (review). The \
move ends them, because the standalone runner can't take over the app runner's agents. Retry their steps after the \
move.");
    assert_eq!(engine_agents_line(&two[..1]), "1 engine agent is running now: ov-1538 (build). The move ends it, \
because the standalone runner can't take over the app runner's agents. Retry its step after the move.");
}

/// A move keeps the agent the app's runner pushes with, or is refused before anything changes (ov-1633).
#[test]
fn ov_1633_a_move_that_would_lose_the_apps_ssh_agent_is_refused() {
    let agent = || Some("/var/run/com.apple.launchd.x/Listeners".to_string());
    assert_eq!(agent_refusal(agent(), agent()), None, "the standalone runner finds the same agent");
    assert_eq!(agent_refusal(None, None), None, "the app's runner had no agent to lose");
    let lost = agent_refusal(agent(), None).expect("no agent found");
    assert!(lost.contains("/var/run/com.apple.launchd.x/Listeners") && lost.contains("nothing was changed"), "{lost}");
    assert!(agent_refusal(agent(), Some("/fixture/other".into())).unwrap().contains("/fixture/other"));
}

/// A move that would leave the engine's pinned hooks unrunnable is refused, and says which (ov-1633).
#[test]
fn ov_1633_a_move_that_would_refuse_the_pinned_hooks_is_refused() {
    assert_eq!(hooks_refusal(&[]), None);
    let one = hooks_refusal(&[PathBuf::from("/r/workflow-claude-hooks-0123.json")]).unwrap();
    assert!(one.contains("/r/workflow-claude-hooks-0123.json") && one.contains("pushes")
        && one.contains("nothing was changed"), "{one}");
    let two = hooks_refusal(&[PathBuf::from("/r/a.json"), PathBuf::from("/r/b.json")]).unwrap();
    assert!(two.contains("/r/a.json and 1 more"), "{two}");
}

/// The runner's job reaches the login keychain, where claude keeps its sign-in, whenever a job in the login session
/// does: under a job that can't, every agent the runner starts is "Not logged in" (ov-1640, ov-1641). A live Mac test,
/// the only one here that runs the real launchctl: it loads a transient job in the session the installed plist names.
/// Without a login session, or with a keychain that even the login session can't read, there's nothing to compare, and
/// it passes.
#[test]
fn ov_1641_the_runners_job_reaches_the_login_keychain() {
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    if keychain_reach(uid, "Aqua").unwrap() != KeychainReach::Reached { return; }
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home, uid };
    let plist = dir.path().join("job.plist");
    fs::write(&plist, install.plist()).unwrap();
    let session = plist_session(&plist).unwrap();
    assert_eq!(keychain_reach(uid, &session).unwrap(), KeychainReach::Reached,
        "a job in the runner's session ({session}) can't read the login keychain");
}

/// The Aqua job runners from before ov-1641 loaded their Background job with at each login.
fn legacy_login_plist(install: &Install) -> String {
    format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>{LOGIN_LABEL}</string>
    <key>ProgramArguments</key>
    <array><string>/bin/launchctl</string><string>bootstrap</string><string>{}</string><string>{}</string></array>
    <key>LimitLoadToSessionType</key><string>Aqua</string>
    <key>RunAtLoad</key><true/>
</dict>
</plist>
"#, install.user_domain(), xml(&install.plist_path()))
}

/// A runner from before ov-1641 is taken off its helper and moved into the login session; a rollback puts its plists
/// back, and its job loads in the domain its own plist names again.
#[test]
fn ov_1641_an_update_retires_the_login_helper_and_a_rollback_restores_both() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home, uid: 999 };
    let old_job = install.plist().replace("<string>Aqua</string>", "<string>Background</string>");
    write_plist(&install.plist_path(), old_job.as_bytes(), false).unwrap();
    write_plist(&install.login_plist_path(), legacy_login_plist(&install).as_bytes(), false).unwrap();
    let job = LaunchAgent::inspect(&install, LABEL, install.plist_path(), Some(install.plist())).unwrap();
    let login = LaunchAgent::inspect(&install, LOGIN_LABEL, install.login_plist_path(), None).unwrap();
    assert!(job.changed() && login.changed());
    assert_eq!(job.domain().unwrap(), "user/999", "the old job loads in the user domain");

    // What `replace` writes, without launchd: uid 999 has no jobs to unload.
    write_plist(&job.path, install.plist().as_bytes(), true).unwrap();
    remove_plist(&login.path).unwrap();
    assert_eq!(job.domain().unwrap(), "gui/999", "the runner's job loads in the login session");
    login.bootstrap_at_login().unwrap();

    job.restore().unwrap();
    login.restore().unwrap();
    assert_eq!(fs::read_to_string(&job.path).unwrap(), old_job);
    assert_eq!(fs::read_to_string(&login.path).unwrap(), legacy_login_plist(&install));
    assert_eq!(job.domain().unwrap(), "user/999");
}

/// A move whose runner's agents couldn't read claude's sign-in is refused, and says why (ov-1641).
#[test]
fn ov_1641_a_move_whose_agents_would_not_be_signed_in_is_refused() {
    assert_eq!(sign_in_refusal(KeychainReach::Reached), None);
    let refused = sign_in_refusal(KeychainReach::Refused("User interaction is not allowed.".into())).unwrap();
    assert!(refused.contains("User interaction is not allowed.") && refused.contains("Not logged in")
        && refused.contains("nothing was changed"), "{refused}");
    let away = sign_in_refusal(KeychainReach::NoSession("gui/501".into())).unwrap();
    assert!(away.contains("gui/501") && away.contains("Log in on this Mac") && away.contains("Nothing was changed"), "{away}");
    assert_eq!(session_domain(501, "Background"), "user/501");
    assert_eq!(session_domain(501, "Aqua"), "gui/501");
    assert_eq!(last_exit_code("\tstate = not running\n\tlast exit code = 36\n"), Some(36));
    assert_eq!(last_exit_code("\tlast exit code = (never exited)\n"), None);
}

/// A first move is refused when undoing it would leave the app's runner unable to run the engine's hooks (ov-1665).
#[test]
fn ov_1665_a_move_whose_undo_would_refuse_the_pinned_hooks_is_refused() {
    assert_eq!(undo_hooks_refusal(6598, &[]), None);
    let old = undo_hooks_refusal(6598, &[PathBuf::from("/r/workflow-claude-hooks-2d5c.json")]).unwrap();
    assert!(old.contains("/r/workflow-claude-hooks-2d5c.json") && old.contains("build 6598")
        && old.contains("Update Far Cooler Canary to build 6601 or later") && old.ends_with("Nothing was changed."), "{old}");
    let two = undo_hooks_refusal(6601, &[PathBuf::from("/r/a.json"), PathBuf::from("/r/b.json")]).unwrap();
    assert!(two.contains("/r/a.json and 1 more") && !two.contains("Update Far Cooler Canary"), "{two}");
}

/// ov-1674: a runner still holding the runtime lock once the wait is over is
/// named, by pid and program, with the command that stops it, instead of the
/// move and then its recovery each saying only that "the previous runner"
/// owns the directory.
#[tokio::test]
async fn a_runner_that_outlives_its_stop_is_named() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("farcoolerd.sock");
    let lock = socket.with_extension("lock");
    let ready = dir.path().join("held");
    // A stand-in for a runner that won't exit: it takes the lock the way
    // farcoolerd does (flock, exclusive) and keeps it.
    let mut holder = Command::new("/usr/bin/perl")
        .args(["-e", r#"use Fcntl ":flock"; open(my $f, ">>", $ARGV[0]) or die; flock($f, LOCK_EX) or die; open(my $r, ">", $ARGV[1]); close($r); sleep 60"#])
        .arg(&lock).arg(&ready)
        .spawn().unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while !ready.exists() {
        assert!(std::time::Instant::now() < deadline, "the stand-in never took the lock");
        std::thread::sleep(Duration::from_millis(20));
    }
    let error = wait_for_runtime_stop_within(&socket, Duration::from_millis(300)).await.unwrap_err().to_string();
    let pid = holder.id();
    let _ = holder.kill();
    let _ = holder.wait();
    assert!(error.contains(&format!("pid {pid}")), "{error}");
    assert!(error.contains("perl"), "{error}");
    assert!(error.contains(&format!("kill {pid}")), "{error}");
    assert!(wait_for_runtime_stop_within(&socket, Duration::from_secs(5)).await.is_ok(), "the lock went with its holder");
}

#[test]
fn a_held_lock_is_said_in_words_a_person_can_act_on() {
    let lock = Path::new("/r/farcoolerd.lock");
    let said = still_holding(Duration::from_secs(30), lock, &[(2495, "/Applications/Far Cooler Canary.app/Contents/Resources/farcoolerd".into())]);
    assert_eq!(said, "The previous runner still owns the runtime directory 30 seconds after it was asked to stop, \
        past the 10 seconds a runner has to stop. Still holding it: pid 2495 \
        (/Applications/Far Cooler Canary.app/Contents/Resources/farcoolerd). To stop it, run `kill 2495` on this Mac.");
    let none = still_holding(Duration::from_secs(30), lock, &[]);
    assert!(none.ends_with("Nothing has /r/farcoolerd.lock open now, so it may have just stopped."), "{none}");
}

/// A runner for the dry run's rehearsal (ov-1682): it lists `workspaces`, and
/// answers `workflow.get` with `get`.
struct Rehearsal {
    workspaces: Vec<uuid::Uuid>,
    get: fn() -> Result<farcooler_protocol::v1::Result, ClientError>,
    sent: Vec<farcooler_protocol::v1::Request>,
}

impl crate::tasks::DispatchLink for Rehearsal {
    fn capabilities(&self) -> Vec<String> {
        vec![farcooler_protocol::capability::WORKSTREAMS.into(), farcooler_protocol::capability::WORKFLOW_COMMANDS.into()]
    }
    async fn call(&mut self, req: farcooler_protocol::v1::Request) -> Result<farcooler_protocol::v1::Result, ClientError> {
        use farcooler_protocol::v1 as pb;
        self.sent.push(req.clone());
        match req.method.as_str() {
            "workspace.list" => Ok(pb::Result { value: Some(pb::result::Value::WorkspaceList(pb::WorkspaceList {
                items: self.workspaces.iter().map(|id| pb::Workspace { id: id.as_bytes().to_vec().into(), ..Default::default() }).collect(),
            })) }),
            "workflow.get" => (self.get)(),
            other => panic!("unexpected {other}"),
        }
    }
}

fn refused() -> Result<farcooler_protocol::v1::Result, ClientError> {
    Err(ClientError::Daemon { code: farcooler_protocol::v1::ErrorCode::ScopeDenied as i32, retryable: false,
        message: "scope denied: known caller required".into(), what: String::new() })
}

fn accepted() -> Result<farcooler_protocol::v1::Result, ClientError> {
    Ok(farcooler_protocol::v1::Result::default())
}

fn workspace_of(req: &farcooler_protocol::v1::Request) -> uuid::Uuid {
    uuid::Uuid::from_slice(req.target_resource_id.as_deref().unwrap()).unwrap()
}

/// The Dec 6 02:51 move's checks ran detached from the orchestrator's pane, and
/// every `workflow get` was refused as an unknown caller. Its rehearsal now
/// sends the same command from the same process, and the dry run fails on the
/// refusal, saying how to run the move instead.
#[tokio::test]
async fn ov_1682_the_dry_run_fails_when_the_runner_refuses_the_caller() {
    let pane = uuid::Uuid::from_u128(7);
    let mut runner = Rehearsal { workspaces: vec![uuid::Uuid::from_u128(1)], get: refused, sent: Vec::new() };
    let error = rehearse_a_workflow_command(&mut runner, Some(pane)).await.unwrap_err().to_string();
    assert!(error.contains("scope denied: known caller required") && error.contains("not detached from it with nohup or &"), "{error}");
    assert_eq!(runner.sent.iter().map(|r| r.method.as_str()).collect::<Vec<_>>(), ["workflow.get"]);
    assert_eq!(workspace_of(&runner.sent[0]), pane, "the pane's own workspace, as the orchestrator names it");
}

/// Accepted, the dry run says so and goes on. With no pane, it asks about the
/// runner's first workspace; with none, it tries nothing. A failure that isn't
/// a refusal of the caller is reported, not failed on.
#[tokio::test]
async fn ov_1682_the_dry_run_reports_an_accepted_workflow_command() {
    let first = uuid::Uuid::from_u128(1);
    let mut runner = Rehearsal { workspaces: vec![first, uuid::Uuid::from_u128(2)], get: accepted, sent: Vec::new() };
    let line = rehearse_a_workflow_command(&mut runner, None).await.unwrap();
    assert!(line.starts_with("The runner accepted a workflow command from here (workflow get 00000000-0000-0000-0000-000000000001)."), "{line}");
    assert_eq!(workspace_of(runner.sent.last().unwrap()), first);

    let mut empty = Rehearsal { workspaces: Vec::new(), get: refused, sent: Vec::new() };
    assert_eq!(rehearse_a_workflow_command(&mut empty, None).await.unwrap(), "The runner has no workspaces, so no workflow command was tried.");

    fn unavailable() -> Result<farcooler_protocol::v1::Result, ClientError> {
        Err(ClientError::Daemon { code: farcooler_protocol::v1::ErrorCode::TmuxUnavailable as i32, retryable: true,
            message: "tmux is unavailable".into(), what: String::new() })
    }
    let mut busy = Rehearsal { workspaces: vec![first], get: unavailable, sent: Vec::new() };
    let line = rehearse_a_workflow_command(&mut busy, Some(first)).await.unwrap();
    assert!(line.contains("tmux is unavailable") && line.contains("didn't refuse the caller"), "{line}");
}

/// `runner retire` leaves the job turned off in launchd after the retired runner's data is deleted, and launchd refuses
/// to load a job that's off, so an install turns it on first. The stand-in answers every launchctl call, `print`
/// included: what the real one says of another account's domain differs between Macs (ov-2129).
#[test]
fn ov_1701_an_install_turns_a_retired_runners_job_back_on_before_loading_it() {
    let dir = tempfile::tempdir().unwrap();
    let (install, job) = written_job(dir.path());
    let (on, loaded) = (std::cell::Cell::new(false), std::cell::Cell::new(false));
    job.bootstrap_by(&|program: &str, args: &[&str]| {
        assert_eq!(program, "/bin/launchctl");
        Ok(match args[0] {
            "enable" => {
                assert!(args[1].ends_with(&format!("/{LABEL}")), "{args:?}");
                on.set(true);
                answer(0, "")
            }
            "print" => answer(113, "Could not find service"),
            "bootstrap" => {
                assert_eq!(args[1..], [install.gui_domain().as_str(), install.plist_path().to_str().unwrap()]);
                loaded.set(on.get());
                if on.get() { answer(0, "") } else { answer(5, "Bootstrap failed: 5: Input/output error") }
            }
            other => panic!("launchctl {other}"),
        })
    }).unwrap();
    assert!(loaded.get(), "the job was turned on, then loaded");
}

/// launchd refusing to say whether the job is loaded isn't "not loaded": the install stops, without loading it (ov-2129).
#[test]
fn ov_2129_an_install_that_may_not_ask_about_the_job_stops_before_loading_it() {
    let dir = tempfile::tempdir().unwrap();
    let (_, job) = written_job(dir.path());
    let error = job.bootstrap_by(&|_: &str, args: &[&str]| Ok(match args[0] {
        "enable" => answer(0, ""),
        "print" => answer(1, "Could not print domain: 1: Operation not permitted"),
        other => panic!("launchctl {other}"),
    })).unwrap_err().to_string();
    assert!(error.contains("inspect LaunchAgent") && error.contains("Operation not permitted"), "{error}");
}

/// An install in `home` whose runner's plist is written, and its job.
fn written_job(home: &Path) -> (Install, LaunchAgent) {
    let install = Install { root: install_root(home), home: home.to_owned(), uid: 999 };
    write_plist(&install.plist_path(), install.plist().as_bytes(), false).unwrap();
    let job = LaunchAgent::inspect(&install, LABEL, install.plist_path(), Some(install.plist())).unwrap();
    (install, job)
}

/// A stand-in launchctl's exit with `code`, saying `stderr`.
fn answer(code: i32, stderr: &str) -> std::process::Output {
    use std::os::unix::process::ExitStatusExt;
    std::process::Output { status: std::process::ExitStatus::from_raw(code << 8), stdout: vec![], stderr: stderr.into() }
}
