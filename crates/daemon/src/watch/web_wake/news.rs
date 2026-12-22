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
//!   inherits it is not news. One from before this daemon started is old. When
//!   it turns green the relay is told to drop the notice (`main_green`), so a
//!   phone that was off doesn't hear of it afterwards.
//!
//! **What isn't news:** a landing the owner's own write made, and a member's.

use std::collections::BTreeMap;
use std::sync::Mutex;

use farcooler_store::BoardMove;
use farcooler_store::models::{Actor, NoteKind};
use farcooler_store::ticket_lines::Stage;
use farcooler_store::workflow::RedMain;

use super::*;

#[derive(Default)]
pub(super) struct Untold {
    /// What landed and hasn't been said: not empty while its window is open.
    landed: Mutex<Vec<Line>>,
    /// The commit each red target was last seen red at; `None` before the
    /// first look.
    reds: Mutex<Option<BTreeMap<String, String>>>,
}

impl Watcher {
    /// The engine moved these cards: those that landed are news.
    pub(crate) fn web_landed(&self, moves: &[BoardMove]) {
        let done = moves.iter().filter(|m| m.to == TaskStatus::Done && m.from != Some(m.to));
        let lines: Vec<Line> = done.filter_map(|m| self.landed_line(m.task)).collect();
        if lines.is_empty() {
            return;
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        {
            let mut landed = self.web_wakes.untold.landed.lock().unwrap_or_else(|e| e.into_inner());
            let open = !landed.is_empty();
            landed.extend(lines);
            if open {
                return;
            }
        }
        let (me, every) = (self.me.clone(), self.timing().count_notice_every);
        runtime.spawn(async move {
            tokio::time::sleep(every).await;
            let Some(watcher) = me.upgrade() else { return };
            let lines = std::mem::take(&mut *watcher.web_wakes.untold.landed.lock().unwrap_or_else(|e| e.into_inner()));
            let count = u32::try_from(lines.len()).unwrap_or(u32::MAX);
            watcher.send_news("landed", Some(Summary::new("landed", count, lines))).await;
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
    pub(in crate::watch) fn web_main(&self) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        let started = self.web_wakes.started_ms.load(Ordering::SeqCst);
        let (reds, before) = {
            // Held over the read, so of two boards' passes the later look is the one kept.
            let mut seen = self.web_wakes.untold.reds.lock().unwrap_or_else(|e| e.into_inner());
            let Ok(reds) = self.service.store.workflow_red_mains() else { return };
            let named = |reds: &[RedMain], old: bool| reds.iter().filter(|r| !old || r.since < started).map(|r| (r.resource.clone(), r.sha.clone())).collect();
            let before: BTreeMap<String, String> = seen.take().unwrap_or_else(|| named(&reds, true));
            *seen = Some(named(&reds, false));
            (reds, before)
        };
        let new: Vec<Line> = reds.iter().filter(|r| !before.contains_key(&r.resource)).map(|r| self.red_line(r)).collect();
        let (web, summary) = match u32::try_from(new.len()).unwrap_or(u32::MAX) {
            0 if reds.is_empty() && !before.is_empty() => ("main_green", None),
            0 => return,
            count => ("main_red", Some(Summary::new("main_red", count, new))),
        };
        let me = self.me.clone();
        runtime.spawn(async move {
            if let Some(watcher) = me.upgrade() {
                watcher.send_news(web, summary).await;
            }
        });
    }

    /// "Main is red", and which commit and tickets it went red at.
    fn red_line(&self, red: &RedMain) -> Line {
        let state = self.service.store.workflow_state(&red.workspace).ok().flatten();
        let tickets: Vec<String> = state
            .map(|s| match (s.items.get(&red.group), s.archive.get(&red.group).and_then(|a| a.group.as_ref())) {
                (Some(group), _) => group.members.iter().map(|m| m.item.clone()).collect(),
                (None, Some(group)) => group.tickets.clone(),
                (None, None) => Vec::new(),
            })
            .unwrap_or_default();
        let after = match tickets.len() {
            0 => String::new(),
            1..=3 => format!(", after {} landed", tickets.join(", ")),
            many => format!(", after {many} tickets landed"),
        };
        Line {
            id: format!("main_red:{}", red.sha),
            line: farcooler_core::MAIN_IS_RED.to_string(),
            about: format!("CI failed at {}{after}.", red.sha.get(..7).unwrap_or(&red.sha)),
            ticket: None,
            terminal: None,
            workspace: Uuid::parse_str(&red.workspace).ok().map(|w| w.to_string()),
        }
    }

    /// Send `web` with `summary` sealed. A count notice with no count, so a
    /// relay that doesn't know the word does nothing with it.
    async fn send_news(&self, web: &'static str, summary: Option<Summary>) {
        let Some(pairing) = self.audience() else { return };
        let said = |s: &Summary| s.lines.iter().map(|l| format!("{} / {}", l.line, l.about)).collect::<Vec<_>>().join("\n");
        self.tap(Tapped { kind: Some("count"), web: Some(web), subtitle: summary.as_ref().map(said).unwrap_or_default(), ..Tapped::default() });
        let sealed = summary.as_ref().map(|s| notice_seal::sealed_for(&self.service, s)).unwrap_or_default();
        let Some(pairing) = pairing.filter(|_| summary.is_none() || !sealed.is_empty()) else { return };
        let outgoing = Outgoing { kind: Some("count"), web: Some(web), sealed: &sealed, install: Some(self.service.install_id()), ..Outgoing::default() };
        self.send_until_landed(pairing, &outgoing).await;
    }
}
