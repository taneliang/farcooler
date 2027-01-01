//! What wakes the owner's browsers and phone by Web Push (ov-1904). Its own
//! file to keep `watch.rs` inside its size budget.
//!
//! The relay wakes browsers for a blocked agent, a decision, a block and a
//! review by itself (`wakeFor` in `services/relay/src/web-push.ts`). Until
//! ov-1904 that was all: an orchestrator's finished turn and every needs-you
//! item that only moved the count (a card the engine moved, a failed turn, a
//! stuck build) reached the native apps' banners, or nothing once those were
//! removed. This runner now says both, in the notice's `web`:
//!
//! - **`finished`**, on an orchestrator's `done` notice. Not a failed turn,
//!   which is a needs-you item and is told as one.
//! - **`needs`**, on the count notice, when the list holds an item no waking
//!   notice has told of (`Watcher::web_news`).
//!
//! **What isn't news:** an item from before this daemon started, unless it is a stop held back for an orchestrator
//! and not told since (ov-2244); one on a pane
//! the owner has on screen; a member's, who is pushed themselves (ov-633); one
//! the owner's own write made; and one that left the list and came back within
//! `AGAIN_AFTER_MS`, until that has passed. A task whose notice window is open
//! is left for its own notice, and looked at again after.
//!
//! **A landing and a red main** wake them too (ov-1926, `news`), but only
//! browsers that can read which: neither is an item in the list.
//!
//! **A usage limit** is one item for each provider, however many tickets and
//! boards it stopped, and wakes them once until work has resumed (ov-2052,
//! `resumed`), which is told once too.
//!
//! **What it is about goes sealed** (ov-1926, `push::notice_seal`): the
//! needs-you list's first few items, or the orchestrator that finished, in
//! words only the owner's browsers can read.
//!
//! **A push that doesn't reach the relay is tried again** (`RETRIES`), and one
//! given up is noted: the next beat that lands sends the count again, and with
//! it whatever item was never told, and the news (`news`) it missed.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

use farcooler_store::models::TaskStatus;
use uuid::Uuid;

use super::{Tapped, Watcher, now_millis};
use crate::needs_you::concern;
use crate::push::notice_seal::{self, Line, Sealed, Summary};
use crate::push::{Outgoing, Pairing, Sent};

/// Landings, and main going red (ov-1926).
mod news;
/// Work that resumed after a usage limit (ov-2052).
mod resumed;
pub(super) use resumed::RESUMED_AFTER;

/// How soon an item that left the list and came back may wake anyone again:
/// the relay's own limit on a member's needs-you push.
const AGAIN_AFTER_MS: i64 = 2 * 60 * 1000;

/// How long after the daemon starts a pane's item is taken for an old one. A
/// restarted daemon dates a blocked pane from its first look at it.
const SETTLE_MS: i64 = 30 * 1000;

/// When a push that didn't reach the relay is tried again, in
/// `Timing::push_retry`s after each failure: 2 s, 10 s and a minute.
const RETRIES: [u32; 3] = [1, 5, 30];

/// What the browsers have been woken for.
pub(super) struct Wakes {
    started_ms: std::sync::atomic::AtomicI64,
    told: std::sync::Mutex<Told>,
    /// Whether a push was given up since the relay was last reached.
    lost: AtomicBool,
    untold: news::Untold,
    resumes: resumed::Resumes,
}

#[derive(Default)]
struct Told {
    /// Whether the list has been read since the daemon started.
    read: bool,
    items: HashMap<String, Entry>,
}

/// An item told, or one that needs no telling.
struct Entry {
    at_ms: i64,
    /// It has left the list since.
    gone: bool,
}

impl Entry {
    fn now(at_ms: i64) -> Entry {
        Entry { at_ms, gone: false }
    }
}

impl Default for Wakes {
    fn default() -> Self {
        Wakes { started_ms: now_millis().into(), told: Default::default(), lost: AtomicBool::new(false), untold: Default::default(), resumes: Default::default() }
    }
}

