//! Telling the relay that an agent needs its owner.
//!
//! The daemon holds NO user credential and does no sign-in. It has a bearer
//! token the relay issued when a signed-in phone paired this runner, and that
//! token names nothing but "this account". So there is no WorkOS here, no
//! browser to open on a headless Linux box, and no user identity sitting on a
//! server the user does not own.
//!
//! What that buys, concretely: a stolen daemon token can notify the phone of
//! the person it was stolen from and can do nothing else — it cannot enumerate
//! devices, cannot name a destination, and is revocable from the app without
//! touching this runner.

use std::path::{Path, PathBuf};

/// Where a paired runner keeps its token.
///
/// Beside the database rather than in it: a token is a credential, not durable
/// intent, and keeping it out of the schema means a database copied for support
/// or debugging does not carry the ability to notify its owner.
pub fn config_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("push.json")
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Pairing {
    /// Overridable so a self-hosted relay is a setting rather than a fork.
    #[serde(default = "default_relay")]
    pub relay: String,
    pub token: String,
}

/// The relay this channel's clients talk to.
///
/// One relay per channel, the same partition the runtime directory and the
/// binary name follow. They are separate deployments with separate databases
/// and separate WorkOS environments, so a beta daemon cannot notify a release
/// app — which is correct, because it could not reach that app's machine
/// either.
///
/// Release's URL is unchanged and must stay that way: it is compiled into
/// binaries in the App Store, which cannot be told a new one for days.
pub fn default_relay() -> String {
    use farcooler_protocol::Channel;
    match farcooler_protocol::CHANNEL {
        Channel::Stable => "https://relay.farcooler.com",
        Channel::Preview => "https://relay-preview.farcooler.com",
        Channel::Canary => "https://relay-canary.farcooler.com",
        Channel::Local => "https://relay-local.farcooler.com",
    }
    .to_string()
}

impl Pairing {
    /// Load from wherever this daemon keeps its runtime state.
    pub fn load() -> Option<Self> {
        Self::load_in(&crate::paths::runtime_dir().ok()?)
    }

