//! An engine agent that is stuck on a question shows in Needs You (ov-1077).
//!
//! The engine answers every hook with `{}`, and its agents run in a tmux server of their own that the
//! daemon's watcher never samples. So a claude that stopped at the keyboard (a trust or permission question)
//! waited unseen until the turn's three-hour timeout. `watch` runs beside each native build's turn: every
//! `LOOK` it reads the pane, and lists the build here when
//!
//! - the pane shows a question (`Registry::blocked_question`), with that question; or
//! - no hook of the agent's session has been heard `START_WITHIN` after it opened, whatever the pane shows. Time a
//!   landing gate held the agent stopped is not counted.
//!
//! `needs_you::gather` reads `list`; a build leaves it when the question goes, its first hook arrives, or
//! its run ends (`Listed`'s drop). Nothing here types into the pane: the person answers it by watching it
//! (ov-972) or by opening it.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use farcooler_core::activity::Registry;
use farcooler_store::process_cleanups::CleanupLeft;

use crate::native_hold::{self, Seen};

/// How often a running build's pane is read.
#[cfg(not(test))]
const LOOK: Duration = Duration::from_secs(2);
#[cfg(test)]
const LOOK: Duration = Duration::from_millis(50);

/// How long an agent has to be heard from once its launch barrier is released.
const START_WITHIN: Duration = Duration::from_secs(60);
pub(crate) const QUARANTINE_PREFIX: &str = "Agent launch blocked by macOS quarantine.";
/// How the report of a claude stopped at a first-run prompt begins (ov-1705). A failed run keeps it as its reason,
/// and `include_refusals` finds it by this.
pub(crate) const FIRST_RUN_PREFIX: &str = "Claude Code is stopped at a first-run prompt.";

/// What a build whose claude sits at a first-run prompt is reported as: which prompt, and what the owner does about
/// it. Nothing here answers one.
pub(crate) fn first_run_report(command: &str, screen: &str) -> Option<String> {
    use farcooler_core::activity::{first_run, trust};
    if command != "claude" { return None; }
    Some(match first_run::kind(screen)? {
        first_run::Kind::Trust => {
            let folder = trust::read(screen).and_then(|p| p.folder);
            let asked = folder.as_ref().map_or_else(String::new, |f| format!(" ({f})"));
            format!("{FIRST_RUN_PREFIX} Folder trust: “{}” it asks of the build's folder{asked}. Only you can \
                answer it. Run `claude` on this runner in {}, trust it, then retry the run.", trust::QUESTION,
                folder_to_trust(folder.as_deref()))
        }
        // The runner passed the folder; it should never ask (ov-1774). Raised with its own words, never answered.
        first_run::Kind::AddDir => {
            let prompt = first_run::add_dir(screen)?;
            format!("{FIRST_RUN_PREFIX} Directory trust: “{}” it asks of a folder the runner added to its session. \
                Only you can answer it, and the runner never does. It said:\n{}", first_run::ADD_DIR_QUESTION, prompt.text)
        }
        first_run::Kind::Chrome => format!("{FIRST_RUN_PREFIX} Claude in Chrome: it asks whether to use your Chrome \
            browser. Only you can answer it. Run `claude` once on this runner, answer, then retry the run."),
    })
}

/// Where the owner answers the trust prompt for a build asking about `folder`. Trust covers a folder and those under
/// it. A build's private tree (`<workflow root>/tree-wf1-…`) is outside the project's repository, so trusting the
/// repository does nothing: the workflow root covers every build. A worktree named at Start is named itself.
fn folder_to_trust(folder: Option<&str>) -> String {
    let Some(folder) = folder else { return "the folder the prompt names".into() };
    let path = std::path::Path::new(folder);
    let private = path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("tree-wf1"));
    match path.parent().filter(|_| private) {
        Some(root) => format!("{} (the workflow root, which covers every build's folder)", root.display()),
        None => folder.into(),
    }
}

/// How long a build may print nothing and use no CPU before it is reported stalled (ov-1515): long enough for
/// any quiet wait an agent is likely to be in, short enough that its slot isn't lost for the turn's three hours.
pub(crate) const STALLED_AFTER: Duration = Duration::from_secs(10 * 60);
/// How often the process table is read for it.
const PULSE_EVERY: Duration = Duration::from_secs(30);

/// CPU time each of an agent's processes has used, by pid.
pub(crate) type Cpu = HashMap<i32, Duration>;

