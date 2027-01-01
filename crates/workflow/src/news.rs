//! What an orchestrator is woken for (ov-2258): the runs, landings and machine that need it, read from the state alone.
//! Nothing here keeps time, decides what was told, or sends anything; the daemon's `watch::orchestrator_news` does.
//!
//! A person's gate is never news here: it is on Needs you, and a message grants no approval.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Bound::{Excluded, Unbounded};

use crate::{Item, LandingCi, Phase, Progression, Reviewer, StageKind, State, landing_group_number};

const MINUTE_MS: i64 = 60_000;
/// How long a ticket waits to land, or slots stay free with work to start, before it is news.
const IDLE_MS: i64 = 15 * MINUTE_MS;
/// How long the machine stays over its load or under its disk floor before it is news.
const STRAINED_MS: i64 = 30 * MINUTE_MS;
/// An uncertain step is often settled by the runner's own next look, so only one that outlasts it is news.
const UNCERTAIN_MS: i64 = 30_000;
/// How long a landing that failed after its push is news. Its tickets landed, so nothing of theirs says it is over.
const PUSHED_MS: i64 = 24 * 60 * MINUTE_MS;

/// The principal an orchestrator acts as. A gate that names anyone else is a person's.
const ORCHESTRATOR: &str = "orchestrator";

const JOIN: &str = "join:";
const STALLED: &str = "stalled:";
const ROOM: &str = "room";
const LOAD: &str = "load";
const DISK: &str = "disk";

/// What the live runner says beside the state. Absent while no engine runs.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Machine {
    /// The agent places taken, on every board, of how many.
    pub slots: (usize, usize),
    /// The load average; `None` when it can't be read, which says nothing either way.
    pub load: Option<f64>,
    pub load_limit: u64,
    pub free_bytes: Option<u64>,
    pub floor_bytes: u64,
    /// The tickets that could start now, first in line first.
    pub startable: Vec<String>,
}

/// The landing target `resource`, that CI found red, by the group that pushed `sha`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Red { pub resource: String, pub group: String, pub sha: String }

/// One thing that needs the orchestrator, for as long as it stands.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct News {
    /// Names this one occurrence: another attempt at the same step is other news.
    pub key: String,
    /// What happened, to which ticket, and the engine's own reason.
    pub text: String,
    /// How long it stands before it is told.
    pub after_ms: i64,
    /// The items it is about, the one to file it under first.
    pub items: Vec<String>,
    /// Whether the owner hears of it once it has waited two hours (ov-2244).
    pub owners_later: bool,
}

/// Whether the news `key` is of the machine, which nothing records between two looks.
pub fn is_measured(key: &str) -> bool { [ROOM, LOAD, DISK].contains(&key) }

/// Whether the news `key` has to stand its whole time again before it is told again.
pub fn is_timed(key: &str) -> bool { key.starts_with(JOIN) || is_measured(key) }

/// Whether only the live runner can say that the news `key` is over.
pub fn is_observed(key: &str) -> bool { is_stall(key) || is_measured(key) }

/// Whether the news `key` is a stall: an observation that can end and come again within one attempt, as other news.
pub fn is_stall(key: &str) -> bool { key.starts_with(STALLED) }

/// Everything in `state` that needs the orchestrator at `now`, most urgent first. `reds` are this workspace's red
/// targets: one that another workspace turned red is news here only for what it holds.
pub fn standing(state: &State, reds: &[Red], machine: Option<&Machine>, now: i64) -> Vec<News> {
    let mut news: Vec<News> = reds.iter().map(|red| of_red(state, red)).collect();
    news.extend(state.items.iter().filter(|(id, item)| item.group_of.is_some() && !is_over(state, id, item, now))
        .filter_map(|(id, group)| of_landing(id, group, reds)));
    news.extend(state.items.iter().filter(|(_, item)| item.group_of.is_none()).filter_map(|(id, item)| of_run(state, id, item)));
    if let Some(machine) = machine { of_machine(state, machine, &mut news); }
    news
}

/// This attempt at this step, so a retry that stops again is news again.
fn occurrence(id: &str, item: &Item) -> String {
    format!("{id}:{}:{}:{}:{}:{}:{}", item.run, item.stage, item.iteration, item.attempt, item.retries, item.fence)
}