    pub fn load_in(runtime_dir: &Path) -> Option<Self> {
        let text = std::fs::read_to_string(config_path(runtime_dir)).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn save_in(&self, runtime_dir: &Path) -> std::io::Result<()> {
        use std::io::Write;

        let path = config_path(runtime_dir);
        // Not `unwrap_or_default()`. That wrote an EMPTY file, returned Ok, and
        // let the CLI print "paired" — after which `load_in` parses nothing,
        // `push status` says "not paired", and the runner is silently mute.
        let text = serde_json::to_string_pretty(self).map_err(std::io::Error::other)?;

        // Owner-only from the moment it exists. Setting the mode after writing
        // leaves a window in which a bearer token sits on disk with whatever
        // the umask says — usually world-readable — and the fix costs one
        // `OpenOptions` call.
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.open(&path)?.write_all(text.as_bytes())
    }

    pub fn forget_in(runtime_dir: &Path) {
        let _ = std::fs::remove_file(config_path(runtime_dir));
    }
}

/// What the relay is told: what kind of thing happened, to which pane, the
/// counts, and what the wake is about, sealed.
///
/// **No words** (ov-2105). No title, question, answer option, agent, ticket or
/// workspace name has a field here, so none can be sent: whatever a person is
/// to read goes in `sealed`, which only the owner's own browsers and phones
/// open (`notice_seal`). Until then every notice also carried a plain title
/// and line, which only the retired apps' pushes and lock screen card used.
/// A new field that holds text belongs in `notice_seal::Line`, not here:
/// `watch::web_wake`'s `sealed_only` tests read every body for one.
///
/// What the relay does see: ids this runner minted, states from a fixed list,
/// counts, clocks, and this build's version. A `working` notice repeats at
/// most every `watch::CARD_REFRESH_MS` for as long as an agent works, to move
/// the numbers on an installed app's card.
#[derive(Debug, Default, serde::Serialize)]
struct Notification<'a> {
    /// What this notice is: absent for an agent notice, `"task"` for a task's
    /// notice (ov-94), `"count"` for the runner's needs-you
    /// count moving with nothing else to say, `"ask"` for a blocked pane's
    /// held ask being offered or ending with the pane still blocked. Spec §7;
    /// ov-57's T0 contract, C2.
    ///
    /// Absent rather than `"agent"` on an agent notice, so a relay older than
    /// the field reads every agent notice exactly as it always did.
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'a str>,
    /// `"working"`, `"blocked"` or `"done"` — the same three `Notice` in
    /// `watch.rs` states, and nothing else.
    ///
    /// What the phone does with each is not one axis but two. `blocked` and
    /// `done` raise or dismiss the live card on the lock screen and alert;
    /// `working` only ever moves a card — starting one silently when there is
    /// none, updating it in place when there is — so an agent can be reported
    /// for a whole run without buzzing anybody.
    ///
    /// A daemon too old to send this omits the field and the relay falls back
    /// to a plain notification — so an empty or invented status is worse than
    /// none, and this is never either.
    ///
    /// An agent notice's alone: a task notice and a count carry none.
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'a str>,
    /// Whether the turn this `"done"` is about ENDED BADLY.
    ///
    /// A second field rather than a fourth status, because it answers a
    /// different question. `status` tells the relay what to do with the lock
    /// screen card, and a failed turn is over exactly as a finished one is —
    /// see `watch::exit_notice`. This tells the phone which MARK to draw, which
    /// nothing downstream can work out for itself.
    ///
    /// It is here because of what the notification service extension draws.
    /// That extension has a status word and nothing else, `feed::glyph`'s `✗`
    /// is unreachable from `"done"` alone, and `accessoryCircular` draws ONLY
    /// the glyph — so without this an agent whose turn died wore `✓` on a lock
    /// screen widget until the app next polled.
    ///
    /// Always sent, including as `false`. A relay or a phone too old to know
    /// the field ignores it and behaves exactly as it did; skipping it when
    /// false would save nothing and make "absent" and "false" two spellings a
    /// reader has to tell apart. On every AGENT notice, that is: a task notice
    /// and a count are about no turn.
    #[serde(skip_serializing_if = "Option::is_none")]
    failed: Option<bool>,
    /// The pane an agent notice is about. Never on a task notice or a count: the
    /// relay keys its roster rows by `(account, terminal)`, and a task is not
    /// a row.
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal: Option<&'a str>,
    /// This runner's needs-you count when the notice was sent, from the same
    /// `needs_you::assemble` its `needs_you.list` answers with. The relay
    /// overwrites this machine's count with it and sums machines.
    ///
    /// camelCase on the wire, as `startedAt` is and for its reason: a
    /// `needs_you` key reaches the relay as `undefined`.
    #[serde(rename = "needsYou", skip_serializing_if = "Option::is_none")]
    needs_you: Option<u32>,
    /// How many of this runner's worktrees have a diff that moved since anyone
    /// reviewed it: the number the app's review count sums over runners
    /// (`reviewsWaiting`), taken from the same `review_ops::inbox` rows. It
    /// rides every notice that carries `needsYou`, and the relay overwrites
    /// this runner's last one with it (migration 0019).
    ///
    /// Absent, never `0`, when the inbox could not be read: the relay then
    /// keeps what it had. A relay older than the field ignores it.
    #[serde(skip_serializing_if = "Option::is_none")]
    reviews: Option<u32>,
    /// How many of `needsYou`'s items are pull requests asking this runner's gh
    /// login for review (ov-590). The relay sums the rest of `needsYou` over
    /// runners but takes the largest of these, since runners on one login are
    /// asked about the same pull requests and would count each once apiece.
    ///
    /// A number and nothing else: the relay is blind to repositories, titles,
    /// URLs and logins, and no per-account secret exists that could salt a hash
    /// of a URL without the relay learning it. The count stays INSIDE
    /// `needsYou`, so a relay older than the field still reads the right
    /// total. Rides every notice that carries `needsYou`; absent otherwise.
    #[serde(rename = "prReviews", skip_serializing_if = "Option::is_none")]
    pr_reviews: Option<u32>,
    /// This runner's install id, its `install-id` file: the one name that is
    /// stable across re-pairing and distinct per runner, where the label the
    /// app pairs under is "This Mac" on every Mac. The relay keys this runner's
    /// needs-you count by it (migration 0013), so a re-pair replaces the old
    /// token's count and two Macs never share one.
    ///
    /// An opaque UUIDv7 that names no person, path or host. A relay older than
    /// the field ignores it.
    #[serde(skip_serializing_if = "Option::is_none")]
    install: Option<&'a str>,
    /// The claude permission ask held open on this pane, so the lock screen's
    /// card can answer it with the app suspended (ov-57 T0 C1, C2).
    ///
    /// Only on a `blocked` agent notice and on a `kind:"ask"` notice. Absent
    /// means "no ask open now", on both; never `null`. It carries the ask's
    /// id and when the hold ends, and never what is asked: no tool, option
    /// name, `tool_input` or command line.
    #[serde(skip_serializing_if = "Option::is_none")]
    ask: Option<&'a WireAsk>,
    /// What this runner is running, so the devices screen can show which of
    /// someone's runners is behind without them going to each one to look.
    ///
    /// Sent here rather than on a route of its own because a daemon that
    /// notifies is a daemon that is running, which is exactly when the answer
    /// is worth recording — and it costs nothing on a request already being
    /// made.
    version: &'a str,
    /// When the turn began, in Unix MILLISECONDS, so the live card can run its
    /// own clock. `None` between turns.
    ///
    /// A timestamp and nothing else. It says WHEN a turn started, never what it
    /// is about, so it does not widen what a relay could leak — and it buys the
    /// one thing a card cannot compute for itself: how long this has been going
    /// on. The phone renders it as a native timer, which needs no push per tick
    /// and keeps counting with the device off the network entirely.
    ///
    /// Renamed on the wire because the other end is not Rust. The relay reads
    /// `body.startedAt` and copies it into the activity's attributes; a
    /// `started_at` key arrives there as `undefined`, nothing errors, and the
    /// card simply comes up with no timer — the exact silent nothing this field
    /// exists to fix.
    ///
    /// A NUMBER, which serde gives for free here and which is the whole
    /// contract: the phone's decoder in `AgentActivityAttributes` tells seconds
    /// from milliseconds apart by magnitude and reads the field with `try?`, so
    /// a value sent as a string costs the timer without costing the card. That
    /// is a failure nobody would report.
    ///
    /// Skipped when absent rather than sent as null or zero. Zero is a perfectly
    /// decodable instant, and a card counting up from January 1970 is worse than
    /// a card with no clock on it at all.
    #[serde(rename = "startedAt", skip_serializing_if = "Option::is_none")]
    started_at: Option<i64>,
    /// The worktree's diff against its base, and the commits inside this
    /// agent's trace window.
    ///
    /// A fleet spans several runners, each with its own daemon, so no daemon
    /// can see the whole fleet and none can compose the card's header. The
    /// relay is the only place that sees every runner's notices for one
    /// account. These fields are what it accumulates.
    ///
    /// Not content: a count of changed lines says how MUCH happened and
    /// nothing about what.
    ///
    /// **Skipped when absent, never sent as zero.** A worktree nobody has
    /// probed yet and one with no base to compare against have both said
    /// nothing, and a card drawing `+0 −0` over either would be reporting a
    /// measurement that was never made — see `review::Counts`, which has three
    /// answers rather than a number with zero standing in for the other two.
    /// The relay stores an absent count as NULL and a row draws no numbers.
    #[serde(skip_serializing_if = "Option::is_none")]
    insertions: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deletions: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    commits: Option<u32>,
    /// The thirteen buckets under the row, base64 of the wire's 66 bytes.
    ///
    /// Base64 rather than an array of 66 numbers because this one ends up on an
    /// APNs payload with a hard 4KB ceiling and several rows to fit inside it:
    /// the bytes encode to 88 characters, where `[12,0,7,...]` is upwards of
    /// two hundred. `farcooler_core::base64` is the encoder and the relay's
    /// column holds the string it produces, so nothing between here and the
    /// widget has to decode it.
    ///
    /// Empty is omitted rather than sent as `""`. A trace with nothing in it
    /// encodes to no bytes at all — deliberately, so a fleet at rest costs
    /// nothing — and 66 zeroes is a different statement: thirteen quiet
    /// buckets, which the glance spec says are drawn rather than omitted. See
    /// `farcooler_core::trace::Trace::encode`.
    #[serde(skip_serializing_if = "Option::is_none")]
    trace: Option<String>,
    /// Where `trace`'s newest bucket sits on the absolute grid, as a NUMBER:
    /// its index, `now.div_euclid(width)`. See
    /// `farcooler_core::trace::Trace::anchor`.
    ///
    /// **Its own key, never folded into the base64.** The relay stores and
    /// forwards `trace` without decoding it, and it must keep not decoding it —
    /// a relay that parsed the blob would be a third copy of an encoding that
    /// has two ends. So the one number the card's shared axis needs travels
    /// beside the blob, where the relay can carry it as a column.
    ///
    /// Renamed on the wire for `startedAt`'s reason: the other end reads
    /// `body.traceAnchor`, and a `trace_anchor` key would arrive there as
    /// `undefined` with nothing to say so.
    ///
    /// Skipped exactly when `trace` is: an anchor for no bytes anchors nothing.
    #[serde(rename = "traceAnchor", skip_serializing_if = "Option::is_none")]
    trace_anchor: Option<i64>,
    /// A task notice's class: `decision`, `review`, `blocked`, `done` or
    /// `new`. Each device hears only the classes it kept on.
    #[serde(skip_serializing_if = "Option::is_none")]
    event: Option<&'a str>,
    /// `false` on an agent notice whose task notice carries the alert: the
    /// relay moves the card and buzzes nobody (ov-94). `false` too on an
    /// agent or task notice about a member's item whose member the relay was
    /// told instead (ov-633). Absent otherwise, so a
    /// relay too old to know it alerts as it always did.
    #[serde(skip_serializing_if = "Option::is_none")]
    alert: Option<bool>,
    /// What this notice wakes the owner's browsers for, when nothing else in
    /// it says (ov-1904): `"finished"`, an orchestrator's turn ended, or
    /// `"needs"`, the count holds an item no other notice told of; and
    /// (ov-1926) `"landed"`, `"main_red"`, and `"main_green"`, which wakes
    /// nobody and ends the last; and (ov-2052) `"resumed"`. See `watch::web_wake`. The relay shows its own fixed words for each, and
    /// one older than the field ignores it.
    #[serde(skip_serializing_if = "Option::is_none")]
    web: Option<&'a str>,
    /// What that wake is about, sealed to each of the owner's browsers that
    /// keeps a notice key (ov-1926, `notice_seal`): the relay stores it as it
    /// is and can't read it. Absent when there is none to seal to.
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    sealed: &'a [notice_seal::Sealed],
}