/// How long an agent has been quiet: no output, and next to no CPU.
#[derive(Default)]
pub(crate) struct Quiet { since: Duration, output: u64, cpu: Option<Cpu>, used: Duration }
impl Quiet {
    /// One look at `now`, with the bytes its terminal has printed so far and its processes' CPU times. True once
    /// it has been quiet for `after`. CPU that can't be read starts the quiet again: it is not "no CPU".
    pub(crate) fn look(&mut self, now: Duration, output: u64, cpu: Option<Cpu>, after: Duration) -> bool {
        let (Some(cpu), Some(before)) = (&cpu, &self.cpu) else {
            *self = Quiet { since: now, output, cpu, used: Duration::ZERO };
            return false;
        };
        // What each process used since the last look; a new one's whole time. One that has ended takes nothing back.
        self.used += cpu.iter().map(|(pid, time)| time.saturating_sub(before.get(pid).copied().unwrap_or_default())).sum::<Duration>();
        let quiet = now.saturating_sub(self.since);
        // An idle terminal program still wakes now and then: up to 2% of one core, or three seconds in all.
        if output != self.output || self.used > (quiet / 50).max(Duration::from_secs(3)) {
            *self = Quiet { since: now, output, cpu: Some(cpu.clone()), used: Duration::ZERO };
            return false;
        }
        self.cpu = Some(cpu.clone());
        quiet >= after
    }
}

/// `ps`'s CPU time: `M:SS.ss` on macOS, `[D-]HH:MM:SS` on Linux.
pub(crate) fn cpu_time(text: &str) -> Option<Duration> {
    let (days, clock) = match text.split_once('-') { Some((d, rest)) => (d.parse::<u64>().ok()?, rest), None => (0, text) };
    let mut seconds = 0.0;
    for part in clock.split(':') { seconds = seconds * 60.0 + part.parse::<f64>().ok()?; }
    Duration::try_from_secs_f64(days as f64 * 86_400.0 + seconds).ok()
}

/// The CPU times of `root` and everything under it, from `ps -axo pid=,ppid=,time=`. `None` when `root` isn't there.
pub(crate) fn cpu_under(table: &str, root: i32) -> Option<Cpu> {
    let rows: Vec<(i32, i32, Duration)> = table.lines().filter_map(|line| {
        let mut words = line.split_whitespace();
        Some((words.next()?.parse().ok()?, words.next()?.parse().ok()?, cpu_time(words.next()?)?))
    }).collect();
    let mut found = Cpu::new();
    let mut parents = vec![root];
    found.insert(root, rows.iter().find(|r| r.0 == root)?.2);
    while let Some(parent) = parents.pop() {
        for (pid, _, time) in rows.iter().filter(|r| r.1 == parent) {
            if found.insert(*pid, *time).is_none() { parents.push(*pid); }
        }
    }
    Some(found)
}

/// Where the watched agent's processes start.
pub(crate) enum Agent {
    /// The agent's hold, which knows its leader.
    Hold(PathBuf),
    #[cfg(test)]
    Process(i32),
}

/// What tells whether a build is still doing anything: the log of what its terminal prints, and its processes.
pub(crate) struct Pulse { pub(crate) log: PathBuf, pub(crate) agent: Agent, pub(crate) after: Duration, pub(crate) every: Duration }
impl Pulse {
    pub(crate) fn of(log: PathBuf, hold: PathBuf) -> Self {
        Self { log, agent: Agent::Hold(hold), after: STALLED_AFTER, every: PULSE_EVERY }
    }

    pub(crate) async fn cpu(&self) -> Option<Cpu> {
        let leader = match &self.agent {
            Agent::Hold(socket) => match native_hold::ask(socket, "group", Duration::from_secs(1)).await {
                native_hold::Answer::Said(line) => line.trim().parse().ok()?,
                _ => return None,
            },
            #[cfg(test)]
            Agent::Process(pid) => *pid,
        };
        let ps = tokio::process::Command::new("ps").args(["-axo", "pid=,ppid=,time="]).kill_on_drop(true).output();
        let out = tokio::time::timeout(Duration::from_secs(5), ps).await.ok()?.ok()?;
        cpu_under(&String::from_utf8_lossy(&out.stdout), leader)
    }
}

/// How many of the terminal's last lines a stall note keeps: enough for a dialog's question, its options and footer.
const STALL_LINES: usize = 30;

/// What a stalled build is reported as: how long, on a line of its own (all an orchestrator is sent of it, ov-2258),
/// then the last lines of its terminal.
pub(crate) fn stalled_report(command: &str, after: Duration, screen: &str) -> String {
    let lines: Vec<&str> = screen.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    let last: Vec<String> = lines[lines.len().saturating_sub(STALL_LINES)..].iter().map(|l| l.chars().take(200).collect()).collect();
    format!("{command} has printed nothing and used no CPU for {} minutes.\nThe last lines of its terminal:\n{}",
        after.as_secs() / 60, last.join("\n"))
}

