//! `crash.report` (ov-797): a crash or hang the owner's own phone recorded,
//! kept once per signature and filed on Far Cooler's own board.
//!
//! The app (services/native `src/faults/`, ov-2103) sends the signature
//! MetricKit handed it, a JavaScript error's, or that of a screen that failed
//! to draw, and nothing else. This end refuses anything that could carry more, and
//! anything that could read as more than a name once it is on a card the
//! coordinator reads (the ov-797 review): each text field has a strict
//! character set (`checked`), so no backtick, newline, Markdown or bidi
//! character reaches a title or a fenced note.
//!
//! **Where it shows: a card on the board, not Needs You.** Needs You is what
//! a person must act on now, and it pushes; a crash is work for an agent to
//! fix, and the same crash every launch would push every launch. A card is
//! where that work is dispatched from, and the coordinator reads the board
//! at every check-in. So a new signature files one card, labeled `found` and
//! `crash`, with its frames in a Finding note; a repeat raises the count in
//! the card's intent. The signature is coarse (`signature`), so a repeat
//! from a place the card hasn't seen, a build and app frame offsets not
//! reported before, adds one Finding with its frames: "same shape, another
//! place" while the card is open, "came back on build X" once it is closed.
//! The store caps those at `FINDINGS_PER_DAY` a card. At most `DAILY_CAP` new
//! signatures a day are kept; past it reports count on one overflow row and
//! file nothing.
//!
//! The card goes on Far Cooler's own board: the Main workspace of a
//! repository whose origin is a `farcooler` repository, the one at the
//! first path when there are several. A runner with none keeps the count and
//! files nothing, since nobody there can fix the app.

use std::sync::Mutex;

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_store::CrashFiling;
use farcooler_store::models::{Actor, Workspace};
use serde_json::json;

use crate::service::Service;
use crate::watch::Watcher;
use farcooler_transport::Peer;

/// The most frames a signature carries: the phone's top frames and its
/// first own frame.
pub const MAX_FRAMES: usize = 16;
/// The labels on a crash's card.
pub const LABELS: [&str; 2] = ["found", "crash"];
/// New signatures a runner keeps, and files cards for, in a day.
pub const DAILY_CAP: u32 = 10;
/// The most times one report may say it happened.
pub const MAX_TIMES: u32 = 1000;
/// The longest a card's title gets (`docs`' ticket titles: 60 at most).
const MAX_TITLE: usize = 60;

/// One report at a time, so two of a new signature file one card.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

/// `crash.report`: count the report, and file or raise its card, in one
/// store transaction (`Store::record_crash`). A send it has counted already is
/// answered again and changes nothing.
///
/// **From an enrolled owner device alone** (ov-2152): what it writes, the
/// card says in the runner's name, so a connection that names no device (the
/// runner's own socket, which any agent on the runner reaches) is refused.
/// The rest is said before this: a device named from a pane, or by a caller
/// who isn't a person, by `person_access::refuse_a_device_named_from_a_pane`;
/// that it is enrolled by `sessions::admit_preamble`; and that it is the
/// owner's by `people`.
pub fn handle(svc: &Service, watcher: &Watcher, peer: &Peer, req: pb::Request) -> Result<result::Value> {
    if peer.client_id.is_none() {
        tracing::info!("refused: a crash report from no device");
        return Err(DomainError::NotYours { what: "not_yours" });
    }
    let Some(request::Payload::CrashReport(report)) = req.payload else {
        return Err(DomainError::InvalidArgument { what: "payload" });
    };
    checked(&report)?;
    let digest = signature(&report);
    let detail = detail(&report).to_string();
    let title = title(&report);
    let labels: Vec<String> = LABELS.iter().map(|l| l.to_string()).collect();
    let finding = finding(&report, &digest);
    let again = again(&report);
    let elsewhere = elsewhere(&report);
    let place = place(&report);
    let intent = |count: u32| intent(&report, count);
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let board = board(svc)?;
    let record = svc.store.record_crash(&CrashFiling {
        signature: &digest,
        detail: &detail,
        build: &report.app_build,
        times: report.times,
        send: &report.send_id,
        place: &place,
        daily_cap: DAILY_CAP,
        board: board.map(|b| b.id),
        title: &title,
        labels: &labels,
        finding: &finding,
        intent: &intent,
        elsewhere: &elsewhere,
        again: &again,
    })?;
    if record.over_cap {
        tracing::warn!(signature = %&digest[..12], overflow = record.count, "crash reported past the day's cap: counted, nothing filed");
    }
    let task = record.task.map(|id| svc.store.get_task(id)).transpose()?;
    if let Some(task) = &task {
        watcher.announce_task_changed(task, None, Actor::Runner);
    }
    tracing::info!(signature = %&digest[..12], count = record.count, card = task.as_ref().map_or("-", |t| t.key.as_str()), "crash reported");
    Ok(result::Value::CrashRecorded(pb::CrashRecorded {
        count: record.count,
        task_key: task.map(|t| t.key).unwrap_or_default(),
    }))
}

