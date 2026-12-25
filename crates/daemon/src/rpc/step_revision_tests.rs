//! A revision an engine step sends reaches git as a commit's name or not at all (ov-2140). That git runs in the daemon, as
//! the owner and outside the step's view, so `--output=<file>` in its place would write a file the view keeps from the step.
use std::sync::Arc;

use farcooler_protocol::v1::{self as pb, Request, Scope, request, response, result};
use farcooler_transport::{Handler, Peer};

use crate::rpc::RpcFactory;

#[tokio::test]
async fn a_step_names_a_commit_and_never_an_option_of_gits() {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    crate::reconcile::repository(&svc, repo).await.unwrap();
    let checkout = svc.store.list_worktrees_for_repository(repo).unwrap().into_iter().find(|w| w.is_main_checkout).unwrap();
    let tree = std::path::PathBuf::from(&checkout.worktree_path);
    std::fs::write(tree.join("a"), "x\n").unwrap();
    for args in [&["add", "a"][..], &["commit", "-q", "-m", "a"]] { assert!(crate::git::git(&tree, args).await.unwrap().ok); }
    let head = crate::git::git(&tree, &["rev-parse", "HEAD"]).await.unwrap().stdout.trim().to_owned();
    let step = RpcFactory::new(svc.clone(), crate::watch::Watcher::new(svc.clone()), Arc::new(tokio::sync::Notify::new()),
        Peer { client_id: None, scope: Scope::HostAdmin }).held_to_a_step();
    let worktree_id = crate::wire::id_bytes(checkout.id);
    let files = |sha: &str| Request { method: "changes.commit_files".into(),
        payload: Some(request::Payload::CommitFilesRequest(pb::CommitFilesRequest { worktree_id: worktree_id.clone(), sha: sha.into() })), ..Default::default() };
    let base = |name: &str| Request { method: "changes.set_base".into(),
        payload: Some(request::Payload::ChangesSetBase(pb::ChangesSetBase { worktree_id: worktree_id.clone(), base_ref: name.into() })), ..Default::default() };

    let written = dir.path().join("written");
    let option = format!("--output={}", written.display());
    for (asked, what) in [(files(&option), "sha"), (files("main"), "sha"), (base(&option), "base_ref"), (base("-p"), "base_ref")] {
        let answer = step.handle(asked).await;
        let Some(response::Outcome::Error(error)) = &answer.outcome else { panic!("{what}: {answer:?}") };
        assert_eq!((error.code, error.what.as_str()), (pb::ErrorCode::InvalidArgument as i32, what), "{answer:?}");
    }
    assert!(!written.exists());
    assert_eq!(svc.store.review_base(checkout.id).unwrap(), None);

    let answer = step.handle(files(&head)).await;
    let Some(response::Outcome::Result(pb::Result { value: Some(result::Value::FileChangeList(list)), .. })) = answer.outcome else { panic!("{:?}", answer.outcome) };
    assert_eq!(list.items.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["a"]);
}
