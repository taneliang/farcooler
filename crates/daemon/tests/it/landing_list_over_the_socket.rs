//! `landing.list` (ov-1765) as a client meets it: over a real socket, through the real dispatch
//! table and scope check. Landings come newest first, a page at a time, each with its steps,
//! commits and version, and a page is far under 64 KB.

use crate::in_process;

use farcooler_protocol::capability::LANDING_LIST;
use farcooler_protocol::v1::{self as pb, Scope, request as payload, result};
use farcooler_store::testing::seed_landing_groups;
use farcooler_transport::request;
use in_process::*;
use uuid::Uuid;

async fn page(link: &mut Link, workspace: Uuid, before: Option<String>, limit: u32) -> pb::LandingList {
    let mut r = request("landing.list");
    r.required_capabilities = vec![LANDING_LIST.into()];
    r.payload = Some(payload::Payload::LandingList(pb::LandingListRequest {
        workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()), limit, before,
    }));
    match link.call(r).await.expect("landing.list").value.expect("a value") {
        result::Value::LandingList(l) => l,
        other => panic!("wrong result: {other:?}"),
    }
}

#[tokio::test]
async fn landings_page_newest_first_with_steps_commits_and_version() {
    let h = start_legacy(Scope::Read).await;
    let repo = a_repository(&h);
    let tasks = seed_landing_groups(&h.service.store, repo.workspace, 5);
    let mut link = connect(&h).await;

    let first = page(&mut link, repo.workspace, None, 2).await;
    let since: Vec<_> = first.landings.iter().map(|e| e.landing.as_ref().unwrap().state_since).collect();
    // The page of two, then the older ones still open, as many again at most (ov-1759).
    assert_eq!(since, [104, 103, 102, 101], "newest first");
    let entry = &first.landings[0];
    assert!(entry.version >= 1);
    assert_eq!(entry.steps.len(), 5, "its steps");
    assert_eq!(entry.commits.len(), 1, "its commit");
    assert_eq!(entry.commits[0].key, tasks[4].key);
    assert_eq!(entry.commits[0].title, tasks[4].title);
    assert!(prost::Message::encoded_len(&first) < 64 * 1024);

    // The cursor is the page's own: the next page names the open ones again, in their place.
    let second = page(&mut link, repo.workspace, first.next_before.clone(), 2).await;
    let since: Vec<_> = second.landings.iter().map(|e| e.landing.as_ref().unwrap().state_since).collect();
    assert_eq!(since, [102, 101]);
    let last = page(&mut link, repo.workspace, second.next_before.clone(), 2).await;
    assert_eq!(last.landings.len(), 1);
    assert!(last.next_before.is_none(), "the end");
}