fn step(item: &Item) -> &str { item.definition.stages.get(item.stage).map_or("its step", |s| s.id.as_str()) }

/// Up to three names, and how many more.
fn named(keys: &[String]) -> String {
    match keys {
        [first, second, third, rest @ ..] if !rest.is_empty() => format!("{first}, {second}, {third} and {} more", rest.len()),
        _ => keys.join(", "),
    }
}

fn landing(id: &str, tickets: &[String]) -> String {
    let number = landing_group_number(id);
    if tickets.is_empty() { format!("Landing {number}") } else { format!("Landing {number} ({})", named(tickets)) }
}

fn tickets(group: &Item) -> Vec<String> {
    if group.members.is_empty() { group.handed.clone() } else { group.members.iter().map(|m| m.item.clone()).collect() }
}

fn of_red(state: &State, red: &Red) -> News {
    let (group, past) = (state.items.get(&red.group), state.archive.get(&red.group).and_then(|a| a.group.as_ref()));
    let tickets = group.map(tickets).or_else(|| past.map(|g| g.tickets.clone())).unwrap_or_default();
    let why = group.and_then(|g| g.group_failure.as_ref()).map(|f| format!(" {}: {}", f.job, f.first_line)).unwrap_or_default();
    let sha = red.sha.get(..7).unwrap_or(&red.sha);
    News { key: format!("red:{}", red.sha), after_ms: 0, owners_later: true,
        text: format!("CI failed on main at {sha}, after {}.{why} Mark its fix with `workflow red-main-fix`.", landing(&red.group, &tickets)),
        items: tickets }
}

/// Whether the landing `id` failed and is done with. Nothing retries one and it stays in the state for good, so its own
/// phase never says so: once it has handed its tickets back, it is over when each has landed, stopped or joined a later
/// landing.
fn is_over(state: &State, id: &str, group: &Item, now: i64) -> bool {
    if group.phase != Phase::Failed || !group.members.is_empty() { return false; }
    if group.pushed.is_some() { return now.saturating_sub(group.since_ms) >= PUSHED_MS; }
    // Ids carry the revision they were made at, in twenty digits, so a later landing's sorts after.
    let joined_later = |ticket: &String| state.items.range::<str, _>((Excluded(id), Unbounded))
        .any(|(_, later)| later.group_of.is_some() && (later.handed.contains(ticket) || later.members.iter().any(|m| m.item == *ticket)))
        || state.archive.range::<str, _>((Excluded(id), Unbounded))
            .any(|(_, later)| later.group.as_ref().is_some_and(|g| g.tickets.contains(ticket)));
    group.handed.iter().all(|ticket| match state.items.get(ticket) {
        Some(run) => run.landed_red_ci().is_some() || run.follows.is_some() || run.definition.is_ticket()
            || matches!(run.phase, Phase::Done | Phase::Cancelled) || joined_later(ticket),
        None => true,
    })
}

fn of_landing(id: &str, group: &Item, reds: &[Red]) -> Option<News> {
    let (word, why) = match group.phase {
        // Red CI on the target is told as that.
        Phase::Failed if group.pushed.is_some() && matches!(group.landing_ci, Some(LandingCi::Red { .. })) => return None,
        Phase::Failed => ("failed", group.failed_reason()),
        Phase::Uncertain => ("is uncertain", uncertain(group)),
        Phase::Stalled => ("stalled", Some(stalled(group))),
        // Behind a main this workspace turned red, the red is the news. Another's red is told nowhere else here.
        Phase::Blocked if group.landing_hold().is_some() => return held_by_red(id, group, reds),
        // Blocked with no such reason is a landing in line.
        Phase::Blocked => ("is blocked", Some(group.failed_reason()?)),
        _ => return of_gate(id, group),
    };
    let tickets = tickets(group);
    Some(News { key: format!("{}:{}", word.trim_start_matches("is "), occurrence(id, group)),
        text: format!("{} {word}: {}", landing(id, &tickets), why.unwrap_or_default()),
        after_ms: if group.phase == Phase::Uncertain { UNCERTAIN_MS } else { 0 },
        owners_later: group.phase == Phase::Uncertain || group.self_test_wait().is_some(), items: tickets })
}

