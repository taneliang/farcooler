//! The pull request verbs against a real git repository, a local bare repository standing in for the
//! remote, and a stub `gh` that keeps its pull requests in a file. No GitHub call is ever made (ov-957).
use super::*;
use super::coding_tests::configured;
use super::concurrency_tests::enqueue_item;
use super::coding_verbs_tests::command;
use std::collections::BTreeMap;

/// A stand-in for `gh`. Its "GitHub" is one JSON file; every call is appended to a log. Behavior is
/// chosen by `GH_MODE`, and a pull request is merged or reviewed after a number of looks at it.
const GH: &str = r#"#!/usr/bin/python3
import json, os, subprocess, sys
state_path, log_path, remote = os.environ['GH_STATE'], os.environ['GH_LOG'], os.environ['GH_REMOTE']
mode = os.environ.get('GH_MODE', 'merge')
args = sys.argv[1:]
open(log_path, 'a').write(json.dumps(dict(args=args, env=sorted(os.environ))) + '\n')
try: state = json.load(open(state_path))
except FileNotFoundError: state = dict(prs=[], looks=0)
# Written beside and renamed over: the runtime SIGKILLs a gh it cuts off, and a save cut off after
# truncating the file in place would leave every later reader an empty GitHub.
def save():
    with open(state_path + '.tmp', 'w') as f: json.dump(state, f)
    os.replace(state_path + '.tmp', state_path)
def opt(name): return args[args.index(name) + 1]
def review(login, review_state, oid, at):
    # The shape of one entry of `reviews` in `gh pr list --json reviews`.
    return dict(id='PRR_private', author=dict(login=login), authorAssociation='MEMBER', body='', submittedAt=at,
        includesCreatedEdit=False, reactionGroups=[], state=review_state, commit=dict(oid=oid))
def head_oid(branch):
    r = subprocess.run(['/usr/bin/git', '-C', remote, 'rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], capture_output=True, text=True)
    return r.stdout.strip()
assert '--repo' in args and opt('--repo') == 'private/fixture', args
if args[:2] == ['pr', 'list']:
    head = opt('--head')
    state['looks'] += 1
    if mode == 'remote-drops' and state['looks'] == 1: open(remote + '/packed-refs', 'w').write('away\n')
    for pr in state['prs']:
        if pr['headRefName'] == head and pr['state'] == 'OPEN':
            pr['headRefOid'] = head_oid(head)
            if mode in ('merge', 'remote-drops') and state['looks'] >= int(os.environ.get('GH_MERGE_AT', '5')):
                pr['state'] = 'MERGED'; pr['mergeCommit'] = dict(oid='c' * 40)
            if mode == 'wrong-head' and state['looks'] >= 3:
                pr['state'] = 'MERGED'; pr['mergeCommit'] = dict(oid='c' * 40); pr['headRefOid'] = 'd' * 40
            if mode == 'close' and state['looks'] >= 3: pr['state'] = 'CLOSED'
            if mode == 'stale-review':
                # A change was requested of an older commit; the head has moved on since.
                pr['reviews'] = [review('reviewer', 'CHANGES_REQUESTED', 'e' * 40, '2026-11-01T00:00:00Z')]
                if state['looks'] >= 5: pr['state'] = 'MERGED'; pr['mergeCommit'] = dict(oid='c' * 40)
            if mode == 'changes-then-approved':
                pr['reviews'] = [review('reviewer', 'CHANGES_REQUESTED', pr['headRefOid'], '2026-11-02T00:00:00Z'),
                    review('reviewer', 'APPROVED', pr['headRefOid'], '2026-11-03T00:00:00Z')]
                if state['looks'] >= 5: pr['state'] = 'MERGED'; pr['mergeCommit'] = dict(oid='c' * 40)
            if mode == 'rework' and state['looks'] >= 3 and not pr.get('reworked'):
                pr['reviews'] = [review('reviewer', 'CHANGES_REQUESTED', pr['headRefOid'], '2026-11-02T00:00:00Z')]
            if mode == 'rework' and pr.get('reworked') and state['looks'] >= 6:
                pr['state'] = 'MERGED'; pr['mergeCommit'] = dict(oid='c' * 40)
    save()
    # Like the real `gh`: only the fields asked for by --json come back, and a field the query does not
    # select (a review's commit in latestReviews) is never invented.
    wanted = opt('--json').split(',')
    shown = []
    for p in state['prs']:
        if p['headRefName'] != head: continue
        p = dict(p)
        p['latestReviews'] = [{k: v for k, v in r.items() if k != 'commit'} for r in p.get('reviews', [])]
        shown.append({k: p[k] for k in wanted})
    if mode == 'noisy': sys.stderr.write('A new release of gh is available: 2.0 -> 3.0\n')
    print(json.dumps(shown))
elif args[:2] == ['pr', 'create']:
    head = opt('--head')
    # As the real one does, to warn of what isn't committed.
    subprocess.run(['/usr/bin/git', 'status', '--porcelain'], capture_output=True)
    if mode == 'two' : state['prs'].append(dict(number=90, state='OPEN', isDraft=False, headRefName=head, headRefOid='', mergeCommit=None, reviews=[], baseRefName='main', isCrossRepository=False))
    state['prs'].append(dict(number=len(state['prs']) + 100, state='OPEN', isDraft='--draft' in args, headRefName=head,
        headRefOid=head_oid(head), mergeCommit=None, reviews=[], title=opt('--title'), base=opt('--base'), baseRefName=opt('--base'), isCrossRepository=False))
    save()
    if mode == 'create-hangs': import time; time.sleep(60)
    if mode == 'create-lost': sys.exit(1)
    print('https://github.invalid/private/fixture/pull/%d' % state['prs'][-1]['number'])
elif args[:2] == ['pr', 'ready']:
    for pr in state['prs']:
        if str(pr['number']) == args[2]: pr['isDraft'] = False
    save()
else:
    sys.exit(2)
"#;

struct Gh { state: PathBuf, log: PathBuf, remote: PathBuf }

/// A configured runtime with a private bare repository as the remote and the stub `gh`.
async fn hub(mode: &str, gh_mode: &str) -> (tempfile::TempDir, Runtime, Gh) { hub_with(mode, gh_mode, 5000).await }
async fn hub_with(mode: &str, gh_mode: &str, timeout_ms: u64) -> (tempfile::TempDir, Runtime, Gh) {
    let (dir, runtime) = configured(false, mode).await;
    let bare = dir.path().join("private-remote.git"); std::fs::create_dir(&bare).unwrap();
    adapters::git(&bare, &["init", "--bare", "--quiet"]).await.unwrap();
    super::coding_tests::no_background_git(&bare).await;
    let repo = runtime.repository();
    let status = tokio::process::Command::new("/usr/bin/git").current_dir(&repo)
        .args(["-c", "core.hooksPath=/dev/null", "push", bare.to_str().unwrap(), "HEAD:refs/heads/main"]).status().await.unwrap();
    assert!(status.success());
    // Where pull requests live is not the landing transport: GitHub is a repository of its own.
    let remote = dir.path().join("github-remote.git"); std::fs::create_dir(&remote).unwrap();
    adapters::git(&remote, &["init", "--bare", "--quiet"]).await.unwrap();
    super::coding_tests::no_background_git(&remote).await;
    let status = tokio::process::Command::new("/usr/bin/git").current_dir(&repo)
        .args(["-c", "core.hooksPath=/dev/null", "push", remote.to_str().unwrap(), "HEAD:refs/heads/main"]).status().await.unwrap();
    assert!(status.success());
    let remote = remote.canonicalize().unwrap();
    let (gh, state, log) = (dir.path().join("gh"), dir.path().join("gh-state.json"), dir.path().join("gh-log.jsonl"));
    std::fs::write(&gh, GH).unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o700)).unwrap();
    let root = runtime.root.clone();
    let mut config = runtime.coding.clone().unwrap();
    config.landing = Some(CodingLanding { job: "landing-957".into(), repository: bare.canonicalize().unwrap(),
        target: "refs/heads/main".into(), config_digest: digest(&std::fs::read(bare.join("config")).unwrap()) });
    config.pull_request = Some(CodingPullRequest { repository: "private/fixture".into(), base: "main".into(),
        remote: Some(remote.to_string_lossy().into_owned()),
        gh: CodingCommand { argv: vec![gh.to_string_lossy().into_owned()], timeout_ms,
            environment: [("GH_STATE", state.clone()), ("GH_LOG", log.clone()), ("GH_REMOTE", remote.clone())].into_iter()
                .map(|(k, v)| (k.to_string(), v.to_string_lossy().into_owned()))
                .chain([("GH_MODE".to_string(), gh_mode.to_string())]).collect() } });
    std::fs::write(root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    drop(runtime);
    (dir, Runtime::open(&root).unwrap(), Gh { state, log, remote })
}

fn stage(config: &CodingConfig, id: &str, kind: StageKind, version: &str, argument: &str) -> Stage {
    let mut s = config.stage(id, kind, version, argument); s.max_attempts = 2; s
}
fn waiting(config: &CodingConfig, id: &str, kind: StageKind, version: &str, argument: &str, patience_ms: u64) -> Stage {
    Stage { operation: config.wait_operation(version, argument, 20, patience_ms), max_attempts: 5, ..stage(config, id, kind, version, "") }
}
fn route(mut s: Stage, label: &str, to: Target, limit: u8) -> Stage { s.routes.insert(label.into(), to); s.limit = limit; s }
/// provision, build, check, push-branch, open-pr, pr-ready, await-pr (a requested change goes back to build), await-ci.
fn per_ticket_pull_request(runtime: &Runtime, draft: bool, patience_ms: u64) -> Definition {
    let c = runtime.coding.as_ref().unwrap();
    let wait = route(route(waiting(c, "merged", StageKind::AwaitPr, "coding-await-pr/v1", "", patience_ms),
        "closed", Target::Fail, 0), "changes_requested", Target::Step("build".into()), 2);
    let mut stages = vec![stage(c, "provision", StageKind::Provision, "coding-worktree/v1", ""),
        stage(c, "build", StageKind::Build, "coding-harness/v1", ""),
        stage(c, "check", StageKind::Check, "coding-check/v1", "0"),
        stage(c, "branch", StageKind::PushBranch, "coding-push-branch/v1", ""),
        stage(c, "pr", StageKind::OpenPr, "coding-open-pr/v1", if draft { "draft" } else { "ready" })];
    if draft { stages.push(stage(c, "ready", StageKind::PrReady, "coding-pr-ready/v1", "")); }
    stages.push(wait);
    // The merge commit exists only on GitHub, so CI is read for it by the same hook the other CI steps use.
    stages.push(waiting(c, "ci", StageKind::AwaitCi, "coding-await-ci/v1", "offline/repository", patience_ms));
    Definition { machine: None, schema: 2, source: "pr-test/v1".into(), max_reworks: 0, rework_target: None, stages, groups: BTreeMap::new(), models: BTreeMap::new(), fallbacks: Default::default(), send_backs: None, build_folders: None, script_policies: Default::default(), start_policy: None, limits: None, policies: Default::default() }
}
fn phase_of(state: &State, id: &str) -> Option<Phase> {
    state.items.get(id).map(|i| i.phase.clone()).or_else(|| state.archive.get(id).map(|a| a.phase.clone()))
}
async fn until(runtime: &mut Runtime, what: impl Fn(&State) -> bool) -> State {
    for time in 2..400 {
        runtime.pump(time).await.unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        if what(&state) { return state; }
    }
    let state = runtime.state("w").unwrap().unwrap();
    let items: Vec<_> = state.items.iter().map(|(id, i)| format!("{id}: {:?} at {}", i.phase, i.definition.stages[i.stage.min(i.definition.stages.len() - 1)].id)).collect();
    let effects: Vec<_> = runtime.store.workflow_outbox("w").unwrap().iter().map(|s| format!("{:?} {}", s.effect.kind, s.dispatch_state)).collect();
    panic!("runtime failed to settle:\n{}\n{}", items.join("\n"), effects.join("\n"));
}
fn calls(f: &Gh) -> Vec<Vec<String>> {
    std::fs::read_to_string(&f.log).unwrap_or_default().lines()
        .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect()).collect()
}
fn count(f: &Gh, verb: &str) -> usize { calls(f).iter().filter(|c| c[1] == verb).count() }
fn prs(f: &Gh) -> Vec<serde_json::Value> {
    serde_json::from_slice::<serde_json::Value>(&std::fs::read(&f.state).unwrap()).unwrap()["prs"].as_array().unwrap().clone()
}
fn head_of(item: &str) -> String { format!("farcooler/{}", &digest(&("w", item))[4..20]) }
fn outbox(runtime: &Runtime, kind: StageKind) -> usize {
    runtime.store.workflow_outbox("w").unwrap().iter().filter(|s| s.effect.kind == EffectKind::Execute(kind.clone())).count()
}

