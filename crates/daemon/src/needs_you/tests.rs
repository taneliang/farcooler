//! `needs_you.rs`'s own tests, in a sibling file to keep it inside its size budget.
use super::*;
use crate::people::Person;
use farcooler_protocol::v1::TerminalIntent;
use farcooler_store::models::{Actor, NoteKind, PaneMode, TerminalRole};
use std::time::Duration;

const MINUTE: i64 = 60_000;

/// A fixed "now", so every age below is exact.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(2_000_000_000)
}

fn ago(ms: i64) -> i64 {
    millis(now()) - ms
}

fn ago_time(ms: i64) -> SystemTime {
    now() - Duration::from_millis(ms as u64)
}

struct Fleet {
    inputs: Inputs,
    worktree: Uuid,
    workspace: Uuid,
    repository: Uuid,
}

impl Fleet {
    fn new() -> Self {
        let repository = Uuid::now_v7();
        let workspace = Uuid::now_v7();
        let mut inputs = Inputs::default();
        inputs.workspaces.insert(workspace, "Billing".into());
        let mut fleet = Fleet { inputs, worktree: Uuid::nil(), workspace, repository };
        fleet.worktree = fleet.a_worktree(Some(workspace), false);
        fleet
    }

    fn a_worktree(&mut self, owner: Option<Uuid>, hidden: bool) -> Uuid {
        let id = Uuid::now_v7();
        self.inputs.worktrees.insert(
            id,
            WorktreeFacts {
                worktree: models::Worktree {
                    id,
                    repository_id: self.repository,
                    branch: "fc-3-webhooks".into(),
                    worktree_path: "/fixture/probe/fc-3-webhooks".into(),
                    hidden,
                    creation_failed: false,
                    is_main_checkout: false,
                    worktree_missing: false,
                    ordinal: 0,
                    resource_version: 1,
                    workspace_id: owner,
                    claim_source: None,
                },
                counts: Some((18, 40)),
            },
        );
        id
    }

    fn a_terminal(&mut self, worktree: Uuid, role: TerminalRole, task: Option<Uuid>) -> Uuid {
        let id = Uuid::now_v7();
        self.inputs.terminals.push(models::Terminal {
            id,
            worktree_id: worktree,
            title: "Terminal 3".into(),
            command_preset: "claude".into(),
            intent: TerminalIntent::Running,
            runtime_confirmed: true,
            exit_code: None,
            exit_signal: None,
            lease_generation: 0,
            epoch: 0,
            columns: 80,
            rows: 24,
            resource_version: 1,
            pane_mode: PaneMode::Terminal,
            agent_session_id: None,
            task_id: task,
            workspace_id: None,
            role,
            split_of: None,
            split_of_orchestrator: None,
            web_url: None,
        });
        if let Some(task) = task.filter(|_| role != TerminalRole::Orchestrator) {
            self.inputs.task_of.insert(id, task);
        }
        self.observe(id, AgentActivity::Working, 0);
        id
    }

    /// What `gather` computes for a live non-orchestrator agent: its task.
    fn works_for(&mut self, terminal: Uuid, task: Uuid) {
        self.inputs.task_of.insert(terminal, task);
    }

    fn agent(&mut self, task: Option<Uuid>) -> Uuid {
        self.a_terminal(self.worktree, TerminalRole::Agent, task)
    }

    fn observe(&mut self, terminal: Uuid, activity: AgentActivity, since_ago: i64) {
        let o = self.inputs.observed.entry(terminal).or_default();
        o.activity = activity;
        o.state_since = ago(since_ago);
        o.command = "claude".into();
    }

    fn task(&mut self, status: TaskStatus, since_ago: i64) -> Uuid {
        let id = Uuid::now_v7();
        self.inputs.tasks.push(models::Task {
            id,
            key: format!("bil-{}", self.inputs.tasks.len() + 1),
            repository_id: self.repository,
            workspace_id: self.workspace,
            title: "Invoice PDF export".into(),
            status,
            status_since: ago(since_ago),
            intent: String::new(),
            acceptance: vec![],
            constraints: vec![],
            worktree_id: Some(self.worktree),
            labels: vec![],
            resource_version: 1,
            created_at: 0,
            updated_at: 0,
            wait: None,
        });
        id
    }

    fn note(&mut self, task: Uuid, kind: NoteKind, body: &str, extra: serde_json::Value, at_ago: i64) {
        self.inputs.notes.entry(task).or_default().push(models::TaskNote {
            id: Uuid::now_v7(),
            task_id: task,
            kind,
            // An answer is the person's, unless a test says otherwise, and a run's stop is asked by the engine.
            actor: if kind == NoteKind::Answer { Actor::User } else if extra.get("stop").is_some() { Actor::Runner } else { Actor::Manager },
            at: ago(at_ago),
            body: body.into(),
            extra,
            supersedes: None,
        });
    }

