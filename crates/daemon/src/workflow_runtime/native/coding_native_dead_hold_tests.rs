//! ov-1734: ov-1707 sat Uncertain with no process of its run or its hold left, and neither Resolve nor Cancel could
//! close it. Here a hold is killed. It is the fake's: `tmux_runner::contract` proves that a killed real one leaves what
//! this reads. With nothing left the run is resolved or cancelled; with something left the
//! refusal names the hold and what it waits for.
use super::*;
use crate::pane_runner::PaneRunner;
use super::super::{coding_tests::admitted, gate_tests::{three_gates, held_review}, tests::enqueue};
use super::tests::{idles, kill_hold, leaves_a_stray, owned_by};
use std::sync::{Arc, atomic::{AtomicI32, Ordering}};

async fn resolve(runtime: &Runtime) -> serde_json::Value {
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    runtime.resolve_wire("w", "one", &item.run, &item.pin, state.epoch).await.unwrap()["receipt"]["result"].clone()
}

async fn uncertain_build() -> (tempfile::TempDir, Runtime, super::tests::Fake, Binding) {
    let (dir, mut runtime, fake) = super::tests::native("pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    (dir, runtime, fake, binding)
}

#[tokio::test]
async fn resolve_closes_a_build_whose_hold_was_killed_and_left_nothing() {
    let (_dir, mut runtime, fake, binding) = uncertain_build().await;
    let (runner, pane, _) = owned_by(&runtime, &fake, &binding, true, idles).await;
    let agent = runner.group(&pane).await.unwrap();
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    kill_hold(&runner, &pane).await;
    assert!(fake.gone(agent), "the hangup of its terminal ended the agent");
    let socket = runtime.native_hold_socket(&binding);
    assert!(socket.exists(), "a killed hold leaves its socket");
    assert_eq!(resolve(&runtime).await, serde_json::json!({"Ok": null}));
    assert!(!socket.exists());
    runtime.pump(4).await.unwrap();
    assert_ne!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
}

/// What the agent started outside its group outlives the hold. Resolve waits for it and names both, then closes the
/// run once it has gone.
#[tokio::test]
async fn resolve_names_the_hold_and_waits_for_what_it_left() {
    let (_dir, runtime, fake, binding) = uncertain_build().await;
    let left = Arc::new(AtomicI32::new(0));
    let (runner, pane, _) = owned_by(&runtime, &fake, &binding, true, leaves_a_stray(left.clone(), idles)).await;
    let left = left.load(Ordering::SeqCst);
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    let hold = kill_hold(&runner, &pane).await;
    let socket = runtime.native_hold_socket(&binding);
    let why = resolve(&runtime).await["Err"].as_str().expect("something is still running").to_owned();
    assert!(why.contains("can't be resolved yet"), "{why}");
    assert!(why.contains(&format!("its hold (PID {hold}, socket {})", socket.display())), "{why}");
    assert!(why.contains(&format!("(PID {left})")), "{why}");
    assert_eq!(why.matches("(PID ").count(), 2, "{why}");
    assert!(!fake.gone(left), "the runner signalled nothing");
    assert!(socket.exists());
    runner.kill(left, libc::SIGKILL);
    assert_eq!(resolve(&runtime).await, serde_json::json!({"Ok": null}));
    assert!(!socket.exists());
}

#[tokio::test]
async fn a_cancel_ends_a_run_whose_hold_was_killed() {
    let (_dir, mut runtime, fake) = three_gates("never").await;
    let binding = held_review(&mut runtime).await;
    let (runner, pane, _) = owned_by(&runtime, &fake, &binding, true, idles).await;
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 200).unwrap();
    kill_hold(&runner, &pane).await;
    let state = runtime.state("w").unwrap().unwrap();
    assert!(runtime.submit_now(&runtime.controller(), Request { id: "cancel".into(), workspace: "w".into(),
        expected_revision: state.revision, sequence: 2,
        command: Command::Cancel { item: "one".into(), reason: None } }, 200).unwrap().result.is_ok());
    runtime.pump(201).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Cancelled);
}
