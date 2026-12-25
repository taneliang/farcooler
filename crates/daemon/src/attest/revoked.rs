//! Google's list of attestation certificates it no longer stands behind. Asked
//! for only once everything else about an Android key's proof holds, and kept
//! for as long as the answer says it may be. With no list to read, the proof is
//! refused: the key keeps its seven days, and the phone tries again.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use super::Unproven;

const LIST: &str = "https://android.googleapis.com/attestation/status";
/// The list was 190 KB in December 2026.
const MAX_LIST: usize = 4 * 1024 * 1024;
const LONGEST: Duration = Duration::from_secs(24 * 60 * 60);

struct Kept {
    until: Instant,
    serials: HashSet<String>,
}

/// Held while it is fetched, so a second proof waits for the one answer.
static KEPT: tokio::sync::Mutex<Option<Kept>> = tokio::sync::Mutex::const_new(None);

/// Refuse a chain with any of `serials` on the list.
pub async fn refuse(serials: &[String]) -> Result<(), Unproven> {
    let mut kept = KEPT.lock().await;
    if kept.as_ref().is_none_or(|k| k.until <= Instant::now()) {
        *kept = None;
        let (json, for_long) = fetch().await.ok_or(Unproven("Google's list of revoked certificates didn't come"))?;
        let serials = listed(&json).ok_or(Unproven("Google's list of revoked certificates didn't read"))?;
        *kept = Some(Kept { until: Instant::now() + for_long, serials });
    }
    none_of(serials, &kept.as_ref().ok_or(Unproven("no list"))?.serials)
}

fn none_of(serials: &[String], revoked: &HashSet<String>) -> Result<(), Unproven> {
    if serials.iter().any(|s| revoked.contains(s)) { Err(Unproven("a certificate was revoked")) } else { Ok(()) }
}

/// Every serial listed, whatever is said of it: `REVOKED` and `SUSPENDED` are
/// all there is, and neither is a yes.
fn listed(json: &[u8]) -> Option<HashSet<String>> {
    let list: serde_json::Value = serde_json::from_slice(json).ok()?;
    let entries = list.get("entries")?.as_object()?;
    Some(entries.keys().map(|s| s.to_ascii_lowercase().trim_start_matches('0').to_string()).collect())
}

async fn fetch() -> Option<(Vec<u8>, Duration)> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).https_only(true).build().ok()?;
    let mut answer = client.get(LIST).send().await.ok()?.error_for_status().ok()?;
    let for_long = answer.headers().get(reqwest::header::CACHE_CONTROL).and_then(|v| v.to_str().ok()).map_or(Duration::ZERO, max_age);
    let mut body = Vec::new();
    while let Some(part) = answer.chunk().await.ok()? {
        if body.len() + part.len() > MAX_LIST {
            return None;
        }
        body.extend_from_slice(&part);
    }
    Some((body, for_long))
}

fn max_age(header: &str) -> Duration {
    let secs = header.split(',').find_map(|p| p.trim().strip_prefix("max-age=")).and_then(|s| s.parse().ok()).unwrap_or(0);
    Duration::from_secs(secs).min(LONGEST)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_listed_certificate_is_refused_whatever_the_list_says_of_it() {
        let list = listed(br#"{"entries":{"0C35":{"status":"SUSPENDED"},"6681152659205225093":{"status":"REVOKED","reason":"KEY_COMPROMISE"}}}"#).unwrap();
        for (serials, taken) in [(&["1", "c35"][..], false), (&["6681152659205225093"], false), (&["c3", "1"], true), (&[], true)] {
            assert_eq!(none_of(&serials.iter().map(ToString::to_string).collect::<Vec<_>>(), &list).is_ok(), taken, "{serials:?}");
        }
        assert!(listed(b"{}").is_none() && listed(b"<html>").is_none(), "no list is not an empty one");
    }

    #[test]
    fn the_list_is_kept_as_long_as_it_says_and_a_day_at_most() {
        assert_eq!(max_age("public, max-age=3600"), Duration::from_secs(3600));
        assert_eq!(max_age("max-age=99999999"), LONGEST);
        assert_eq!(max_age("no-store"), Duration::ZERO);
    }
}