    /// A claude hook ask held and offered on `terminal`.
    fn hook_ask(&mut self, terminal: Uuid, allow: &str, since_ago: i64) -> String {
        let id = format!("{}{}", crate::hook_asks::HOOK_ASK_PREFIX, Uuid::now_v7());
        let at = ago_time(since_ago);
        self.inputs.hook_asks.retain(|(t, _, _)| *t != terminal);
        self.inputs.hook_asks.push((terminal, id.clone(), at));
        self.inputs.permissions.insert(
            terminal,
            (
                id.clone(),
                vec![
                    PermissionOption { id: "allow".into(), name: allow.into(), kind: "allow_once".into() },
                    PermissionOption { id: "deny".into(), name: "Deny".into(), kind: "reject_once".into() },
                ],
                at,
            ),
        );
        self.observe(terminal, AgentActivity::Blocked, since_ago);
        id
    }

    fn items(&self) -> Vec<pb::NeedsYouItem> {
        assemble(&self.inputs, now())
    }
}

fn kinds(items: &[pb::NeedsYouItem]) -> Vec<NeedsYouKind> {
    items.iter().map(|i| i.kind()).collect()
}

#[test]
fn an_uncertain_step_and_its_board_card_make_one_needs_you_item() {
    let mut fleet = Fleet::new();
    fleet.task(TaskStatus::NeedsDecision, 5_000);
    let ticket = fleet.inputs.tasks[0].key.clone();
    let finding = format!("The runner checked {ticket}. Its build may still be running.");
    fleet.inputs.engine_stuck.push(crate::engine_stuck::Stuck {
        workspace: fleet.workspace.to_string(), item: ticket.clone(), since_ms: ago(1_000), question: finding.clone(),
    });
    let items = assemble(&fleet.inputs, now());
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind(), NeedsYouKind::Blocked);
    assert_eq!(items[0].detail.as_deref(), Some(ticket.as_str()));
    assert_eq!(items[0].question, finding);
}

#[test]
fn a_card_stopped_at_a_providers_limit_asks_nothing_of_its_own() {
    // Its provider's one item speaks for it (ov-1515). A question somebody asked on it is still theirs.
    let mut fleet = Fleet::new();
    let quiet = fleet.task(TaskStatus::NeedsDecision, 5 * MINUTE);
    let asked = fleet.task(TaskStatus::NeedsDecision, 5 * MINUTE);
    fleet.note(asked, NoteKind::Question, "Which PDF library?", serde_json::json!({}), 5 * MINUTE);
    // The engine's own wait line for the stop (ov-1977) is the provider item's to say.
    let stopped = fleet.task(TaskStatus::NeedsDecision, 5 * MINUTE);
    fleet.note(stopped, NoteKind::Question, "The run failed at build.",
        serde_json::json!({ "decider": "owner", "options": ["Retry"], "stop": "run:1" }), 5 * MINUTE);
    fleet.inputs.at_limit.extend([quiet, asked, stopped]);
    let items = fleet.items();
    assert_eq!(items.len(), 1, "{items:#?}");
    assert_eq!(items[0].question, "Which PDF library?");
}

#[test]
fn a_task_with_a_held_ask_and_a_decision_is_one_ask_item_with_decision_in_also() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, 5 * MINUTE);
    fleet.note(task, NoteKind::Question, "Which PDF library?", serde_json::json!({}), 5 * MINUTE);
    let pane = fleet.agent(Some(task));
    fleet.hook_ask(pane, "Allow touch x", MINUTE);
    let items = fleet.items();
    assert_eq!(items.len(), 1, "{items:#?}");
    assert_eq!(items[0].kind(), NeedsYouKind::Ask);
    assert_eq!(items[0].also, vec![NeedsYouKind::Decision as i32]);
    assert_eq!(items[0].task.as_ref().map(|t| t.key.as_str()), Some("bil-1"));
    assert_eq!(items[0].terminal.as_ref().map(|t| t.id.clone()), Some(id_bytes(pane)));
}

#[test]
fn a_hand_opened_agent_in_a_single_task_lane_is_filed_under_the_task() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, 5 * MINUTE);
    fleet.note(task, NoteKind::Question, "Which PDF library?", serde_json::json!({}), 5 * MINUTE);
    // No `task_id` on the row: the runner's rule says the lane's one task.
    let pane = fleet.agent(None);
    fleet.works_for(pane, task);
    fleet.observe(pane, AgentActivity::Blocked, MINUTE);
    let items = fleet.items();
    assert_eq!(items.len(), 1, "{items:#?}");
    assert_eq!(items[0].kind(), NeedsYouKind::Blocked);
    assert_eq!(items[0].also, vec![NeedsYouKind::Decision as i32]);
    assert_eq!(items[0].task.as_ref().map(|t| t.key.as_str()), Some("bil-1"));
    assert_eq!(items[0].terminal.as_ref().map(|t| t.id.clone()), Some(id_bytes(pane)));
}