impl Wakes {
    /// The owner moved `task` to `to` themselves: its item isn't news to them.
    pub(super) fn owners_own(&self, task: Uuid, to: TaskStatus) {
        let kind = match to {
            TaskStatus::NeedsDecision => "decision",
            TaskStatus::InReview => "review",
            _ => return,
        };
        self.told.lock().unwrap_or_else(|e| e.into_inner()).items.insert(format!("{kind}:{task}"), Entry::now(now_millis()));
    }

    /// Take the daemon to have started at `ms`, so a test's items are new.
    #[cfg(test)]
    pub(super) fn started_at(&self, ms: i64) {
        self.started_ms.store(ms, Ordering::SeqCst);
    }
}

/// One read of the needs-you list.
pub(super) struct Read {
    pub count: u32,
    /// The pull-request review requests among `count` (ov-590).
    pub prs: u32,
    items: Vec<Item>,
}

struct Item {
    key: String,
    /// `None` for a board's theme, which doesn't say.
    since_ms: Option<i64>,
    task: Option<Uuid>,
    terminal: Option<Uuid>,
    /// What a browser is told of it; `None` for a theme's ask.
    line: Option<Line>,
}

/// What `item` is, in a notification's words: whose it is and what it asks,
/// then its question or its ticket's title. `None` for a quiet notice.
fn line_of(item: &farcooler_protocol::v1::NeedsYouItem, task: Option<Uuid>, terminal: Option<Uuid>) -> Option<Line> {
    use farcooler_protocol::v1::NeedsYouKind as K;
    let key = item.task.as_ref().map(|t| t.key.as_str()).filter(|k| !k.is_empty());
    let pane = item.terminal.as_ref().map(|t| t.label.as_str()).filter(|l| !l.is_empty());
    let who = key.or(pane).unwrap_or("An agent");
    let title = item.task.as_ref().map(|t| t.title.clone()).unwrap_or_default();
    let either = |a: &String, b: &String| if a.trim().is_empty() { b.clone() } else { a.clone() };
    let (line, about) = match item.kind() {
        K::Blocked if let Some(provider) = resumed::limited(&item.id) => (format!("{provider} is at its usage limit"), item.question.clone()),
        K::Ask => (format!("{who} asks your permission"), either(&item.question, &title)),
        K::Blocked => (format!("{who} is waiting for you"), either(&item.question, &title)),
        // What is asked, in the asker's words: the ticket's title alone doesn't say what waits (ov-2244).
        K::Decision => {
            let asked = if item.question == crate::needs_you::UNASKED { &title } else { &item.question };
            (format!("{who} needs your decision"), either(asked, &title))
        }
        K::Review => (format!("{who} is ready for your review"), either(&title, &item.question)),
        K::PrReview => ("A pull request needs your review".to_string(), either(&item.question, &title)),
        K::PrThread => (format!("{who}: a review thread needs you"), either(&item.question, &title)),
        K::ClaudeLogin => ("A Claude login needs signing in".to_string(), item.question.clone()),
        K::Fyi | K::Unspecified => return None,
    };
    let ticket = task.map(|t| t.to_string());
    let terminal = terminal.filter(|_| ticket.is_none()).map(|t| t.to_string());
    let workspace = Uuid::from_slice(&item.workspace_id).ok().map(|w| w.to_string());
    Some(Line { id: item.id.clone(), line, about, ticket, terminal, workspace })
}

/// What an orchestrator's finished turn is, in a notification's words.
/// `workspace` is the one it leads, so a tap opens that one's orchestrator (ov-2113).
fn finished(o: &Outgoing<'_>, workspace: Option<Uuid>) -> Summary {
    let who = if o.label.trim().is_empty() { "The orchestrator" } else { o.label };
    let terminal = o.terminal.map(str::to_string);
    let id = format!("finished:{}", o.terminal.unwrap_or_default());
    Summary::new("finished", 1, vec![Line { id, line: format!("{who} is waiting for you"), about: o.said.to_string(), ticket: None, terminal, workspace: workspace.map(|w| w.to_string()) }])
}

