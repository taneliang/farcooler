//! ov-1620: the Mac lost power and rebooted with agents running. Their panes, tmux servers and processes went with
//! the boot, but each hold's socket file stayed, answering nothing, just as a killed hold's does. A killed hold proves
//! nothing ended (ov-1330), so the steps stayed Uncertain until the owner resolved them by hand. A reboot does prove
//! it: the runner sees the boot changed and confirms each hold exited by itself.
use super::*;
use super::super::{coding_tests::admitted, gate_tests::{three_gates, held_review, at}, tests::enqueue};

/// A boot named `id` that started a minute ago, or a minute from now when `later` (an owner written before it, then).
fn boot(id: &str, later: bool) -> crate::boot_session::Boot {
    let minute = Duration::from_secs(60);
    let now = std::time::SystemTime::now();
    crate::boot_session::Boot { id: id.into(), started: if later { now + minute } else { now - minute } }
}

/// What a reboot leaves of a running agent: its owner, the boot it was launched in (none, from an engine that kept
/// none), and its hold's socket with nothing listening on it.
fn left_by_a_reboot(runtime: &Runtime, binding: &Binding, launched_in: Option<&str>) -> PathBuf {
    let owner = NativeOwner { binding: binding.clone(), terminal: terminal(binding), pane: "%999999".into(),
        tty: "/dev/ttys999".into(), hold: true, supervisor: None };
    durable(&runtime.native_path(binding, "owner"), &serde_json::to_vec(&owner).unwrap()).unwrap();
    if let Some(id) = launched_in {
        durable(&runtime.native_path(binding, "boot"), &serde_json::to_vec(id).unwrap()).unwrap();
    }
    let socket = runtime.native_hold_socket(binding);
    drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
    socket
}

async fn resolve(runtime: &Runtime) -> serde_json::Value {
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    let reply = runtime.resolve_wire("w", "one", &item.run, &item.pin, state.epoch).await.unwrap();
    reply["receipt"]["result"].clone()
}

/// With neither the boot it was launched in nor an owner to date it by, a run is not taken for an earlier boot's.
#[tokio::test]
async fn a_run_with_nothing_to_date_it_by_is_not_from_an_earlier_boot() {
    let (_dir, mut runtime, _fake) = three_gates("subdir").await;
    let binding = held_review(&mut runtime).await;
    runtime.seams.boot = Some(boot("this boot", true));
    assert!(!runtime.launched_in_earlier_boot(&binding).unwrap());
}

/// ov-1612's review step: Uncertain after the reboot, it runs again by itself, with no one resolving it.
#[tokio::test]
async fn an_uncertain_review_runs_again_after_a_reboot() {
    let (dir, mut runtime, _fake) = three_gates("subdir").await;
    let binding = held_review(&mut runtime).await;
    let socket = left_by_a_reboot(&runtime, &binding, Some("the boot before"));
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 200).unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.seams.boot = Some(boot("this boot", false));
    for time in 201..260 {
        if at(&runtime.state("w").unwrap().unwrap()).0 == "orchestrator-review" { break; }
        runtime.pump(time).await.unwrap();
    }
    assert_eq!(at(&runtime.state("w").unwrap().unwrap()), ("orchestrator-review".into(), Phase::WaitingReview));
    assert!(!socket.exists(), "the earlier boot's hold socket is gone");
    assert_eq!(std::fs::read_to_string(dir.path().join("reviews")).unwrap(), "claude:sonnet\n", "the review ran again");
}

/// The same leftovers in this boot are a killed hold, and still prove nothing: the step stays Uncertain, and neither
/// the runner nor Resolve settles it (ov-1330).
#[tokio::test]
async fn a_silent_hold_from_this_boot_still_proves_nothing() {
    let (_dir, mut runtime, _fake) = three_gates("subdir").await;
    let binding = held_review(&mut runtime).await;
    let socket = left_by_a_reboot(&runtime, &binding, Some("this boot"));
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 200).unwrap();
    runtime.seams.boot = Some(boot("this boot", false));
    assert!(runtime.reconcile_coding(&binding).await.is_err());
    let result = resolve(&runtime).await;
    assert!(result["Err"].as_str().is_some_and(|why| why.contains("can't be resolved yet")), "{result}");
    for time in 201..210 { runtime.pump(time).await.unwrap(); }
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    assert!(socket.exists());
}

/// ov-1612 again, resolved: Resolve takes an agent's review too, and settles it as the restart would.
#[tokio::test]
async fn resolve_settles_an_uncertain_review_after_a_reboot() {
    let (_dir, mut runtime, _fake) = three_gates("never").await;
    let binding = held_review(&mut runtime).await;
    left_by_a_reboot(&runtime, &binding, Some("the boot before"));
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 200).unwrap();
    runtime.seams.boot = Some(boot("this boot", false));
    assert_eq!(resolve(&runtime).await, serde_json::json!({"Ok": null}));
    assert!(runtime.native_path(&binding, "settled").exists());
    runtime.pump(201).await.unwrap();
    assert_ne!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
}

/// `workflow cancel` after the reboot ends the run, instead of an Uncertain cancellation receipt.
#[tokio::test]
async fn a_cancel_ends_after_a_reboot() {
    let (_dir, mut runtime, _fake) = three_gates("never").await;
    let binding = held_review(&mut runtime).await;
    left_by_a_reboot(&runtime, &binding, Some("the boot before"));
    runtime.seams.boot = Some(boot("this boot", false));
    let state = runtime.state("w").unwrap().unwrap();
    assert!(runtime.submit_now(&runtime.controller(), Request { id: "cancel".into(), workspace: "w".into(),
        expected_revision: state.revision, sequence: 2,
        command: Command::Cancel { item: "one".into(), reason: None } }, 200).unwrap().result.is_ok());
    runtime.pump(201).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Cancelled);
}

/// ov-1618 and ov-1619's build steps, launched by an engine that kept no boot: their owner was written before this
/// boot started. The step settles, and Resolve has nothing left to refuse.
#[tokio::test]
async fn an_uncertain_build_from_before_the_boot_settles() {
    let (_dir, mut runtime, _fake) = super::tests::native("pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let socket = left_by_a_reboot(&runtime, &binding, None);
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    runtime.seams.boot = Some(boot("this boot", false));
    assert!(runtime.reconcile_coding(&binding).await.is_err(), "an owner written in this boot proves nothing");
    assert!(socket.exists());
    runtime.seams.boot = Some(boot("this boot", true));
    assert_eq!(resolve(&runtime).await, serde_json::json!({"Ok": null}));
    assert!(!socket.exists(), "the earlier boot's hold socket is gone");
    assert_ne!(runtime.reconcile_coding(&binding).await.unwrap(), Outcome::Uncertain);
}
