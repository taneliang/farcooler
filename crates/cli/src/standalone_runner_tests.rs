use super::*;

#[tokio::test]
async fn standalone_update_refuses_a_landing_and_wait_does_not_admit_another() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let database = home.join("farcooler.db");
    let socket = PathBuf::from(format!("/private/tmp/farcoolerd-{}.sock", uuid::Uuid::now_v7()));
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
    let install = Install { home, root: dir.path().join("runner"), domain: "user/999".into() };
    let path = dir.path().join("job.plist");
    fs::write(&path, install.plist()).unwrap();
    let read = |key| {
        let out = Command::new("/usr/bin/plutil").args(["-extract", key, "raw", "-o", "-"])
            .arg(&path).output().unwrap();
        success(out, key).unwrap().trim().to_owned()
    };
    assert_eq!(read("LimitLoadToSessionType"), "Background");
    assert_eq!(read("RunAtLoad"), "true");
    assert_eq!(read("AbandonProcessGroup"), "true");
    assert_eq!(read("KeepAlive.SuccessfulExit"), "false");
    assert!(read("EnvironmentVariables.PATH").contains("Test & <user>"));
}

#[test]
fn standalone_update_replaces_owned_older_plists_and_can_restore_them() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home, domain: "user/999".into() };
    for (label, domain, path, desired) in [
        (LABEL, install.domain.clone(), install.plist_path(), install.plist()),
        (LOGIN_LABEL, install.gui_domain(), install.login_plist_path(), install.login_plist()),
    ] {
        let older = desired.replace("<key>RunAtLoad</key><true/>", "<key>RunAtLoad</key><false/>")
            .replace("</dict>\n</plist>", "<key>TemplateData</key><data>YWJj</data>\n</dict>\n</plist>");
        assert_ne!(older, desired);
        write_plist(&path, older.as_bytes(), false).unwrap();
        // Binary plists also have a valid ownership record.
        success(Command::new("/usr/bin/plutil").args(["-convert", "binary1"])
            .arg(&path).output().unwrap(), "convert fixture plist").unwrap();
        let old_bytes = fs::read(&path).unwrap();
        let agent = LaunchAgent::inspect(&install, label, domain, path.clone(), desired.clone()).unwrap();
        assert!(agent.changed());
        write_plist(&agent.path, agent.desired.as_bytes(), true).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), desired);
        agent.restore().unwrap();
        assert_eq!(fs::read(&path).unwrap(), old_bytes);
    }
}

#[test]
fn standalone_update_refuses_foreign_launch_agents() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().to_owned();
    let install = Install { root: install_root(&home), home, domain: "user/999".into() };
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
        let result = LaunchAgent::inspect(&install, LABEL, install.domain.clone(), path.clone(), desired.clone());
        assert!(result.err().unwrap().to_string().contains("LaunchAgent conflict"));
        assert_eq!(fs::read_to_string(&path).unwrap(), foreign);
    }

    let desired = install.login_plist();
    let path = install.login_plist_path();
    let foreign = desired.replace(&xml(&install.plist_path()), "/tmp/another.plist");
    write_plist(&path, foreign.as_bytes(), false).unwrap();
    let result = LaunchAgent::inspect(&install, LOGIN_LABEL, install.gui_domain(), path, desired);
    assert!(result.err().unwrap().to_string().contains("LaunchAgent conflict"));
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
    let install = Install { home: "/Users/it's me".into(), root: "/root".into(), domain: "user/501".into() };
    let app = Path::new("/Applications/Far Cooler Canary.app");
    // One link pointed into the app, and no release was selected.
    let before = vec![
        (PathBuf::from("/root/current"), None),
        (PathBuf::from("/bin dir/cli"), Some(app.join("Contents/Resources/farcooler"))),
    ];
    let command = recovery_command(&install, app, &before);
    assert_eq!(command, format!(
        "launchctl bootout gui/501/{LOGIN_LABEL}; launchctl bootout user/501/{LABEL}; \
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
    let at = |version| farcooler_store::DatabaseSchema { version, compatible_down_to: None };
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
    let install = Install { root: install_root(&home), home, domain: "user/999".into() };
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
    let install = Install { root: install_root(&home), home: home.clone(), domain: "user/999".into() };
    let background = LaunchAgent::inspect(&install, LABEL, install.domain.clone(),
        install.plist_path(), install.plist()).unwrap();
    // The login agent is already as wanted, so it's left alone.
    write_plist(&install.login_plist_path(), install.login_plist().as_bytes(), false).unwrap();
    let login = LaunchAgent::inspect(&install, LOGIN_LABEL, install.gui_domain(),
        install.login_plist_path(), install.login_plist()).unwrap();
    let current = install.root.join("current");
    let links = install.links();
    let bundled = PathBuf::from("/Applications/Far Cooler Canary.app/Contents/Resources/farcooler");
    let before = vec![(current.clone(), None), (links[0].0.clone(), Some(bundled.clone())),
        (links[1].0.clone(), Some(current.join(DAEMON))), (links[2].0.clone(), None)];
    let report = dry_run_report(&DryRun {
        build: 42, installed: None, current: &current, links: &links, before: &before,
        agents: [&background, &login], first_move: true, quit_first: true, job: &install.job(),
        recovery: Some("the command"),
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
  {} unchanged
It would stop the app's runner, unregister the app's LaunchAgent, and start user/999/{LABEL}. Terminals \
stay in tmux with the same pane IDs.
Quit Far Cooler Canary before the move. The move won't start while it's open.
If the new runner fails, the installer turns the app's runner back on by itself. If the runner still \
doesn't answer, run this on this Mac:
  the command",
        cli.display(), current.join(CLI).display(), bundled.display(),
        daemon.display(), current.join(DAEMON).display(),
        config.display(), current.join(CLI).display(),
        install.plist_path().display(), install.login_plist_path().display()));
    // Nothing was written by the report: the background plist is still absent.
    assert!(!install.plist_path().exists());
}

/// A move keeps the agent the app's runner pushes with, or is refused before anything changes (ov-1633).
#[test]
fn ov_1633_a_move_that_would_lose_the_apps_ssh_agent_is_refused() {
    let agent = || Some("/var/run/com.apple.launchd.x/Listeners".to_string());
    assert_eq!(agent_refusal(agent(), agent()), None, "the standalone runner finds the same agent");
    assert_eq!(agent_refusal(None, None), None, "the app's runner had no agent to lose");
    let lost = agent_refusal(agent(), None).expect("no agent found");
    assert!(lost.contains("/var/run/com.apple.launchd.x/Listeners") && lost.contains("nothing was changed"), "{lost}");
    assert!(agent_refusal(agent(), Some("/tmp/other".into())).unwrap().contains("/tmp/other"));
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