/// What `hook-ask-` is followed by: a UUID, hyphenated, or anything the
/// relay would take. The relay's rule is `^hook-ask-[0-9A-Za-z-]{1,55}$`.
const ASK_ID_TAIL_MAX: usize = 55;

/// A held ask as the relay is told it (ov-57 T0 C1): its id, and when the hold
/// ends, in Unix milliseconds by this runner's clock. Not the tool it is
/// about, which can name a person's own MCP server (ov-2105).
///
/// Built only through `WireAsk::new`, which applies the contract's bounds, so
/// no body can carry an ask the relay would refuse.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct WireAsk {
    id: String,
    until: i64,
}

impl WireAsk {
    /// The ask as it may cross, or `None` when its id or its end fails the
    /// contract's rule.
    pub fn new(id: &str, until: std::time::SystemTime) -> Option<Self> {
        let tail = id.strip_prefix(crate::hook_asks::HOOK_ASK_PREFIX)?;
        let tail_ok = (1..=ASK_ID_TAIL_MAX).contains(&tail.len())
            && tail.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        let until = until.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
        let until = i64::try_from(until).ok().filter(|ms| *ms > 0)?;
        tail_ok.then(|| Self { id: id.to_string(), until })
    }

    /// The open ask on a pane, as it may cross.
    pub fn of(open: &crate::hook_asks::OpenAsk) -> Option<Self> {
        Self::new(&open.id, open.until)
    }