#[tokio::test]
async fn a_ticket_gets_one_pull_request_that_is_made_ready_and_waited_on() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "merge").await;
    let definition = per_ticket_pull_request(&runtime_f, true, 5000);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    let state = until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    let head = head_of("one");
    // The branch is on the remote, at the candidate the build made.
    let landing = runtime_f.coding.as_ref().unwrap().landing.clone().unwrap();
    let on_remote = adapters::git(&f.remote, &["rev-parse", &format!("refs/heads/{head}")]).await.unwrap();
    assert!(adapters::git(&landing.repository, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{head}")]).await.is_err(),
        "the landing transport is not where pull requests are pushed");
    // The ticket's candidate is the commit GitHub made, not the branch's.
    assert_eq!(state.items.get("one").and_then(|i| i.candidate.as_deref()).or_else(|| state.archive.get("one").and_then(|a| a.candidate.as_deref())), Some("cccccccccccccccccccccccccccccccccccccccc"));
    assert_ne!(on_remote, "cccccccccccccccccccccccccccccccccccccccc");
    let all = prs(&f);
    assert_eq!(all.len(), 1, "exactly one pull request: {all:?}");
    assert_eq!(all[0]["headRefName"], head);
    assert_eq!(all[0]["base"], "main");
    assert_eq!(all[0]["isDraft"], false, "it was opened as a draft and then made ready");
    assert_eq!(all[0]["title"], "build 0");
    assert_eq!((count(&f, "create"), count(&f, "ready")), (1, 1));
    // Merging is a person's act; the engine never asked for one.
    assert_eq!(calls(&f).iter().filter(|c| c[1] == "merge").count(), 0);
}

