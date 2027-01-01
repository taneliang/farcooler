//! What wakes the owner's browsers that isn't an item in Needs You (ov-1926):
//! tickets that landed, and main turning red.
//!
//! - **Only a runner with a browser that can read it sends one.** The relay's
//!   words can't say which ticket landed, and "Something needs your attention"
//!   isn't true of one, so with no notice key enrolled nothing is sent.
//! - **Landings of one moment are one wake.** The first opens a window as long
//!   as the count notice's; the wake names what landed inside it. The worker
//!   adds them to a landing notification still showing.
//! - **Main red is told once per red spell**, by push target: a landing that
//!   inherits it is not news. The store keeps whether each was told, so one
//!   held for an orchestrator is still owed after a restart; one the store
//!   knows nothing of, from before this daemon started, is old. When
//!   it turns green the relay is told to drop the notice (`main_green`), so a
//!   phone that was off doesn't hear of it afterwards.
//!
//! **What isn't news:** a landing the owner's own write made, and a member's.
//!
//! **Told means the relay took it.** One sender at a time carries the landings,
//! and one main's state, so an older send never lands after a newer one. What
//! it says is read again before each try. News given up on is kept, and
//! `relay_is_back` sends it, as it does a needs-you item. Landings are kept in
//! memory only: a restart while the relay is away forgets them.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

use farcooler_store::{BoardMove, Store};
use farcooler_store::models::{Actor, NoteKind};
use farcooler_store::ticket_lines::Stage;
use farcooler_store::workflow::RedMain;

use super::*;
use crate::needs_you::stops;

/// How long a landing nobody could be told of is still news: as long as the
/// relay keeps a notice for a browser.
const LANDING_NEWS_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Default)]
pub(super) struct Untold {
    landed: Mutex<Landings>,
    main: Mutex<Main>,
}

#[cfg(test)]
impl Untold {
    /// Whether a sender is at work.
    pub(super) fn busy(&self) -> bool {
        locked(&self.landed).sending || locked(&self.main).sending
    }
}

#[derive(Default)]
struct Landings {
    /// What landed and the relay hasn't taken, and when it did, oldest first.
    lines: Vec<(i64, Line)>,
    /// A sender has them: its window is open, or its push is going out.
    sending: bool,
}

/// Main's state, as last read and as last told.
#[derive(Default)]
struct Main {
    /// The targets red at the last look; `None` before the first.
    red: Option<Vec<RedMain>>,
    /// The red targets the relay took word of, or that need none.
    told: BTreeSet<String>,
    /// The relay may hold a red notice of this runner's.
    held: bool,
    /// A sender is on it.
    sending: bool,
    /// The red targets an orchestrator has yet to act on: not the owner's to hear of (ov-2244).
    waiting: BTreeSet<String>,
    /// The red commits an orchestrator was told of.
    handed: BTreeSet<String>,
    /// Each red target and whether it was told, as the store has it.
    kept: BTreeMap<String, bool>,
}

#[derive(Clone, PartialEq, Eq)]
enum MainNews {
    Red(Vec<RedMain>),
    Green,
}

impl Main {
    /// Main as just read. A target that is no longer red is news when it next is.
    /// `due` is when each target would be the owner's to hear of.
    fn look(&mut self, reds: Vec<RedMain>, started: i64, due: &BTreeMap<String, i64>) {
        if self.red.is_none() {
            let old = |r: &&RedMain| due.get(&r.resource).copied().unwrap_or(r.since) < started;
            self.told = reds.iter().filter(|r| self.kept.get(&r.resource).copied().unwrap_or_else(|| old(r))).map(|r| r.resource.clone()).collect();
            self.held = !self.told.is_empty();
        }
        self.told.retain(|t| reds.iter().any(|r| r.resource == *t));
        self.red = Some(reds);
    }

    /// Put in the store whether each red target was told, if that has changed.
    fn keep(&mut self, store: &Store) {
        let now: BTreeMap<String, bool> = self.red.iter().flatten().map(|r| (r.resource.clone(), self.told.contains(&r.resource))).collect();
        if now == self.kept {
            return;
        }
        match store.record_red_main_told(&now) {
            Ok(()) => self.kept = now,
            Err(error) => tracing::warn!(%error, "couldn't record what was told of a red main"),
        }
    }

