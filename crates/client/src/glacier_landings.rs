//! Glacier's Landings page (ov-1759, ov-1751 §3): which group a landing is
//! drawn under, the gate card's steps, each row's words and glyph, and the
//! page's own words, from the core (R-112), so the web client compares no
//! state, phase or step word of its own.
//!
//! The groups, in order: the gate (what is being combined, checked or pushed
//! now), Waiting to land, Failed, then one group a day for what landed. A
//! landing that was dropped (cancelled, closed, or taken over by a later one)
//! is on none of them and goes from the page.
//!
//! The landings are `landing_entry_json`'s, from `landing.list` and
//! `landing_changed` (ov-1765). `landings` answers in the browser's `Changes`
//! shape, each entity with a `v` that is a hash of what it says. Two kinds:
//! `landingRow` is the page's row, `landing` the one line the orchestrator's
//! thread has for a landing on main or a failed one.
//!
//! The core doesn't know the viewer's time zone, so the browser adds `day`
//! (`2026-12-16`) and `clock` (`14:32`) to each landing, and says `today`.

use serde_json::{Value, json};

/// A finished landing's rank, so the newest sorts first, exact in a JS number.
const NEWEST_FIRST: i64 = 9_999_999_999_999;
/// Where the days start among the groups; the newest day sorts first.
const DAYS: i64 = 1_000_000_000;

/// The page's words, besides the groups' own.
pub fn words() -> Value {
    json!({
        "label": "Landings",
        "loading": "Loading landings",
        "empty": "Nothing is landing, and nothing has landed yet.",
        "steps": "Steps",
        "retry": "Retry",
        "retryHint": "Retry the landing’s failed tickets",
        "menu": "More actions",
        "looking": "Checking what can be done",
        "nothing": "Nothing to repair",
        "unread": "Couldn’t check. Try again",
        "openChanges": "Open changes",
        "keep": "Don’t do it",
        "unconfirmed": "The action wasn’t confirmed. Check the landing before trying again.",
    })
}

/// Where a landing is on the page.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Place { Gate, Waiting, Failed, Landed }

/// By its phase, or by its state from a runner that derived no phase. None for a dropped one.
fn place(entry: &Value) -> Option<Place> {
    let state = entry["state"].as_str().unwrap_or_default();
    Some(match (entry["phase"].as_str(), state) {
        (Some("waiting_for_main" | "integrating" | "gating_locally" | "waiting_for_ci"), _) => Place::Gate,
        (Some("waiting_for_previous_landing" | "waiting_for_tickets" | "ready_to_land"), _) => Place::Waiting,
        (Some("ci_failed" | "stalled"), _) => Place::Failed,
        (Some("landed"), _) => Place::Landed,
        (Some("dropped"), _) => return None,
        (_, "gating" | "pushed" | "green") => Place::Gate,
        (_, "open") => Place::Waiting,
        (_, "red") => Place::Failed,
        (_, "landed") => Place::Landed,
        _ => return None,
    })
}

/// What the gate card calls a step, by the engine's word for its kind. A landing's steps are its own definition's, in
/// its own order; neighbours with one word (a candidate's push for CI, then the wait on it) are one step here.
pub(crate) fn step_title(kind: &str, id: &str) -> String {
    match kind {
        "AwaitBase" => "Base".into(),
        "Fold" => "Rebase".into(),
        "Run" | "Check" => "Tests".into(),
        "PushCandidate" | "AwaitCi" | "RerunCi" | "Ci" => "CI".into(),
        "Push" | "Land" => "Merge".into(),
        "Review" => "Review".into(),
        "Build" => "Build".into(),
        _ => {
            let words = id.replace(['-', '_'], " ");
            let mut chars = words.chars();
            chars.next().map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
        }
    }
}

/// The gate card's steps: each its title, its glyph, and whether the landing is at it now.
fn steps(entry: &Value) -> Vec<Value> {
    let mut out: Vec<(String, Vec<&str>)> = Vec::new();
    for step in entry["steps"].as_array().into_iter().flatten() {
        let title = step_title(step["kind"].as_str().unwrap_or_default(), step["id"].as_str().unwrap_or_default());
        let progress = step["progress"].as_str().unwrap_or_default();
        match out.last_mut() {
            Some((last, of)) if *last == title => of.push(progress),
            _ => out.push((title, vec![progress])),
        }
    }
    out.into_iter().map(|(title, of)| {
        let any = |word: &str| of.contains(&word);
        // Part done and part to come is a step it is in the middle of.
        let (glyph, now) = if any("failed") { ("fail", true) }
            else if any("active") || any("waiting") || (any("done") && any("unstarted")) { ("run", true) }
            else if any("done") { ("done", false) }
            else { ("todo", false) };
        json!({ "title": title, "glyph": glyph, "now": now })
    }).collect()
}