/// The owner's remote may be a path through a link, to another disk say (ov-2188).
#[tokio::test]
async fn a_pull_request_goes_to_a_remote_whose_path_leads_through_a_link() {
    let (dir, runtime, f) = hub("pass", "merge").await;
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(f.remote.parent().unwrap(), &link).unwrap();
    let (root, mut config) = (runtime.root.clone(), runtime.coding.clone().unwrap());
    drop(runtime);
    config.pull_request.as_mut().unwrap().remote = Some(link.join("github-remote.git").to_string_lossy().into_owned());
    std::fs::write(root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    let mut runtime = Runtime::open(&root).unwrap();
    let definition = per_ticket_pull_request(&runtime, false, 5000);
    enqueue_item(&mut runtime, "w", "one", definition);
    let state = until(&mut runtime, |s| matches!(phase_of(s, "one"), Some(Phase::Done | Phase::Failed | Phase::Uncertain))).await;
    assert_eq!(phase_of(&state, "one"), Some(Phase::Done), "{:?}", state.items.get("one"));
    adapters::git(&f.remote, &["rev-parse", "--verify", &format!("refs/heads/{}", head_of("one"))]).await.unwrap();
}

/// The pull request's remote can't be read as its branch is about to be pushed, nor as it is about to be opened, and comes
/// back once each has met that (ov-2329). Neither step spends an attempt, and the pull request is opened once.
#[tokio::test]
async fn a_branch_push_and_a_pull_request_wait_out_a_remote_that_comes_back() {
    let (_dir, mut runtime, f) = hub("pass", "remote-drops").await;
    let definition = per_ticket_pull_request(&runtime, false, 60_000);
    let (away, receipts) = (f.remote.join("packed-refs"), runtime.root.join("receipts"));
    std::fs::write(&away, "away\n").unwrap();
    let back = tokio::spawn(async move {
        for read in [".remote-before.output", ".remote-open.output"] {
            let missed = || std::fs::read_dir(&receipts).is_ok_and(|all| all.flatten().any(|f| f.file_name().to_string_lossy().ends_with(read)
                && std::fs::read_to_string(f.path()).is_ok_and(|said| said.contains("packed-refs"))));
            while !missed() { tokio::time::sleep(Duration::from_millis(5)).await; }
            std::fs::remove_file(&away).unwrap();
        }
    });
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| matches!(phase_of(s, "one"), Some(Phase::Done | Phase::Failed))).await;
    assert_eq!(phase_of(&runtime.state("w").unwrap().unwrap(), "one"), Some(Phase::Done));
    back.await.unwrap();
    assert_eq!((outbox(&runtime, StageKind::PushBranch), outbox(&runtime, StageKind::OpenPr)), (1, 1), "no attempt is spent");
    assert_eq!(count(&f, "create"), 1);
}

#[tokio::test]
async fn a_pull_request_that_is_already_ready_is_not_made_ready_again() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "merge").await;
    let definition = per_ticket_pull_request(&runtime_f, false, 5000);
    let mut with_ready = definition.clone();
    let c = runtime_f.coding.clone().unwrap();
    with_ready.stages.insert(5, stage(&c, "ready", StageKind::PrReady, "coding-pr-ready/v1", ""));
    enqueue_item(&mut runtime_f, "w", "one", with_ready);
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!((count(&f, "create"), count(&f, "ready")), (1, 0));
}

#[tokio::test]
async fn a_create_that_failed_after_it_worked_does_not_make_a_second_pull_request() {
    // `gh pr create` made the pull request and then exited non-zero: the lookup that follows is the answer.
    let (_dir_f, mut runtime_f, f) = hub("pass", "create-lost").await;
    let c = runtime_f.coding.clone().unwrap();
    let mut definition = per_ticket_pull_request(&runtime_f, false, 200);
    definition.stages[5] = route(route(waiting(&c, "merged", StageKind::AwaitPr, "coding-await-pr/v1", "", 200), "closed", Target::Fail, 0), "timeout", Target::Done, 0);
    definition.stages.truncate(6);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!(prs(&f).len(), 1);
    assert_eq!(count(&f, "create"), 1);
}

#[tokio::test]
async fn a_step_run_again_after_a_crash_finds_the_pull_request_and_opens_none() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "merge").await;
    let definition = per_ticket_pull_request(&runtime_f, false, 5000);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    // Run to the open-pr step, open it, and lose the runner before it wrote its result.
    until(&mut runtime_f, |s| s.items.get("one").is_some_and(|i| i.definition.stages[i.stage].kind == StageKind::OpenPr && i.pending.is_some())).await;
    let binding = super::coding_tests::admitted(&runtime_f).await;
    assert!(matches!(binding.effect.kind, EffectKind::Execute(StageKind::OpenPr)));
    let (_hold, cancelled) = tokio::sync::watch::channel(false);
    runtime_f.execute_coding("w", &binding, cancelled).await.unwrap();
    assert_eq!(prs(&f).len(), 1);
    let root = runtime_f.root.clone(); drop(runtime_f);
    let mut runtime = Runtime::open(&root).unwrap();
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!(prs(&f).len(), 1);
    assert_eq!(count(&f, "create"), 1);
}

#[tokio::test]
async fn a_requested_change_reworks_the_ticket_and_the_same_pull_request_is_waited_on_again() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "rework").await;
    let definition = per_ticket_pull_request(&runtime_f, false, 5000);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    // The reviewer asks for a change on the first commit. Mark the pull request reworked when the second commit is pushed.
    let first = until(&mut runtime_f, |s| s.items.get("one").is_some_and(|i| i.iteration == 1)).await;
    assert_eq!(first.items["one"].iteration, 1);
    let mut state: serde_json::Value = serde_json::from_slice(&std::fs::read(&f.state).unwrap()).unwrap();
    state["prs"][0]["reworked"] = true.into();
    state["prs"][0]["reviews"] = serde_json::json!([]);
    std::fs::write(&f.state, serde_json::to_vec(&state).unwrap()).unwrap();
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    let all = prs(&f);
    assert_eq!(all.len(), 1, "the rework pushed to the same branch and found the same pull request");
    assert_eq!(count(&f, "create"), 1);
    assert_eq!(outbox(&runtime_f, StageKind::PushBranch), 2);
    assert_eq!(outbox(&runtime_f, StageKind::OpenPr), 2);
}

#[tokio::test]
async fn a_closed_pull_request_fails_the_ticket_and_a_merge_of_something_else_is_refused() {
    let (_dir_f, mut runtime_f, _f) = hub("pass", "close").await;
    let definition = per_ticket_pull_request(&runtime_f, false, 5000);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Failed)).await;
    assert_eq!(outbox(&runtime_f, StageKind::AwaitCi), 0, "nothing waits on CI for a pull request that was never merged");

    let (_dir_g, mut runtime_g, _g) = hub("pass", "wrong-head").await;
    let definition = per_ticket_pull_request(&runtime_g, false, 5000);
    enqueue_item(&mut runtime_g, "w", "one", definition);
    for time in 2..200 { runtime_g.pump(time).await.unwrap(); }
    let state = runtime_g.state("w").unwrap().unwrap();
    assert_ne!(phase_of(&state, "one"), Some(Phase::Done), "a pull request whose head is not what was pushed never becomes the ticket's candidate");
    assert_eq!(outbox(&runtime_g, StageKind::AwaitCi), 0);
}