    /// What the relay is still to be told, if anything.
    fn news(&self) -> Option<MainNews> {
        let reds = self.red.as_deref()?;
        let new: Vec<RedMain> = reds.iter()
            .filter(|r| !self.told.contains(&r.resource) && !self.waiting.contains(&r.resource)).cloned().collect();
        match new.is_empty() {
            false => Some(MainNews::Red(new)),
            true => (reds.is_empty() && self.held).then_some(MainNews::Green),
        }
    }

    /// The relay took `news`, which may be over by now.
    fn took(&mut self, news: &MainNews) {
        match news {
            MainNews::Red(new) => {
                let red = self.red.as_deref().unwrap_or_default();
                self.told.extend(new.iter().map(|r| &r.resource).filter(|t| red.iter().any(|r| r.resource == **t)).cloned());
            }
            MainNews::Green => self.held = false,
        }
    }
}

/// A commit as a person names it.
fn short(sha: &str) -> &str {
    sha.get(..7).unwrap_or(sha)
}

fn locked<T>(of: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    of.lock().unwrap_or_else(|e| e.into_inner())
}

impl Watcher {
    /// The engine moved these cards: those that landed are news.
    pub(crate) fn web_landed(&self, moves: &[BoardMove]) {
        let done = moves.iter().filter(|m| m.to == TaskStatus::Done && m.from != Some(m.to));
        let now = now_millis();
        let lines: Vec<(i64, Line)> = done.filter_map(|m| Some((now, self.landed_line(m.task)?))).collect();
        if lines.is_empty() {
            return;
        }
        locked(&self.web_wakes.untold.landed).lines.extend(lines);
        self.web_send_landed();
    }

