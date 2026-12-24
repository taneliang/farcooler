//! ov-1686: a build whose provider goes down waits and goes on by itself. The clock is each sweep's `now_ms`.
use std::sync::{Arc, atomic::{AtomicUsize, Ordering::SeqCst}};
use super::*;
use super::scripted_agent::step;
use super::tests::enqueue;

const START: i64 = 1_796_580_000_000;

/// Sweep from `from` every second until no step is on its way.
async fn settle(runtime: &mut Runtime, from: i64) {
    for second in 0..40 {
        runtime.pump(from + second * 1_000).await.unwrap();
        if runtime.state("w").unwrap().unwrap().items["one"].phase != Phase::Running { return; }
    }
    panic!("never settled: {:?}", runtime.state("w").unwrap());
}

/// The ways Claude ends a turn on an outage: overloaded, its answer cut short, a 5xx, and one it has no word for.
const OUTAGES: [(&str, &str); 4] = [("overloaded", "API Error: 529 Overloaded"),
    ("server_error", "API Error: The response stopped arriving before it was complete"),
    ("server_error", "API Error: 500 Internal server error"), ("unknown", "API Error: 503 Service Unavailable")];

#[tokio::test]
async fn a_build_goes_on_after_more_outages_than_it_has_attempts() {
    let (_dir, mut runtime, fake) = super::coding_native::tests::native("pass").await;
    let mut definition = runtime.configured_definition().unwrap();
    let build = definition.stages.iter().position(|s| s.kind == StageKind::Build).unwrap();
    definition.stages.truncate(build + 1);
    let attempts = usize::from(definition.stages[build].max_attempts);
    let outages = (attempts + 1).max(OUTAGES.len());
    let launches = Arc::new(AtomicUsize::new(0));
    let launched = launches.clone();
    fake.agents().before("build", step(move |agent| {
        let nth = launched.fetch_add(1, SeqCst);
        async move {
            if nth >= outages { return None; }
            let (error, said) = OUTAGES[nth % OUTAGES.len()];
            agent.hook("StopFailure", serde_json::json!({ "error": error, "last_assistant_message": said })).await;
            agent.sleep(Duration::from_secs(30)).await;
            Some(0)
        }
    }));
    enqueue(&mut runtime, "w", "one", definition);
    let mut now = START;
    for nth in 1..=outages {
        settle(&mut runtime, now).await;
        let item = runtime.state("w").unwrap().unwrap().items["one"].clone();
        let outage = item.outage_wait().unwrap_or_else(|| panic!("outage {nth} didn't wait: {item:?}")).clone();
        assert_eq!((launches.load(SeqCst), item.attempt, item.retries), (nth, 1, 0));
        let reason = runtime.read_get("w").unwrap()["state"]["items"]["one"]["reason"].as_str().unwrap().to_owned();
        assert!(reason.contains("Waiting on the provider") && !reason.contains("exhausted"), "{reason}");
        // Nothing starts before its time, and sweeps meanwhile write nothing.
        runtime.pump(outage.retry_ms - 2_000).await.unwrap();
        let revision = runtime.state("w").unwrap().unwrap().revision;
        runtime.pump(outage.retry_ms - 1_000).await.unwrap();
        assert_eq!((runtime.state("w").unwrap().unwrap().revision, launches.load(SeqCst)), (revision, nth));
        now = outage.retry_ms;
    }
    settle(&mut runtime, now).await;
    let item = runtime.state("w").unwrap().unwrap().items["one"].clone();
    assert_eq!((&item.phase, launches.load(SeqCst), item.attempt), (&Phase::Done, outages + 1, 1), "{:?}", item.reason);
}