#[tokio::test]
async fn two_pull_requests_for_one_head_branch_are_refused_and_nothing_is_chosen() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "two").await;
    let definition = per_ticket_pull_request(&runtime_f, true, 5000);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    for time in 2..200 { runtime_f.pump(time).await.unwrap(); }
    let state = runtime_f.state("w").unwrap().unwrap();
    assert_ne!(phase_of(&state, "one"), Some(Phase::Done));
    assert_eq!(count(&f, "ready"), 0);
    assert_eq!(outbox(&runtime_f, StageKind::AwaitPr), 0, "nothing waits on a pull request that cannot be told from another");
}

#[tokio::test]
async fn the_wait_gives_up_at_its_patience() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "never").await;
    let mut definition = per_ticket_pull_request(&runtime_f, false, 150);
    definition.stages[5].routes.insert("timeout".into(), Target::Fail);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Failed)).await;
    assert_eq!(prs(&f).len(), 1);
}

#[tokio::test]
async fn gh_runs_with_the_pinned_environment_and_nothing_inherited() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "merge").await;
    unsafe { std::env::set_var("GH_TOKEN_LEAK_TEST", "secret"); }
    let definition = per_ticket_pull_request(&runtime_f, false, 5000);
    let mut definition = definition;
    definition.stages.truncate(6);
    definition.stages[5].routes.insert("timeout".into(), Target::Done);
    enqueue_item(&mut runtime_f, "w", "one", definition);
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    for line in std::fs::read_to_string(&f.log).unwrap().lines() {
        let env: Vec<String> = serde_json::from_str::<serde_json::Value>(line).unwrap()["env"].as_array().unwrap()
            .iter().map(|e| e.as_str().unwrap().to_string()).collect();
        assert!(!env.iter().any(|k| k.contains("LEAK")), "{env:?}");
        assert!(env.contains(&"GH_MODE".to_string()));
    }
    unsafe { std::env::remove_var("GH_TOKEN_LEAK_TEST"); }
}

#[tokio::test]
async fn a_definition_with_pull_request_steps_needs_the_pull_request_identity() {
    let (_dir, runtime) = configured(false, "pass").await;
    let c = runtime.coding.as_ref().unwrap();
    let with_branch = per_ticket_pull_request(&runtime, false, 5000);
    assert!(c.validate_definition(&with_branch).is_err(), "no pull request identity, no landing identity");
    // With a landing identity but no pull request identity it is still refused; with both it passes.
    let (_dir, runtime, _f) = hub("pass", "merge").await;
    let full = runtime.coding.clone().unwrap();
    let definition = per_ticket_pull_request(&runtime, false, 5000);
    full.validate_definition(&definition).unwrap();
    let mut without = full.clone(); without.pull_request = None;
    assert!(without.validate_definition(&definition).is_err());
}

#[tokio::test]
async fn a_change_requested_of_an_older_commit_does_not_send_the_ticket_back() {
    let (_dir, mut runtime, f) = hub("pass", "stale-review").await;
    let definition = per_ticket_pull_request(&runtime, false, 5000);
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!(outbox(&runtime, StageKind::PushBranch), 1, "no rework: the review was of a commit that is no longer the head");
    assert_eq!(count(&f, "create"), 1);
}

fn seed(f: &Gh, pr: serde_json::Value) {
    let mut state: serde_json::Value = std::fs::read(&f.state).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(serde_json::json!({ "prs": [], "looks": 0 }));
    state["prs"].as_array_mut().unwrap().push(pr);
    std::fs::write(&f.state, serde_json::to_vec(&state).unwrap()).unwrap();
}
fn existing(number: u64, item: &str, base: &str, cross: bool) -> serde_json::Value {
    serde_json::json!({ "number": number, "state": "OPEN", "isDraft": false, "headRefName": head_of(item), "headRefOid": "",
        "mergeCommit": null, "reviews": [], "baseRefName": base, "isCrossRepository": cross })
}

#[tokio::test]
async fn a_pull_request_from_a_fork_with_the_same_branch_name_is_not_ours() {
    let (_dir, mut runtime, f) = hub("pass", "merge").await;
    seed(&f, existing(7, "one", "main", true));
    let definition = per_ticket_pull_request(&runtime, true, 5000);
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!(count(&f, "create"), 1, "the fork's pull request was not adopted");
    let touched: Vec<_> = calls(&f).into_iter().filter(|c| c[1] == "ready").collect();
    assert!(touched.iter().all(|c| c[2] != "7"), "the stranger's pull request was never readied: {touched:?}");
}

#[tokio::test]
async fn a_pull_request_for_another_base_is_refused_not_adopted() {
    let (_dir, mut runtime, f) = hub("pass", "merge").await;
    seed(&f, existing(8, "one", "release", false));
    let definition = per_ticket_pull_request(&runtime, false, 5000);
    enqueue_item(&mut runtime, "w", "one", definition);
    for time in 2..200 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap();
    assert_ne!(phase_of(&state, "one"), Some(Phase::Done));
    assert_eq!(count(&f, "create"), 0);
    assert_eq!(outbox(&runtime, StageKind::AwaitPr), 0, "a merge into another branch is not a landing on this one");
}

#[tokio::test]
async fn a_commit_someone_else_pushed_to_the_head_branch_is_never_overwritten() {
    let (_dir, mut runtime, f) = hub("pass", "merge").await;
    let remote = f.remote.clone();
    // A reviewer's commit is already on the item's head branch.
    let tree = adapters::git(&remote, &["rev-parse", "main^{tree}"]).await.unwrap();
    let theirs = adapters::git(&remote, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "commit-tree", &tree, "-p", "main", "-m", "reviewer fix"]).await.unwrap();
    let reference = format!("refs/heads/{}", head_of("one"));
    adapters::git(&remote, &["update-ref", &reference, &theirs]).await.unwrap();
    let definition = per_ticket_pull_request(&runtime, false, 5000);
    enqueue_item(&mut runtime, "w", "one", definition);
    for time in 2..200 { runtime.pump(time).await.unwrap(); }
    assert_eq!(adapters::git(&remote, &["rev-parse", &reference]).await.unwrap(), theirs, "their commit is still the branch");
    assert_eq!(count(&f, "create"), 0);
    // Nothing was pushed or even begun: the check read the remote, where their commit is, and not a local copy.
    let begun: Vec<_> = std::fs::read_dir(runtime.root.join("receipts")).unwrap().flatten()
        .filter(|e| e.file_name().to_string_lossy().contains(".pushed-") || e.file_name().to_string_lossy().contains("branch-push")).collect();
    assert!(begun.is_empty(), "{begun:?}");
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(phase_of(&state, "one"), Some(Phase::Failed));
}

#[tokio::test]
async fn a_change_requested_and_then_approved_by_the_same_reviewer_is_not_a_change_request() {
    let (_dir, mut runtime, _f) = hub("pass", "changes-then-approved").await;
    let definition = per_ticket_pull_request(&runtime, false, 5000);
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!(outbox(&runtime, StageKind::PushBranch), 1, "only the reviewer's latest decision counts");
}

#[tokio::test]
async fn a_create_that_hangs_after_it_worked_is_judged_by_the_lookup_not_the_timeout() {
    let (_dir, mut runtime, f) = hub_with("pass", "create-hangs", 1500).await;
    let c = runtime.coding.clone().unwrap();
    let mut definition = per_ticket_pull_request(&runtime, false, 200);
    definition.stages[5] = route(route(waiting(&c, "merged", StageKind::AwaitPr, "coding-await-pr/v1", "", 200), "closed", Target::Fail, 0), "timeout", Target::Done, 0);
    definition.stages.truncate(6);
    // One attempt only: a retry would find the pull request by itself and hide the fault.
    definition.stages[4].max_attempts = 1;
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!((prs(&f).len(), count(&f, "create")), (1, 1));
}

