use std::sync::Arc;

use farcooler_daemon::{rpc::RpcFactory, service::Service, watch::Watcher};
use farcooler_protocol::v1::{Scope, request, response};
use farcooler_transport::{ClientError, Handler, Peer};

use super::*;

fn id(n: u8) -> bytes::Bytes {
    bytes::Bytes::copy_from_slice(&[n; 16])
}

fn repository(n: u8, name: &str) -> pb::Repository {
    pb::Repository { id: id(n), display_name: name.into(), ..Default::default() }
}

fn workspace(n: u8, repository: u8, name: &str, prefix: &str) -> pb::Workspace {
    pb::Workspace {
        id: id(n),
        repository_id: id(repository),
        name: name.into(),
        task_prefix: prefix.into(),
        is_main: name == "Main",
        ..Default::default()
    }
}

/// Two repositories, each with a Main and a Billing.
fn two_repositories() -> (Vec<pb::Repository>, Vec<pb::Workspace>) {
    (
        vec![repository(1, "api"), repository(2, "web")],
        vec![
            workspace(0x11, 1, "Main", "api"),
            workspace(0x12, 1, "Billing", "bil"),
            workspace(0x21, 2, "Main", "web"),
            workspace(0xfc, 2, "Billing", "wbil"),
        ],
    )
}

#[test]
fn a_workspace_is_found_by_name_prefix_short_id_or_uuid() {
    let (repositories, all) = two_repositories();
    let find = |repo, env, given: &str| find_workspace(&all, &repositories, repo, env, given).map(|w| w.id[0]);
    assert_eq!(find(Some("api"), None, "billing"), Ok(0x12));
    assert_eq!(find(None, None, "WBIL"), Ok(0xfc));
    assert_eq!(find(None, None, "21212121"), Ok(0x21));
    assert_eq!(find(None, None, &uuid_of(&id(0x21)).to_string()), Ok(0x21));
    let refused = find(None, None, "Billing").unwrap_err();
    assert!(refused.contains("in api") && refused.contains("in web") && refused.contains("--repo"), "{refused}");
    assert!(find(None, None, "Payments").is_err());
}

#[test]
fn a_name_is_looked_for_in_the_panes_repository_and_a_prefix_on_the_whole_runner() {
    let (repositories, all) = two_repositories();
    let web = Some(uuid_of(&id(0x21)));
    let find = |repo, env, given: &str| find_workspace(&all, &repositories, repo, env, given).map(|w| w.id[0]);
    assert_eq!(find(None, web, "Billing"), Ok(0xfc));
    assert_eq!(find(None, web, "main"), Ok(0x21));
    // Unique on the runner, so found from a pane in the other repository.
    assert_eq!(find(None, web, "bil"), Ok(0x12));
    assert_eq!(find(None, web, &uuid_of(&id(0x12)).to_string()), Ok(0x12));
    // `--repo` beats the pane, and holds every form to it.
    assert_eq!(find(Some("api"), web, "Main"), Ok(0x11));
    assert!(find(Some("api"), web, "wbil").is_err());
    // A pane whose workspace is gone is no hint at all.
    assert_eq!(scope(&all, &repositories, None, Some(Uuid::from_u128(9))).unwrap().len(), 4);
    // One repository needs no hint.
    let one = find_workspace(&all[..2], &repositories[..1], None, None, "Billing").unwrap();
    assert_eq!(one.id, id(0x12));
}

/// `fc` ends a workspace's UUID here and is nobody's prefix.
#[test]
fn a_word_too_short_to_be_a_short_id_picks_nothing() {
    let (repositories, all) = two_repositories();
    assert!(find_workspace(&all, &repositories, None, None, "fc").is_err());
    assert!(find_workspace(&all, &repositories, None, None, "cfcfcfc").is_err());
    assert!(find_workspace(&all, &repositories, None, None, "").is_err());
    let trees = [worktree(0xfc, "one", "a")];
    assert!(matches!(find_worktree(&trees, "fc"), Err(Unresolved::Missing(_))));
    assert_eq!(find_worktree(&trees, "fcfcfcfc").unwrap().id, id(0xfc));
}

#[test]
fn a_word_that_is_a_prefix_and_another_workspaces_name_is_refused() {
    let (repositories, mut all) = two_repositories();
    all[0].name = "bil".into();
    let said = find_workspace(&all, &repositories, None, None, "bil").unwrap_err();
    assert!(said.contains("bil (api, in api)") && said.contains("Billing (bil, in api)"), "{said}");
    // One workspace that is both is no clash.
    all[0].name = "Main".into();
    all[1].name = "bil".into();
    assert_eq!(find_workspace(&all, &repositories, None, None, "bil").unwrap().id, id(0x12));
}

#[test]
fn a_former_prefix_finds_its_workspace_until_another_takes_it() {
    let (repositories, mut all) = two_repositories();
    all[1].former_prefixes = vec!["pay".into()];
    assert_eq!(find_workspace(&all, &repositories, None, None, "PAY").unwrap().id, id(0x12));
    all[2].task_prefix = "pay".into();
    assert_eq!(find_workspace(&all, &repositories, None, None, "pay").unwrap().id, id(0x21));
}

fn worktree(n: u8, name: &str, branch: &str) -> pb::Worktree {
    pb::Worktree { id: id(n), task_name: name.into(), branch: branch.into(), ..Default::default() }
}