/// What a read of the list holds that the browsers haven't been told.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct News {
    pub wake: bool,
    /// Something may become news with no further change: look again.
    pub later: bool,
}

/// Whether `o` wakes browsers about the needs-you list: `wakeFor`'s rule, and
/// the relay's for an ask offered on a blocked pane.
fn tells_of_items(o: &Outgoing<'_>) -> bool {
    o.alert
        && match o.kind {
            None => o.status == "blocked",
            Some("ask") => o.ask.is_some(),
            Some("task") => matches!(o.event, Some("decision" | "blocked" | "review")),
            _ => o.web == Some("needs"),
        }
}

impl Watcher {
    /// The list, as `needs_you_count` counts it, with what tells one item
    /// from another.
    pub(super) async fn needs_you_read(&self) -> Option<Read> {
        #[cfg(test)]
        self.counts_gathered.fetch_add(1, Ordering::SeqCst);
        let themes = self.service.store.theme_asks().ok()?;
        let inputs = crate::needs_you::gather(&self.service, self).await.ok()?;
        let listed = crate::needs_you::assemble(&inputs, std::time::SystemTime::now());
        let requests = listed.iter().filter(|i| i.kind() == farcooler_protocol::v1::NeedsYouKind::PrReview).count();
        let id = |bytes: &[u8]| Uuid::from_slice(bytes).ok();
        let mut items: Vec<Item> = listed
            .iter()
            .map(|i| {
                let (task, terminal) = (i.task.as_ref().and_then(|t| id(&t.id)), i.terminal.as_ref().and_then(|t| id(&t.id)));
                Item {
                    // A provider's limit is one item, on however many boards.
                    key: resumed::limited(&i.id).map_or_else(|| i.id.clone(), resumed::limit_key),
                    since_ms: i.since.as_ref().map(|t| t.seconds * 1000 + i64::from(t.nanos) / 1_000_000),
                    task,
                    terminal,
                    line: line_of(i, task, terminal),
                }
            })
            .collect();
        for (board, asks) in &themes {
            items.extend((0..*asks).map(|n| Item { key: format!("theme:{board}:{n}"), since_ms: None, task: None, terminal: None, line: None }));
        }
        Some(Read {
            count: crate::plan_glance::needs_you(listed.len(), themes.values().sum()),
            prs: u32::try_from(requests).unwrap_or(u32::MAX),
            items,
        })
    }

    /// Whether `read` holds an item worth waking the owner's browsers for.
    pub(super) fn web_news(&self, read: &Read) -> News {
        let now = now_millis();
        let started = self.web_wakes.started_ms.load(Ordering::SeqCst);
        let windows: HashSet<Uuid> = self.task_notices.lock().unwrap_or_else(|e| e.into_inner()).keys().copied().collect();
        let members = self.service.store.any_members().unwrap_or(false);
        let present: HashSet<&str> = read.items.iter().map(|i| i.key.as_str()).collect();

        let mut told = self.web_wakes.told.lock().unwrap_or_else(|e| e.into_inner());
        let first = !std::mem::replace(&mut told.read, true);
        told.items.retain(|key, entry| {
            // Runs started again after a limit may stop at it again: the same stop, until work has really resumed.
            if resumed::limited(key).is_some_and(|provider| present.contains(key.as_str()) || self.web_wakes.resumes.unsure(provider)) {
                entry.gone = !present.contains(key.as_str());
                return true;
            }
            entry.gone |= !present.contains(key.as_str());
            !entry.gone || now - entry.at_ms < AGAIN_AFTER_MS
        });
        // Stops held back from the owner are still to be told, however old (`needs_you::stops`).
        let owed = self.service.store.owed_stops().unwrap_or_default();
        let mut paid = Vec::new();
        let mut news = News::default();
        for item in &read.items {
            match told.items.get(&item.key) {
                Some(entry) if entry.gone => {
                    news.later = true;
                    continue;
                }
                Some(_) => continue,
                None => {}
            }
            let settle = if item.terminal.is_some() { SETTLE_MS } else { 0 };
            let old = !owed.contains(&item.key) && item.since_ms.map_or(first, |since| since < started + settle);
            if old || item.terminal.is_some_and(|t| self.is_watched(t, now)) || (members && self.is_a_members(item)) {
                told.items.insert(item.key.clone(), Entry::now(now));
                paid.extend(owed.get(&item.key).cloned());
            } else if item.task.is_some_and(|t| windows.contains(&t)) {
                news.later = true;
            } else {
                news.wake = true;
            }
        }
        self.web_paid(&paid);
        news
    }

