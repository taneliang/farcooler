use super::*;

/// The paired line, run by a real `sh` and `awk` against a stand-in CLI.
fn paired_answer(status_output: &str) -> String {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().unwrap();
    let cli = dir.path().join("fake-cli");
    std::fs::write(&cli, format!("#!/bin/sh\nprintf '%s' '{status_output}'\n")).unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    let out = std::process::Command::new("sh").arg("-c").arg(paired_line(cli.to_str().unwrap())).output().unwrap();
    String::from_utf8(out.stdout).unwrap().trim().to_string()
}

#[test]
fn the_paired_line_reads_status_with_portable_tools_and_ignores_a_banner() {
    assert_eq!(paired_answer("paired · relay https://r"), "paired=paired");
    assert_eq!(paired_answer("not paired"), "paired=not paired");
    assert_eq!(paired_answer("Welcome to box\nnot paired"), "paired=not paired");
    assert_eq!(paired_answer("Welcome to box"), "paired=");
    // Not GNU-only: no sed alternation anywhere in what runs on the runner.
    assert!(!paired_line("x").contains("sed") && !paired_line("x").contains("\\|"));
}

const REPORT: &str = "os=Linux\narch=x86_64\nkernel=6.1.0\ntmux=/usr/bin/tmux\nsystemd=yes\nlaunchd=no\n\
    daemon=farcoolerd 0.1.0+abc\ncli=farcooler 0.1.0+abc\nservice=active\nlinger=yes\nhostname=build-box\npaired=paired\n";

#[test]
fn a_probe_reads_the_hostname_and_whether_the_runner_is_paired() {
    let probe = parse_report("dev@10.0.4.17", REPORT);
    assert_eq!(probe.hostname.as_deref(), Some("build-box"));
    assert_eq!(probe.paired, Some(true));
    let json = probe.to_json();
    assert_eq!(json["hostname"], "build-box");
    assert_eq!(json["paired"], true);
}

#[test]
fn not_paired_and_no_answer_are_different_things() {
    let not_paired = parse_report("t", &REPORT.replace("paired=paired", "paired=not paired"));
    assert_eq!(not_paired.paired, Some(false));
    // A runner with no CLI answers nothing: unknown, not "not paired".
    let silent = parse_report("t", &REPORT.replace("paired=paired\n", "paired=\n"));
    assert_eq!(silent.paired, None);
    assert_eq!(silent.to_json()["paired"], serde_json::Value::Null);
}

#[test]
fn a_login_shell_banner_is_not_a_field() {
    let chatty = format!("Welcome to build-box\nlast login = never\npaired=maybe\n{REPORT}");
    let probe = parse_report("t", &chatty);
    // The script's own answers come last and win; the banner's `=` line is not a key we read.
    assert_eq!(probe.paired, Some(true));
    assert_eq!(probe.hostname.as_deref(), Some("build-box"));
    assert_eq!(probe.installed_cli.as_deref(), Some("farcooler 0.1.0+abc"));
}

#[test]
fn sha256_matches_the_published_vectors() {
    // If this drifts, `sha256sum` on the host disagrees with us and every
    // install fails as "corrupted" — so it is worth pinning to the standard
    // rather than to our own output.
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
}

#[test]
fn sha256_handles_a_block_boundary() {
    // A binary is megabytes; the padding path that only shows up at exact
    // multiples of 64 bytes is the one that silently breaks.
    let exactly_one_block = vec![b'a'; 64];
    assert_eq!(
        sha256_hex(&exactly_one_block),
        "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"
    );
    let just_over = vec![b'a'; 65];
    assert_ne!(sha256_hex(&just_over), sha256_hex(&exactly_one_block));
}

#[test]
fn the_launch_agent_leaves_what_the_daemon_started_alone() {
    // The launchd half of `KillMode=process`. Without it, restarting the
    // agent on a macOS host takes the tmux server and every agent in it
    // down with the job.
    assert!(
        launch_agent().contains("<key>AbandonProcessGroup</key><true/>"),
        "a restart would kill the tmux server and every agent in it"
    );
}