    pub fn id(&self) -> &str {
        &self.id
    }
}

/// What one call to `notify` is about.
///
/// A struct rather than positional arguments, and for the same reason
/// `watch::Notice` is one: any two `&str`s transposed still compile and show
/// up only as a wrong notification. Named fields make that a build error
/// instead of a bug report.
///
/// Borrowed throughout. Every field is already owned by the caller's stack for
/// the length of the await, and a payload that allocated five strings per
/// notification would be paying for a copy nothing keeps.
pub struct Outgoing<'a> {
    /// `None` for an agent notice, else `"task"`, `"count"` or `"ask"`.
    /// See `Notification::kind` for what each carries; `wire_body` is what
    /// enforces it.
    pub kind: Option<&'a str>,
    pub status: &'a str,
    pub failed: bool,
    /// What an orchestrator's finished turn is said with: its name and the last
    /// thing it said. For `sealed` alone (`watch::web_wake`): `wire_body` reads
    /// neither, and the relay is never told them.
    pub label: &'a str,
    pub said: &'a str,
    /// Required when `kind` is absent: an agent notice names its pane.
    pub terminal: Option<&'a str>,
    pub needs_you: Option<u32>,
    /// Worktrees to review. See `Notification::reviews`.
    pub reviews: Option<u32>,
    /// The pull-request review requests among `needs_you`. See
    /// `Notification::pr_reviews`. Taken from the same gather as `needs_you`
    /// (`Watcher::needs_you_counted`) and sent only beside it.
    pub pr_reviews: Option<u32>,
    /// This runner's install id. See `Notification::install`. Stamped by the
    /// watcher's `deliver_push` on every notice, so no caller can forget it.
    pub install: Option<&'a str>,
    /// The pane's open ask. Sent on a `blocked` agent notice and on
    /// `kind:"ask"`, and dropped from every other. See `Notification::ask`.
    pub ask: Option<&'a WireAsk>,
    pub started_at: Option<i64>,
    /// What this agent's row on the card draws beside its name. See
    /// `Notification::insertions` for why absent is not zero, and
    /// `watch::CardStats`, which is where all four are sampled together.
    pub insertions: Option<u32>,
    pub deletions: Option<u32>,
    pub commits: Option<u32>,
    /// The wire's 66 trace bytes, or empty for a terminal with no history.
    /// Encoded to base64 at the boundary below rather than by the caller, so
    /// the one place that knows this crosses an HTTP wire is the one that
    /// spells it.
    pub trace: &'a [u8],
    /// `trace`'s newest bucket on the absolute grid, sampled at the same
    /// moment. See `Notification::trace_anchor`.
    pub trace_anchor: Option<i64>,
    /// A task notice's class. See `Notification::event`.
    pub event: Option<&'a str>,
    /// `false` for an agent notice whose task notice carries the alert. See
    /// `Notification::alert`.
    pub alert: bool,
    /// What browsers are woken for. See `Notification::web`.
    pub web: Option<&'a str>,
    /// What that wake is about, sealed. See `Notification::sealed`. Stamped by
    /// the watcher's `deliver_push`, as `install` is.
    pub sealed: &'a [notice_seal::Sealed],
}