/// A landing that waits for a red main another workspace's landing made.
fn held_by_red(id: &str, group: &Item, reds: &[Red]) -> Option<News> {
    let hold = group.landing_hold()?;
    if reds.iter().any(|red| red.resource == group.resource) { return None; }
    let tickets = tickets(group);
    // By the commit too: held by another red later on, it is blocked again.
    let commit = hold.split_once(" at ").and_then(|(_, rest)| rest.split_whitespace().next()).unwrap_or_default();
    Some(News { key: format!("blocked:{}:{commit}", occurrence(id, group)), after_ms: 0, owners_later: false,
        text: format!("{} is blocked: {hold} Another workspace's landing turned it red.", landing(id, &tickets)), items: tickets })
}

fn uncertain(item: &Item) -> Option<String> {
    Some(item.failure.clone().or_else(|| item.reason.clone()).unwrap_or_else(|| format!("what {} did is unknown.", step(item))))
}

/// What was observed of a step that went quiet.
fn stalled(item: &Item) -> String {
    item.execution.as_ref().map(|e| e.text.clone()).or_else(|| item.reason.clone()).unwrap_or_default()
}

fn of_run(state: &State, id: &str, item: &Item) -> Option<News> {
    // A ticket another run carries stops with that run, and one at rest has no run.
    if item.follows.is_some() || item.definition.is_ticket() { return None; }
    let news = |key: String, text: String, after_ms: i64, owners_later: bool|
        Some(News { key, text, after_ms, owners_later, items: vec![id.to_owned()] });
    let key = |word: &str| format!("{word}:{}", occurrence(id, item));
    match item.phase {
        // It landed, or its landing did not: both are told as the landing's news, which names it.
        Phase::Failed if item.landed_red_ci().is_some() || fell_with_its_landing(state, item) => None,
        Phase::Failed => news(key("failed"), format!("{id} failed at {}", item.failed_reason()?), 0, true),
        Phase::Uncertain => news(key("uncertain"), format!("{id} is uncertain at {}: {}", step(item), uncertain(item)?), UNCERTAIN_MS, true),
        Phase::Stalled => news(key("stalled"), format!("{id} stalled at {}: {}", step(item), stalled(item)), 0, false),
        Phase::WaitingJoin if !item.never_lands => {
            let why = match &item.queue_hold {
                Some(hold) => hold.reason.clone(),
                None if item.left_queue => "It was taken out of its landing and not queued again.".into(),
                None => "Nothing has queued it: `workflow queue` does.".into(),
            };
            news(format!("{JOIN}{}", occurrence(id, item)), format!("{id} has waited 15 minutes to land, in no landing. {why}"), IDLE_MS, false)
        }
        _ => of_gate(id, item),
    }
}

/// Whether `item` failed because the landing it was in did.
fn fell_with_its_landing(state: &State, item: &Item) -> bool {
    let Some(reason) = item.reason.as_deref() else { return false };
    reason.split("Group ").skip(1).filter_map(|rest| rest.split_once(" failed at ").map(|(group, _)| group))
        .any(|group| state.items.get(group).is_some_and(|i| i.group_of.is_some()) || state.archive.contains_key(group))
}

/// A gate that waits for the orchestrator's own word.
fn of_gate(id: &str, item: &Item) -> Option<News> {
    let stage = item.definition.stages.get(item.stage)?;
    let wants = match item.phase {
        Phase::WaitingReview => matches!(&stage.kind, StageKind::Review(Reviewer::Orchestrator(who)) if who == ORCHESTRATOR).then_some("review"),
        Phase::WaitingApproval => matches!(&stage.progression, Progression::AwaitApproval { principal } if principal == ORCHESTRATOR)
            .then_some("approval"),
        _ => None,
    }?;
    let on = item.candidate.as_deref().and_then(|c| c.get(..12)).filter(|c| c.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|c| format!(", on commit {c}")).unwrap_or_default();
    let tickets = if item.group_of.is_some() { tickets(item) } else { vec![id.to_owned()] };
    let who = if item.group_of.is_some() { landing(id, &tickets) } else { id.to_owned() };
    Some(News { key: format!("{wants}:{}", occurrence(id, item)), text: format!("{who} waits for your {wants} at {}{on}.", stage.id),
        after_ms: 0, owners_later: false, items: tickets })
}