#[test]
fn the_unit_starts_the_daemon_from_the_users_own_bin() {
    let unit = unit();
    // %h so the unit is not tied to one username, and no absolute /home.
    assert!(unit.contains(&format!("ExecStart=%h/.local/bin/{}", daemon_name())));
    assert!(unit.contains("WantedBy=default.target"));
    // Restarting the supervisor must not take the supervised with it.
    // systemd's default cgroup kill would end the tmux server and every
    // agent in it, which is the one thing this design promises it will not
    // do — and without it an upgrade cannot restart the daemon at all.
    assert!(
        unit.contains("KillMode=process"),
        "a restart would kill the tmux server and every agent in it"
    );
    // A crash loop with systemd's 100ms default would hammer the host.
    assert!(unit.contains("RestartSec=5s"));
    // Every placeholder was filled. A stray __DAEMON__ would be written to
    // the host verbatim and systemd would fail to start a binary of that
    // name, which is a confusing way to find out.
    assert!(!unit.contains("__"), "unsubstituted placeholder in the unit");
}

/// A user manager may not lower a niceness, so a `Nice=` below zero is at
/// best ignored (systemd 255) and at worst a 201/NICE refusal (ov-1659).
/// CI's real-systemd job (`scripts/linux-runner-systemd-test.sh`) is what
/// shows the unit starts.
#[test]
fn the_unit_asks_for_nothing_an_unprivileged_user_manager_refuses() {
    let unit = unit();
    for line in unit.lines().filter(|l| !l.starts_with('#')) {
        assert!(!line.starts_with("Nice="), "{line}");
        assert!(!line.starts_with("User=") && !line.starts_with("Group="), "{line}");
    }
    assert!(unit.contains("Environment=PATH=%h/.local/bin:"), "claude's installer puts it in ~/.local/bin");
}

#[test]
fn the_standalone_runner_and_an_ssh_install_share_one_unit() {
    if farcooler_protocol::CHANNEL == farcooler_protocol::Channel::Canary {
        assert_eq!(systemd_unit_name(), farcooler_daemon_contracts::standalone_macos::SYSTEMD_UNIT);
    }
    assert_eq!(farcooler_daemon_contracts::standalone_macos::SYSTEMD_UNIT, "farcooler-canary.service");
}

#[test]
fn a_channels_service_names_do_not_collide() {
    // Installing a beta must not replace the release daemon's supervision.
    // It would, silently, and the runner would come back from a reboot as
    // whichever channel was installed last.
    use farcooler_protocol::Channel;
    assert_eq!(Channel::Stable.daemon_binary_name(), "farcoolerd");
    // The unit and label this build uses are consistent with its binary:
    // all three are derived from the same CHANNEL, so a build cannot write
    // one channel's unit pointing at another channel's binary.
    assert!(unit().contains(daemon_name()));
    assert!(launch_agent().contains(daemon_name()));
    assert!(launch_agent().contains(launchd_label()));
}

#[test]
fn wsl_is_its_own_platform_because_persistence_differs() {
    // `uname -s` says Linux on WSL exactly as it does anywhere else, and
    // the kernel release is the only reliable tell. Treating it as ordinary
    // Linux means promising a systemd service on a host that usually has
    // no systemd at all — the daemon then never starts, and nothing says so.
    for kernel in ["5.15.153.1-microsoft-standard-WSL2", "4.4.0-19041-Microsoft"] {
        assert!(
            kernel.to_lowercase().contains("microsoft"),
            "{kernel} must be recognized as WSL"
        );
    }
    assert!(!"6.8.0-45-generic".to_lowercase().contains("microsoft"));
    assert!(!"25.5.0".to_lowercase().contains("microsoft"));
}

