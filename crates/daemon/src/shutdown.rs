//! How long a stopping daemon may take, and what it does past that (ov-1674).
//!
//! On Dec 5 the app's runner logged `shutting down` and lived four more
//! minutes, holding the runtime lock, so the move off the app and then its
//! own recovery each timed out waiting for the lock and no runner was left.
//! Nothing it waited on had a bound: joining the workflow owner, the
//! check-in scheduler, and, once `main` returned, every thread on tokio's
//! blocking pool (a read on a stuck volume never returns).
//!
//! So a stop has [`LIMIT`] in all. Each step it waits on is a [`Stop::step`]
//! against one deadline; one that's still running then is named in the log and
//! left, and the process exits (`farcoolerd`'s `main`), which ends every task
//! and thread and releases the lock. Nothing is lost that a crash wouldn't
//! lose: every writer here already recovers from one.
//!
//! [`LIMIT`] is also what a replacement waits out before it names whoever
//! still holds the lock (`farcooler runner update`, the move off the app).
use std::time::Duration;

/// From the stop signal to the process's exit, at most.
pub const LIMIT: Duration = Duration::from_secs(10);

/// One stop's deadline, shared by every step it waits on.
pub struct Stop {
    until: tokio::time::Instant,
    overran: Option<&'static str>,
}

impl Stop {
    /// A stop that must be over `limit` from now.
    pub fn within(limit: Duration) -> Stop {
        Stop { until: tokio::time::Instant::now() + limit, overran: None }
    }

    /// Wait for `step` until the deadline. `None` if it was still running
    /// then, or a step before it was: once past the deadline nothing more is
    /// waited on.
    pub async fn step<F: std::future::Future>(&mut self, name: &'static str, step: F) -> Option<F::Output> {
        if self.overran.is_some() {
            return None;
        }
        match tokio::time::timeout_at(self.until, step).await {
            Ok(done) => Some(done),
            Err(_) => {
                tracing::warn!(step = name, "the stop passed its limit with this still running; exiting without it");
                self.overran = Some(name);
                None
            }
        }
    }

    /// The step that was still running at the deadline, if one was.
    pub fn overran(&self) -> Option<&'static str> {
        self.overran
    }
}

/// End `task` and wait until it is gone. One that has ended already may have had
/// its handle awaited, as the listener's is when it fails, and awaiting a
/// handle twice panics.
pub async fn end<T>(task: &mut tokio::task::JoinHandle<T>) {
    if task.is_finished() { return; }
    task.abort();
    let _ = task.await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_task_that_ended_by_itself_is_ended_without_a_second_look() {
        let mut failed = tokio::spawn(async { Err::<(), _>("the listener's error") });
        assert_eq!((&mut failed).await.unwrap(), Err("the listener's error"));
        end(&mut failed).await;

        let (held, gone) = tokio::sync::oneshot::channel::<()>();
        let mut running = tokio::spawn(async move { let _held = held; std::future::pending::<()>().await });
        end(&mut running).await;
        assert!(gone.await.is_err() && running.is_finished(), "a running one is gone when this answers");
    }

    /// A step that never ends costs the stop its limit and no more, and the
    /// steps after it aren't waited on at all.
    #[tokio::test(start_paused = true)]
    async fn a_step_that_never_ends_is_left_at_the_limit() {
        let began = tokio::time::Instant::now();
        let mut stop = Stop::within(LIMIT);
        assert_eq!(stop.step("quick", async { 7 }).await, Some(7));
        assert_eq!(stop.step("stuck", std::future::pending::<()>()).await, None);
        assert_eq!(began.elapsed(), LIMIT);
        let mut ran = false;
        assert_eq!(stop.step("after", async { ran = true }).await, None);
        assert!(!ran, "a step after the deadline was run");
        assert_eq!(stop.overran(), Some("stuck"));
    }

    #[tokio::test(start_paused = true)]
    async fn steps_that_finish_share_one_deadline() {
        let mut stop = Stop::within(LIMIT);
        assert!(stop.step("a", tokio::time::sleep(LIMIT / 2)).await.is_some());
        assert!(stop.step("b", tokio::time::sleep(LIMIT)).await.is_none(), "the second step got a limit of its own");
        assert_eq!(stop.overran(), Some("b"));
    }
}