    /// Send what landed and hasn't been told, unless a sender already is.
    fn web_send_landed(&self) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        {
            let mut landed = locked(&self.web_wakes.untold.landed);
            if landed.sending || landed.lines.is_empty() {
                return;
            }
            landed.sending = true;
        }
        let (me, every) = (self.me.clone(), self.timing().count_notice_every);
        runtime.spawn(async move {
            loop {
                tokio::time::sleep(every).await;
                let Some(watcher) = me.upgrade() else { return };
                let untold = &watcher.web_wakes.untold.landed;
                let lines = {
                    let mut landed = locked(untold);
                    let since = now_millis() - LANDING_NEWS_MS;
                    landed.lines.retain(|(at, _)| *at > since);
                    landed.lines.clone()
                };
                let count = u32::try_from(lines.len()).unwrap_or(u32::MAX);
                let summary = Summary::new("landed", count, lines.iter().map(|(_, l)| l.clone()).collect());
                // One more landing, and it goes out again with that one in it.
                let still = || locked(untold).lines.len() == lines.len();
                let sent = match lines.is_empty() {
                    true => Sent::Landed,
                    false => watcher.send_news("landed", Some(summary), &still).await,
                };
                let mut landed = locked(untold);
                if sent == Sent::Landed {
                    landed.lines.drain(..lines.len());
                }
                let more = landed.lines.len() > if sent == Sent::Landed { 0 } else { lines.len() };
                if !more {
                    landed.sending = false;
                    drop(landed);
                    watcher.owed(sent);
                    return;
                }
            }
        });
    }

    /// `task` as a landing names it, unless it closed without landing or isn't
    /// news to the owner.
    fn landed_line(&self, task: Uuid) -> Option<Line> {
        let store = &self.service.store;
        if store.ticket_line(task).ok()?.stage != Stage::Landed {
            return None;
        }
        let moved = store.notes_for(task, Some(NoteKind::StatusChange)).ok()?.into_iter().max_by_key(|n| n.at);
        let task = store.get_task(task).ok()?;
        let whose = concern::whose_task(store, &task);
        if moved.is_some_and(|n| n.actor == Actor::User) || concern::push_to(whose.as_ref()).member.is_some() {
            return None;
        }
        Some(Line {
            id: format!("landed:{}", task.id),
            line: task.key,
            about: task.title,
            ticket: Some(task.id.to_string()),
            terminal: None,
            workspace: Some(task.workspace_id.to_string()),
        })
    }

    /// The landings moved: main may have turned red, or green again.
    pub(crate) fn web_main(&self) {
        // A landing that stopped is told on the same moves (ov-2244).
        self.tell_orchestrator_of_landings();
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        {
            // Held over the read, so of two boards' passes the later look is the one kept.
            let mut main = locked(&self.web_wakes.untold.main);
            let Ok(reds) = self.service.store.workflow_red_mains() else { return };
            let now = now_millis();
            // When each would be the owner's: at once, or an hour on where an orchestrator takes it first.
            let mut due = BTreeMap::new();
            main.waiting.clear();
            for red in &reds {
                let held = Uuid::parse_str(&red.workspace).is_ok_and(|w| stops::orchestrated(&self.service, w));
                let at = if held { self.red_due(red) } else { Some(red.since) };
                due.insert(red.resource.clone(), at.unwrap_or(i64::MAX));
                if held && at.is_none_or(|at| now < at) {
                    main.waiting.insert(red.resource.clone());
                    if main.handed.insert(red.sha.clone()) {
                        self.tell_orchestrator_of_red(red);
                    }
                }
            }
            if main.red.is_none() {
                main.kept = self.service.store.red_main_told().unwrap_or_default();
            }
            main.look(reds, self.web_wakes.started_ms.load(Ordering::SeqCst), &due);
            main.keep(&self.service.store);
            if main.sending || main.news().is_none() {
                return;
            }
            main.sending = true;
        }
        let me = self.me.clone();
        runtime.spawn(async move {
            let Some(watcher) = me.upgrade() else { return };
            let untold = &watcher.web_wakes.untold.main;
            let mut sent;
            loop {
                let news = {
                    let mut main = locked(untold);
                    let Some(news) = main.news() else {
                        main.sending = false;
                        sent = Sent::Landed;
                        break;
                    };
                    // From the first try: one it never answered may have reached it.
                    main.held |= matches!(news, MainNews::Red(_));
                    news
                };
                let (web, summary) = match &news {
                    MainNews::Green => ("main_green", None),
                    MainNews::Red(new) => {
                        let count = u32::try_from(new.len()).unwrap_or(u32::MAX);
                        ("main_red", Some(Summary::new("main_red", count, new.iter().map(|r| watcher.red_line(r)).collect())))
                    }
                };
                let still = || locked(untold).news().as_ref() == Some(&news);
                sent = watcher.send_news(web, summary, &still).await;
                let mut main = locked(untold);
                if sent == Sent::Landed {
                    main.took(&news);
                    main.keep(&watcher.service.store);
                } else if main.news().as_ref() == Some(&news) {
                    main.sending = false;
                    break;
                }
            }
            watcher.owed(sent);
        });
    }

    /// The relay is back after a push was given up: tell it the news it missed.
    pub(super) fn web_news_again(&self) {
        self.web_send_landed();
        self.web_main();
        self.web_send_resumed();
    }

    /// A sender is done. If it gave up, the next beat that lands starts another:
    /// said again here, as a beat since found this one still at it.
    pub(super) fn owed(&self, sent: Sent) {
        if sent == Sent::Unreached {
            self.web_wakes.lost.store(true, Ordering::SeqCst);
        }
    }

    /// The tickets whose landing main went red at.
    fn red_tickets(&self, red: &RedMain) -> Vec<String> {
        let state = self.service.store.workflow_state(&red.workspace).ok().flatten();
        state
            .map(|s| match (s.items.get(&red.group), s.archive.get(&red.group).and_then(|a| a.group.as_ref())) {
                (Some(group), _) => group.members.iter().map(|m| m.item.clone()).collect(),
                (None, Some(group)) => group.tickets.clone(),
                (None, None) => Vec::new(),
            })
            .unwrap_or_default()
    }

    /// When a red main an orchestrator takes is the owner's to hear of, or `None` while the orchestrator's question
    /// about it is what they have. Marking a fix to jump the queue is somebody acting on it, as of when it was marked.
    fn red_due(&self, red: &RedMain) -> Option<i64> {
        let store = &self.service.store;
        let marked = store.workflow_red_main_fix().ok().flatten().filter(|(workspace, _)| *workspace == red.workspace)
            .and_then(|(workspace, item)| store.workflow_red_main_fix_marked_ms(&workspace, &item).ok().flatten());
        stops::acted_without_card(&self.service, &red.workspace, short(&red.sha), red.since, &[])
            .map(|acted| acted.max(marked.unwrap_or(acted)).saturating_add(stops::ACT_WITHIN_MS))
    }

    /// Main went red where an orchestrator takes it first: told on one of the landing's cards (ov-2244).
    fn tell_orchestrator_of_red(&self, red: &RedMain) {
        let store = &self.service.store;
        let card = self.red_tickets(red).iter().find_map(|t| store.workflow_item_task(&red.workspace, t).ok().flatten());
        let Some(task) = card.and_then(|id| store.get_task(id).ok()) else { return };
        let body = format!("Main is red at {}, and it is yours to settle. The owner isn't told unless nobody acts for an hour: \
            mark the fix with `workflow red-main-fix`. If only they can decide, `task create` a card for it, then `task ask \
            <its key> --body \"… {sha} …\" --decider owner --option \"…\"`, naming {sha} in it.", short(&red.sha), sha = short(&red.sha));
        let extra = serde_json::json!({ "message": { "to": "the orchestrator" } });
        match store.send_runner_notice(task.id, &body, extra) {
            Ok(_) => {
                self.announce_task_changed(&task, None, Actor::Runner);
                self.message_queued();
            }
            Err(farcooler_core::DomainError::Conflict { what: "typing_off" }) => {}
            Err(error) => tracing::warn!(%error, "couldn't tell the orchestrator main is red"),
        }
    }

    /// "Main is red", and which commit and tickets it went red at.
    fn red_line(&self, red: &RedMain) -> Line {
        let tickets = self.red_tickets(red);
        let overdue = Uuid::parse_str(&red.workspace).is_ok_and(|w| stops::orchestrated(&self.service, w))
            && self.red_due(red).is_some_and(|due| now_millis() >= due);
        let unacted = if overdue { " No one has acted on it for an hour." } else { "" };
        let after = match tickets.len() {
            0 => String::new(),
            1..=3 => format!(", after {} landed", tickets.join(", ")),
            many => format!(", after {many} tickets landed"),
        };
        Line {
            id: format!("main_red:{}", red.sha),
            line: farcooler_core::MAIN_IS_RED.to_string(),
            about: format!("CI failed at {}{after}.{unacted}", short(&red.sha)),
            ticket: None,
            terminal: None,
            workspace: Uuid::parse_str(&red.workspace).ok().map(|w| w.to_string()),
        }
    }

    /// Send `web` with `summary` sealed, for as long as `still` says it is what
    /// there is to tell. A count notice with no count, so a relay that doesn't
    /// know the word does nothing with it. With nobody to read it, it is told.
    pub(super) async fn send_news(&self, web: &'static str, summary: Option<Summary>, still: &(dyn Fn() -> bool + Send + Sync)) -> Sent {
        let Some(pairing) = self.audience() else { return Sent::Landed };
        let said = |s: &Summary| s.lines.iter().map(|l| format!("{} / {}", l.line, l.about)).collect::<Vec<_>>().join("\n");
        self.tap(Tapped { kind: Some("count"), web: Some(web), subtitle: summary.as_ref().map(said).unwrap_or_default(), ..Tapped::default() });
        let sealed = summary.as_ref().map(|s| notice_seal::sealed_to_owner(&self.service, s)).unwrap_or_default();
        let Some(pairing) = pairing.filter(|_| summary.is_none() || !sealed.is_empty()) else { return Sent::Landed };
        let outgoing = Outgoing { kind: Some("count"), web: Some(web), sealed: &sealed, install: Some(self.service.install_id()), ..Outgoing::default() };
        self.send_until_landed(pairing, &outgoing, still).await
    }
}