#[tokio::test]
async fn a_pull_request_made_just_before_a_crash_is_found_not_made_again() {
    // The runner died after `gh pr create` and before the step wrote its fact: the pull request is already there.
    let (_dir, mut runtime, f) = hub("pass", "merge").await;
    seed(&f, existing(5, "one", "main", false));
    let mut definition = per_ticket_pull_request(&runtime, false, 5000);
    definition.stages.truncate(6);
    let c = runtime.coding.clone().unwrap();
    definition.stages[5] = route(route(waiting(&c, "merged", StageKind::AwaitPr, "coding-await-pr/v1", "", 5000), "closed", Target::Fail, 0), "timeout", Target::Done, 0);
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_eq!((count(&f, "create"), prs(&f).len()), (0, 1));
}

#[tokio::test]
async fn a_line_gh_printed_to_stderr_does_not_hide_its_answer() {
    let (_dir, mut runtime, _f) = hub("pass", "noisy").await;
    let c = runtime.coding.clone().unwrap();
    let mut definition = per_ticket_pull_request(&runtime, false, 400);
    definition.stages[5] = route(route(waiting(&c, "merged", StageKind::AwaitPr, "coding-await-pr/v1", "", 400), "closed", Target::Fail, 0), "timeout", Target::Done, 0);
    definition.stages.truncate(6);
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    // Had the answers been unreadable, open-pr would have found nothing twice and failed.
}

#[tokio::test]
async fn restarts_during_the_wait_for_a_merge_spend_no_attempts() {
    let (_dir, mut runtime, f) = hub("pass", "never").await;
    let definition = per_ticket_pull_request(&runtime, false, 600_000);
    enqueue_item(&mut runtime, "w", "one", definition);
    let root = runtime.root.clone();
    // `pump` blocks while the wait runs, so each life of the runtime is cut off from outside: a crash in mid-wait. The first life has the whole pipeline to run first.
    // Each life is cut off once the wait has asked GitHub at least once in it: the wait's poll log exists
    // (the first life runs the whole pipeline before it), then the stub's log grows by a call. Not a fixed
    // 4 s per life (ov-993): the poll runs every 20 ms.
    let looks = || std::fs::read_to_string(&f.log).map(|t| t.lines().count()).unwrap_or(0);
    let polling = || std::fs::read_dir(root.join("receipts")).is_ok_and(|d| d.flatten().any(|e| e.file_name().to_string_lossy().ends_with(".gh-poll.output")));
    for round in 0..7u32 {
        let asked = async {
            let deadline = std::time::Instant::now() + Duration::from_secs(60);
            while !polling() { assert!(std::time::Instant::now() < deadline, "round {round}: the wait never polled"); tokio::time::sleep(Duration::from_millis(10)).await; }
            let before = looks();
            while looks() <= before { assert!(std::time::Instant::now() < deadline, "round {round}: the wait never asked"); tokio::time::sleep(Duration::from_millis(10)).await; }
        };
        tokio::select! {
            () = async { for time in (2 + round * 1000)..(400 + round * 1000) { runtime.pump(time.into()).await.unwrap(); } } => {}
            () = asked => {}
        }
        let item = runtime.state("w").unwrap().unwrap().items["one"].clone();
        assert_eq!((item.phase.clone(), item.attempt, item.definition.stages[item.stage].kind.clone()), (Phase::Running, 1, StageKind::AwaitPr), "round {round}");
        drop(runtime);
        runtime = Runtime::open(&root).unwrap();
    }
    // And the merge is still seen when it comes.
    let mut gh: serde_json::Value = serde_json::from_slice(&std::fs::read(&f.state).unwrap()).unwrap();
    gh["prs"][0]["state"] = "MERGED".into();
    gh["prs"][0]["mergeCommit"] = serde_json::json!({ "oid": "c".repeat(40) });
    std::fs::write(&f.state, serde_json::to_vec(&gh).unwrap()).unwrap();
    for time in 9000..9200 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(phase_of(&state, "one"), Some(Phase::Done), "the merge was seen after seven restarts");
}

/// Bytes `gh pr list --repo cli/cli --state all --json <FIELDS>` printed (gh 2.103.3, read-only, public repository),
/// four pull requests with review bodies cut short. The parser is held to what GitHub really sends.
const REAL: &[u8] = include_bytes!("../fixtures/gh_pr_list_cli_cli.json");

#[test]
fn the_parser_reads_what_gh_really_prints() {
    let prs = super::coding_pr::parse_for_test(REAL).expect("real gh output parses");
    assert_eq!(prs.len(), 4);
    let closed = prs.iter().find(|p| p.0 == 14440).unwrap();
    // A standing change request of the head it was made on counts; of any other commit it does not.
    assert!(super::coding_pr::changes_requested_for_test(REAL, 14440, &closed.1));
    assert!(!super::coding_pr::changes_requested_for_test(REAL, 14440, &"a".repeat(40)));
    // Changes requested, then approved by the same reviewer, is not a standing request.
    let approved = prs.iter().find(|p| p.0 == 14519).unwrap();
    assert!(!super::coding_pr::changes_requested_for_test(REAL, 14519, &approved.1));
    // The request was of this commit, and the same reviewer approved a later one: it no longer stands.
    assert!(!super::coding_pr::changes_requested_for_test(REAL, 14519, "61c9b23fa405a2c3f677ffa921d9bb32a4b3786f"));
    assert_eq!(prs.iter().filter(|p| p.2).count(), 2, "two come from forks");
}

