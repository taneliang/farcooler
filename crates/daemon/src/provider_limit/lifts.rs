//! When a usage limit lifts, from the provider's own words (ov-2052). Claude says `1pm (America/Los_Angeles)` or
//! `Oct 6 at 5am (America/Los_Angeles)`; Codex says `Dec 1st, 2026 1:23 AM`, in the machine's zone, or how long from
//! now. Anything else is a time we can't read, never a guess: a run whose time is unread waits for a person.
use jiff::civil::{Date, Time};
use jiff::tz::TimeZone;
use jiff::{Span, Timestamp};

/// A stated time this far gone has only just passed, so it isn't tomorrow's. A provider can still refuse, with the
/// old time, just after its limit was to lift.
const JUST_PASSED_MS: i64 = 30 * 60_000;
/// The furthest ahead a date with no year is believed. Limits are at most a month long.
const FURTHEST_MS: i64 = 60 * 24 * 60 * 60_000;
const MONTHS: [&str; 12] = ["january", "february", "march", "april", "may", "june", "july", "august", "september",
    "october", "november", "december"];

/// The moment `until` names, for words said at `said_ms`.
pub(crate) fn lifts_at(until: &str, said_ms: i64) -> Option<i64> {
    lifts_in(until, said_ms, TimeZone::try_system().ok())
}

/// `lifts_at` with `local` as the machine's zone.
pub(super) fn lifts_in(until: &str, said_ms: i64, local: Option<TimeZone>) -> Option<i64> {
    if let Some(span) = until.strip_suffix(" from now") { return said_ms.checked_add(length_ms(span)?); }
    let (when, zone) = match until.split_once('(') {
        Some((when, rest)) => (when, TimeZone::get(rest.split_once(')')?.0.trim()).ok()?),
        None => (until.split(" · ").next()?, local?),
    };
    let words = when.to_ascii_lowercase().replace(',', " ");
    let words: Vec<&str> = words.split_whitespace().filter(|w| *w != "at").collect();
    let at = |date: Date, time: Time| zone.to_ambiguous_zoned_datetime(date.to_datetime(time)).compatible().ok()
        .map(|z| z.timestamp().as_millisecond()).filter(|ms| *ms >= said_ms - JUST_PASSED_MS);
    let today = Timestamp::from_millisecond(said_ms).ok()?.to_zoned_datetime(zone.clone()).date();
    let Some(month) = words.first().and_then(|w| month(w)) else {
        let time = clock(&words)?;
        // From yesterday, whose 11:50 PM has only just passed at midnight.
        return [-1, 0, 1].into_iter().find_map(|days| at(today.checked_add(Span::new().days(days)).ok()?, time));
    };
    let day: i8 = words.get(1)?.trim_end_matches(|c: char| c.is_ascii_alphabetic()).parse().ok()?;
    let year = words.get(2).filter(|w| w.len() == 4).and_then(|w| w.parse::<i16>().ok());
    let time = clock(&words[if year.is_some() { 3 } else { 2 }..])?;
    match year {
        Some(year) => at(Date::new(year, month, day).ok()?, time),
        None => [-1, 0, 1].into_iter().find_map(|years| at(Date::new(today.year() + years, month, day).ok()?, time))
            .filter(|ms| *ms <= said_ms + FURTHEST_MS),
    }
}

fn month(word: &str) -> Option<i8> {
    let word = word.trim_end_matches('.');
    MONTHS.iter().position(|m| word.len() >= 3 && m.starts_with(word)).and_then(|at| i8::try_from(at + 1).ok())
}

/// `5am`, `1:23 AM` or `16:05`. An hour alone could be either half of the day.
fn clock(words: &[&str]) -> Option<Time> {
    let said = words.concat();
    let (digits, half) = match said.strip_suffix("am") {
        Some(digits) => (digits, Some(0)),
        None => said.strip_suffix("pm").map_or((said.as_str(), None), |digits| (digits, Some(12))),
    };
    let (hour, minute) = match digits.split_once(':') {
        Some((h, m)) => (h.parse::<i8>().ok()?, m.parse::<i8>().ok()?),
        None => { half?; (digits.parse::<i8>().ok()?, 0) }
    };
    let hour = match half {
        Some(half) => { if !(1..=12).contains(&hour) { return None; } hour % 12 + half }
        None => hour,
    };
    Time::new(hour, minute, 0, 0).ok()
}

/// `4 days 3 hours`, or `4d 3h`.
fn length_ms(said: &str) -> Option<i64> {
    // A number and its unit may stand apart or together.
    let spaced: String = said.to_ascii_lowercase().replace(',', " ").chars().scan(false, |digit, c| {
        let split = *digit && c.is_ascii_alphabetic();
        *digit = c.is_ascii_digit();
        Some(if split { format!(" {c}") } else { c.to_string() })
    }).collect();
    let words: Vec<&str> = spaced.split_whitespace().filter(|w| *w != "and").collect();
    if words.is_empty() || words.len() % 2 != 0 { return None; }
    words.chunks(2).try_fold(0_i64, |total, pair| {
        let unit = match pair[1] {
            "s" | "sec" | "secs" | "second" | "seconds" => 1_000,
            "m" | "min" | "mins" | "minute" | "minutes" => 60_000,
            "h" | "hr" | "hrs" | "hour" | "hours" => 3_600_000,
            "d" | "day" | "days" => 86_400_000,
            "w" | "week" | "weeks" => 604_800_000,
            _ => return None,
        };
        total.checked_add(pair[0].parse::<i64>().ok()?.checked_mul(unit)?)
    })
}

#[cfg(test)]
#[path = "lifts_tests.rs"]
mod tests;