/// Refuse a report that carries more than a signature, or isn't one. Every
/// text field has a character set that can't carry a message, a path,
/// Markdown, a newline or a bidi control, and the OS, version, build and
/// binary are held to the shapes real ones have (ov-2152), so what reaches a
/// card is a name or a number, never a sentence.
pub fn checked(report: &pb::CrashReport) -> Result<()> {
    if !matches!(report.kind.as_str(), "crash" | "hang" | "error" | "screen") {
        return Err(DomainError::InvalidArgument { what: "kind" });
    }
    // The app's own name for a screen, `Board`, on a failed screen alone.
    let screen = &report.screen;
    if screen.is_empty() == (report.kind == "screen") || screen.len() > 32 || !screen.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err(DomainError::InvalidArgument { what: "screen" });
    }
    if report.times > MAX_TIMES {
        return Err(DomainError::InvalidArgument { what: "times" });
    }
    if !matches!(report.send_id.len(), 0 | 16) {
        return Err(DomainError::InvalidArgument { what: "send_id" });
    }
    if report.frames.is_empty() || report.frames.len() > MAX_FRAMES {
        return Err(DomainError::InvalidArgument { what: "frames" });
    }
    for frame in &report.frames {
        // MetricKit's frames have no symbol, and the phone sends none.
        if !binary_name(&frame.binary) || !frame.symbol.is_empty() {
            return Err(DomainError::InvalidArgument { what: "frames" });
        }
    }
    // A class name, never a message: letters, digits, `_`, `.` and `$`.
    let name = &report.exception_name;
    if name.len() > 128 || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$')) {
        return Err(DomainError::InvalidArgument { what: "exception_name" });
    }
    if !app_version(&report.app_version) || !app_build(&report.app_build) || !os_name(&report.os) {
        return Err(DomainError::InvalidArgument { what: "build" });
    }
    Ok(())
}

/// The names of ours that have spaces in them: what each build of the app is
/// called (services/native `app.json`, `app.config.js`).
const OWN_NAMES: [&str; 4] = ["Far Cooler", "Far Cooler Canary", "Far Cooler Preview", "Far Cooler Test"];