/// `gather` asks the runner's one rule (`task_link::task_of`), so a lane's
/// hand-opened agent is the task's and one in the main checkout is nobody's.
#[tokio::test]
async fn gather_files_a_lanes_hand_opened_agent_by_the_runners_rule() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let main = svc.store.ensure_main_workspace(repo).unwrap();
    let rows = svc.store.list_worktrees_for_repository(repo).unwrap();
    let checkout = rows.iter().find(|w| w.is_main_checkout).unwrap().id;
    let lane = svc.store.create_worktree(repo, "lane", "/fixture/fc-t/ov-112-lane", false).unwrap().id;
    let task = svc.store.create_task(main.id, "On the lane", Actor::User).unwrap();
    let update = farcooler_store::models::TaskUpdate {
        title: task.title.clone(),
        intent: String::new(),
        acceptance: Vec::new(),
        constraints: Vec::new(),
        labels: Vec::new(),
        worktree_id: Some(lane),
    };
    let task = svc.store.update_task(task.id, task.resource_version, &update).unwrap();
    // The main checkout has one open task of its own, so only the guard
    // keeps its hand-opened agent from taking it.
    let dispatched = svc.store.create_task(main.id, "On the checkout", Actor::User).unwrap();
    let there = farcooler_store::models::TaskUpdate { worktree_id: Some(checkout), ..update.clone() };
    svc.store.update_task(dispatched.id, dispatched.resource_version, &there).unwrap();
    let in_lane = svc.store.create_terminal_for_test(lane, main.id);
    let in_checkout = svc.store.create_terminal_for_test(checkout, main.id);
    let watcher = crate::watch::Watcher::new(svc.clone());
    let inputs = gather(&svc, &watcher).await.unwrap();
    assert_eq!(inputs.task_of.get(&in_lane), Some(&task.id));
    assert!(!inputs.task_of.contains_key(&in_checkout));
    assert!(inputs.tasks.iter().any(|t| t.id == task.id), "its task is among the inputs");
}

/// claude's folder-trust prompt in a lane's pane is an ask with one
/// answer, Trust Folder, under an id for this prompt alone (ov-493).
#[test]
fn a_trust_prompt_is_an_ask_with_one_answer() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::InProgress, 5 * MINUTE);
    let pane = fleet.agent(Some(task));
    fleet.observe(pane, AgentActivity::Blocked, MINUTE);
    let o = fleet.inputs.observed.get_mut(&pane).unwrap();
    o.trust_prompt = true;
    o.blocked_question = Some("Trust this folder?".into());
    o.trust_folder = Some("/repos/billing/lane".into());
    let items = fleet.items();
    assert_eq!(items.len(), 1, "{items:#?}");
    let item = &items[0];
    assert_eq!(item.kind(), NeedsYouKind::Ask);
    assert_eq!(item.question, TRUST_LINE);
    assert_eq!(item.detail.as_deref(), Some("/repos/billing/lane"), "what a tap grants");
    assert_eq!(item.ask_id.as_deref(), Some(trust_ask_id(pane, ago(MINUTE)).as_str()));
    assert!(item.ask_id.as_deref().unwrap().starts_with(TRUST_ASK_PREFIX));
    let actions: Vec<_> = item.actions.iter().map(|a| (a.id.as_str(), a.title.as_str(), a.primary, a.destructive)).collect();
    assert_eq!(actions, [(TRUST_OPTION, "Trust Folder", true, false)]);
    assert_eq!(item.task.as_ref().map(|t| t.key.as_str()), Some("bil-1"));
}

/// A dispatched agent that hasn't begun its first turn, and asks
/// nothing, is a block that says so; one that has started isn't.
#[test]
fn an_agent_that_never_started_is_a_block() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::InProgress, 5 * MINUTE);
    let pane = fleet.agent(Some(task));
    fleet.observe(pane, AgentActivity::Idle, MINUTE);
    assert!(fleet.items().is_empty());
    fleet.inputs.observed.get_mut(&pane).unwrap().not_started = Some(NotStarted::NoTurn);
    let items = fleet.items();
    assert_eq!(kinds(&items), [NeedsYouKind::Blocked], "{items:#?}");
    assert_eq!(items[0].question, "Hasn’t started: nothing happened in the minute after it opened.");
    // One that exited says so, though its pane has ended.
    let row = fleet.inputs.terminals.iter_mut().find(|t| t.id == pane).unwrap();
    row.exit_code = Some(1);
    assert!(fleet.items().is_empty(), "an ended pane, reason or none, isn't listed");
    fleet.inputs.observed.get_mut(&pane).unwrap().not_started = Some(NotStarted::Exited);
    let items = fleet.items();
    assert_eq!(items.iter().map(|i| i.question.as_str()).collect::<Vec<_>>(), ["Hasn’t started: it exited before its first turn."]);
}

