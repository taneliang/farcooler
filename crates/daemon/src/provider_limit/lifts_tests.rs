use super::*;

fn ms(at: &str) -> i64 { at.parse::<Timestamp>().unwrap().as_millisecond() }
/// What `until` names when it was said at `said`, on a machine in Singapore.
fn read(until: &str, said: &str) -> Option<String> {
    let local = TimeZone::get("Asia/Singapore").unwrap();
    lifts_in(until, ms(said), Some(local)).map(|at| Timestamp::from_millisecond(at).unwrap().to_string())
}
fn is(until: &str, said: &str, at: &str) { assert_eq!(read(until, said).as_deref(), Some(at), "{until:?} said at {said}"); }

#[test]
fn claudes_times_are_read_in_the_zone_it_names() {
    // Dec 19, 10:45 in Los Angeles: the stop ov-2052 is about.
    is("Dec 22, 4am (America/Los_Angeles)", "2026-12-19T18:45:00Z", "2026-12-22T12:00:00Z");
    is("Oct 6 at 5am (America/Los_Angeles)", "2026-10-02T00:00:00Z", "2026-10-06T12:00:00Z");
    is("1pm (America/Los_Angeles)", "2026-12-19T18:45:00Z", "2026-12-19T21:00:00Z");
    is("3:45pm (UTC)", "2026-12-19T18:45:00Z", "2026-12-20T15:45:00Z");
    is("12am (UTC)", "2026-12-19T18:45:00Z", "2026-12-20T00:00:00Z");
    // Said before the clocks go back, for after.
    is("Nov 2 at 5am (America/Los_Angeles)", "2026-10-30T00:00:00Z", "2026-11-02T13:00:00Z");
    is("Jan 2 at 5am (UTC)", "2026-12-30T00:00:00Z", "2027-01-02T05:00:00Z");
}

#[test]
fn codexs_times_are_the_machines_own_or_from_now() {
    is("Dec 1st, 2026 1:23 AM", "2026-11-27T00:00:00Z", "2026-11-30T17:23:00Z");
    is("4 days 3 hours from now", "2026-11-27T00:00:00Z", "2026-12-01T03:00:00Z");
    is("1h 30m from now", "2026-11-27T00:00:00Z", "2026-11-27T01:30:00Z");
    is("4am · /upgrade to keep going", "2026-11-27T00:00:00Z", "2026-11-27T20:00:00Z");
}

#[test]
fn a_time_that_has_only_just_passed_is_not_tomorrows() {
    is("4am (UTC)", "2026-12-22T04:01:30Z", "2026-12-22T04:00:00Z");
    is("11:50pm (UTC)", "2026-12-22T00:05:00Z", "2026-12-21T23:50:00Z");
    is("4am (UTC)", "2026-12-22T05:00:00Z", "2026-12-23T04:00:00Z");
}

#[test]
fn what_it_cannot_read_it_does_not_guess() {
    for until in ["an unknown time", "", "soon", "4 (UTC)", "25:00 (UTC)", "13pm (UTC)", "Dec 40 at 5am (UTC)", "Dec 22 (UTC)",
        "4am (Mars/Olympus)", "4am (UTC", "a while from now", "3 from now", "99999999999999999 weeks from now", "Monday 4am (UTC)"] {
        assert_eq!(read(until, "2026-12-19T00:00:00Z"), None, "{until:?}");
    }
    // Long past, or too far ahead to be a limit's.
    assert_eq!(read("Dec 1st, 2025 1:23 AM", "2026-12-19T00:00:00Z"), None);
    assert_eq!(read("Oct 6 at 5am (UTC)", "2026-10-08T00:00:00Z"), None);
    assert_eq!(lifts_in("4am", 0, None), None, "no zone named, and the machine's is unknown");
}