/// The asymmetry that broke `runner install` on every channel but stable:
/// what gets uploaded is named for the channel, but what gets READ never
/// is. `scripts/build-linux.sh`, `release.yml` and the Mac app's build script
/// all copied cargo's `farcooler`/`farcoolerd` straight out of `target/`, so
/// a canary build looking for `dist/x86_64-linux/farcoolerd-canary` found
/// an empty directory and reported "No Linux binary" against a tree that
/// had just built one.
#[test]
fn a_dist_directory_is_read_by_the_name_cargo_wrote() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("farcoolerd"), b"").unwrap();
    std::fs::write(dir.path().join("farcooler"), b"").unwrap();

    let channel = farcooler_protocol::CHANNEL;
    assert_eq!(
        find_binary(dir.path(), channel.daemon_binary_candidates()),
        Some(dir.path().join("farcoolerd"))
    );
    assert_eq!(
        find_binary(dir.path(), channel.cli_binary_candidates()),
        Some(dir.path().join("farcooler"))
    );
}

/// And where a directory does hold several channels — someone pointing
/// `--from` at a `~/.local/bin` they already installed into — the one this
/// build would upload is its own, not whichever name happens to sort first.
#[test]
fn a_directory_holding_several_channels_gives_up_ours() {
    let dir = tempfile::tempdir().unwrap();
    let channel = farcooler_protocol::CHANNEL;
    for name in channel.daemon_binary_candidates() {
        std::fs::write(dir.path().join(name), b"").unwrap();
    }
    assert_eq!(
        find_binary(dir.path(), channel.daemon_binary_candidates()),
        Some(dir.path().join(channel.daemon_binary_name()))
    );
}

#[test]
fn an_empty_directory_finds_nothing_rather_than_guessing() {
    let dir = tempfile::tempdir().unwrap();
    let channel = farcooler_protocol::CHANNEL;
    assert_eq!(find_binary(dir.path(), channel.daemon_binary_candidates()), None);
}

#[test]
fn each_platform_looks_for_its_own_binaries() {
    assert_eq!(Platform::Linux.dist_slug("x86_64").as_deref(), Some("x86_64-linux"));
    // WSL runs Linux binaries. It differs in how the daemon is kept alive,
    // not in what it can execute.
    assert_eq!(Platform::Wsl.dist_slug("aarch64").as_deref(), Some("aarch64-linux"));
    assert_eq!(Platform::MacOs.dist_slug("arm64").as_deref(), Some("aarch64-darwin"));
    assert_eq!(Platform::Unsupported.dist_slug("x86_64"), None);
    // An architecture with no build here is not a directory to guess at.
    assert_eq!(Platform::Linux.dist_slug("riscv64"), None);
}

/// An install over a newer runner is refused before anything is uploaded
/// (ov-143); an equal or older one, or one too old to say, goes ahead.
#[test]
fn installing_over_a_newer_runner_is_refused() {
    let here = farcooler_store::DatabaseSchema::here();
    let at = |schema_version| farcooler_protocol::v1::Host { schema_version, ..Default::default() };

    let refusal = downgrade_refusal("box", Some(&at(here + 1))).expect("refused");
    assert!(refusal.starts_with("box is running a newer Far Cooler"), "{refusal}");
    assert!(refusal.contains("Update Far Cooler here"), "{refusal}");

    assert_eq!(downgrade_refusal("box", Some(&at(here))), None);
    assert_eq!(downgrade_refusal("box", Some(&at(here - 1))), None);
    assert_eq!(downgrade_refusal("box", Some(&at(0))), None, "too old to say");
    assert_eq!(downgrade_refusal("box", None), None, "unreachable");
}

// MARK: - The first-key code (ov-988)