#[test]
fn an_ask_outranks_a_block_outranks_a_decision_outranks_a_review() {
    let mut fleet = Fleet::new();
    // Each younger than the one below it, so age can't be what orders them.
    let review = fleet.task(TaskStatus::InReview, 40 * MINUTE);
    let _ = review;
    let decision = fleet.task(TaskStatus::NeedsDecision, 30 * MINUTE);
    fleet.note(decision, NoteKind::Question, "Which?", serde_json::json!({}), 30 * MINUTE);
    let blocked = fleet.agent(None);
    fleet.observe(blocked, AgentActivity::Blocked, 20 * MINUTE);
    let asking = fleet.agent(None);
    fleet.hook_ask(asking, "Allow touch x", MINUTE);
    assert_eq!(
        kinds(&fleet.items()),
        [NeedsYouKind::Ask, NeedsYouKind::Blocked, NeedsYouKind::Decision, NeedsYouKind::Review]
    );
}

#[test]
fn within_a_kind_the_oldest_comes_first() {
    let mut fleet = Fleet::new();
    let young = fleet.agent(None);
    fleet.observe(young, AgentActivity::Blocked, MINUTE);
    let old = fleet.agent(None);
    fleet.observe(old, AgentActivity::Blocked, 9 * MINUTE);
    let ids: Vec<_> = fleet.items().into_iter().map(|i| i.id).collect();
    assert_eq!(ids, [format!("blocked:{old}"), format!("blocked:{young}")]);
}

#[test]
fn a_done_agent_is_not_an_item() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    fleet.observe(pane, AgentActivity::Done, MINUTE);
    assert_eq!(fleet.items(), vec![]);
}

#[test]
fn an_orchestrators_finished_turn_is_not_an_item() {
    let mut fleet = Fleet::new();
    let worktree = fleet.worktree;
    let lead = fleet.a_terminal(worktree, TerminalRole::Orchestrator, None);
    fleet.observe(lead, AgentActivity::Done, MINUTE);
    assert_eq!(fleet.items(), vec![]);
}

#[test]
fn an_orchestrators_ask_is_an_item_about_its_own_terminal() {
    let mut fleet = Fleet::new();
    // Even a row that names a task: an orchestrator is never its agent.
    let task = fleet.task(TaskStatus::InProgress, MINUTE);
    let worktree = fleet.worktree;
    let lead = fleet.a_terminal(worktree, TerminalRole::Orchestrator, Some(task));
    let ask = fleet.hook_ask(lead, "Allow touch x", MINUTE);
    let items = fleet.items();
    assert_eq!(items.len(), 1, "{items:#?}");
    assert_eq!(items[0].id, format!("ask:{ask}"));
    assert_eq!(items[0].task, None, "an orchestrator's item named a task");
    assert_eq!(items[0].terminal.as_ref().map(|t| t.role), Some(terminal_role(TerminalRole::Orchestrator)));
}

#[test]
fn a_held_ask_on_a_claude_pane_reads_claude_before_the_watcher_recognizes_it() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    fleet.hook_ask(pane, "Allow touch x", MINUTE);
    // `describe` says "shell" until claude is recognized.
    fleet.inputs.observed.get_mut(&pane).unwrap().command = "shell".into();
    let items = fleet.items();
    assert_eq!(kinds(&items), [NeedsYouKind::Ask]);
    assert_eq!(items[0].terminal.as_ref().map(|t| t.label.as_str()), Some("claude"));
}

#[test]
fn a_blocked_codex_with_no_open_ask_is_a_blocked_item() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    fleet.observe(pane, AgentActivity::Blocked, MINUTE);
    fleet.inputs.observed.get_mut(&pane).unwrap().command = "codex".into();
    fleet.inputs.observed.get_mut(&pane).unwrap().blocked_question = Some("Allow codex to run tests?".into());
    let items = fleet.items();
    assert_eq!(kinds(&items), [NeedsYouKind::Blocked]);
    assert_eq!(items[0].question, "Allow codex to run tests?");
    assert_eq!(items[0].ask_id, None);
    assert_eq!(items[0].terminal.as_ref().map(|t| t.label.as_str()), Some("codex"));
}

#[test]
fn a_failed_turn_is_a_blocked_item_and_a_seen_one_is_not() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    fleet.observe(pane, AgentActivity::Done, MINUTE);
    fleet.inputs.observed.get_mut(&pane).unwrap().turn_failed = true;
    assert_eq!(kinds(&fleet.items()), [NeedsYouKind::Blocked]);
    // `terminal.seen` turns Done into Idle; the verdict stays on the row.
    fleet.inputs.observed.get_mut(&pane).unwrap().activity = AgentActivity::Idle;
    assert_eq!(fleet.items(), vec![]);
}