impl Default for Outgoing<'_> {
    fn default() -> Self {
        Outgoing {
            kind: None,
            status: "",
            failed: false,
            label: "",
            said: "",
            terminal: None,
            needs_you: None,
            reviews: None,
            pr_reviews: None,
            install: None,
            ask: None,
            started_at: None,
            insertions: None,
            deletions: None,
            commits: None,
            trace: &[],
            trace_anchor: None,
            event: None,
            // Every notice alerts as it always did unless it says otherwise.
            alert: true,
            web: None,
            sealed: &[],
        }
    }
}

/// The trace's bytes as the body spells them: base64, or no key for none.
fn wire_trace(trace: &[u8]) -> Option<String> {
    (!trace.is_empty()).then(|| farcooler_core::base64::encode(trace))
}

/// The anchor as the body spells it: only beside the bytes it anchors.
///
/// Whatever the caller handed in. An anchor with no trace would give the relay a
/// column that says where a trace is for a row that has none — and the relay
/// carries a stored anchor forward with its stored trace, so a lone one could
/// end up beside a blob it was never measured with.
fn wire_anchor(trace: &[u8], anchor: Option<i64>) -> Option<i64> {
    anchor.filter(|_| !trace.is_empty())
}

/// What `notify` sends for an `Outgoing`, keyed by its kind: spec §7's contract.
///
/// - An agent notice (no kind) carries its pane, status, numbers, the count
///   and `failed`. `None` if it names no terminal: the relay would write a
///   roster row keyed by nothing.
/// - A count carries its kind and the count, and nothing else.
/// - An ask carries its kind, terminal, count and the ask, or no `ask` key when
///   none is open. `None` if it names no terminal.
/// - The ask rides on a `blocked` agent notice, and on nothing else.
/// - A task notice (ov-94) carries its kind, count and class, and no terminal,
///   status or ask. Which task it is about goes in `sealed`.
/// - An agent notice carries `alert: false` when its task's notice alerts,
///   and either kind does when the member it concerns was pushed (ov-633).
///
/// Every kind carries the runner's install id when the caller has one, and
/// none carries a word a person or an agent wrote (`Notification`).
fn wire_body<'a>(o: &Outgoing<'a>) -> Option<Notification<'a>> {
    let shared = Notification {
        kind: o.kind,
        needs_you: o.needs_you,
        reviews: o.reviews,
        // Only beside the count it is part of.
        pr_reviews: o.pr_reviews.filter(|_| o.needs_you.is_some()),
        install: o.install,
        web: o.web,
        sealed: o.sealed,
        version: farcooler_protocol::BUILD,
        ..Notification::default()
    };
    Some(match o.kind {
        None => Notification {
            status: Some(o.status),
            failed: Some(o.failed),
            terminal: Some(o.terminal?),
            started_at: o.started_at,
            insertions: o.insertions,
            deletions: o.deletions,
            commits: o.commits,
            trace: wire_trace(o.trace),
            trace_anchor: wire_anchor(o.trace, o.trace_anchor),
            ask: o.ask.filter(|_| o.status == "blocked"),
            alert: (!o.alert).then_some(false),
            ..shared
        },
        Some("ask") => Notification { terminal: Some(o.terminal?), ask: o.ask, ..shared },
        // About a task, so it names no terminal and writes no roster row.
        Some("task") => Notification {
            event: o.event,
            // A member's task, whose member was told instead (ov-633).
            alert: (!o.alert).then_some(false),
            ..shared
        },
        Some(_) => shared,
    })
}