/// Days since 1970-01-01 of `2026-12-16`, or None for anything else.
fn day_number(day: &str) -> Option<i64> {
    let mut parts = day.splitn(3, '-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) { return None; }
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let of_era = y - era * 400;
    let of_year = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    Some(era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468)
}

/// "Today", "Yesterday", "Monday" within the week, then "Mon, Dec 7", with the year once it is another.
fn day_title(day: &str, today: &str) -> String {
    const WEEK: [&str; 7] = ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"];
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let (Some(at), Some(now)) = (day_number(day), day_number(today)) else { return day.to_string() };
    let weekday = WEEK[at.rem_euclid(7) as usize];
    match now - at {
        ..=0 => return "Today".into(),
        1 => return "Yesterday".into(),
        2..=6 => return weekday.into(),
        _ => {}
    }
    let mut parts = day.split('-');
    let (year, month, date) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
    let month = MONTHS[(month.parse::<usize>().unwrap_or(1) - 1).min(11)];
    let short = format!("{}, {month} {}", &weekday[..3], date.trim_start_matches('0'));
    if today.starts_with(year) { short } else { format!("{short}, {year}") }
}

/// The engine's reason as the row says it: without the receipt's hash, which is for the engine's log.
fn reason(entry: &Value) -> Option<String> {
    let text = entry["reason"].as_str()?.trim();
    let text = match text.rfind(" (receipt ") {
        Some(at) if text.ends_with(')') => &text[..at],
        _ => text,
    };
    (!text.is_empty()).then(|| text.to_string())
}

/// How many times a ticket's reviews requested changes, in words (ov-1978): "1 review round", "3 review rounds".
/// None for a ticket no review sent back.
fn rounds(n: u64) -> Option<String> {
    (n > 0).then(|| format!("{n} review round{}", if n == 1 { "" } else { "s" }))
}

/// The tickets' keys, as a sentence names them: "ov-1", "ov-1 and ov-2", "4 tickets".
pub(crate) fn named(keys: &[&str]) -> String {
    match keys {
        [] => "A landing".into(),
        [one] => (*one).into(),
        [one, two] => format!("{one} and {two}"),
        [one, two, three] => format!("{one}, {two} and {three}"),
        more => format!("{} tickets", more.len()),
    }
}

struct Entities { row: Value, line: Option<Value> }

fn entities(entry: &Value, workspace: &str, today: &str) -> Option<Entities> {
    let id = entry["id"].as_str().filter(|id| !id.is_empty())?;
    let place = place(entry)?;
    let since = entry["phase_since"].as_i64().or_else(|| entry["state_since"].as_i64()).unwrap_or(0);
    let landed_at = entry["landed_at"].as_i64().or_else(|| entry["state_since"].as_i64()).unwrap_or(since);
    let clock = entry["clock"].as_str().unwrap_or_default();
    let reason = reason(entry);
    let commits: Vec<Value> = entry["commits"].as_array().into_iter().flatten().map(|c| {
        let key = c["key"].as_str().unwrap_or_default();
        let title = c["title"].as_str().filter(|t| !t.is_empty()).unwrap_or(key);
        // Seven characters, as git shortens one.
        let sha: String = c["sha"].as_str().unwrap_or_default().chars().take(7).collect();
        let mut commit = json!({ "task": c["task"], "key": key, "title": title, "sha": sha });
        if let Some(rounds) = rounds(c["review_rounds"].as_u64().unwrap_or(0)) { commit["rounds"] = json!(rounds) }
        commit
    }).collect();
    let keys: Vec<&str> = commits.iter().filter_map(|c| c["key"].as_str()).filter(|k| !k.is_empty()).collect();
    let summary = entry["summary"].as_str().filter(|s| !s.is_empty());
    let title = match commits.as_slice() {
        [one] => one["title"].as_str().unwrap_or_default(),
        _ => summary.or_else(|| entry["title"].as_str()).unwrap_or_default(),
    };
    let steps = if place == Place::Gate { steps(entry) } else { Vec::new() };
    let pushed = entry["pushed_sha"].as_str().is_some_and(|s| !s.is_empty());
    let (group, group_title, order, rank) = match place {
        Place::Gate => ("gate".to_string(), "In the gate".to_string(), 0, since),
        // The oldest is next in.
        Place::Waiting => ("waiting".into(), "Waiting to land".into(), 1, since),
        Place::Failed => ("failed".into(), "Failed".into(), 2, NEWEST_FIRST - since),
        Place::Landed => {
            let day = entry["day"].as_str().unwrap_or_default();
            (format!("day:{day}"), day_title(day, today), DAYS - day_number(day).unwrap_or(0), NEWEST_FIRST - landed_at)
        }
    };
    let (glyph, state, note) = match (place, entry["phase"].as_str()) {
        (Place::Gate, _) => ("run", "In the gate", reason),
        (Place::Waiting, Some("ready_to_land")) => ("ask", "Waiting for you", Some(reason.unwrap_or_else(|| "after your review".into()))),
        (Place::Waiting, Some("waiting_for_tickets")) => ("todo", "Waiting", Some(reason.unwrap_or_else(|| "after its tickets are ready".into()))),
        (Place::Waiting, _) => ("todo", "Waiting", Some(reason.unwrap_or_else(|| "after the landing in the gate".into()))),
        (Place::Failed, Some("ci_failed")) => ("fail", "Failed", Some(reason.unwrap_or_else(|| "CI failed on it".into()))),
        (Place::Failed, _) => ("fail", "Failed", Some(reason.unwrap_or_else(|| "It stopped with no reason given".into()))),
        (Place::Landed, _) => ("done", "Landed", reason),
    };
    let mut row = json!({
        "id": id, "workspace": workspace, "group": group, "groupTitle": group_title, "groupOrder": order, "rank": rank,
        "glyph": glyph, "key": keys.first().copied().unwrap_or_default(), "title": title,
        "detail": if keys.is_empty() { state.to_string() } else { format!("{state} · {}", keys.join(", ")) },
        "commits": commits, "since": since,
    });
    if keys.len() > 1 { row["meta"] = json!(format!("{} tickets", keys.len())) }
    // One ticket's rounds are the row's; several tickets' are each on its commit, as the row opens (ov-1978).
    else if let [one] = commits.as_slice() && let Some(rounds) = one["rounds"].as_str() { row["rounds"] = json!(rounds) }
    if let Some(note) = &note { row["note"] = json!(note) }
    if place == Place::Gate {
        let done = steps.iter().filter(|s| s["glyph"] == "done").count();
        if !steps.is_empty() { row["progress"] = json!((done as f64 / steps.len() as f64 * 100.0).round() / 100.0) }
        row["steps"] = json!(steps);
    }
    if place == Place::Landed { row["time"] = json!(clock) } else { row["repairs"] = json!(true) }
    // A landing whose commits reached main has nothing of its tickets' to run again.
    if place == Place::Failed && entry["phase"] != "ci_failed" && !pushed { row["retry"] = json!(true) }
    let line = matches!(place, Place::Landed | Place::Failed).then(|| {
        let failed = place == Place::Failed;
        let text = format!("{} {}", named(&keys), if failed { "failed to land" } else { "landed on main" });
        let mut line = json!({
            "id": id, "workspace": workspace, "text": text, "at": if failed { since } else { landed_at }, "time": clock,
        });
        if let Some(detail) = if failed { note.as_deref() } else { Some(title) }.filter(|d| !d.is_empty()) { line["detail"] = json!(detail) }
        if let Some(key) = keys.first() { line["ticket"] = json!(key) }
        if failed { line["failed"] = json!(true) }
        crate::glacier_shell::entity(line)
    });
    Some(Entities { row: crate::glacier_shell::entity(row), line })
}

/// `request`: `{workspace, today, landings: [landing_entry_json + day, clock]}`. What the page and the thread draw of
/// them, and those that are over as removals.
pub fn landings(request: &Value) -> Value {
    let workspace = request["workspace"].as_str().unwrap_or_default();
    let today = request["today"].as_str().unwrap_or_default();
    let (mut rows, mut lines, mut gone, mut unsaid) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for entry in request["landings"].as_array().into_iter().flatten() {
        match entities(entry, workspace, today) {
            Some(Entities { row, line }) => {
                match line {
                    Some(line) => lines.push(line),
                    None => unsaid.push(entry["id"].clone()),
                }
                rows.push(row);
            }
            None => if entry["id"].is_string() {
                gone.push(entry["id"].clone());
                unsaid.push(entry["id"].clone());
            },
        }
    }
    json!({ "changes": { "landingRow": { "put": rows, "drop": gone }, "landing": { "put": lines, "drop": unsaid } } })
}

/// `landings`, as the browser calls it: JSON text in and out.
pub fn landings_json(request: &str) -> String {
    serde_json::from_str(request).map(|r| landings(&r)).unwrap_or_else(|_| json!({ "changes": {} })).to_string()
}

#[cfg(test)]
mod tests;