#[test]
fn a_bad_exit_is_not_an_item() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    fleet.observe(pane, AgentActivity::Idle, MINUTE);
    let row = fleet.inputs.terminals.iter_mut().find(|t| t.id == pane).unwrap();
    row.exit_code = Some(101);
    assert_eq!(fleet.items(), vec![]);
    // Nor is one whose last sample still said Blocked.
    fleet.observe(pane, AgentActivity::Blocked, MINUTE);
    assert_eq!(fleet.items(), vec![]);
}

#[test]
fn an_answered_decision_is_not_an_item() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, 10 * MINUTE);
    fleet.note(task, NoteKind::Question, "Which PDF library?", serde_json::json!({}), 10 * MINUTE);
    assert_eq!(kinds(&fleet.items()), [NeedsYouKind::Decision]);
    fleet.note(task, NoteKind::Answer, "printpdf", serde_json::json!({}), MINUTE);
    assert_eq!(fleet.items(), vec![], "the task is still in Needs Decision, and answered");
    // A new question reopens it.
    fleet.note(task, NoteKind::Question, "And the font?", serde_json::json!({}), 0);
    assert_eq!(kinds(&fleet.items()), [NeedsYouKind::Decision]);
}

/// An agent's answer (the orchestrator's, or a lane's, said from a pane,
/// ov-630) answers the agent, not the person: the item stays until the
/// person answers.
#[test]
fn an_agents_answer_does_not_clear_the_persons_item() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, 10 * MINUTE);
    fleet.note(task, NoteKind::Question, "Which PDF library?", serde_json::json!({}), 10 * MINUTE);
    for actor in [Actor::Manager, Actor::Unknown, Actor::Agent { terminal: Uuid::now_v7() }] {
        fleet.note(task, NoteKind::Answer, "printpdf", serde_json::json!({}), MINUTE);
        fleet.inputs.notes.get_mut(&task).unwrap().last_mut().unwrap().actor = actor;
        assert_eq!(kinds(&fleet.items()), [NeedsYouKind::Decision], "{actor:?}");
    }
    fleet.note(task, NoteKind::Answer, "printpdf", serde_json::json!({}), 0);
    assert_eq!(fleet.items(), vec![], "the person's answer clears it");
}

#[test]
fn a_task_in_review_is_a_review_item_with_only_an_open_action() {
    let mut fleet = Fleet::new();
    fleet.task(TaskStatus::InReview, MINUTE);
    let items = fleet.items();
    assert_eq!(kinds(&items), [NeedsYouKind::Review]);
    assert_eq!(items[0].question, "Ready for review");
    assert_eq!(items[0].detail.as_deref(), Some("+18 −40"));
    let actions: Vec<_> = items[0].actions.iter().map(|a| a.id.as_str()).collect();
    assert_eq!(actions, ["open"], "the inbox opens a review; it never approves one");
}

#[test]
fn an_item_takes_the_tasks_workspace_then_the_terminals_then_the_worktree_owners() {
    let mut fleet = Fleet::new();
    let (ops, lead_ws) = (Uuid::now_v7(), Uuid::now_v7());
    fleet.inputs.workspaces.insert(ops, "Ops".into());
    fleet.inputs.workspaces.insert(lead_ws, "Growth".into());

    // The task's board wins over the terminal's and the worktree's.
    let task = fleet.task(TaskStatus::InProgress, MINUTE);
    let on_task = fleet.agent(Some(task));
    fleet.inputs.terminals.iter_mut().find(|t| t.id == on_task).unwrap().workspace_id = Some(ops);
    fleet.observe(on_task, AgentActivity::Blocked, 3 * MINUTE);

    // No task: the terminal's workspace wins over the worktree's owner.
    let own = fleet.agent(None);
    fleet.inputs.terminals.iter_mut().find(|t| t.id == own).unwrap().workspace_id = Some(lead_ws);
    fleet.observe(own, AgentActivity::Blocked, 2 * MINUTE);

    // Neither: the worktree's owner.
    let bare = fleet.agent(None);
    fleet.observe(bare, AgentActivity::Blocked, MINUTE);

    let names: Vec<_> = fleet.items().into_iter().map(|i| i.workspace_name).collect();
    assert_eq!(names, ["Billing", "Growth", "Billing"]);
    let items = fleet.items();
    assert_eq!(items[0].workspace_id, id_bytes(fleet.workspace));
    assert_eq!(items[1].workspace_id, id_bytes(lead_ws));
    assert_eq!(items[2].workspace_id, id_bytes(fleet.workspace));
}

#[test]
fn an_item_in_a_hidden_worktree_still_counts() {
    let mut fleet = Fleet::new();
    let hidden = fleet.a_worktree(Some(fleet.workspace), true);
    let lead = fleet.a_terminal(hidden, TerminalRole::Orchestrator, None);
    fleet.observe(lead, AgentActivity::Blocked, MINUTE);
    assert_eq!(kinds(&fleet.items()), [NeedsYouKind::Blocked]);
}