#[test]
fn a_worktree_is_found_by_name_short_id_or_uuid_and_a_shared_name_is_refused() {
    let trees = [worktree(1, "ov-1", "a"), worktree(2, "Docs", "b"), worktree(3, "twin", "c"), worktree(4, "twin", "d"), worktree(5, "01010101", "e")];
    let find = |word: &str| find_worktree(&trees, word).map(|w| w.id[0]).map_err(|e| e.to_string());
    assert_eq!(find("ov-1"), Ok(1));
    assert_eq!(find("docs"), Ok(2));
    assert_eq!(find("02020202"), Ok(2));
    assert_eq!(find(&uuid_of(&id(3)).to_string()), Ok(3));
    assert_eq!(find("01010101"), Ok(5), "a name before a short ID");
    let said = find("twin").unwrap_err();
    assert!(said.contains("03030303 (c)") && said.contains("04040404 (d)"), "{said}");
    assert!(matches!(find_worktree(&trees, "gone"), Err(Unresolved::Missing(_))), "typed, so --json says not-found");
}

/// No worktree command resolves one by its ID alone: each goes through
/// `find_worktree` (decision 8).
#[test]
fn no_command_finds_a_worktree_by_its_id_alone() {
    for (file, source) in [("main.rs", include_str!("main.rs")), ("tasks.rs", include_str!("tasks.rs")), ("workspaces.rs", include_str!("workspaces.rs"))] {
        let by_id = source.lines().filter(|l| l.contains("resolve(") && l.contains("\"worktree\")")).collect::<Vec<_>>();
        assert!(by_id.is_empty(), "{file}: {by_id:?}");
    }
}

// ---- workflow's workspace and ticket, against a real runner ----

struct Runner {
    rpc: RpcFactory,
    /// A key the ticket with this other key used to have.
    former: Option<(String, String)>,
    methods: Vec<String>,
}

impl DispatchLink for Runner {
    fn capabilities(&self) -> Vec<String> {
        vec![
            farcooler_protocol::capability::WORKFLOW_COMMANDS.into(),
            farcooler_protocol::capability::WORKSTREAMS.into(),
        ]
    }
    async fn call(&mut self, mut req: pb::Request) -> Result<pb::Result, ClientError> {
        self.methods.push(req.method.clone());
        if let (Some(request::Payload::TaskGetByKey(asked)), Some((old, new))) = (&mut req.payload, &self.former)
            && asked.key == *old
        {
            asked.key = new.clone();
        }
        match self.rpc.handle(req).await.outcome {
            Some(response::Outcome::Result(reply)) => Ok(reply),
            other => panic!("refused: {other:?}"),
        }
    }
    async fn pause(&mut self, _: std::time::Duration) {}
}

#[tokio::test]
async fn a_workflow_command_finds_its_workspace_and_ticket_as_task_does() {
    let dir = tempfile::tempdir().unwrap();
    let service = Arc::new(Service::open_in(dir.path().join("home")).await.unwrap());
    let root = service.store.create_repository_root(service.host_id, "/fixture", 0).unwrap();
    let repo = service.store.create_repository(service.host_id, root.id, "fixture", "/fixture/.git", "").unwrap();
    let main = service.store.ensure_main_workspace(repo.id).unwrap();
    let billing = service.store.create_workspace(repo.id, "Billing", "bil").unwrap();
    let billing = service.store.set_workspace_prefix(billing.id, billing.resource_version, "pay").unwrap();
    let ticket = service.store.create_task(billing.id, "a ticket", farcooler_store::models::Actor::User).unwrap();
    service.start_workflows().unwrap();
    let mut link = Runner {
        rpc: RpcFactory::new(
            service.clone(),
            Watcher::new(service.clone()),
            Arc::new(tokio::sync::Notify::new()),
            Peer { client_id: None, scope: Scope::Control },
        ),
        former: Some(("-3".into(), ticket.key.clone())),
        methods: Vec::new(),
    };

    let short = billing.id.simple().to_string()[24..].to_string();
    for word in ["Billing", "billing", "pay", "PAY", "bil", &short] {
        assert_eq!(workflow_workspace(&mut link, word, None).await.unwrap(), billing.id, "{word}");
    }
    assert_eq!(workflow_workspace(&mut link, "main", None).await.unwrap(), main.id);
    assert!(workflow_workspace(&mut link, "nothing", None).await.is_err());
    link.methods.clear();
    let full = billing.id.to_string();
    assert_eq!(workflow_workspace(&mut link, &full, None).await.unwrap(), billing.id);
    assert!(link.methods.is_empty(), "a full UUID reads nothing");

    let short = ticket.id.simple().to_string()[24..].to_string();
    let full = ticket.id.to_string();
    let upper = ticket.key.to_uppercase();
    for word in [ticket.key.as_str(), &upper, "-3", &short, &full] {
        assert_eq!(workflow_item(&mut link, billing.id, word).await.unwrap(), ticket.key, "{word}");
    }
    // A landing group is no ticket: its name goes as it was typed.
    assert_eq!(workflow_item(&mut link, billing.id, "group:Land-1").await.unwrap(), "group:Land-1");

    // The command, whole: every name is gone by the time it is sent.
    use clap::Parser;
    let parsed = crate::Cli::try_parse_from(["farcooler", "workflow", "history", "pay", "items", "--item", &upper]).unwrap();
    let crate::Command::Workflow(mut cmd) = parsed.command else { panic!("a workflow command") };
    assert!(cmd.clone().action().is_err(), "a name is never sent as one");
    assert_eq!(cmd.find(&mut link, None).await.unwrap(), billing.id);
    let (workspace, action) = cmd.action().unwrap();
    assert_eq!(workspace, billing.id);
    let farcooler_protocol::workflow_commands::Action::History { item, .. } = action else { panic!("history") };
    assert_eq!(item, Some(ticket.key));
}