    /// These items need no telling any more.
    fn web_paid(&self, items: &[String]) {
        if !items.is_empty() && let Err(error) = self.service.store.paid_stops(items) {
            tracing::warn!(%error, "couldn't record what the owner was told of");
        }
    }

    /// Each item's notice line and what it is about.
    #[cfg(test)]
    pub(crate) async fn web_lines(&self) -> Vec<(String, String)> {
        let Some(read) = self.needs_you_read().await else { return Vec::new() };
        read.items.iter().filter_map(|i| i.line.as_ref()).map(|l| (l.line.clone(), l.about.clone())).collect()
    }

    /// What the owner's browsers are told `read` holds: its count, and its
    /// first items that are the owner's or nobody's. The count is the one the
    /// app's Needs you shows, which its icon takes (ov-2210): a quiet notice
    /// and a theme's ask have no line, and aren't in it.
    fn needs_summary(&self, read: &Read) -> Summary {
        let members = self.service.store.any_members().unwrap_or(false);
        let lines = read.items.iter().filter(|i| !(members && self.is_a_members(i))).filter_map(|i| i.line.clone()).take(notice_seal::LINES).collect();
        let count = read.items.iter().filter(|i| i.line.is_some()).count();
        Summary::new("needs", u32::try_from(count).unwrap_or(u32::MAX), lines)
    }

    /// What needs `handle`, a member, sealed to their own devices (ov-2130):
    /// their items alone, as `needs_summary` says the owner's. Nothing when
    /// they have no notice key here, or the list can't be read.
    pub(super) async fn sealed_for_member(&self, handle: &str) -> Vec<Sealed> {
        let Some(read) = self.needs_you_read().await else { return Vec::new() };
        let lines: Vec<Line> = read.items.iter().filter(|i| self.member_of(i).as_deref() == Some(handle)).filter_map(|i| i.line.clone()).collect();
        if lines.is_empty() {
            return Vec::new();
        }
        let summary = Summary::new("needs", u32::try_from(lines.len()).unwrap_or(u32::MAX), lines);
        notice_seal::sealed_to_member(&self.service, handle, &summary)
    }

    /// Whether `item` is a member's, whose own push tells them (`member_push`).
    fn is_a_members(&self, item: &Item) -> bool {
        self.member_of(item).is_some()
    }

    /// The member `item` is, if it is one's.
    fn member_of(&self, item: &Item) -> Option<String> {
        let store = &self.service.store;
        let whose = match (item.terminal, item.task) {
            (Some(terminal), _) => concern::whose_terminal(store, terminal),
            (None, Some(task)) => store.get_task(task).ok().and_then(|t| concern::whose_task(store, &t)),
            (None, None) => None,
        };
        concern::push_to(whose.as_ref()).member
    }

    /// A waking notice is going out: everything listed is told by it. Said
    /// before it lands, so a count notice sent while it is tried again doesn't
    /// wake for the same items. Answers those it is the first to tell of.
    fn web_telling(&self, read: &Read) -> Vec<String> {
        let now = now_millis();
        let mut told = self.web_wakes.told.lock().unwrap_or_else(|e| e.into_inner());
        read.items
            .iter()
            .filter(|i| told.items.insert(i.key.clone(), Entry::now(now)).is_none_or(|before| before.gone))
            .map(|i| i.key.clone())
            .collect()
    }

    /// It never landed, so `items` are still to be told.
    fn web_untold(&self, items: &[String]) {
        let mut told = self.web_wakes.told.lock().unwrap_or_else(|e| e.into_inner());
        told.items.retain(|key, _| !items.contains(key));
    }