/// How one send to `/v1/notify` ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sent {
    Landed,
    /// The relay answered, and won't take this however often it is sent.
    Refused,
    /// No answer, or the relay's own failure: worth trying again.
    Unreached,
}

/// What the relay says of the browsers a notice woke (ov-1904).
#[derive(Debug, Default, serde::Deserialize)]
struct Woken {
    taken: u32,
    refused: u32,
}

#[derive(Debug, Default, serde::Deserialize)]
struct Answer {
    /// Absent for a notice that wakes no browser, and from an older relay.
    web: Option<Woken>,
}

/// An error with everything under it: reqwest's own words say only which URL,
/// never whether it was the name, the connection or the wait.
fn cause(error: &dyn std::error::Error) -> String {
    let causes = std::iter::successors(error.source(), |e| e.source()).map(|e| format!(": {e}"));
    std::iter::once(error.to_string()).chain(causes).collect()
}

/// Send one, the `attempt`th time, and log how it went.
///
/// Every attempt is a line in the log, with how many browsers were woken, so
/// "no push came" can be told apart from "none was sent" (ov-1904). A working
/// card's, every ten seconds for as long as an agent works, is a debug line.
/// None quotes the notice.
///
/// Failure is returned and never raised, on purpose. A push that does not
/// arrive is a missed notification; a push that takes the watcher down with it
/// is every future notification missed as well, plus the fleet.
pub async fn notify(client: &reqwest::Client, pairing: &Pairing, notice: &Outgoing<'_>, attempt: u32) -> Sent {
    let Some(body) = wire_body(notice) else {
        tracing::warn!(kind = ?notice.kind, "a notice about a pane named no terminal, and was not sent");
        return Sent::Refused;
    };
    let (kind, about) = (notice.kind.unwrap_or("agent"), notice.event.unwrap_or(notice.status));
    let web = notice.web.unwrap_or_default();
    let url = format!("{}/v1/notify", pairing.relay.trim_end_matches('/'));
    match client.post(&url).bearer_auth(&pairing.token).json(&body).send().await {
        Ok(response) if response.status().is_success() => {
            let woken = response.json::<Answer>().await.unwrap_or_default().web;
            let (browsers, refused) = (woken.as_ref().map(|w| w.taken), woken.as_ref().map(|w| w.refused));
            if notice.status == "working" {
                tracing::debug!(kind, about, attempt, "push sent");
            } else {
                tracing::info!(kind, about, web, alert = notice.alert, attempt, browsers, refused, "push sent");
            }
            Sent::Landed
        }
        Ok(response) => {
            let status = response.status();
            tracing::warn!(kind, about, web, attempt, %status, "relay refused a notification");
            let again = status.is_server_error() || status == reqwest::StatusCode::TOO_MANY_REQUESTS;
            if again { Sent::Unreached } else { Sent::Refused }
        }
        Err(e) => {
            tracing::warn!(kind, about, web, attempt, error = %cause(&e), "could not reach the relay");
            Sent::Unreached
        }
    }
}

/// The terminals whose live cards this runner can no longer account for.
///
/// A list rather than one id per request, because the case that matters sends
/// many at once: a daemon that has just started sweeps every terminal it can
/// see, and one request per idle pane would be a fleet's worth of round trips
/// in the first second of every runner update.
#[derive(Debug, serde::Serialize)]
struct Retirement<'a> {
    terminals: &'a [String],
}

/// How many terminals one retirement request may name.
///
/// The relay's own `RETIRE_LIMIT`, stated here because the wire contract has two
/// ends and a sweep that quietly lost everything past the bound would lose it
/// permanently: the daemon marks a terminal settled once it has decided about
/// it, so a card dropped on the floor here is a card nothing mentions again.
/// Sending the remainder as a second request costs one round trip on a path
/// nothing waits for.
const RETIRE_BATCH: usize = 100;

