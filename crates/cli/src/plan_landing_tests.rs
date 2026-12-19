//! `farcooler landing` (ov-309, ov-872): landings by group UUID, against the plan
//! tests' fake runner.

use super::*;

async fn landing_in(link: &mut Runner, args: &str, json: bool) -> Result<String, Failed> {
    let argv = format!("farcooler landing {args} --workspace main");
    let cmd = match crate::Cli::try_parse_from(argv.split_whitespace()).unwrap_or_else(|e| panic!("{argv}: {e}")).command {
        crate::Command::Landing(a) => a.cmd,
        _ => panic!("not landing"),
    };
    landing::run_on(link, &the_board(), cmd, "manager", json, NOW).await
}

async fn landing_say(link: &mut Runner, args: &str) -> Result<String, Failed> {
    landing_in(link, args, false).await
}

/// `landing list` says each landing's line, base, how long it's been where it
/// is, what it carries, and the jobs that failed with their run.
#[tokio::test]
async fn the_list_names_each_landing_and_its_failed_jobs() {
    let mut link = runner();
    let text = landing_say(&mut link, "list").await.unwrap();
    let expected = [
        "Mac interface polish (Landing 9) · Red · c85bf83d · CI Failed · 1 of 3 jobs failed · ov-1 · lander Lander sonnet (0000a002) · 120K tokens · $4.00 API-equivalent",
        "  cut from origin/main · red for 20m",
        "  Carries: Title of ov-1",
        "  Failed: CI / Swift (shared + macOS)",
        "  https://github.com/taneliang/farcooler/actions/runs/37275435256 · read 1m ago",
    ];
    assert_eq!(text.lines().collect::<Vec<_>>(), expected, "{text}");
    let json: Value = serde_json::from_str(&landing_in(&mut link, "list", true).await.unwrap()).unwrap();
    let plan = the_plan();
    assert_eq!(json["landings"][0], farcooler_client::plan_json::landing_json(&plan, &plan.landings[0]));
    let mut empty = Runner { plan: Some(pb::Plan { landings: vec![], ..the_plan() }), ..runner() };
    assert!(landing_say(&mut empty, "list").await.unwrap().starts_with("No landings yet."));
}

/// A read that failed says "CI unknown" once, and one that stopped working
/// says how old it is.
#[test]
fn a_ci_read_says_unknown_once_and_how_old_it_is() {
    let mut plan = the_plan();
    plan.ci[0].status = pb::BoardCiStatus::Unknown as i32;
    plan.ci[0].jobs.clear();
    assert!(landing::landing_line(&plan, &plan.landings[0]).contains("c85bf83d · CI unknown · ov-1"));
    let mut plan = the_plan();
    plan.ci[0].fetched_at = NOW - 3 * HOUR;
    assert!(landing::landing_line(&plan, &plan.landings[0]).contains("1 of 3 jobs failed · as of 3h ago · ov-1"));
}

/// `landing show` takes an engine group's UUID, and reads the timeline only
/// of one closed by hand.
#[tokio::test]
async fn show_takes_the_uuid_and_reads_the_timeline_of_a_closed_one() {
    let id = uuid::Uuid::from_u128(0x6001);
    let mut plan = the_plan();
    plan.landings[0].reason = Some("Closed by manager: superseded".into());
    let mut link = Runner { plan: Some(plan), events: vec![plan_event(NOW - HOUR, "closed", "Closed: superseded", json!({}))], ..runner() };
    let text = landing_say(&mut link, &format!("show {id}")).await.unwrap();
    assert!(text.ends_with("\n\nTimeline\n  1h ago  Closed: superseded"), "{text}");
    let Some(request::Payload::PlanEvents(p)) = &last(&link).payload else { panic!() };
    assert_eq!(p.subject, Some(pb::plan_events_request::Subject::LandingId(tid(0x6001))));
    let mut link = runner();
    let other = uuid::Uuid::from_u128(0x6fff);
    assert_eq!(landing_say(&mut link, &format!("show {other}")).await.unwrap_err().to_string(), format!("No engine landing here has ID {other}. `farcooler landing list` shows them."));
    assert_eq!(landing_say(&mut link, "show 9").await.unwrap_err().to_string(), "Use an engine group UUID from `farcooler landing list`. Got \"9\".");
}

/// The engine lands (ov-960): `landing start`, `set` and `move` are gone, and
/// a runner without the line is told before anything is sent.
#[tokio::test]
async fn landings_are_only_read_here() {
    for args in ["start ov-1", "start --record-only --ticket ov-1", "set 9 --sha abc1234", "move ov-1"] {
        let argv = format!("farcooler landing {args} --workspace main");
        assert!(crate::Cli::try_parse_from(argv.split_whitespace()).is_err(), "{args} still parses");
    }
    // A runner without the line is refused in old_runner_tests.rs.
}

#[tokio::test]
async fn an_engine_group_reads_no_timeline_unless_closed_by_hand() {
    let mut plan = the_plan();
    let group_id = uuid::Uuid::from_u128(0x6002);
    plan.landings.insert(0, pb::Landing {
        id: bytes::Bytes::copy_from_slice(group_id.as_bytes()),
        title: "Landing".into(),
        ..Default::default()
    });
    let mut link = Runner { plan: Some(plan), ..runner() };

    let engine = landing_in(&mut link, &format!("show {group_id}"), true).await.unwrap();
    let engine: Value = serde_json::from_str(&engine).unwrap();
    assert_eq!(engine["id"], group_id.to_string());
    assert_eq!(engine["events"], serde_json::json!([]));
    assert_eq!(last(&link).method, "plan.get");
}

/// `landing close` sends the landing's id and the reason (ov-1891); the list
/// puts settled landings last.
#[tokio::test]
async fn close_sends_the_reason_and_settled_landings_list_last() {
    let mut link = runner();
    let _ = landing_say(&mut link, &format!("close {} --reason superseded", uuid::Uuid::from_u128(0x6001))).await;
    assert_eq!(last(&link).method, "landing.close");
    let Some(request::Payload::LandingClose(p)) = &last(&link).payload else { panic!() };
    assert_eq!((p.landing_id.clone(), p.reason.as_str()), (tid(0x6001), "superseded"));

    let mut plan = the_plan();
    plan.landings.insert(0, pb::Landing {
        number: 3, state: pb::LandingState::Dropped as i32, title: "Gone".into(), state_since: NOW, ..Default::default()
    });
    let mut link = Runner { plan: Some(plan), ..runner() };
    let text = landing_say(&mut link, "list").await.unwrap();
    assert!(text.starts_with("Mac interface polish (Landing 9)"), "{text}");
}