/// One stuck build.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stuck {
    pub workspace: String,
    pub item: String,
    /// Unix milliseconds, from when it was first seen stuck.
    pub since_ms: i64,
    /// What the pane asks, or why nothing has begun.
    pub question: String,
}

type Key = (String, String);
type Table = Mutex<HashMap<Key, Stuck>>;

/// One list for the process. Under test, one per thread (each test runs on its own), so a test of the
/// list a runner reads (`needs_you::gather`) never sees another test's builds.
#[cfg(not(test))]
static STUCK: LazyLock<Table> = LazyLock::new(Default::default);
#[cfg(test)]
thread_local! { static TABLE: &'static Table = Box::leak(Box::default()); }
#[cfg(test)]
fn table() -> &'static Table { TABLE.with(|t| *t) }
#[cfg(not(test))]
fn table() -> &'static Table { &STUCK }

/// Every build stuck now, oldest first.
pub fn list() -> Vec<Stuck> {
    let mut all: Vec<Stuck> = table().lock().map(|m| m.values().cloned().collect()).unwrap_or_default();
    if let Ok(waiting) = leftovers().lock() {
        let waiting: Vec<_> = waiting.values().filter(|w| overdue(w, now_ms())).collect();
        all.retain(|s| !waiting.iter().any(|w| w.workspace == s.workspace && w.item == s.item));
        all.extend(waiting.into_iter().cloned());
    }
    all.sort_by(|a, b| (a.since_ms, &a.item).cmp(&(b.since_ms, &b.item)));
    all
}

/// Read blocks the engine has committed so they survive a runner restart.
#[cfg(test)]
pub(crate) fn persisted_blocks(store: &farcooler_store::Store) -> Vec<Stuck> {
    persisted_blocks_but(store, &Default::default())
}

/// The blocks the engine has committed, which survive a runner restart, but for an uncertain run on a card in
/// `taken`, whose stop is the orchestrator's (ov-2244).
pub(crate) fn persisted_blocks_but(store: &farcooler_store::Store, taken: &std::collections::HashSet<uuid::Uuid>) -> Vec<Stuck> {
    use farcooler_workflow::Phase;
    let mut items = Vec::new();
    for workspace in store.workflow_workspaces().unwrap_or_default() {
        let Ok(Some(mut state)) = store.workflow_state(&workspace) else { continue };
        let _ = store.workflow_project_disk_waits(&mut state);
        for (item, run) in state.items {
            let waits = leftover_wait(&workspace, &run).is_some_and(|wait| overdue(&wait, now_ms()));
            let question = if run.phase == Phase::Uncertain && !waits {
                if store.workflow_item_task(&workspace, &item).ok().flatten().is_some_and(|card| taken.contains(&card)) { continue; }
                run.failure
            } else {
                run.start_wait().or_else(|| run.self_test_wait()).map(str::to_owned)
            };
            let Some(question) = question else { continue };
            items.push(Stuck { workspace: workspace.clone(), item, since_ms: run.since_ms, question });
        }
    }
    items
}

/// The stopped landing groups with no card of their own, each with its members' cards: uncertain, or held for the
/// check's own self-test. Their stops are the orchestrator's first, as a card's is (`needs_you::stops`, ov-2244).
pub(crate) fn stopped_landings(store: &farcooler_store::Store) -> Vec<(Stuck, Vec<uuid::Uuid>)> {
    let mut landings = Vec::new();
    for workspace in store.workflow_workspaces().unwrap_or_default() {
        let Ok(Some(state)) = store.workflow_state(&workspace) else { continue };
        for (item, run) in state.items {
            let uncertain = run.phase == farcooler_workflow::Phase::Uncertain;
            if run.group_of.is_none() || !uncertain && run.self_test_wait().is_none() { continue; }
            if store.workflow_item_task(&workspace, &item).ok().flatten().is_some() { continue; }
            if leftover_wait(&workspace, &run).is_some_and(|wait| overdue(&wait, now_ms())) { continue; }
            let Some(question) = run.failure else { continue };
            let cards = run.members.iter().filter_map(|m| store.workflow_item_task(&workspace, &m.item).ok().flatten()).collect();
            landings.push((Stuck { workspace: workspace.clone(), item, since_ms: run.since_ms, question }, cards));
        }
    }
    landings
}

/// Hold observations are keyed by effect so a replaced step cannot inherit
/// an earlier agent's wait. The active turn or recovery owns their lifetime.
type LeftoverTable = Mutex<HashMap<Key, Stuck>>;
#[cfg(not(test))]
static LEFTOVERS: LazyLock<LeftoverTable> = LazyLock::new(Default::default);
#[cfg(test)]
thread_local! { static LEFTOVERS: &'static LeftoverTable = Box::leak(Box::default()); }
fn leftovers() -> &'static LeftoverTable {
    #[cfg(not(test))]
    { &LEFTOVERS }
    #[cfg(test)]
    { LEFTOVERS.with(|t| *t) }
}

/// How long the engine has to stop what an agent left before anyone is asked about it (ov-2083). A hold is done within
/// 10 seconds of its agent, and nearly every wait ends there. The ticket says it is waiting from the start.
const STOPS_WITHIN_MS: i64 = 12_000;

fn overdue(wait: &Stuck, now_ms: i64) -> bool { now_ms.saturating_sub(wait.since_ms) >= STOPS_WITHIN_MS }

pub(crate) struct Leftovers { key: Key, item: String, listed: AtomicBool }
impl Leftovers {
    pub(crate) fn new(workspace: &str, effect: &farcooler_workflow::Effect) -> Self {
        Self { key: (workspace.into(), effect.id.clone()), item: effect.item.clone(), listed: AtomicBool::new(false) }
    }

    pub(crate) fn report(&self, reason: Option<String>) {
        let changed = leftovers().lock().is_ok_and(|mut table| {
            let Some(question) = reason else { return table.remove(&self.key).is_some() };
            let since_ms = table.get(&self.key).map_or_else(now_ms, |s| s.since_ms);
            let new = Stuck { workspace: self.key.0.clone(), item: self.item.clone(), since_ms, question };
            // It joins Needs you with no change to what it says.
            let joins = overdue(&new, now_ms()) && !self.listed.swap(true, Ordering::SeqCst);
            table.insert(self.key.clone(), new.clone()).as_ref() != Some(&new) || joins
        });
        if changed { announce_change(uuid::Uuid::parse_str(&self.key.0).ok()); }
    }
}
impl Drop for Leftovers {
    fn drop(&mut self) { self.report(None); }
}

fn leftover_wait(workspace: &str, item: &farcooler_workflow::Item) -> Option<Stuck> {
    let table = leftovers().lock().ok()?;
    [item.pending.as_ref(), item.stopping.as_ref()].into_iter().flatten()
        .find_map(|effect| table.get(&(workspace.into(), effect.clone())).cloned())
}

pub(crate) fn project_leftover_wait(workspace: &str, item: &mut farcooler_workflow::Item) -> bool {
    let Some(Stuck { question: reason, .. }) = leftover_wait(workspace, item) else { return false };
    item.execution = Some(farcooler_workflow::ExecutionView {
        phase: item.phase.clone(), position: None, holders: Vec::new(), text: reason.clone(),
        heavy_lock_wait: None, landing_check: None, landing_wait: None,
    });
    item.reason = Some(reason);
    true
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// A quarantine or first-run refusal stays listed while its run is failed. Retry clears it from the run.
pub(crate) fn include_refusals(store: &farcooler_store::Store, stuck: &mut Vec<Stuck>) {
    for prefix in [QUARANTINE_PREFIX, FIRST_RUN_PREFIX] {
        include_failures(store, prefix, stuck);
    }
}

fn include_failures(store: &farcooler_store::Store, prefix: &str, stuck: &mut Vec<Stuck>) {
    match store.workflow_failures_with_prefix(prefix) {
        Ok(failures) => {
            for failure in failures {
                if stuck.iter().any(|s| s.workspace == failure.workspace && s.item == failure.item) {
                    continue;
                }
                stuck.push(Stuck {
                    workspace: failure.workspace,
                    item: failure.item,
                    since_ms: failure.since_ms,
                    question: failure.reason,
                });
            }
        }
        Err(error) => tracing::warn!(%error, "could not read refused agent launches"),
    }
}

/// What the engine could not stop when a step ended, while it still runs. A cleanup it finished is on the ticket's
/// Activity and never here (ov-2083). What isn't known by its processes is listed for a day. One whose processes can't be
/// looked for just now stays as it was: listed if it was, and otherwise not until a look finds it running.
pub(crate) fn include_process_cleanups(store: &farcooler_store::Store, stuck: &mut Vec<Stuck>) {
    let since = now_ms().saturating_sub(24 * 60 * 60 * 1_000);
    let mut cleanups = match store.workflow_unfinished_cleanups(since) {
        Ok(cleanups) => cleanups,
        Err(error) => return tracing::warn!(%error, "could not read what builds left running"),
    };
    let mut looked_for = Vec::new();
    for cleanup in &mut cleanups {
        cleanup.left.retain(|left| {
            if left.processes.is_empty() { return true; }
            let running = match seen(left) {
                Seen::Gone => return false,
                Seen::Running => true,
                Seen::Unread => look_out().left.iter().any(|(known, running)| known == left && *running),
            };
            looked_for.push((left.clone(), running));
            running
        });
    }
    cleanups.retain(|cleanup| !cleanup.left.is_empty());
    watch_until_gone(looked_for);
    for cleanup in cleanups {
        if stuck.iter().any(|s| s.workspace == cleanup.workspace && s.item == cleanup.item) { continue; }
        stuck.push(Stuck {
            workspace: cleanup.workspace, item: cleanup.item, since_ms: cleanup.at_ms,
            question: cleanup.left.iter().map(|left| left.text.as_str()).collect::<Vec<_>>().join(" "),
        });
    }
}

/// How often what a build left running is looked for, while it is listed.
#[cfg(not(test))]
const GONE_EVERY: Duration = Duration::from_secs(5);
#[cfg(test)]
const GONE_EVERY: Duration = Duration::from_millis(50);

/// Whether anything of `left` still runs: `Unread` when none was found running and some couldn't be looked for.
fn seen(left: &CleanupLeft) -> Seen {
    let mut found = Seen::Gone;
    for process in &left.processes {
        match native_hold::seen(process) {
            Seen::Running => return Seen::Running,
            Seen::Unread => found = Seen::Unread,
            Seen::Gone => {}
        }
    }
    found
}

/// What builds left that hasn't been found gone, each with whether it was ever found running, and the one task that
/// looks for it.
#[derive(Default)]
struct LookOut { left: Vec<(CleanupLeft, bool)>, task: Option<tokio::task::JoinHandle<()>> }

fn look_out() -> std::sync::MutexGuard<'static, LookOut> {
    static LOOK_OUT: Mutex<LookOut> = Mutex::new(LookOut { left: Vec::new(), task: None });
    LOOK_OUT.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Have every list and count read again whenever something in `looked_for` has stopped running: someone ran the command,
/// and nothing else says so. Each read adds to what is looked for, and only its end takes a thing out. So one listed
/// later is looked for too, and one that a read already found gone is still announced to everything that counted it
/// before. One that couldn't be read at first is announced when it is found running.
fn watch_until_gone(looked_for: Vec<(CleanupLeft, bool)>) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
    let mut now = look_out();
    for (left, running) in looked_for { if !now.left.iter().any(|(known, _)| *known == left) { now.left.push((left, running)); } }
    if now.left.is_empty() || now.task.as_ref().is_some_and(|task| !task.is_finished()) { return; }
    now.task = Some(runtime.spawn(async {
        loop {
            // Looked for without the lock, which every read of the list takes.
            let known = look_out().left.clone();
            let looks: Vec<_> = known.into_iter().map(|(left, running)| { let found = seen(&left); (left, running, found) }).collect();
            let changed = looks.iter().any(|(_, running, found)| *found == Seen::Gone || *found == Seen::Running && !running);
            let done = {
                let mut now = look_out();
                now.left.retain_mut(|(left, running)| match looks.iter().find(|(looked, ..)| looked == left) {
                    Some((.., Seen::Gone)) => false,
                    Some((.., Seen::Running)) => { *running = true; true }
                    _ => true,
                });
                // Said under the lock, so a read that adds something next starts a new look-out.
                if now.left.is_empty() { now.task = None; }
                now.left.is_empty()
            };
            if changed { announce(); }
            if done { return; }
            tokio::time::sleep(GONE_EVERY).await;
        }
    }));
}

/// What the runner-wide process-limit item has in place of a ticket's key (ov-1501).
pub(crate) const PROCESS_LIMIT_ITEM: &str = "Process limit";

/// One runner-wide item while the process limit has refused a spawn lately: tmux, git or a build could not
/// start, and terminals and landings fail with it (ov-1501).
pub(crate) fn process_limit(refused: Option<&farcooler_core::process_limit::Refused>, limit: Option<usize>) -> Option<Stuck> {
    let refused = refused?;
    Some(Stuck { workspace: String::new(), item: PROCESS_LIMIT_ITEM.into(), since_ms: refused.first_ms, question: refused.sentence(limit) })
}

/// What an item that speaks for a provider has in place of a ticket's key.
pub(crate) const LIMIT_ITEM: &str = "provider-limit:";

/// A harness as a person reads it.
pub(crate) fn provider_name(harness: &str) -> &'static str { if harness == "codex" { "Codex" } else { "Claude" } }

/// A run the runner started again because its provider's limit lifted (ov-2052).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Resumed { pub workspace: String, pub item: String, pub harness: String, pub stopped_ms: i64 }

/// Runs stopped at a limit were started again: they leave Needs You, and the owner is told once.
pub(crate) fn announce_resumed(resumed: &[Resumed]) {
    announce();
    tell_watchers(|watcher| watcher.web_resumed(resumed));
}

/// One entry for each provider in each workspace whose runs stopped at its limit, however many tickets that
/// stopped (ov-1515). It stays while any of them is stopped there.
pub(crate) fn provider_limits(failures: &[farcooler_store::workflow::WorkflowFailure]) -> Vec<Stuck> {
    let mut grouped: std::collections::BTreeMap<(&str, &str), Vec<(&farcooler_store::workflow::WorkflowFailure, &str)>> = Default::default();
    for failure in failures {
        if let Some((harness, until)) = crate::provider_limit::parse(&failure.reason) {
            grouped.entry((&failure.workspace, harness)).or_default().push((failure, until));
        }
    }
    grouped.into_iter().map(|((workspace, harness), mut stopped)| {
        stopped.sort_by(|a, b| (a.0.since_ms, &a.0.item).cmp(&(b.0.since_ms, &b.0.item)));
        // The latest word on when it lifts.
        let (_, until) = stopped[stopped.len() - 1];
        let mut keys: Vec<&str> = stopped.iter().map(|(f, _)| f.item.as_str()).collect();
        keys.sort_unstable();
        let name = provider_name(harness);
        // What starts again by itself, and what waits for a person because its time couldn't be read (ov-2052).
        let mut unread: Vec<&str> = stopped.iter().filter(|(f, _)| f.lifts_ms.is_none()).map(|(f, _)| f.item.as_str()).collect();
        unread.sort_unstable();
        let next = if unread.is_empty() { "Each starts again by itself when the limit lifts.".to_owned() }
            else if unread.len() == keys.len() { "The runner couldn't read when the limit lifts, so nothing starts again by itself: \
                retry each once it has.".to_owned() }
            else { format!("The runner couldn't read when the limit lifts for {}, so retry that yourself. The rest start again by \
                themselves.", unread.join(", ")) };
        // A landing group's steps list no models.
        let other = if stopped.iter().all(|(f, _)| f.group) { String::new() }
            else { format!(" To move a ticket to another model, run `farcooler workflow model {workspace} <key> <model>`.") };
        Stuck {
            workspace: workspace.into(),
            item: format!("{LIMIT_ITEM}{name}"),
            since_ms: stopped[0].0.since_ms,
            question: format!("{name} is at its usage limit until {until}. It stopped {}. {next}{other}", keys.join(", ")),
        }
    }).collect()
}

/// List each provider's limit, and return the cards it speaks for: each stopped run's, and those of the tickets
/// that follow it.
pub(crate) fn include_limits(store: &farcooler_store::Store, stuck: &mut Vec<Stuck>) -> std::collections::HashSet<uuid::Uuid> {
    let mut cards = std::collections::HashSet::new();
    let failures = match store.workflow_limit_stops(crate::provider_limit::PREFIX) {
        Ok(failures) => failures,
        Err(error) => { tracing::warn!(%error, "could not read runs stopped at a usage limit"); return cards; }
    };
    for failure in &failures {
        let followers = store.workflow_state(&failure.workspace).ok().flatten()
            .and_then(|state| state.items.get(&failure.item).map(|item| item.followers.clone())).unwrap_or_default();
        for key in std::iter::once(&failure.item).chain(&followers) {
            if let Ok(Some(card)) = store.workflow_item_task(&failure.workspace, key) { cards.insert(card); }
        }
    }
    stuck.extend(provider_limits(&failures));
    cards
}

/// Unlists the build when its run ends, however it ends.
pub(crate) struct Startup {
    key: Key,
    command: String,
    opened: tokio::time::Instant,
    activity: Option<std::sync::Arc<crate::workflow_runtime::execution::Activity>>,
    /// Writes a line on the build's ticket.
    log: Option<Log>,
}
/// Writes one line on a build's ticket.
pub(crate) type Log = Box<dyn Fn(&str) + Send + Sync>;
impl Startup {
    pub(crate) fn new(workspace: &str, item: &str, command: &str) -> Self {
        Self {
            key: (workspace.into(), item.into()),
            command: command.into(),
            opened: tokio::time::Instant::now(),
            activity: crate::workflow_runtime::execution::ACTIVITY.try_with(std::sync::Arc::clone).ok(),
            log: None,
        }
    }

    /// Lines the watch writes on the ticket, such as the answer it gave a dialog (ov-1769).
    pub(crate) fn logging_to(mut self, log: Log) -> Self { self.log = Some(log); self }

    /// `quiet` is the report of a build that has gone quiet (`Quiet`), which counts as stalled whether or not it
    /// was ever heard from. `answerable` says the question is claude's question box, which `workflow answer`
    /// answers (ov-1580); a trust or permission prompt is a question too, but only the owner's to answer.
    /// An agent a landing gate holds stopped is paused, not stalled, and that time is not its own (ov-1829).
    pub(crate) fn observe(&self, heard: bool, yielded: Option<&crate::yielding::BuilderGuard>, question: Option<&str>,
        answerable: bool, quiet: Option<&str>) {
        let (held_for, held) = yielded.map_or((Duration::ZERO, false), crate::yielding::BuilderGuard::held);
        let stalled = !heard && !held && self.opened.elapsed().saturating_sub(held_for) >= START_WITHIN;
        let quiet = quiet.filter(|_| !held);
        crate::engine_steering::held_for_landing(&self.key.0, &self.key.1, held);
        let fallback = stalled.then(|| format!(
            "{} has not reported its start within {} seconds. The agent may be blocked during launch or waiting for input.",
            self.command, START_WITHIN.as_secs(),
        ));
        let reason = question.or(quiet).or(fallback.as_deref());
        if let Some(activity) = &self.activity {
            activity.paused.store(held, Ordering::SeqCst);
            if let Ok(mut state) = activity.startup_stall.lock() {
                *state = reason.filter(|_| stalled || quiet.is_some()).map(str::to_owned);
            }
            // A question on the screen is why it is quiet: the run reads it, not a stall (ov-1580).
            if let Ok(mut state) = activity.question.lock() { *state = question.filter(|_| answerable).map(str::to_owned); }
        }
        if let Some(reason) = reason {
            let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_millis() as i64);
            set(&self.key, reason.to_owned(), now_ms);
        } else {
            clear(&self.key);
        }
    }
}
impl Drop for Startup {
    fn drop(&mut self) {
        if let Some(activity) = &self.activity {
            activity.paused.store(false, Ordering::SeqCst);
            if let Ok(mut state) = activity.startup_stall.lock() { *state = None; }
            if let Ok(mut state) = activity.question.lock() { *state = None; }
        }
        clear(&self.key);
    }
}