/// Ask the relay to take down cards for runs that are over.
///
/// The daemon does not know which cards exist — the relay does, in its
/// `install_cards` table — so this says what the runner knows instead: these
/// terminals have no run behind them any more. What the relay does about a
/// terminal it holds no card for is nothing, which is what makes it safe to
/// name every terminal a sweep is unsure about rather than only the ones a card
/// was pushed for.
///
/// TERMINALS and not cards, and that survived the relay going to one card per
/// app install unchanged, because it was never a statement about cards: this
/// side knows which runs are over and the other side knows what is on the lock
/// screen. What changed is on the far end. There is one card now, it leads with
/// one agent, and at most one id in this list can be the agent it is leading
/// with — so a sweep takes down the card only when the run behind its LEADER is
/// the one that ended. Naming a terminal the card was never about does nothing,
/// which is the same answer as before and now matters more: ending on any named
/// id would clear the lock screen of a running agent because a different one
/// stopped.
///
/// Carries NO destination and no content, the same as `notify` and for the same
/// reason: a stolen daemon token can end the cards of the account it was stolen
/// from and nothing else.
///
/// Failure is logged and swallowed, again like `notify`. A retirement that does
/// not arrive leaves a card up until its stale date, which is where it was
/// before this existed; a retirement that took the watcher down with it would
/// cost every future notification as well.
///
/// A relay too old to know this route answers 404, and that is the whole of the
/// compatibility story: the runner has done what it can, the card is bounded by
/// the same stale date it always was, and nobody is buzzed by the attempt.
pub async fn retire(client: &reqwest::Client, pairing: &Pairing, terminals: &[String]) {
    let url = format!("{}/v1/notify/retire", pairing.relay.trim_end_matches('/'));
    for batch in terminals.chunks(RETIRE_BATCH) {
        let result = client
            .post(&url)
            .bearer_auth(&pairing.token)
            .json(&Retirement { terminals: batch })
            .send()
            .await;

        match result {
            Ok(response) if response.status().is_success() => {}
            Ok(response) => {
                tracing::warn!(status = %response.status(), "relay refused a card retirement")
            }
            Err(e) => tracing::warn!(error = %e, "could not reach the relay"),
        }
    }
}

/// How often a paired runner tells the relay it's alive.
///
/// Five minutes: the phone's widget reads the relay about every twenty to
/// thirty minutes at best (WidgetKit's reload budget), so beating faster buys
/// nothing it can see, and each beat is a D1 write. The phone calls a runner
/// quiet after two missed beats and five minutes' slack
/// (`RunnerPulse.quietAfter` in AgentKit), so this number is also the promise
/// the phone judges silence by — sent with every beat rather than assumed.
/// See docs/superpowers/specs/2026-09-30-runner-heartbeat-design.md.
pub const BEAT_EVERY: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// What a heartbeat carries: that this runner is alive, which runner it is,
/// what it's called, what it runs, and how often to expect the next one.
/// Nothing else — no count, no agent, no card.
#[derive(Debug, serde::Serialize)]
struct Beat<'a> {
    #[serde(rename = "beatEvery")]
    beat_every: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    install: Option<&'a str>,
    /// This runner's id as a phone knows it, `Host.runner_id`: derived from
    /// the install id, as the daemon derives it for every client. The relay
    /// keeps only a per-account hash of it, and a watch hashes the id its
    /// phone learned to match, so a quiet runner's agents are the ones it
    /// stops vouching for (ov-71).
    #[serde(skip_serializing_if = "Option::is_none")]
    runner: Option<String>,
    name: &'a str,
    version: &'a str,
    /// The keys in `authorized_keys`: always a hash, and the list only when
    /// the relay doesn't have this one (ov-510). Absent when the file couldn't
    /// be read, so the relay keeps the last it has rather than an empty one.
    #[serde(skip_serializing_if = "Option::is_none")]
    inventory: Option<inventory::Field>,
}

fn beat_body(install: Option<&str>) -> Beat<'_> {
    Beat {
        inventory: None,
        beat_every: BEAT_EVERY.as_secs(),
        install,
        runner: install.map(|id| crate::service::stable_host_id(id).to_string()),
        name: runner_name(),
        version: farcooler_protocol::BUILD,
    }
}

/// What this runner calls itself on a phone: the computer's name on a Mac
/// (what System Settings > Sharing shows, and what the Mac app labels this
/// device with), and the short hostname elsewhere. At most 64 characters.
///
/// Sent on every beat because the pairing label names nothing on a phone:
/// the Mac pairs its own runner as "This Mac". Read once: it changes only
/// when someone renames the computer, and a restart picks that up.
pub fn runner_name() -> &'static str {
    static NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    NAME.get_or_init(|| {
        let name = computer_name().unwrap_or_else(|| short_host(&crate::hostname()).to_string());
        let name = if name.is_empty() { "Runner".to_string() } else { name };
        name.chars().take(64).collect()
    })
}