fn of_machine(state: &State, machine: &Machine, news: &mut Vec<News>) {
    let in_phase = |phases: &[Phase]| state.items.iter().filter(|(_, i)| !i.definition.is_ticket() && i.group_of.is_none() && i.follows.is_none()
        && phases.contains(&i.phase)).map(|(id, _)| id.clone()).collect::<Vec<_>>();
    let held = in_phase(&[Phase::Held]);
    let over = machine.load.map(|load| load > machine.load_limit as f64);
    let (taken, slots) = machine.slots;
    let mut waiting = machine.startable.clone();
    waiting.extend(held.iter().cloned());
    if taken < slots && over == Some(false) && !waiting.is_empty() {
        let could = match (machine.startable.is_empty(), held.is_empty()) {
            (false, true) => format!("{} could start.", named(&machine.startable)),
            (true, _) => format!("Held: {}.", named(&held)),
            (false, false) => format!("{} could start. Held: {}.", named(&machine.startable), named(&held)),
        };
        news.push(News { key: ROOM.into(), after_ms: IDLE_MS, owners_later: false, items: waiting.clone(),
            text: format!("{} of {slots} build slots have been free for 15 minutes, with load under its limit. {could}", slots - taken) });
    }
    // Whom a strained machine slows: what runs here, and what would.
    let mut slowed = in_phase(&[Phase::Running, Phase::Starting, Phase::WaitingSlot, Phase::Stalled, Phase::WaitingQuestion, Phase::Uncertain]);
    slowed.extend(machine.startable.iter().cloned());
    if slowed.is_empty() { return; }
    if over == Some(true) && let Some(load) = machine.load {
        news.push(News { key: LOAD.into(), after_ms: STRAINED_MS, owners_later: false, items: slowed.clone(),
            text: format!("Load has been over its limit of {} for 30 minutes. It is {load:.0}.", machine.load_limit) });
    }
    if let Some(free) = machine.free_bytes.filter(|free| *free < machine.floor_bytes) {
        const GIB: u64 = 1024 * 1024 * 1024;
        news.push(News { key: DISK.into(), after_ms: STRAINED_MS, owners_later: false, items: slowed,
            text: format!("Free disk has been under its {} GB floor for 30 minutes. {} GB is free.", machine.floor_bytes / GIB, free / GIB) });
    }
}

/// `news` as one line of at most `longest` characters: each keeps what room the shorter ones leave it, and `tail` goes
/// last where there is room for it whole.
pub fn told(news: &[&News], longest: usize, tail: &str) -> String {
    const MOST: usize = 4;
    let shown = &news[..news.len().min(if news.len() > MOST { MOST - 1 } else { MOST })];
    let more = if shown.len() < news.len() { format!("And {} more: run `workflow get`.", news.len() - shown.len()) } else { String::new() };
    let texts: Vec<String> = shown.iter().map(|n| sentence(&n.text)).collect();
    let mut room = longest.saturating_sub(shown.len().saturating_sub(1) + if more.is_empty() { 0 } else { more.chars().count() + 1 });
    let by_length: BTreeSet<(usize, usize)> = texts.iter().enumerate().map(|(i, t)| (t.chars().count(), i)).collect();
    let mut cut = BTreeMap::new();
    for (done, (length, i)) in by_length.into_iter().enumerate() {
        let share = length.min(room / (texts.len() - done));
        room -= share;
        cut.insert(i, if share == length { texts[i].clone() } else {
            let kept: String = texts[i].chars().take(share.saturating_sub(1)).collect();
            format!("{}…", kept.trim_end())
        });
    }
    let mut line: Vec<String> = cut.into_values().collect();
    if !more.is_empty() { line.push(more); }
    let line = line.join(" ");
    if !tail.is_empty() && line.chars().count() + 1 + tail.chars().count() <= longest { format!("{line} {tail}") } else { line }
}

/// `text` on one line, ended as a sentence, so the next piece of news doesn't run into it.
fn sentence(text: &str) -> String {
    let mut line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if !line.ends_with(['.', '!', '?', ')', '`', '…']) { line.push('.'); }
    line
}

#[cfg(test)]
#[path = "news_tests.rs"]
mod tests;