fn set(key: &Key, question: String, now_ms: i64) {
    let changed = table().lock().is_ok_and(|mut m| {
        let since_ms = m.get(key).map_or(now_ms, |s| s.since_ms);
        let new = Stuck { workspace: key.0.clone(), item: key.1.clone(), since_ms, question };
        m.insert(key.clone(), new.clone()).as_ref() != Some(&new)
    });
    // The step's own row says it waits too (ov-2237).
    if changed { announce_change(uuid::Uuid::parse_str(&key.0).ok()); }
}

fn clear(key: &Key) {
    if table().lock().is_ok_and(|mut m| m.remove(key).is_some()) { announce_change(uuid::Uuid::parse_str(&key.0).ok()); }
}

type Listeners = Mutex<Vec<std::sync::Weak<crate::watch::Watcher>>>;
/// Every watcher that tells clients the Needs You list moved. Nothing polls that list, so a build that
/// becomes stuck, or stops being, has to say so itself.
#[cfg(not(test))]
static LISTENERS: LazyLock<Listeners> = LazyLock::new(Default::default);
// Under test, per thread like `TABLE`, so one test's builds never wake another test's watcher.
#[cfg(test)]
thread_local! { static LISTENER_TABLE: &'static Listeners = Box::leak(Box::default()); }
#[cfg(test)]
fn listeners() -> &'static Listeners { LISTENER_TABLE.with(|t| *t) }
#[cfg(not(test))]
fn listeners() -> &'static Listeners { &LISTENERS }

/// A watcher asks to hear when the list changes.
pub(crate) fn listen(watcher: &std::sync::Arc<crate::watch::Watcher>) {
    if let Ok(mut all) = listeners().lock() { all.push(std::sync::Arc::downgrade(watcher)); }
}

pub(crate) fn announce() { announce_change(None); }

pub(crate) fn announce_change(board: Option<uuid::Uuid>) {
    tell_watchers(|watcher| {
        watcher.announce_needs_you();
        if let Some(board) = board {
            watcher.announce_plan_changed(board, farcooler_store::models::Actor::Runner);
        }
    });
}

/// The engine wrote to `board`'s workflow (ov-1764): an open Plan re-reads its presentation.
pub(crate) fn announce_workflow_moved(board: uuid::Uuid) {
    tell_watchers(|watcher| watcher.announce_workflow_moved(board));
}

/// The agent places moved (ov-1758): every open Plan says how many are taken.
pub(crate) fn announce_slots_taken() {
    tell_watchers(|watcher| watcher.announce_slots_taken());
}

/// An engine step started, ended or paused (ov-2237).
pub(crate) fn announce_agents_moved(board: uuid::Uuid) {
    tell_watchers(|watcher| watcher.announce_plan_changed(board, farcooler_store::models::Actor::Runner));
}

pub(crate) fn announce_landing_progress(board: uuid::Uuid) {
    tell_watchers(|watcher| watcher.announce_plan_changed(board, farcooler_store::models::Actor::Runner));
}

fn tell_watchers(tell: impl Fn(&crate::watch::Watcher)) {
    let live: Vec<_> = listeners().lock().map(|mut all| {
        all.retain(|w| w.strong_count() > 0);
        all.iter().filter_map(|w| w.upgrade()).collect()
    }).unwrap_or_default();
    for watcher in live {
        tell(&watcher);
    }
}

/// What a screen says of an agent that has not been heard from: its question, else nothing.
fn asking(command: &str, screen: &str) -> Option<String> {
    static RULES: LazyLock<Registry> = LazyLock::new(Registry::built_in);
    RULES.blocked_question(command, screen).filter(|q| !q.trim().is_empty())
}

/// Watch one build's pane until the caller drops this future. `heard` is set once the agent's session has
/// spoken. Never returns.
pub(crate) async fn watch(
    startup: Startup, runner: &dyn crate::pane_runner::PaneRunner, pane: &crate::pane_runner::Pane, heard: &AtomicBool,
    yielded: Option<&crate::yielding::BuilderGuard>, pulse: Option<Pulse>,
) -> std::convert::Infallible {
    let mut quiet = Quiet::default();
    let mut pulsed: Option<tokio::time::Instant> = None;
    let mut stalled: Option<String> = None;
    let mut last_screen = String::new();
    let mut look = tokio::time::interval_at(startup.opened + LOOK, LOOK);
    look.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let deadline = tokio::time::sleep_until(startup.opened + START_WITHIN);
    tokio::pin!(deadline);
    let mut deadline_passed = false;
    let mut question = None;
    let mut answerable = false;
    // The auto mode dialog is answered once each time it appears (ov-1769).
    let mut auto_mode_answered = false;
    loop {
        tokio::select! {
            biased;
            _ = &mut deadline, if !deadline_passed => deadline_passed = true,
            screen = async {
                look.tick().await;
                runner.screen(pane).await
            } => {
                if let Ok(screen) = screen {
                    let auto_mode = (startup.command == "claude").then(|| crate::engine_auto_mode::read(&screen)).flatten();
                    if auto_mode.is_none() { auto_mode_answered = false; }
                    if let Some(keys) = auto_mode.as_ref().and_then(|d| d.not_now()).filter(|_| !auto_mode_answered)
                        && crate::engine_question::press(runner, pane, &keys).await.is_ok() {
                        auto_mode_answered = true;
                        if let Some(log) = &startup.log { log(crate::engine_auto_mode::LOGGED); }
                    }
                    // Claude's question box, read whole and with how to answer it (ov-1580); else any other prompt.
                    let boxed = crate::engine_question::read(&screen).map(|q| q.describe(&startup.key.0, &startup.key.1));
                    answerable = boxed.is_some();
                    // A first-run prompt is named with what to do about it (ov-1705).
                    // Any other dialog is left alone and raised whole, not as the one question the rules pick out (ov-1769).
                    question = boxed.or_else(|| first_run_report(&startup.command, &screen))
                        .or_else(|| crate::engine_auto_mode::unknown_dialog(&screen).filter(|_| startup.command == "claude"))
                        .or_else(|| asking(&startup.command, &screen));
                    // The dialog just answered is not a question for anyone.
                    if auto_mode_answered { question = None; }
                    last_screen = screen;
                }
            }
        }
        let (held_for, held) = yielded.map_or((Duration::ZERO, false), crate::yielding::BuilderGuard::held);
        // What was seen before the pause says nothing of the agent once it continues.
        if held { stalled = None; }
        if let Some(pulse) = &pulse
            && pulsed.is_none_or(|at| at.elapsed() >= pulse.every) {
            pulsed = Some(tokio::time::Instant::now());
            let output = std::fs::metadata(&pulse.log).map_or(0, |m| m.len());
            // An agent held for a landing check is quiet because the engine stopped it.
            let cpu = if held { None } else { pulse.cpu().await };
            stalled = quiet.look(startup.opened.elapsed().saturating_sub(held_for), output, cpu, pulse.after)
                .then(|| stalled_report(&startup.command, pulse.after, &last_screen));
        }
        startup.observe(heard.load(Ordering::Relaxed), yielded, question.as_deref(), answerable, stalled.as_deref());
    }
}

#[cfg(test)]
#[path = "engine_stuck_tests.rs"]
mod tests;
