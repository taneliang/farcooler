//! Waits on a condition until a deadline, for the runtime's tests.

macro_rules! wait_until_async {
    ($deadline:expr, $interval:expr, async || $condition:block) => {{
        let deadline = $deadline;
        let interval = $interval;
        loop {
            if (async { $condition }).await { break true; }
            if tokio::time::Instant::now() >= deadline { break false; }
            tokio::time::sleep_until((tokio::time::Instant::now() + interval).min(deadline)).await;
        }
    }};
}

pub(in crate::workflow_runtime) async fn wait_until(deadline: tokio::time::Instant, interval: std::time::Duration, mut condition: impl FnMut() -> bool) -> bool {
    loop {
        if condition() {
            return true;
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep_until((tokio::time::Instant::now() + interval).min(deadline)).await;
    }
}
