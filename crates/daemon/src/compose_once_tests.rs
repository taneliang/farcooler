use super::*;
use crate::watch::answer_wake::route::{pasting, watched};

fn store() -> (tempfile::TempDir, Arc<Store>) {
    let dir = tempfile::tempdir().expect("a folder");
    let store = Arc::new(Store::open(dir.path().join("s.db")).expect("a store"));
    (dir, store)
}

async fn go(map: &Map, store: &Arc<Store>, key: &str) -> Ticket {
    match claim_in(map, store, "phone", key, Uuid::nil(), "hello").await.expect("claimed") {
        Claim::Go(ticket) => ticket,
        Claim::Had(_) => panic!("nothing had it yet"),
    }
}

async fn had(map: &Map, store: &Arc<Store>, key: &str) -> Result<bool, DomainError> {
    match claim_in(map, store, "phone", key, Uuid::nil(), "hello").await.expect("claimed") {
        Claim::Had(came) => came,
        Claim::Go(_) => panic!("typed twice"),
    }
}

#[tokio::test]
async fn a_message_that_arrived_is_answered_again_and_never_typed_again() {
    let ((_dir, store), map) = (store(), Map::default());
    go(&map, &store, "k").await.came_to(&Ok(true));
    assert!(had(&map, &store, "k").await.expect("the first answer"));
}

#[tokio::test]
async fn a_resend_waits_for_the_try_still_typing() {
    let ((_dir, store), map) = (store(), Map::default());
    let ticket = go(&map, &store, "k").await;
    let waiting = tokio::spawn({
        let (map, store) = (map.clone(), store.clone());
        async move { had(&map, &store, "k").await }
    });
    tokio::task::yield_now().await;
    assert!(!waiting.is_finished());
    ticket.came_to(&Ok(false));
    assert!(!waiting.await.expect("answered").expect("taken"));
}

#[tokio::test]
async fn a_refusal_that_typed_nothing_is_a_new_try() {
    let ((_dir, store), map) = (store(), Map::default());
    go(&map, &store, "k").await.came_to(&Err(DomainError::NotFound));
    go(&map, &store, "k").await.came_to(&Ok(false));
}

#[tokio::test]
async fn a_try_that_may_have_typed_is_not_typed_again() {
    let ((_dir, store), map) = (store(), Map::default());
    go(&map, &store, "timed-out").await.came_to(&Err(DomainError::TmuxTimedOut));
    drop(go(&map, &store, "dropped").await);
    for key in ["timed-out", "dropped"] {
        assert!(matches!(had(&map, &store, key).await, Err(DomainError::Conflict { what: "unconfirmed" })));
    }
}

#[tokio::test]
async fn a_refusal_after_a_paste_is_not_typed_again() {
    let ((_dir, store), map) = (store(), Map::default());
    for what in ["paste_left", "left_at_shell", "process_unreadable"] {
        go(&map, &store, what).await.came_to(&Err(DomainError::Conflict { what }));
        assert!(matches!(had(&map, &store, what).await, Err(DomainError::Conflict { what: "unconfirmed" })), "{what}");
    }
    // Any other refusal too, once a paste went in: a pane gone mid-read.
    let ticket = go(&map, &store, "gone").await;
    watched(async {
        pasting();
        ticket.came_to(&Err(DomainError::NotFound));
    })
    .await;
    assert!(matches!(had(&map, &store, "gone").await, Err(DomainError::Conflict { what: "unconfirmed" })));
    // `busy` after `codex queue` started, which marks the send as a paste does.
    let ticket = go(&map, &store, "queued").await;
    watched(async {
        pasting();
        ticket.came_to(&Err(DomainError::Conflict { what: "busy" }));
    })
    .await;
    assert!(matches!(had(&map, &store, "queued").await, Err(DomainError::Conflict { what: "unconfirmed" })));
    // The same refusal with nothing pasted is a new try.
    let ticket = go(&map, &store, "before").await;
    watched(async { ticket.came_to(&Err(DomainError::NotFound)) }).await;
    go(&map, &store, "before").await.came_to(&Ok(false));
}

#[tokio::test]
async fn a_key_from_before_a_restart_is_not_typed_again() {
    let ((_dir, store), map) = (store(), Map::default());
    go(&map, &store, "k").await.came_to(&Ok(false));
    // What a new process holds: nothing but the store's row.
    assert!(matches!(had(&Map::default(), &store, "k").await, Err(DomainError::Conflict { what: "unconfirmed" })));
}

#[tokio::test]
async fn a_key_names_one_message() {
    let ((_dir, store), map) = (store(), Map::default());
    go(&map, &store, "k").await.came_to(&Ok(false));
    assert!(claim_in(&map, &store, "phone", "k", Uuid::nil(), "other words").await.is_err());
    // Another device's same key is its own.
    assert!(matches!(claim_in(&map, &store, "mac", "k", Uuid::nil(), "hello").await, Ok(Claim::Go(_))));
}

#[tokio::test]
async fn a_key_over_a_day_old_is_let_go() {
    let ((_dir, store), map) = (store(), Map::default());
    store.check_idempotency("compose:phone:old", Uuid::nil(), "h", 0).expect("an old key");
    go(&map, &store, "k").await.came_to(&Ok(false));
    assert!(store.get_idempotency("compose:phone:old", Uuid::nil()).expect("read").is_none());
    assert!(store.get_idempotency("compose:phone:k", Uuid::nil()).expect("read").is_some());
}
