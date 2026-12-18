//! ov-969, ov-1947: a reviewing agent gives its verdict as a tool call naming `farcooler workflow verdict` and the key
//! its step gave it. The step takes the verdict from that call's hook and stops it, so the command itself never runs in
//! a review: when it does run, the step didn't see it, and it sends nothing and writes nothing, since the key it would
//! carry is on its own command line.

fn verdict(env: &[(&str, &str)], args: &[&str]) -> std::process::Output {
    std::process::Command::new(env!("CARGO_BIN_EXE_farcooler"))
        .args(["workflow", "verdict"]).args(args)
        .env_clear().envs(env.iter().copied())
        .output().expect("run farcooler")
}

#[test]
fn run_for_real_it_sends_nothing_and_says_how_to_give_it() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("n.sock");
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    listener.set_nonblocking(true).unwrap();
    let candidate = "a".repeat(40);
    let env = [("FARCOOLER_NATIVE_HOOK_SOCKET", socket.to_str().unwrap()), ("FARCOOLER_CANDIDATE", candidate.as_str())];
    let out = verdict(&env, &["--key", &"ab".repeat(32), "--passed", "true"]);
    assert!(!out.status.success());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains("No verdict was recorded") && stderr.contains("tool call of its own"), "{stderr}");
    assert!(listener.accept().is_err(), "the command reached its step's socket");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "the command wrote beside the socket");
}

#[test]
fn a_verdict_and_its_key_must_be_given() {
    for args in [&[][..], &["--passed", "true"][..], &["--key", "k"][..]] {
        let out = verdict(&[], args);
        assert!(!out.status.success(), "{args:?}");
    }
}