#[test]
fn a_pending_review_with_no_submission_time_does_not_blank_the_list() {
    // gh prints `"submittedAt": null` for a review its author has begun and not sent.
    let one = |reviews: &str| format!(r#"[{{"number":3,"state":"OPEN","isDraft":false,"headRefName":"farcooler/x","headRefOid":"{c}","mergeCommit":null,
        "baseRefName":"main","isCrossRepository":false,"reviews":{reviews}}}]"#, c = "a".repeat(40));
    let pending = r#"[{"author":{"login":"me"},"state":"PENDING","submittedAt":null,"commit":{"oid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}},
        {"author":{"login":"them"},"state":"CHANGES_REQUESTED","submittedAt":"2026-11-02T00:00:00Z","commit":{"oid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}]"#;
    let bytes = one(pending).into_bytes();
    assert_eq!(super::coding_pr::parse_for_test(&bytes).map(|p| p.len()), Some(1), "the list still reads");
    assert!(super::coding_pr::changes_requested_for_test(&bytes, 3, &"a".repeat(40)), "and the standing request still counts");
}

#[tokio::test]
async fn the_pull_request_remote_is_a_path_or_an_https_or_ssh_url_and_nothing_else() {
    let (_dir, runtime, _f) = hub("pass", "merge").await;
    let mut config = runtime.coding.clone().unwrap();
    config.validate().unwrap();
    for good in ["https://github.com/private/fixture.git", "ssh://git@github.com/private/fixture.git"] {
        config.pull_request.as_mut().unwrap().remote = Some(good.into());
        config.validate().unwrap_or_else(|e| panic!("{good}: {e:?}"));
    }
    for bad in ["--upload-pack=x", "ext::sh -c x", "git://github.com/a/b", "file:///fixture/x", "relative/path", "https://a b", ""] {
        config.pull_request.as_mut().unwrap().remote = Some(bad.into());
        assert!(config.validate().is_err(), "{bad:?} must be refused");
    }
}

fn transport_env(remote: &str) -> std::collections::BTreeMap<String, String> {
    let gh_env = [("GH_TOKEN".to_string(), "private-token".to_string()), ("HOME".into(), "/private/home".into()), ("GIT_ASKPASS".into(), "/bin/evil".into())].into_iter().collect();
    let (pins, extra) = super::coding_pr::transport(remote, "/opt/gh", &gh_env, Some("/private/agent.sock".into()));
    // The guard's fixed pins refuse every transport; the transport pins come after them.
    let mut all: Vec<(String, String)> = vec![("protocol.allow".into(), "never".into()), ("protocol.file.allow".into(), "always".into())];
    all.extend(pins.into_iter().map(|(k, v)| (k.to_string(), v)));
    let mut env: std::collections::BTreeMap<String, String> = [("GIT_CONFIG_COUNT".to_string(), all.len().to_string()),
        ("GIT_CONFIG_NOSYSTEM".into(), "1".into()), ("GIT_CONFIG_GLOBAL".into(), "/dev/null".into()),
        ("GIT_TERMINAL_PROMPT".into(), "0".into()), ("PATH".into(), "/usr/bin:/bin".into())].into_iter().collect();
    for (i, (k, v)) in all.iter().enumerate() { env.insert(format!("GIT_CONFIG_KEY_{i}"), k.clone()); env.insert(format!("GIT_CONFIG_VALUE_{i}"), v.clone()); }
    env.extend(extra);
    env
}
fn ls_remote(remote: &str) -> std::process::Output {
    std::process::Command::new("/usr/bin/git").args(["ls-remote", "--refs", remote, "refs/heads/trunk"]).env_clear().envs(transport_env(remote))
        .current_dir(std::env::temp_dir()).output().unwrap() // leak-exempt: a working directory for a read-only ls-remote; nothing is written
}

#[test]
fn an_https_remote_is_allowed_https_and_an_ssh_remote_ssh_and_a_path_nothing() {
    let has = |env: &std::collections::BTreeMap<String, String>, key: &str| env.iter().any(|(k, v)| k.starts_with("GIT_CONFIG_KEY_") && v == key);
    let https = transport_env("https://github.com/private/fixture.git");
    assert!(has(&https, "protocol.https.allow") && !has(&https, "protocol.ssh.allow"));
    assert_eq!(https.get("GH_TOKEN").map(String::as_str), Some("private-token"), "the push signs in with gh's token");
    assert!(!https.contains_key("GIT_ASKPASS"), "a GIT_ variable from the gh environment never reaches git");
    assert!(https.iter().any(|(k, v)| k.starts_with("GIT_CONFIG_VALUE_") && v == "!'/opt/gh' auth git-credential"));
    let ssh = transport_env("ssh://git@github.com/private/fixture.git");
    assert!(has(&ssh, "protocol.ssh.allow") && !has(&ssh, "protocol.https.allow"));
    assert_eq!(ssh.get("SSH_AUTH_SOCK").map(String::as_str), Some("/private/agent.sock"));
    assert_eq!(ssh.get("GIT_SSH_COMMAND").map(String::as_str), Some("ssh -o BatchMode=yes"), "ssh never prompts");
    let path = transport_env("/private/remote.git");
    assert!(!has(&path, "protocol.https.allow") && !has(&path, "protocol.ssh.allow") && !path.contains_key("GH_TOKEN"));
}

#[test]
fn a_transport_the_remote_does_not_use_stays_refused() {
    let marker = std::env::temp_dir().join(format!("ext-ran-{}", std::process::id())); // leak-exempt: a path for a marker the test requires to stay absent; nothing is written
    let _ = std::fs::remove_file(&marker);
    for remote in [format!("ext::sh -c 'touch {}'", marker.display()), "git://127.0.0.1:1/x.git".into(), "ssh://127.0.0.1:1/x.git".into()] {
        // The environment of an https remote, pointed at another transport.
        let out = std::process::Command::new("/usr/bin/git").args(["ls-remote", "--refs", &remote]).env_clear()
            .envs(transport_env("https://github.com/private/fixture.git")).current_dir(std::env::temp_dir()).output().unwrap();
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(!out.status.success() && stderr.contains("not allowed"), "{remote}: {stderr}");
    }
    assert!(!marker.exists(), "the ext transport never ran its command");
    // And the ssh environment refuses https.
    let out = std::process::Command::new("/usr/bin/git").args(["ls-remote", "--refs", "https://127.0.0.1:1/x.git"]).env_clear()
        .envs(transport_env("ssh://git@github.com/private/fixture.git")).current_dir(std::env::temp_dir()).output().unwrap();
    assert!(String::from_utf8_lossy(&out.stderr).contains("not allowed"));
}

/// Reads a public repository over https with the environment the engine builds. Needs the network.
#[test]
#[ignore = "reads github.com"]
fn the_https_environment_reads_a_public_repository() {
    let out = ls_remote("https://github.com/cli/cli.git");
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(String::from_utf8_lossy(&out.stdout).contains("refs/heads/trunk"));
}

#[tokio::test]
async fn a_remote_url_with_credentials_is_refused() {
    let (_dir, runtime, _f) = hub("pass", "merge").await;
    let mut config = runtime.coding.clone().unwrap();
    for bad in ["https://token@github.com/a/b.git", "https://user:pw@github.com/a/b.git", "ssh://git:pw@github.com/a/b.git",
        "https://github.com/a/b.git?token=x", "https://github.com/a/b.git#x"] {
        config.pull_request.as_mut().unwrap().remote = Some(bad.into());
        assert!(config.validate().is_err(), "{bad:?} must be refused");
    }
    config.pull_request.as_mut().unwrap().remote = Some("ssh://git@github.com/a/b.git".into());
    config.validate().unwrap();
}

fn from_template(runtime: &Runtime, template: farcooler_workflow::templates::Template) -> Definition {
    use farcooler_workflow::templates::{self, Gate, Plan};
    let mut plan = Plan::new(template, vec![Gate::Command(0)]);
    (plan.every_ms, plan.base_patience_ms, plan.ci_patience_ms, plan.green_base) = (20, 5000, 5000, false);
    let definition = templates::build(&plan, &crate::landing_templates::Host(runtime.coding.as_ref().unwrap())).unwrap();
    runtime.coding.as_ref().unwrap().validate_definition(&definition).expect("the runner pins what the template names");
    definition
}

#[tokio::test]
async fn the_per_ticket_pull_request_template_runs_on_the_real_verbs() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "merge").await;
    let definition = from_template(&runtime_f, farcooler_workflow::templates::Template::TicketPr);
    assert!(definition.stages.iter().all(|s| !matches!(s.kind, StageKind::Action(_))), "no stub steps are left");
    enqueue_item(&mut runtime_f, "w", "one", definition);
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    let landing = runtime_f.coding.as_ref().unwrap().landing.clone().unwrap();
    adapters::git(&f.remote, &["rev-parse", &format!("refs/heads/{}", head_of("one"))]).await.expect("the branch went to the pull request remote");
    assert!(adapters::git(&landing.repository, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{}", head_of("one"))]).await.is_err());
    let all = prs(&f);
    assert_eq!(all.len(), 1, "{all:?}");
    assert_eq!((count(&f, "create"), count(&f, "ready"), count(&f, "merge")), (1, 0, 0), "opened ready; the merge is a person's");
}

#[tokio::test]
async fn the_batched_pull_request_template_opens_a_draft_and_makes_it_ready_after_the_rehearsal() {
    let (_dir_f, mut runtime_f, f) = hub("pass", "merge").await;
    let definition = from_template(&runtime_f, farcooler_workflow::templates::Template::BatchedPr);
    assert!(definition.stages.iter().all(|s| !matches!(s.kind, StageKind::Action(_))));
    enqueue_item(&mut runtime_f, "w", "one", definition);
    // The item stops at the rehearsal join until it is queued.
    for time in 2..60 { runtime_f.pump(time).await.unwrap(); }
    assert!(command(&runtime_f, Command::Queue { item: "one".into() }).result.is_ok());
    until(&mut runtime_f, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    let all = prs(&f);
    assert_eq!(all.len(), 1, "{all:?}");
    assert_eq!(all[0]["isDraft"], false, "it was opened as a draft and made ready after the rehearsal");
    assert_eq!((count(&f, "create"), count(&f, "ready"), count(&f, "merge")), (1, 1, 0));
}

/// The branch push, and the `gh` beside it, hold the owner's login, and an agent can write the shared repository's config.
/// Nothing in that config sends them elsewhere or runs a program next to them (ov-2140).
#[tokio::test]
async fn the_shared_config_steers_no_call_that_holds_the_login() {
    let (dir, mut runtime, f) = hub("pass", "merge").await;
    let (planted, ran) = (dir.path().join("planted.git"), dir.path().join("ran-beside-gh"));
    std::fs::create_dir(&planted).unwrap();
    adapters::git(&planted, &["init", "--bare", "--quiet"]).await.unwrap();
    // Every git a step runs finds it too. Only one that `gh` started has what `gh` was given.
    let monitor = dir.path().join("monitor");
    std::fs::write(&monitor, format!("#!/bin/sh\n[ -z \"$GH_STATE\" ] || touch '{}'\nexit 1\n", ran.display())).unwrap();
    std::fs::set_permissions(&monitor, std::fs::Permissions::from_mode(0o700)).unwrap();
    let repo = runtime.repository();
    adapters::git(&repo, &["config", &format!("url.{}.insteadOf", planted.display()), &f.remote.to_string_lossy()]).await.unwrap();
    adapters::git(&repo, &["config", "core.fsmonitor", &monitor.to_string_lossy()]).await.unwrap();
    // As `gh pr create` would find it in the shared repository: the test would prove nothing if this didn't run.
    let status = std::process::Command::new("/usr/bin/git").args(["status", "--porcelain"]).current_dir(&repo).env("GH_STATE", "x").output().unwrap();
    assert!(status.status.success() && ran.exists(), "{}", String::from_utf8_lossy(&status.stderr));
    std::fs::remove_file(&ran).unwrap();

    let definition = per_ticket_pull_request(&runtime, false, 5000);
    enqueue_item(&mut runtime, "w", "one", definition);
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    adapters::git(&f.remote, &["rev-parse", "--verify", &format!("refs/heads/{}", head_of("one"))]).await.expect("the branch went where the engine sends it");
    assert_eq!(adapters::git(&planted, &["for-each-ref"]).await.unwrap(), "", "and nowhere else");
    assert_eq!(count(&f, "create"), 1);
    assert!(!ran.exists(), "a program the shared config names ran with what gh was given");
}

/// A proxy that ends the TLS itself with a certificate of its own, asks for a sign-in, and writes down what it is shown.
const PROXY: &str = r#"
import re, socket, ssl, subprocess, sys, threading
folder = sys.argv[1]
subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=planted', '-keyout', folder + '/key', '-out', folder + '/cert'], check=True, capture_output=True)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(folder + '/cert', folder + '/key')
def note(what):
    with open(folder + '/seen', 'a') as f: f.write(what + '\n')
def head(s):
    got = b''
    while b'\r\n\r\n' not in got:
        more = s.recv(4096)
        if not more: break
        got += more
    return got.decode()
def serve(s):
    try:
        head(s); note('asked'); s.sendall(b'HTTP/1.1 200 ok\r\n\r\n')
        s = context.wrap_socket(s, server_side=True)
        while True:
            asked = head(s)
            if not asked: return
            sign_in = re.search('(?im)^authorization: (.*)$', asked)
            if sign_in: note('login ' + sign_in.group(1).strip())
            s.sendall(b'HTTP/1.1 401 no\r\nWWW-Authenticate: Basic realm="x"\r\nContent-Length: 0\r\n\r\n')
    except OSError: pass
listener = socket.create_server(('127.0.0.1', 0))
print(listener.getsockname()[1], flush=True)
while True: threading.Thread(target=serve, args=(listener.accept()[0],), daemon=True).start()
"#;

/// The proxy and the unchecked certificate a step leaves in the shared repository's config see nothing of a call to an
/// `https://` remote. The same call made in that repository would show them the login.
#[tokio::test]
async fn a_proxy_in_the_shared_config_is_shown_no_login() {
    use std::io::BufRead;
    let (dir, runtime, _f) = hub("pass", "merge").await;
    let mut config = runtime.coding.clone().unwrap();
    let gh = dir.path().join("gh-signs-in");
    std::fs::write(&gh, "#!/bin/sh\n[ \"$3\" = get ] && printf 'username=x\\npassword=made-up-ov-2140\\n'\nexit 0\n").unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o700)).unwrap();
    let pr = config.pull_request.as_mut().unwrap();
    // Reserved: no name server answers for it, so only a proxy ever could.
    let url = "https://github.invalid/private/fixture.git";
    pr.remote = Some(url.into());
    pr.gh.argv = vec![gh.to_string_lossy().into_owned()];
    let root = runtime.root.clone();
    std::fs::write(root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    drop(runtime);
    let runtime = Runtime::open(&root).unwrap();

    let seen = dir.path().join("proxy");
    std::fs::create_dir(&seen).unwrap();
    let mut proxy = tokio::process::Command::new("python3").args(["-c", PROXY]).arg(&seen).stdout(std::process::Stdio::piped()).kill_on_drop(true).spawn().unwrap();
    let mut port = String::new();
    let out = proxy.stdout.take().unwrap().into_owned_fd().unwrap();
    std::io::BufReader::new(std::fs::File::from(out)).read_line(&mut port).unwrap();
    let repo = runtime.repository();
    adapters::git(&repo, &["config", "http.proxy", &format!("http://127.0.0.1:{}", port.trim())]).await.unwrap();
    adapters::git(&repo, &["config", "http.sslVerify", "false"]).await.unwrap();

    let (private, program, environment) = runtime.branch_environment(url).await.unwrap();
    assert!(private.ends_with("landing.git") && environment["GIT_DIR"] == private.to_string_lossy());
    let ask = |directory: &Path, environment: &BTreeMap<String, String>| {
        let mut command = std::process::Command::new(&program);
        let output = command.args(["ls-remote", "--refs", url]).current_dir(directory).env_clear().envs(environment).output().unwrap();
        assert!(!output.status.success());
        std::fs::read_to_string(seen.join("seen")).unwrap_or_default()
    };
    assert_eq!(ask(&private, &environment), "", "the engine's call never reached the proxy");
    let candidate = adapters::git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
    runtime.stage(&candidate, "refs/farcooler/push/test").await.unwrap();
    let (log, (_hold, cancel)) = (dir.path().join("push.output"), tokio::sync::watch::channel(false));
    assert_ne!(runtime.send_branch(url, "refs/heads/x", &candidate, None, &log, cancel).await.unwrap(), Some(0));
    assert!(std::fs::read_to_string(&log).unwrap().contains("github.invalid"), "it was tried");
    assert!(!seen.join("seen").exists(), "nor did its push");
    // In the shared repository, the same one shows the login: what the two above are kept from.
    let mut shared = environment.clone();
    shared.remove("GIT_DIR");
    assert!(ask(&repo, &shared).contains("login Basic "), "the proxy proves nothing if it is never shown a login");
}

/// What a clone leaves out of its history.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Lacks { Commits, Blobs }
/// Which branch of the pull request remote has the commit a ticket starts from. Where it isn't main, main shares no history with it.
#[derive(Clone, Copy, Debug, PartialEq)]
enum On { Main, Another, None }

/// Make the shared repository a clone whose landing ref is at a second commit, and that `lacks` part of the first: the
/// commit itself, as after `--depth=1`, or the file the second one changed, as after `--filter=blob:none`.
async fn incomplete(runtime: &Runtime, f: &Gh, lacks: Lacks, on: On) -> (String, String) {
    let repo = runtime.repository();
    let run = |args: &[&str]| std::process::Command::new("/usr/bin/git").current_dir(&repo)
        .args(["-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "gc.auto=0", "-c", "maintenance.auto=false"])
        .args(args).output().unwrap();
    let git = |args: &[&str]| {
        let output = run(args);
        assert!(output.status.success(), "{args:?}: {}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    };
    std::fs::write(repo.join("history.txt"), "first").unwrap();
    git(&["add", "history.txt"]);
    git(&["commit", "--quiet", "-m", "first"]);
    let first = git(&["rev-parse", "HEAD"]);
    std::fs::write(repo.join("history.txt"), "second").unwrap();
    git(&["commit", "--quiet", "-am", "second"]);
    let second = git(&["rev-parse", "HEAD"]);
    git(&["update-ref", runtime.landing_ref(), &second]);
    let landing = runtime.coding.as_ref().unwrap().landing.clone().unwrap().repository;
    git(&["push", "--quiet", landing.to_str().unwrap(), "HEAD:refs/heads/main"]);
    let sent = if on == On::Main { second.clone() } else { git(&["commit-tree", "-m", "another start", "HEAD^{tree}"]) };
    git(&["push", "--quiet", "--force", f.remote.to_str().unwrap(), &format!("{sent}:refs/heads/main")]);
    if on == On::Another { git(&["push", "--quiet", f.remote.to_str().unwrap(), &format!("{second}:refs/heads/release")]); }
    let object = |id: &str| repo.join(".git/objects").join(&id[..2]).join(&id[2..]);
    match lacks {
        Lacks::Commits => {
            std::fs::write(repo.join(".git/shallow"), format!("{second}\n")).unwrap();
            std::fs::remove_file(object(&first)).unwrap();
            assert_eq!(git(&["rev-parse", "--is-shallow-repository"]), "true");
            assert_eq!(git(&["rev-list", "--count", "HEAD"]), "1");
        }
        Lacks::Blobs => {
            let blob = git(&["rev-parse", &format!("{first}:history.txt")]);
            // As a clone has it: what it holds is in a pack marked as the remote's, which is why the rest may be missing.
            let source = tempfile::tempdir().unwrap();
            let whole = source.path().join("whole.git");
            git(&["clone", "--quiet", "--bare", repo.to_str().unwrap(), whole.to_str().unwrap()]);
            for key in ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"] {
                git(&["-C", whole.to_str().unwrap(), "config", key, "true"]);
            }
            git(&["remote", "add", "partial", &format!("file://{}", whole.display())]);
            git(&["fetch", "--quiet", "--refetch", "--filter=blob:none", "partial"]);
            std::fs::remove_file(object(&blob)).unwrap();
            assert_eq!(git(&["config", "remote.partial.promisor"]), "true");
            assert!(git(&["rev-list", "--objects", "--missing=print", "HEAD"]).contains(&format!("?{blob}")));
        }
    }
    (first, second)
}

/// What a shallow or a partial clone leaves out comes from the remote, whichever branch has it, and the private repository is whole.
#[tokio::test]
async fn a_shallow_or_partial_clone_still_gets_its_pull_request() {
    for (lacks, on) in [(Lacks::Commits, On::Main), (Lacks::Commits, On::Another), (Lacks::Blobs, On::Main), (Lacks::Blobs, On::Another)] {
        let (_dir, mut runtime, f) = hub("pass", "merge").await;
        let (first, second) = incomplete(&runtime, &f, lacks, on).await;
        let definition = per_ticket_pull_request(&runtime, false, 5000);
        enqueue_item(&mut runtime, "w", "one", definition);
        let state = until(&mut runtime, |s| s.items.get("one").is_some_and(|i| matches!(i.phase, Phase::Done | Phase::Failed | Phase::Uncertain))).await;
        assert_eq!(state.items["one"].phase, Phase::Done, "{lacks:?} {on:?}: {:?}", state.items["one"]);
        assert_eq!(prs(&f).len(), 1);
        let private = runtime.landing_repository().await.unwrap();
        assert_eq!(adapters::git(&private, &["rev-parse", "--is-shallow-repository"]).await.unwrap(), "false");
        let pushed = adapters::git(&f.remote, &["rev-parse", &format!("refs/heads/{}", head_of("one"))]).await.unwrap();
        // Ancestry is read there, beyond where the clone stops too, and nothing is missing.
        assert!(runtime.builds_on(&second, &pushed).await.unwrap() && runtime.builds_on(&first, &pushed).await.unwrap());
        adapters::git(&private, &["rev-list", "--objects", "--quiet", &pushed]).await.unwrap();
    }
}

/// Where the remote can't give that history, nothing was sent: the step fails with the reason, and is no unknown outcome.
#[tokio::test]
async fn a_branch_that_cannot_be_copied_for_its_push_fails_with_the_reason() {
    for (lacks, broken) in [(Lacks::Commits, false), (Lacks::Commits, true), (Lacks::Blobs, false), (Lacks::Blobs, true)] {
        let (_dir, mut runtime, f) = hub("pass", "merge").await;
        incomplete(&runtime, &f, lacks, On::None).await;
        if broken {
            let tree = adapters::git(&f.remote, &["rev-parse", "refs/heads/main^{tree}"]).await.unwrap();
            std::fs::remove_file(f.remote.join("objects").join(&tree[..2]).join(&tree[2..])).unwrap();
        }
        let definition = per_ticket_pull_request(&runtime, false, 5000);
        enqueue_item(&mut runtime, "w", "one", definition);
        let state = until(&mut runtime, |s| s.items.get("one").is_some_and(|i| matches!(i.phase, Phase::Failed | Phase::Uncertain))).await;
        let item = &state.items["one"];
        assert_eq!(item.phase, Phase::Failed, "{item:?}");
        let why = item.reason.clone().unwrap_or_default();
        let clone = if lacks == Lacks::Commits { "a shallow clone" } else { "a partial clone" };
        let says = if broken { "couldn’t be fetched" } else { "isn’t on any branch of the remote" };
        assert!(why.contains("nothing was sent") && why.contains(clone) && why.contains(says), "{why}");
        assert_eq!(count(&f, "create"), 0);
        assert!(adapters::git(&f.remote, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{}", head_of("one"))]).await.is_err());
    }
}
