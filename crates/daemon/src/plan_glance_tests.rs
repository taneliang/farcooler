//! The runner's Needs You count (ov-310 review M1).

use farcooler_store::models::Actor;
use farcooler_store::plan::{NewTheme, ThemeUpdate};

/// The runner counts a theme's ask, as each board does.
#[tokio::test]
async fn the_runner_counts_a_themes_ask() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let main = svc.store.ensure_main_workspace(repo).unwrap();
    let new = NewTheme { name: "Visual language".into(), outcome: "One look".into() };
    let asking = svc.store.create_theme(main.id, &new, &[], Actor::Manager).unwrap();
    let watcher = crate::watch::Watcher::new(svc.clone());
    assert_eq!(watcher.needs_you_count().await, Some(0));
    let ask = ThemeUpdate { owner_ask: Some("Pick the accent".into()), ..ThemeUpdate::default() };
    svc.store.update_theme(asking.id, &ask, Actor::Manager).unwrap();
    assert_eq!(watcher.needs_you_count().await, Some(1));
}