/// The Mac's computer name, or `None` anywhere else or when `scutil` can't
/// say. A process spawn, once per daemon.
fn computer_name() -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let output = std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output().ok()?;
    let name = String::from_utf8(output.stdout).ok()?.trim().to_string();
    (output.status.success() && !name.is_empty()).then_some(name)
}

/// A hostname cut at its first dot: `studio.local` is `studio`.
fn short_host(host: &str) -> &str {
    host.split('.').next().unwrap_or(host)
}

/// Tell the relay this runner is being unpaired on purpose, so the phone's
/// widget drops it rather than calling it lost. `true` once it has landed.
///
/// A short timeout of its own: this runs from `push forget`, where a person
/// is waiting, and the local unpair must not wait on an unreachable relay.
///
/// `install` is this runner's install id, which the relay uses to withdraw
/// every pairing of it, including a stale row under an older token, and
/// including this token's own when it never beat (ov-77). Absent, the relay
/// withdraws this token's row alone, as it did before.
pub async fn withdraw(pairing: &Pairing, install: Option<&str>) -> bool {
    let Ok(client) = reqwest::Client::builder().timeout(std::time::Duration::from_secs(5)).build() else {
        return false;
    };
    let url = format!("{}/v1/heartbeat", pairing.relay.trim_end_matches('/'));
    let body = withdraw_body(install);
    match client.post(&url).bearer_auth(&pairing.token).json(&body).send().await {
        Ok(response) => response.status().is_success(),
        Err(e) => {
            tracing::warn!(error = %e, "could not reach the relay to withdraw this runner");
            false
        }
    }
}

/// The body of a withdrawal: the word, and the install id when there is one.
/// Never `"install": null`, which an older relay would read as a value.
fn withdraw_body(install: Option<&str>) -> serde_json::Value {
    match install {
        Some(id) => serde_json::json!({ "withdrawn": true, "install": id }),
        None => serde_json::json!({ "withdrawn": true }),
    }
}

/// Unpair: withdraw from the relay if it answers, then forget the pairing
/// whatever it said. `true` when the relay heard the withdrawal.
///
/// When it didn't, the runner still stops beating, and the relay drops it
/// from the phone's pulse a day after its last beat; until then the widget
/// may say it lost touch with it.
pub async fn forget_and_withdraw(runtime_dir: &Path) -> bool {
    let withdrawn = match Pairing::load_in(runtime_dir) {
        Some(pairing) => {
            // Read, never created: a runner with no install id has nothing to
            // name, and `forget` must not mint one.
            let install = std::fs::read_to_string(runtime_dir.join("install-id"))
                .ok()
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty());
            withdraw(&pairing, install.as_deref()).await
        }
        None => false,
    };
    Pairing::forget_in(runtime_dir);
    withdrawn
}

/// Tell the relay this runner is alive.
///
/// Logged and swallowed, like `notify`: a beat that doesn't land costs the
/// phone's widget one "lost touch" it didn't need, and a beat that took the
/// watcher down would cost every notice after it. A relay too old for the
/// route answers 404, which is logged at debug: it would otherwise be a
/// warning every five minutes for as long as that relay runs.
///
/// `inventory` is this runner's key inventory and what the relay last
/// acknowledged of it (ov-510); see `inventory::beat`.
pub async fn heartbeat(
    client: &reqwest::Client,
    pairing: &Pairing,
    install: Option<&str>,
    inventory: Option<(&farcooler_fence::Inventory, &InventoryAck)>,
) -> bool {
    let url = format!("{}/v1/heartbeat", pairing.relay.trim_end_matches('/'));
    let result = inventory::beat(client, &url, pairing, install, inventory).await;
    match result {
        Ok(status) if status.is_success() => true,
        Ok(status) if status == reqwest::StatusCode::NOT_FOUND => {
            tracing::debug!("the relay has no heartbeat route");
            false
        }
        Ok(status) => {
            tracing::warn!(%status, "relay refused a heartbeat");
            false
        }
        Err(e) => {
            tracing::warn!(error = %cause(&e), "could not reach the relay");
            false
        }
    }
}

mod inventory;
pub use inventory::InventoryAck;

pub mod key_notice;
pub mod notice_seal;

mod member;
pub use member::{MemberKind, member_event_id, needs_you_event_id, notify_member, sealed_about_runner};

#[cfg(test)]
mod inventory_tests;

#[cfg(test)]
mod review_tests;

#[cfg(test)]
pub(crate) mod tests;

/// The runner's bodies against the shared contract fixtures in
/// `test/fixtures/contracts/`; see `push/contracts.rs`.
#[cfg(test)]
mod contracts;