/// The runner is this computer when one of its host keys is ours: then no
/// code is made, since an agent on it could read one shown here. Read
/// from this machine's own sshd keys both ways, as the installer reads
/// them, so `localhost` is this computer.
#[test]
fn no_first_key_code_is_made_for_this_computer() {
    let here = farcooler_daemon::step_up::host_pins(Path::new("/etc/ssh"));
    let there = pins_in(&std::fs::read_to_string("/etc/ssh/ssh_host_ed25519_key.pub").unwrap_or_default());
    if here.is_empty() {
        assert_eq!(first_key_plan(&here, &there), FirstKeyPlan::CantTell, "no host key here");
    } else {
        assert_eq!(first_key_plan(&here, &there), FirstKeyPlan::ThisComputer);
    }
    let other = pins_in(&crate::runner_install::tests::ed25519_line(7));
    assert_eq!(other.len(), 1);
    let mine = pins_in(&crate::runner_install::tests::ed25519_line(8));
    assert_eq!(first_key_plan(&mine, &other), FirstKeyPlan::Make, "another machine");
    assert_eq!(first_key_plan(&[mine[0].clone(), other[0].clone()], &other), FirstKeyPlan::ThisComputer, "any key in common");
    assert_eq!(first_key_plan(&mine, &[]), FirstKeyPlan::CantTell, "its keys unread");
    assert_eq!(first_key_plan(&[], &other), FirstKeyPlan::CantTell, "ours unread");
    let said = first_key_words(FirstKeyPlan::ThisComputer, None, "", "you@box");
    assert!(said.starts_with("No first-key code was made: you@box is this computer"), "{said}");
    assert!(said.contains("from another computer"), "{said}");
}

pub(super) fn ed25519_line(n: u8) -> String {
    use ssh_key::public::{Ed25519PublicKey, KeyData};
    ssh_key::PublicKey::new(KeyData::Ed25519(Ed25519PublicKey([n; 32])), "root@box").to_openssh().unwrap()
}

/// What the runner's `keep-first-key` prints is what the installer reads,
/// and each answer is said in words: the code once, the path of one
/// already made, nothing for one used.
#[test]
fn the_runners_answer_is_read_and_said_in_words() {
    use farcooler_daemon::first_key::{Kept, code, hash_of};
    let dir = tempfile::tempdir().unwrap();
    let first = code();
    let kept = kept_answer(&keep_answer(dir.path(), &hash_of(&first)).unwrap()).expect("an answer");
    assert_eq!(kept.0, Kept::Kept);
    let said = first_key_words(FirstKeyPlan::Make, Some(kept), &first, "you@box");
    assert!(said.starts_with("First-key code for you@box:"), "{said}");
    assert!(said.contains(&format!("\n    {first}\n")), "the code, on a line of its own: {said}");
    assert!(said.contains("Enter First-Key Code"), "{said}");

    let again = kept_answer(&keep_answer(dir.path(), &hash_of(&code())).unwrap()).expect("an answer");
    assert_eq!(again.0, Kept::Waiting);
    let path = dir.path().join(farcooler_daemon::first_key::FILE).display().to_string();
    assert_eq!(again.1, path);
    let said = first_key_words(FirstKeyPlan::Make, Some(again), "unused", "you@box");
    assert_eq!(
        said,
        format!("A first-key code was already made for you@box, so this install made no new one.\nIf you didn't make it, delete {path} on you@box, then run this install again from another computer.")
    );
    assert!(!said.contains("unused"), "a code the runner didn't keep is never shown");

    std::fs::rename(dir.path().join(farcooler_daemon::first_key::FILE), dir.path().join(farcooler_daemon::first_key::USED)).unwrap();
    let used = kept_answer(&keep_answer(dir.path(), &hash_of(&code())).unwrap()).expect("an answer");
    let said = first_key_words(FirstKeyPlan::Make, Some(used), "x", "you@box");
    assert_eq!(
        said,
        format!("A first-key code was already used on you@box, so this install made no new one.\nIf no phone of yours allows admin actions there, something else used it: delete {path}.used on you@box, then run this install again from another computer.")
    );
    assert!(first_key_words(FirstKeyPlan::Make, None, "x", "you@box").contains("didn't keep it"));
    assert!(keep_answer(dir.path(), "not a hash").is_err());
    assert_eq!(kept_answer("bash: farcooler: command not found"), None);
}

/// The shells to run a command sent over ssh through, as a host's login shell would: `sh`, and fish where it's
/// installed (CI installs it).
fn login_shells() -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let fish = std::env::split_paths(&path).map(|dir| dir.join("fish")).find(|fish| fish.is_file());
    if fish.is_none() { eprintln!("fish isn't installed, so only sh was tried"); }
    std::iter::once(PathBuf::from("/bin/sh")).chain(fish).collect()
}