    /// Send `outgoing` if paired; `true` once it has landed. A test's tap
    /// with no pairing counts as landed.
    ///
    /// Every notice goes out naming this runner by its install id, here and
    /// not at each caller, so none can forget it: the relay keys its needs-you
    /// count by it, since the label the app pairs under is "This Mac" on every
    /// Mac and a re-pair is a new token for the same runner.
    ///
    /// One that doesn't reach the relay is tried again (`RETRIES`), so a
    /// caller waits about two minutes at most for `false`. Each is a task of
    /// its own but the pull-request poll, which has minutes to spare. Not a
    /// working card, or an ask, whose sender holds `ask_sync`: the next one
    /// replaces it. A relay that took it and answered too late is sent it
    /// twice, which buzzes again under one banner; a lost one is never seen.
    pub(super) async fn deliver_push(&self, pairing: Option<Pairing>, outgoing: Outgoing<'_>) -> bool {
        let outgoing = Outgoing { install: Some(self.service.install_id()), ..outgoing };
        let read = if tells_of_items(&outgoing) { self.needs_you_read().await } else { None };
        let telling = read.as_ref().map(|read| self.web_telling(read)).unwrap_or_default();
        let summary = match (&read, outgoing.web) {
            (_, Some("finished")) => {
                let pane = outgoing.terminal.and_then(|t| Uuid::parse_str(t).ok());
                Some(finished(&outgoing, pane.and_then(|t| self.service.store.get_terminal(t).ok()?.workspace_id)))
            }
            (Some(read), _) => Some(self.needs_summary(read)),
            _ => None,
        };
        let sealed = summary.map(|s| notice_seal::sealed_to_owner(&self.service, &s)).unwrap_or_default();
        let outgoing = Outgoing { sealed: &sealed, ..outgoing };
        let landed = match pairing {
            Some(pairing) => self.send_until_landed(pairing, &outgoing, &|| true).await == Sent::Landed,
            None => true,
        };
        match landed {
            true => self.web_paid(&telling),
            false => self.web_untold(&telling),
        }
        landed
    }

    /// Send `outgoing`, trying again (`RETRIES`) while `still` says it is worth
    /// it. `Unreached` is one given up, or that stopped being worth it.
    async fn send_until_landed(&self, mut pairing: Pairing, outgoing: &Outgoing<'_>, still: &(dyn Fn() -> bool + Send + Sync)) -> Sent {
        let replaced = outgoing.status == "working" || outgoing.kind == Some("ask");
        let mut waits = if replaced { &[][..] } else { &RETRIES[..] }.iter();
        let mut attempt = 1;
        loop {
            match crate::push::notify(&self.push, &pairing, outgoing, attempt).await {
                Sent::Landed => {
                    // Its count may be old by now, and is the relay's last.
                    if attempt > 1 {
                        self.schedule_count_notice();
                    }
                    return Sent::Landed;
                }
                Sent::Refused => return Sent::Refused,
                Sent::Unreached => {}
            }
            let Some(wait) = waits.next() else {
                if !replaced {
                    tracing::error!(attempts = attempt, "gave up on a push; what still needs you is sent when the relay is back");
                    self.web_wakes.lost.store(true, Ordering::SeqCst);
                }
                return Sent::Unreached;
            };
            tokio::time::sleep(self.timing().push_retry * *wait).await;
            attempt += 1;
            if !still() {
                return Sent::Unreached;
            }
            // Unpaired, or paired anew, while it waited.
            let Some(now) = Pairing::load_in(self.service.root_dir()) else { return Sent::Refused };
            pairing = now;
        }
    }

    /// The relay took a beat: if a push was given up, send the count
    /// again, and what landed or turned main red meanwhile.
    pub(super) fn relay_is_back(&self) {
        if self.web_wakes.lost.swap(false, Ordering::SeqCst) {
            self.schedule_count_notice();
            self.web_news_again();
        }
    }
}

#[cfg(test)]
#[path = "web_wake_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "cleanup_count_tests.rs"]
mod cleanup_count_tests;
