//! Who gets the next free slot (ov-1914). A ticket sent back only to rebase has passed its gates and is the closest
//! work to landing, so it goes before other work sent back, and both go before new work. Within a class the board's
//! order holds. Every board's steps share the runner's slots, so the classes hold across boards. A step a runner
//! update interrupted held its slot already, so it takes one back before anything waiting (ov-1955). Only the marked
//! red-main fix goes before that: nothing else lands until main is green (ov-2070).
use crate::state::{Item, State};
use crate::Phase;

/// In the order slots are given: the least value goes first.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum SlotClass {
    /// The ticket marked with `workflow red-main-fix`: it goes before everything that waits (ov-2070).
    RedMainFix,
    /// Resumes a step a runner update or restart interrupted: it had a slot, and gets one back before new places are given.
    Resumed,
    /// Named by hand in the build line (`task line --build`), which wins over every class below.
    BuildLine,
    /// Sent back from the landing only to rebase onto a newer base.
    Rebase,
    /// Sent back by a gate, a review or the orchestrator, or retried.
    SentBack,
    #[default]
    New,
}

impl SlotClass {
    pub fn name(self) -> &'static str {
        match self { Self::RedMainFix => "red_main_fix", Self::Resumed => "resumed", Self::BuildLine => "build_line", Self::Rebase => "rebase", Self::SentBack => "sent_back", Self::New => "new" }
    }

    /// Why a step of this class holds its place in line, as `plan` and `workflow get` say it.
    pub fn why(self) -> &'static str {
        match self {
            Self::RedMainFix => "It goes first: it is marked as the fix for red main, so it goes ahead of rebases, work sent back and reviews.",
            Self::Resumed => "It goes ahead of waiting work: it was running when the runner was updated or restarted, and gets its slot back.",
            Self::BuildLine => "It goes ahead of other work, after resumed runs: it was named in the build line.",
            Self::Rebase => "It goes ahead of other work: it only has to rebase onto a newer base.",
            Self::SentBack => "It goes ahead of new work: it was sent back or retried. Rebases go first.",
            Self::New => "It is new work: rebases and work sent back go first, then the board's order.",
        }
    }
}

impl State {
    /// The class `item` waits for a slot in. `in_build_line` says whether its card is named in the manual build line.
    pub fn slot_class(&self, item: &str, in_build_line: bool) -> SlotClass {
        if self.red_main_fix.as_deref() == Some(item) { return SlotClass::RedMainFix; }
        match self.items.get(item).map(Item::history_class).unwrap_or_default() {
            SlotClass::Resumed => SlotClass::Resumed,
            _ if in_build_line => SlotClass::BuildLine,
            class => class,
        }
    }
}

impl Item {
    /// The class the ticket's own history puts it in.
    fn history_class(&self) -> SlotClass {
        if self.resumed {
            SlotClass::Resumed
        } else if self.fold_returned.as_ref().is_some_and(|f| f.first || f.rebase) {
            SlotClass::Rebase
        } else if self.back_edges.values().any(|taken| *taken > 0) || self.iteration > 0 || !self.sent_back.is_empty()
            || self.retries > 0 || self.history.iter().any(|run| run.phase == Phase::Failed)
        {
            SlotClass::SentBack
        } else {
            SlotClass::New
        }
    }

    /// The candidate conflicted with its landing base while it waited to join: it builds again only to rebase.
    pub(crate) fn return_to_rebase(&mut self, brief: String) {
        self.fold_returned.get_or_insert_with(Default::default).rebase = true;
        self.brief = Some(brief);
    }
}