/// ov-1701: an install starts the service, so a host whose runner is retired or being moved onto is refused.
#[test]
fn an_install_finds_a_retired_or_moving_runner() {
    for shell in login_shells() { finds_a_retired_or_moving_runner(&shell); }
}

fn finds_a_retired_or_moving_runner(shell: &Path) {
    use farcooler_daemon_contracts::{paths, start_hold::StartHold};
    let home = tempfile::tempdir().unwrap();
    let ask = |data: Option<&Path>| {
        let mut sh = std::process::Command::new(shell);
        sh.args(["-c", &hold_probe()]).env("HOME", home.path()).env_remove("XDG_DATA_HOME");
        if let Some(data) = data { sh.env("XDG_DATA_HOME", data); }
        let out = sh.output().unwrap();
        assert!(out.status.success(), "{out:?}");
        hold_in(&String::from_utf8(out.stdout).unwrap())
    };
    assert_eq!(ask(None), None);
    let app = paths::app_name(farcooler_protocol::CHANNEL);
    let linux = home.path().join(".local/share").join(app.to_lowercase());
    let mac = home.path().join(format!("Library/Application Support/com.farcooler.{app}"));
    for root in [&linux, &mac] { std::fs::create_dir_all(root).unwrap(); }
    StartHold::Moving.set(&linux).unwrap();
    assert_eq!(ask(None), Some(StartHold::Moving));
    assert_eq!(ask(Some(&home.path().join("elsewhere"))), None);
    StartHold::Retired.set(&mac).unwrap();
    assert_eq!(ask(None), Some(StartHold::Retired));
    // The directory the probe looks in is the one the daemon uses.
    let used = paths::default_runtime_dir_for(farcooler_protocol::CHANNEL).unwrap();
    assert_eq!(used.file_name(), if cfg!(target_os = "macos") { &mac } else { &linux }.file_name());
}

/// ov-1701: launchd keeps `runner retire`'s `disable` after the retired runner's data is deleted, and refuses to load a
/// disabled job, so an install turns it on first.
#[test]
fn an_install_on_a_mac_turns_a_retired_runners_job_back_on_before_loading_it() {
    for shell in login_shells() { turns_a_retired_runners_job_back_on(&shell); }
}

fn turns_a_retired_runners_job_back_on(shell: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    // A launchctl that has com.test turned off, and has only the domains named in $DOMAINS.
    let dir = tempfile::tempdir().unwrap();
    let fake = dir.path().join("launchctl");
    std::fs::write(&fake, r#"#!/bin/sh
case " $DOMAINS " in *" ${2%%/*} "*) ;; *) echo "no domain $2"; exit 112;; esac
case $1 in
  enable) [ "${2##*/}" = com.test ] && : > "$HOME/on";;
  bootstrap) [ -e "$HOME/on" ] || { echo "Bootstrap failed: 5: Input/output error"; exit 5; }; echo "loaded $3";;
esac
"#).unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    let load = |domains: &str| {
        let _ = std::fs::remove_file(dir.path().join("on"));
        let out = std::process::Command::new(shell).args(["-c", &launchd_load("com.test")]).env("HOME", dir.path())
            .env("DOMAINS", domains).env("PATH", format!("{}:/usr/bin:/bin", dir.path().display())).output().unwrap();
        assert!(out.status.success(), "{out:?}");
        (String::from_utf8(out.stdout).unwrap(), dir.path().join("on").exists())
    };
    let plist = dir.path().join("Library/LaunchAgents/com.test.plist");
    for domains in ["gui user", "gui"] {
        let (said, on) = load(domains);
        assert!(on && said.contains(&format!("loaded {}", plist.display())) && !said.contains("FAILED"), "{domains}: {said}");
    }
    // Nobody logged in: turned on, so the next login loads it.
    let (said, on) = load("user");
    assert!(on && said.contains("FARCOOLER_BOOTSTRAP_FAILED") && !said.contains("ENABLE"), "{said}");
    let (said, on) = load("");
    assert!(!on && said.contains("FARCOOLER_ENABLE_FAILED") && !said.contains("BOOTSTRAP"), "{said}");
}