#[test]
fn an_unclaimed_worktrees_item_has_an_empty_workspace() {
    let mut fleet = Fleet::new();
    let unclaimed = fleet.a_worktree(None, false);
    let pane = fleet.a_terminal(unclaimed, TerminalRole::Agent, None);
    fleet.observe(pane, AgentActivity::Blocked, MINUTE);
    let items = fleet.items();
    assert_eq!(items.len(), 1);
    assert!(items[0].workspace_id.is_empty(), "{:?}", items[0].workspace_id);
    assert_eq!(items[0].workspace_name, "");
    assert_eq!(items[0].repository_id, id_bytes(fleet.repository), "still counted under its repository");
}

#[test]
fn a_decisions_options_become_its_actions() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, MINUTE);
    fleet.note(
        task,
        NoteKind::Question,
        "Which PDF library?",
        serde_json::json!({ "options": ["printpdf", "typst", "wkhtmltopdf"] }),
        MINUTE,
    );
    let items = fleet.items();
    assert_eq!(items[0].question, "Which PDF library?");
    let actions: Vec<_> = items[0].actions.iter().map(|a| (a.id.as_str(), a.title.as_str())).collect();
    assert_eq!(actions, [("printpdf", "printpdf"), ("typst", "typst"), ("wkhtmltopdf", "wkhtmltopdf")]);
}

/// ov-1977: a decision's row reads its wait line: why, who decides, and between what.
#[test]
fn a_decisions_wait_line_is_its_rows_text() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, MINUTE);
    fleet.note(task, NoteKind::Question, "Which PDF library?\nAll three render our invoices.",
        serde_json::json!({ "decider": "owner", "options": ["printpdf", "typst"] }), MINUTE);
    let items = fleet.items();
    assert_eq!(items[0].question, "Which PDF library? · owner decides: printpdf or typst\n\nAll three render our invoices.");
    assert_eq!(items[0].actions.len(), 2);
}

/// ov-1977: a run the engine stopped (failed, at a review limit or a join conflict) reads the wait line the
/// engine wrote for it, never a bare "Needs a decision".
#[test]
fn a_failed_runs_row_reads_the_engines_wait_line() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, MINUTE);
    fleet.note(task, NoteKind::Question, "The run failed at review and did not land: review limit reached.",
        serde_json::json!({ "decider": "owner", "options": ["Retry", "Send back", "Decline"], "stop": "run:2:0:1:0:Failed" }), MINUTE);
    let items = fleet.items();
    assert_eq!(items[0].question,
        "The run failed at review and did not land: review limit reached. · owner decides: Retry or Send back or Decline");
    // Each button says its option and carries what the answer is for (ov-2171); the one that ends the run says so.
    let actions: Vec<_> = items[0].actions.iter().map(|a| (a.title.as_str(), a.destructive)).collect();
    assert_eq!(actions, [("Retry", false), ("Send back", false), ("Decline", true)]);
    for a in &items[0].actions {
        let read = farcooler_store::wait_line::Answer::read(&a.id).expect("a button's answer");
        assert!(read.option == a.title && read.is_coded(), "{a:?}");
    }
    // Words answer nothing here: the run still waits, so the item stays.
    fleet.note(task, NoteKind::Answer, "Retry it later.", serde_json::json!({}), 0);
    assert_eq!(fleet.items().len(), 1);
}

#[test]
fn an_items_id_survives_its_rank_changing() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    fleet.hook_ask(pane, "Allow touch x", MINUTE);
    let task = fleet.task(TaskStatus::NeedsDecision, MINUTE);
    fleet.note(task, NoteKind::Question, "Which?", serde_json::json!({}), MINUTE);
    fleet.task(TaskStatus::InReview, MINUTE);
    let blocked = fleet.agent(None);
    fleet.observe(blocked, AgentActivity::Blocked, MINUTE);

    let before = assemble(&fleet.inputs, now());
    let after = assemble(&fleet.inputs, now() + Duration::from_secs(600));
    assert_eq!(before.len(), 4);
    for (b, a) in before.iter().zip(&after) {
        assert_eq!(b.id, a.id);
        assert_ne!(b.rank, a.rank, "{} did not age", b.id);
        assert!(a.rank < b.rank, "an older item sorts earlier");
    }
}

#[test]
fn a_superseding_ask_changes_the_items_id() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    let first = fleet.hook_ask(pane, "Allow touch x", MINUTE);
    let before = fleet.items();
    let second = fleet.hook_ask(pane, "Allow touch y", 0);
    let after = fleet.items();
    assert_eq!(before[0].id, format!("ask:{first}"));
    assert_eq!(after[0].id, format!("ask:{second}"));
    assert_eq!(after[0].ask_id.as_deref(), Some(second.as_str()));
}

