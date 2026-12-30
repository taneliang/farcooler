//! ov-2235: a composed message waiting in claude's box for its Enter is no
//! leftover, whichever run of the runner put it there, and nothing that looks
//! for leftovers takes its box.

use super::super::super::super::leftover::{Out, Refused};
use super::*;

/// `run` ends without ever waiting: it read no process and no screen.
async fn at_once<T>(run: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::ZERO, run).await.expect("it read the pane")
}

/// Restarted, and not yet at the first pump, which picks the wait up: the
/// message is neither taken out nor called a draft, a send meanwhile is held
/// behind it, and both go, in order.
#[tokio::test]
async fn a_wait_not_yet_picked_up_after_a_restart_is_no_leftover() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    stopped(&b, &clock).await;
    b.watcher.forget_boxes_for_tests();
    assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "the paste is kept");
    si.show("shells").await;
    {
        let _typing = b.watcher.typing(agent.id).await;
        assert_eq!(b.watcher.take_out(&agent).await, Out::Later);
    }
    b.watcher.pump_leftovers().await;
    assert_eq!(compose_promptly(&b, &agent, "and then?").await.expect("held"), Turn::During);
    assert!(b.svc.store.holds_compose(agent.id).unwrap(), "held behind the one in the box");
    assert_eq!(b.svc.store.compose_waits().unwrap().len(), 1);
    assert!(!si.log().contains("CLEARROW") && enters(&si).is_empty(), "{}", si.log());

    b.watcher.spawn_pumps();
    run_until(&clock, RETRY, || format!("sent: {}", si.log()), || si.log().contains("SUBMIT and then?")).await;
    assert_eq!(si.submitted(), ["what did they find", "and then?"], "{}", si.log());
    assert!(!si.log().contains("CLEARROW"), "{}", si.log());
}

/// The wait never waits for its box, and one read that finds it taken starts
/// its count of idle reads again. So a tick, or a queued notice's gate, that
/// held it for slow reads each second kept the Enter from ever going.
#[tokio::test]
async fn looking_for_leftovers_never_takes_a_waiting_messages_box() {
    let b = board().await;
    let (clock, agent, si) = waiting_on(&b, "shells-busy").await;
    at_once(b.watcher.pump_leftovers()).await;
    assert!(matches!(at_once(b.watcher.proven_past_leftover(&agent)).await, Err(Refused::Own)));

    // Known from the store alone too.
    stopped(&b, &clock).await;
    at_once(b.watcher.pump_leftovers()).await;
    assert!(matches!(at_once(b.watcher.proven_past_leftover(&agent)).await, Err(Refused::Own)));

    // A tick before every read of the wait's.
    b.watcher.spawn_pumps();
    si.show("shells").await;
    for _ in 0..200 {
        if si.log().contains("SUBMIT what did they find") {
            return;
        }
        at_once(b.watcher.pump_leftovers()).await;
        wait_tick(&b, &clock, agent.id, SLOW).await;
    }
    panic!("never entered: {}", si.log());
}
