//! The one line a failed landing gate says for itself (ov-1683), read from lane-gate's output: the failing step
//! and its log. lane-gate opens with its test selection, which names every changed file, so a search for the
//! first line saying "error" or "failed" found that list and nothing of the failure.
use std::path::Path;

/// lane-gate's account of what it chose to run. Its paths name no failure and no member.
pub(in crate::workflow_runtime) fn preamble(line: &str) -> bool {
    ["local landing Rust selection:", "landing families:", "Rust impact:", "Rust coverage:"].iter()
        .any(|head| line.strip_prefix("lane-gate: ").is_some_and(|rest| rest.starts_with(head)))
}

/// A summary table row that failed.
struct Failed { job: String, step: String, result: String }

fn failed_rows(lines: &[&str]) -> Vec<Failed> {
    let Some(table) = lines.iter().rposition(|l| l.starts_with("## lane-gate summary")) else { return Vec::new() };
    lines[table..].iter().filter_map(|line| {
        let mut cells = line.strip_prefix("| ")?.split(" | ");
        let (job, step, result) = (cells.next()?, cells.next()?, cells.next()?);
        result.starts_with("FAIL").then(|| Failed { job: job.into(), step: step.replace("\\|", "|"), result: result.replace("\\|", "|") })
    }).collect()
}

/// Whether `log` is one of `job`'s step logs, which lane-gate names `<job>-<digits>.log`.
fn log_of(log: &str, job: &str) -> bool {
    Path::new(log).file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_prefix(job)?.strip_prefix('-')?.strip_suffix(".log"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// `None` when the output shows no failed lane-gate step. `gate_log` is the whole gate's log, named for a step
/// that has none of its own.
pub(in crate::workflow_runtime) fn failing_step(output: &str, gate_log: &Path) -> Option<String> {
    let lines: Vec<&str> = output.lines().collect();
    // Each step log lane-gate called failed, with the step it last said it ran.
    let logs: Vec<(&str, Option<&str>)> = lines.iter().enumerate().filter_map(|(n, line)| {
        let ran = n.checked_sub(1).and_then(|n| lines[n].strip_prefix("  run  "));
        Some((line.strip_prefix("  FAILED, log ")?, ran))
    }).collect();
    let rows = failed_rows(&lines);
    // The first failure in the output; the table lists jobs in its own order.
    let first = logs.iter().find_map(|&(log, ran)| {
        let of_job: Vec<_> = rows.iter().filter(|r| log_of(log, &r.job)).collect();
        let row = of_job.iter().find(|r| ran.is_some_and(|ran| ran.replace('`', "'") == r.step)).or_else(|| of_job.first())?;
        Some((Some(*row), log, ran))
    }).or_else(|| logs.first().map(|&(log, ran)| (None, log, ran)));
    // Lengths are held so the log's path survives the reason's own limit.
    let cut = |s: &str| s.chars().take(200).collect::<String>();
    let (mut said, count) = match (first, rows.first()) {
        (Some((Some(row), log, _)), _) => (format!("{} step `{}` failed, log {log} ({})", row.job, cut(&row.step), cut(&row.result)), rows.len()),
        // A quick-only run prints no table.
        (Some((None, log, ran)), _) if rows.is_empty() => {
            (ran.map_or_else(|| format!("a step failed, log {log}"), |ran| format!("step `{}` failed, log {log}", cut(ran))), logs.len())
        }
        // It failed before it had a log, or it is the gate's own row.
        (_, Some(row)) => (format!("{} step `{}` failed, log {} ({})", row.job, cut(&row.step), gate_log.display(), cut(&row.result)), rows.len()),
        _ => return None,
    };
    if count > 1 { said.push_str(&format!("; {} more failed", count - 1)); }
    Some(said)
}
