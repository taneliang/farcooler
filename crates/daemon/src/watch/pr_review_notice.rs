//! Telling the phone that a pull request wants this runner's review (ov-315).
//!
//! It goes out as a task notice of class `review` (`kind: "task"`), which
//! wakes the owner's browsers and phones.
//!
//! **What crosses.** The class and the counts, as on every notice. What the
//! request is about goes sealed, from the needs-you list
//! (`web_wake::line_of`). The relay never sees a repository, a pull request's
//! title, a number, a URL or a login (`services/relay/README.md`).

use super::Watcher;

/// What the notice is called where a test reads it: the same on every notice.
const TITLE: &str = "Review Requested";
/// Its id there.
const NOTICE_ID: &str = "t:pr-review";

/// What the notice says of `new` pull requests.
pub(crate) fn body(new: usize) -> String {
    match new {
        1 => "A pull request wants your review".to_string(),
        n => format!("{n} pull requests want your review"),
    }
}

impl Watcher {
    /// Tell the relay that `new` pull requests want this runner's review. A
    /// runner that is not paired sends nothing.
    pub(crate) async fn announce_pr_review(&self, new: usize) {
        let Some(pairing) = self.audience() else { return };
        let counted = self.needs_you_counted().await;
        let (count, prs) = (counted.map(|c| c.0), counted.map(|c| c.1));
        let reviews = crate::review_ops::waiting(&self.service).await;
        let event = super::task_notice::Class::Review;
        self.tap(super::Tapped {
            kind: Some("task"),
            title: TITLE.to_string(),
            needs_you: count,
            reviews,
            event: Some(event.event()),
            level: Some(event.level()),
            notice_id: Some(NOTICE_ID.to_string()),
            subtitle: body(new),
            ..super::Tapped::default()
        });
        let outgoing = crate::push::Outgoing {
            kind: Some("task"),
            needs_you: count,
            reviews,
            pr_reviews: prs,
            event: Some(event.event()),
            ..Default::default()
        };
        if self.deliver_push(pairing, outgoing).await
            && let (Some(count), Some(prs)) = (count, prs)
        {
            self.told(count, reviews, prs);
        }
    }
}

#[cfg(test)]
#[path = "pr_review_notice_tests.rs"]
mod tests;
