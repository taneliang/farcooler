//! ov-969, ov-1947: a reviewing agent records its verdict with `farcooler workflow verdict` and the key its brief gave.
//! The command sends it to its step over the step's own socket, and writes nothing itself: the step writes the receipt.
use farcooler_daemon::workflow_runtime::{VerdictLine, VerdictReply};
use std::io::{BufRead, Write};

fn verdict(env: &[(&str, &str)], args: &[&str]) -> std::process::Output {
    std::process::Command::new(env!("CARGO_BIN_EXE_farcooler"))
        .args(["workflow", "verdict"]).args(args)
        .env_clear().envs(env.iter().copied())
        .output().expect("run farcooler")
}

/// A step's socket that answers one verdict line with `reply`, and hands back the line it heard.
fn step(socket: &std::path::Path, reply: VerdictReply) -> std::thread::JoinHandle<VerdictLine> {
    let listener = std::os::unix::net::UnixListener::bind(socket).unwrap();
    std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut line = String::new();
        let mut reader = std::io::BufReader::new(stream);
        reader.read_line(&mut line).unwrap();
        let mut answer = serde_json::to_vec(&reply).unwrap();
        answer.push(b'\n');
        reader.get_mut().write_all(&answer).unwrap();
        serde_json::from_str(&line).unwrap()
    })
}

#[test]
fn the_verdict_goes_to_its_step_with_the_key() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("n.sock");
    let candidate = "a".repeat(40);
    let env = [("FARCOOLER_NATIVE_HOOK_SOCKET", socket.to_str().unwrap()), ("FARCOOLER_CANDIDATE", candidate.as_str())];
    let heard = step(&socket, VerdictReply { recorded: true, why: None });
    let out = verdict(&env, &["--key", "k3y", "--passed", "true"]);
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(String::from_utf8_lossy(&out.stdout).contains("Recorded: passed."));
    let line = heard.join().unwrap().verdict;
    assert_eq!((line.key.as_str(), line.candidate.as_str(), line.passed, line.summary), ("k3y", candidate.as_str(), true, None));
    // Nothing is written beside the socket: the step writes the receipt.
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn a_verdict_the_step_refuses_says_why() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("n.sock");
    let candidate = "a".repeat(40);
    let env = [("FARCOOLER_NATIVE_HOOK_SOCKET", socket.to_str().unwrap()), ("FARCOOLER_CANDIDATE", candidate.as_str())];
    let why = "A verdict is already recorded for this review. The first one stands.";
    let heard = step(&socket, VerdictReply { recorded: false, why: Some(why.into()) });
    let finding = "Retry discards the caller's deadline.";
    let out = verdict(&env, &["--key", "k3y", "--passed", "false", "--summary", finding]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains(why), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(heard.join().unwrap().verdict.summary.as_deref(), Some(finding));
}

#[test]
fn a_rejection_requires_a_finding() {
    let candidate = "a".repeat(40);
    let env = [("FARCOOLER_NATIVE_HOOK_SOCKET", "/nonexistent/n.sock"), ("FARCOOLER_CANDIDATE", candidate.as_str())];
    for args in [&["--key", "k", "--passed", "false"][..], &["--key", "k", "--passed", "false", "--summary", "   "][..]] {
        let out = verdict(&env, args);
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("summary"));
    }
}

#[test]
fn outside_a_review_it_says_so() {
    let out = verdict(&[], &["--key", "k", "--passed", "true"]);
    assert!(!out.status.success());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains("only works inside an agent the engine started to review a ticket"), "{stderr}");
}

#[test]
fn a_verdict_and_its_key_must_be_given() {
    for args in [&[][..], &["--passed", "true"][..], &["--key", "k"][..]] {
        let out = std::process::Command::new(env!("CARGO_BIN_EXE_farcooler")).args(["workflow", "verdict"]).args(args).output().unwrap();
        assert!(!out.status.success(), "{args:?}");
    }
}