/// An open chat ask counts whatever its agent's activity says: a sibling
/// subagent working folds the pane to Working while the ask still waits.
/// What ends one is `open_permission`'s business (its `Resolved`, its turn
/// ending, the shim starting over).
#[test]
fn a_chat_ask_counts_while_its_agent_works_on() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    let option = PermissionOption { id: "allow".into(), name: "Allow touch x".into(), kind: "allow_once".into() };
    fleet.inputs.permissions.insert(pane, ("chat-1".into(), vec![option], ago_time(MINUTE)));
    fleet.observe(pane, AgentActivity::Blocked, MINUTE);
    assert_eq!(kinds(&fleet.items()), [NeedsYouKind::Ask]);
    fleet.observe(pane, AgentActivity::Working, 0);
    assert_eq!(kinds(&fleet.items()), [NeedsYouKind::Ask], "a pending ask hid behind a working subagent");
}

#[test]
fn a_read_scoped_item_carries_no_ask_command_path_or_actions() {
    let mut fleet = Fleet::new();
    let pane = fleet.agent(None);
    fleet.hook_ask(pane, "Allow /fixture/probe/x.txt", MINUTE);
    let control = fleet.items().remove(0);
    assert!(format!("{control:?}").contains("/fixture/probe"), "the probe never reached the item");
    let read = redact_below_control(control.clone());
    assert!(!format!("{read:?}").contains("/fixture/probe"), "{read:#?}");
    assert_eq!(read.question, "claude is asking to use a tool");
    assert_eq!((read.detail, read.ask_id, read.actions.len(), read.worktree), (None, None, 0, None));
    // And what a Read client is owed stays.
    assert_eq!((read.id, read.kind, read.rank), (control.id, control.kind, control.rank));
    assert_eq!(read.terminal, control.terminal);
    assert_eq!(read.workspace_name, "Billing");
}

/// ov-633: a member's own items first, then another member's, which a
/// younger ask of theirs doesn't lift above an older block of the
/// reader's; nobody's files with the reader's own.
#[test]
fn a_members_list_has_their_items_first_and_anothers_after() {
    let mut fleet = Fleet::new();
    let (alices, bobs, nobodys) = (fleet.agent(None), fleet.agent(None), fleet.agent(None));
    fleet.observe(alices, AgentActivity::Blocked, MINUTE);
    fleet.hook_ask(bobs, "Allow touch x", 5 * MINUTE);
    fleet.observe(nobodys, AgentActivity::Blocked, 2 * MINUTE);
    // A removed member's pane is nobody's.
    let panes = HashMap::from([(alices, on("alice")), (bobs, on("bob")), (nobodys, gone("carol"))]);
    fleet.inputs.people = Some(team(panes, HashMap::new()));
    fleet.inputs.viewer = Some(crate::people::Person::Member("alice".into()));
    let items = fleet.items();
    let order: Vec<_> = items.iter().map(|i| i.id.clone()).collect();
    assert_eq!(order, vec![format!("blocked:{nobodys}"), format!("blocked:{alices}"), items[2].id.clone()]);
    assert_eq!(items[2].kind(), NeedsYouKind::Ask, "Bob's ask comes last: {items:#?}");
    assert!(items[1].concern.as_ref().is_some_and(|c| c.yours && c.name == "Alice Chen"));
    assert_eq!(items[0].concern, None, "nobody's carries no concern");
    assert!(items[2].concern.as_ref().is_some_and(|c| !c.yours && c.name == "Bob Okafor"));
}

fn on(handle: &str) -> concern::PaneFacts {
    concern::PaneFacts { login: Some((handle.into(), true)), ..concern::PaneFacts::default() }
}

fn gone(handle: &str) -> concern::PaneFacts {
    concern::PaneFacts { login: Some((handle.into(), false)), ..concern::PaneFacts::default() }
}

fn team(panes: HashMap<Uuid, concern::PaneFacts>, lanes: HashMap<Uuid, Uuid>) -> concern::People {
    let names = HashMap::from([("alice".into(), "Alice Chen".into()), ("bob".into(), "Bob Okafor".into())]);
    concern::People { team: true, panes, lanes, names, ..concern::People::default() }
}