/// A binary's file name: `FarCooler`, `libc++abi.dylib`, `Far Cooler Canary`.
/// Other than ours (`OWN_NAMES`), one word of ASCII letters, digits, `+` and
/// at most four `.`, `_` and `-`, two of them hyphens, 1 to 64: enough for
/// `libsystem_sim_platform_host.dylib`, and no room for a sentence.
pub fn binary_name(text: &str) -> bool {
    let joiners = text.chars().filter(|c| matches!(c, '.' | '_' | '-')).count();
    OWN_NAMES.contains(&text)
        || ((1..=64).contains(&text.len())
            && joiners <= 4
            && text.matches('-').count() <= 2
            && text.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-')))
}

/// One to `most` numbers with dots between, `26.1`, each of one to six digits.
fn dotted(text: &str, most: usize) -> bool {
    text.split('.').count() <= most && text.split('.').all(|n| (1..=6).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
}

/// The app's version: nothing, or `1.4`.
pub fn app_version(text: &str) -> bool {
    text.is_empty() || dotted(text, 4)
}

/// The app's build: nothing, or `1093` or `7994.12.1`, and on an over-the-air
/// update that update's first eight hex digits, `1093-3f2a1b2c`
/// (services/native `src/faults/native.ts`).
pub fn app_build(text: &str) -> bool {
    let (number, update) = match text.split_once('-') {
        Some((number, update)) => (number, Some(update)),
        None => (text, None),
    };
    let update_ok = update.is_none_or(|u| u.len() == 8 && u.bytes().all(|b| b.is_ascii_hexdigit()));
    // A phone that can't say its build still names the update.
    update_ok && (number.is_empty() || dotted(number, 4))
}

/// The OS: nothing, or a system's name, its version and for Apple's its build:
/// `iPhone OS 26.1 (23B85)` as MetricKit says it, `iPadOS 26.1` or
/// `Android 15` as the app does. A security update between releases may add
/// its letter, `iOS 26.3.1 (a)`. An Android preview's version is one word,
/// `Android Baklava`.
pub fn os_name(text: &str) -> bool {
    if text.is_empty() {
        return true;
    }
    if let Some(release) = text.strip_prefix("Android ") {
        return dotted(release, 3) || ((1..=16).contains(&release.len()) && release.bytes().all(|b| b.is_ascii_alphabetic()));
    }
    let Some(rest) = ["iPhone OS ", "iOS ", "iPadOS ", "macOS "].iter().find_map(|name| text.strip_prefix(name)) else {
        return false;
    };
    match rest.rsplit_once(" (") {
        Some((version, build)) if build.strip_suffix(')').is_some_and(apple_build) => apple_version(version),
        _ => apple_version(rest),
    }
}

/// `26.3.1`, or with a security update's letter, `26.3.1 (a)`.
fn apple_version(text: &str) -> bool {
    let number = match text.split_once(" (") {
        Some((number, letter)) if matches!(letter.as_bytes(), [b'a'..=b'z', b')']) => number,
        _ => text,
    };
    dotted(number, 3)
}

/// An Apple build: `23B85`, `25A5349a`, and a security update's `23D771330a`,
/// with six digits after the letter.
fn apple_build(text: &str) -> bool {
    let text = text.strip_suffix(|c: char| c.is_ascii_lowercase()).unwrap_or(text);
    let Some(at) = text.find(|c: char| c.is_ascii_uppercase()) else { return false };
    let (major, minor) = (&text[..at], &text[at + 1..]);
    let digits = |t: &str, most: usize| (1..=most).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit());
    digits(major, 2) && digits(minor, 6)
}

/// What makes two reports one: the kind, the exception, and the frames'
/// binaries in order, the app's own among them. Not offsets, which move with
/// every build of the app's binary, and not the build or OS: the same crash
/// on the next build is a repeat, so a closed card hears it came back.
///
/// Coarse on purpose (the owner's ruling on the ov-797 re-review): two bugs
/// that crash the same way, an `NSInvalidArgumentException` raised from two
/// places, share it. What tells them apart is `place`, and a new place adds
/// a Finding with its frames rather than a card.
///
/// A JavaScript error's frames are all in the one bundle, and how many there
/// are says nothing, so its signature is its class and, for a failed screen,
/// which screen.
pub fn signature(report: &pb::CrashReport) -> String {
    if in_javascript(report) {
        let key = json!([report.kind, report.exception_name, report.screen]);
        return crate::charter_read::sha256_hex(key.to_string().as_bytes());
    }
    let binaries: Vec<&str> = report.frames.iter().map(|f| f.binary.as_str()).collect();
    let key = json!([
        report.kind,
        report.exception_type,
        report.exception_code,
        report.signal,
        report.exception_name,
        binaries,
    ]);
    crate::charter_read::sha256_hex(key.to_string().as_bytes())
}

/// Whether the app's JavaScript recorded it, rather than MetricKit.
fn in_javascript(report: &pb::CrashReport) -> bool {
    matches!(report.kind.as_str(), "error" | "screen")
}

/// What the store keeps of a report: the report itself, its count apart.
fn detail(report: &pb::CrashReport) -> serde_json::Value {
    let mut detail = json!({
        "kind": report.kind,
        "exception_type": report.exception_type,
        "exception_code": report.exception_code,
        "signal": report.signal,
        "exception_name": report.exception_name,
        "frames": report.frames.iter().map(|f| json!({
            "binary": f.binary, "offset": f.offset, "symbol": f.symbol, "depth": f.depth, "own": f.own,
        })).collect::<Vec<_>>(),
        "app_version": report.app_version,
        "app_build": report.app_build,
        "os": report.os,
    });
    if !report.screen.is_empty() {
        detail["screen"] = json!(report.screen);
    }
    detail
}

/// Far Cooler's own board on this runner: the Main workspace of the
/// repository whose origin's last path part is `farcooler`, the one whose
/// checkout sorts first when there are several, so the same board every time.
fn board(svc: &Service) -> Result<Option<Workspace>> {
    let mut found = Vec::new();
    for workspace in svc.store.list_workspaces(None)? {
        let repository = svc.store.get_repository(workspace.repository_id)?;
        if workspace.is_main && is_farcooler(&repository.remote_summary) {
            found.push((repository.canonical_git_dir, workspace));
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(found.into_iter().next().map(|(_, w)| w))
}

/// Whether `remote` (an origin URL) is a `farcooler` repository:
/// `git@github.com:taneliang/farcooler.git`, `https://…/farcooler`.
pub fn is_farcooler(remote: &str) -> bool {
    let last = remote.trim().trim_end_matches('/').rsplit(['/', ':']).next().unwrap_or("");
    last.trim_end_matches(".git").eq_ignore_ascii_case("farcooler")
}

/// Where a report came from, for telling one place in the app from
/// another under one coarse signature: its build, and the offsets of its
/// frames in the app's own binary. `1093:0x403fcc,0x403d40`.
pub fn place(report: &pb::CrashReport) -> String {
    let own: Vec<String> = report.frames.iter().filter(|f| f.own).map(|f| format!("{:#x}", f.offset)).collect();
    format!("{}:{}", report.app_build, own.join(","))
}

/// The Finding a closed card gets when its signature comes back from a new
/// place: that build, and its frames. It says what happened, not why: the
/// signature is coarse, so it may be the same bug or another one that
/// crashes the same way.
fn again(report: &pb::CrashReport) -> String {
    let what = if in_javascript(report) { "An error" } else { "A crash" };
    format!(
        "{what} with this signature came back on {} after this card was closed.\n\n```\n{}\n```",
        build_line(report),
        frames_block(report)
    )
}

/// The Finding an open card gets for a report from a new place: the same
/// shape of crash with the app's frames elsewhere, which may be another bug.
fn elsewhere(report: &pb::CrashReport) -> String {
    format!(
        "Same shape, another place: reported on {} with the app’s frames at other offsets.\n\n```\n{}\n```",
        build_line(report),
        frames_block(report)
    )
}

/// The card's title: "iOS: crashes with SIGSEGV in FarCooler at +0x1f2e",
/// shortened to fit 60 characters.
/// "iOS: the Board screen fails to draw with TypeError" for a failed screen,
/// and "iOS: a JavaScript TypeError" for an error.
pub fn title(report: &pb::CrashReport) -> String {
    let area = match report.os.split(' ').next() {
        Some("macOS") => "Mac",
        Some("Android") => "Android",
        _ => "iOS",
    };
    let mut base = match report.kind.as_str() {
        "hang" => format!("{area}: hangs"),
        "error" => format!("{area}: a JavaScript"),
        "screen" => format!("{area}: the {} screen fails to draw", report.screen),
        _ => format!("{area}: crashes"),
    };
    base = match (reason(report), report.kind.as_str()) {
        (reason, "error") => format!("{base} {}", reason.as_deref().unwrap_or("error")),
        (Some(reason), _) => format!("{base} with {reason}"),
        (None, _) => base,
    };
    let frame = report.frames.iter().find(|f| f.own).or(report.frames.first());
    let mut tries = vec![];
    if let Some(f) = frame {
        tries.push(format!("{base} in {} at +{:#x}", f.binary, f.offset));
        tries.push(format!("{base} in {}", f.binary));
    }
    tries.push(base.clone());
    tries.into_iter().find(|t| t.chars().count() <= MAX_TITLE).unwrap_or_else(|| base.chars().take(MAX_TITLE).collect())
}

/// What went wrong, in a word: the exception's name, else the signal's,
/// else the Mach exception's.
fn reason(report: &pb::CrashReport) -> Option<String> {
    if !report.exception_name.is_empty() {
        return Some(report.exception_name.clone());
    }
    if let Some(signal) = report.signal {
        return Some(signal_name(signal).map_or_else(|| format!("signal {signal}"), str::to_string));
    }
    report.exception_type.map(|t| exception_type_name(t).map_or_else(|| format!("exception {t}"), str::to_string))
}

fn signal_name(signal: i32) -> Option<&'static str> {
    Some(match signal {
        4 => "SIGILL",
        5 => "SIGTRAP",
        6 => "SIGABRT",
        8 => "SIGFPE",
        9 => "SIGKILL",
        10 => "SIGBUS",
        11 => "SIGSEGV",
        13 => "SIGPIPE",
        _ => return None,
    })
}

fn exception_type_name(t: i32) -> Option<&'static str> {
    Some(match t {
        1 => "EXC_BAD_ACCESS",
        2 => "EXC_BAD_INSTRUCTION",
        3 => "EXC_ARITHMETIC",
        5 => "EXC_SOFTWARE",
        6 => "EXC_BREAKPOINT",
        10 => "EXC_CRASH",
        11 => "EXC_RESOURCE",
        12 => "EXC_GUARD",
        _ => return None,
    })
}

/// "1.4 (1093) on iPhone OS 26.1 (23B85)".
fn build_line(report: &pb::CrashReport) -> String {
    let build = match (report.app_version.is_empty(), report.app_build.is_empty()) {
        (false, false) => format!("{} ({})", report.app_version, report.app_build),
        (false, true) => report.app_version.clone(),
        (true, false) => format!("build {}", report.app_build),
        (true, true) => "an unknown build".to_string(),
    };
    if report.os.is_empty() { build } else { format!("{build} on {}", report.os) }
}

/// The card's intent: what happened, how often, and where the frames are.
pub fn intent(report: &pb::CrashReport, count: u32) -> String {
    let what = match report.kind.as_str() {
        "hang" => "The app hung".to_string(),
        "error" => "The app’s JavaScript threw an error nothing caught".to_string(),
        "screen" => format!("The app’s {} screen failed to draw, and showed a sentence instead", report.screen),
        _ => "The app crashed".to_string(),
    };
    let (by, top) = if in_javascript(report) {
        ("the owner’s own device", "The error’s top frames")
    } else {
        ("the owner’s own device through MetricKit on the launch after", "The faulting thread’s top frames")
    };
    let mut how = Vec::new();
    if !report.exception_name.is_empty() {
        // In a code span, so a `_` in the name is never emphasis.
        let uncaught = if in_javascript(report) { "a" } else { "an uncaught" };
        how.push(format!("{uncaught} `{}`", report.exception_name));
    }
    if let Some(signal) = report.signal {
        how.push(signal_name(signal).map_or_else(|| format!("signal {signal}"), str::to_string));
    }
    if let Some(t) = report.exception_type {
        let name = exception_type_name(t).map_or_else(|| format!("exception {t}"), str::to_string);
        how.push(match report.exception_code {
            Some(code) => format!("{name}, code {code}"),
            None => name,
        });
    }
    let how = if how.is_empty() { String::new() } else { format!(" ({})", how.join(", ")) };
    let times = if count == 1 { "once".to_string() } else { format!("{count} times") };
    format!(
        "{what}{how}, reported by {by}.\n\n\
         Seen {times}; most recently on {}.\n\n\
         {top} are in the first finding. Only the signature reached the runner: \
         no exception message, thread name or anything typed.",
        build_line(report)
    )
}

/// The frames, one a line, top first: `11  FarCooler +0x403fcc  (the app)`.
/// Safe inside a fence: a binary's name has no backtick (`binary_name`).
fn frames_block(report: &pb::CrashReport) -> String {
    let lines: Vec<String> = report
        .frames
        .iter()
        .map(|f| {
            let own = if f.own { "  (the app)" } else { "" };
            format!("{:<3} {} +{:#x}{own}", f.depth, f.binary, f.offset)
        })
        .collect();
    lines.join("\n")
}

/// The first finding: the frames, top first, and where the report came from.
fn finding(report: &pb::CrashReport, digest: &str) -> String {
    let read = if in_javascript(report) {
        "Offsets are into that build’s Hermes bytecode; read them with its source map."
    } else {
        "Offsets are into each binary’s text segment; symbolicate the app’s own against that build’s dSYM."
    };
    format!(
        "First reported on {}. Signature {}.\n\n```\n{}\n```\n\n{read}",
        build_line(report),
        &digest[..12],
        frames_block(report)
    )
}

#[cfg(test)]
#[path = "crash_reports_tests.rs"]
mod tests;