/// M1 (ov-633 review): a decision asked from Bob's lane, which is idle and
/// so has no signal of its own, is Bob's on every reader's list, as the
/// push says (`concern::whose_task`, the same `People::whose`).
#[test]
fn a_decision_on_a_members_idle_lane_is_theirs_to_every_reader() {
    let mut fleet = Fleet::new();
    let task = fleet.task(TaskStatus::NeedsDecision, 5 * MINUTE);
    fleet.note(task, NoteKind::Question, "Which PDF library?", serde_json::json!({}), 5 * MINUTE);
    let lane = fleet.agent(Some(task));
    fleet.observe(lane, AgentActivity::Idle, MINUTE);
    fleet.inputs.people = Some(team(HashMap::from([(lane, on("bob"))]), HashMap::from([(task, lane)])));
    for (viewer, yours) in [(Person::Member("alice".into()), false), (Person::Owner, false), (Person::Member("bob".into()), true)] {
        fleet.inputs.viewer = Some(viewer.clone());
        let items = fleet.items();
        assert_eq!(kinds(&items), vec![NeedsYouKind::Decision], "{items:#?}");
        assert_eq!(items[0].terminal, None, "the item has no pane of its own");
        let concern = items[0].concern.as_ref().unwrap_or_else(|| panic!("{viewer:?} reads it as nobody's"));
        assert_eq!((concern.handle.as_str(), concern.yours), ("bob", yours), "{viewer:?}");
    }
}

/// M3 (ov-633 review): a row offers only what `people::gate` would let
/// its reader do. Alice gets Open on Bob's rep's ask and on an
/// orchestrator Bob leads, and Allow and Deny on Bob's ordinary lane,
/// which the gate lets any member answer; the owner gets them on all three.
#[test]
fn an_asks_buttons_are_what_the_gate_lets_the_reader_do() {
    let mut fleet = Fleet::new();
    let (rep, lane) = (fleet.agent(None), fleet.agent(None));
    let orchestrator = fleet.a_terminal(fleet.worktree, TerminalRole::Orchestrator, None);
    for (pane, minutes) in [(rep, 3), (lane, 2), (orchestrator, 1)] {
        fleet.hook_ask(pane, "Allow touch x", minutes * MINUTE);
    }
    let panes = HashMap::from([
        (rep, concern::PaneFacts { rep: Some("bob".into()), ..on("bob") }),
        (lane, on("bob")),
        (orchestrator, concern::PaneFacts { orchestrator_lead: Some(Some("bob".into())), ..on("bob") }),
    ]);
    fleet.inputs.people = Some(team(panes, HashMap::new()));
    let offered = |fleet: &Fleet, viewer: Person, pane: Uuid| {
        let mut fleet_inputs = fleet.inputs.clone();
        fleet_inputs.viewer = Some(viewer);
        let item = assemble(&fleet_inputs, now()).into_iter().find(|i| i.terminal.as_ref().is_some_and(|t| t.id == id_bytes(pane))).unwrap();
        (item.actions.iter().map(|a| a.id.clone()).collect::<Vec<_>>(), item.ask_id.is_some())
    };
    let open = (vec!["open".to_string()], false);
    let answers = (vec!["allow".to_string(), "deny".to_string()], true);
    let alice = Person::Member("alice".into());
    assert_eq!(offered(&fleet, alice.clone(), rep), open, "Bob's rep is his and the owner's");
    assert_eq!(offered(&fleet, alice.clone(), orchestrator), open, "only the lead and the owner talk to it");
    assert_eq!(offered(&fleet, alice, lane), answers, "the gate lets any member answer a lane");
    for pane in [rep, lane, orchestrator] {
        assert_eq!(offered(&fleet, Person::Owner, pane), answers, "the owner answers anything");
        assert_eq!(offered(&fleet, Person::Member("bob".into()), pane), answers, "Bob answers his own");
    }
}

/// A runner with no members: no concern anywhere, and rank order alone.
#[test]
fn a_solo_owners_list_is_as_it_was() {
    let mut fleet = Fleet::new();
    let (a, b) = (fleet.agent(None), fleet.agent(None));
    fleet.observe(a, AgentActivity::Blocked, MINUTE);
    fleet.hook_ask(b, "Allow touch x", 5 * MINUTE);
    fleet.inputs.viewer = Some(crate::people::Person::Owner);
    let items = fleet.items();
    assert_eq!(kinds(&items), vec![NeedsYouKind::Ask, NeedsYouKind::Blocked]);
    assert!(items.iter().all(|i| i.concern.is_none()), "{items:#?}");
}

#[test]
fn ranks_share_the_terminal_scale() {
    use farcooler_core::feed::{rank as terminal_rank, AgentState, Subject as Rung};
    let rung = |state| Rung::Agent {
        name: "claude".into(),
        state,
        turn_elapsed: None,
        state_age: Duration::from_secs(90),
        question: None,
        signal: None,
    };
    let blocked = terminal_rank(&rung(AgentState::Blocked));
    let working = terminal_rank(&rung(AgentState::Working));
    // Tier 0 on the terminal scale is Blocked; tier 1 here is Blocked. One
    // tier apart, same age: the scale and the age rule are the same.
    assert_eq!(rank(NeedsYouKind::Ask, 0, 90_000), blocked);
    assert_eq!(rank(NeedsYouKind::Decision, 0, 90_000), working);
}
