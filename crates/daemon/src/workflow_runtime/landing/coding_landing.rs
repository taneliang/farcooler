//! The landing transport: a trusted-local bare repository, or a network remote reached with the runner
//! user's own git and ssh setup (ov-1026).
use super::*;
use crate::git_writes::Writes;
use super::remote_wait::Stopped;

/// Said when a ticket can't start because the landing remote didn't answer (ov-1059).
pub(crate) const UNREAD_TARGET: &str = "The landing remote couldn’t be read, so the ticket wasn’t started: it would have started from this repository’s own main, which may be far behind. Check that this runner can reach the remote, then start it again.";

/// How long a Start's read of the remote may take. Under the dispatch loop's 30 s claim lease, so a remote that
/// hangs (a host-key prompt, a dead agent) can't stall every workspace's dispatch for long (ov-1058 review).
#[cfg(not(test))]
const START_READ: Duration = Duration::from_secs(25);
#[cfg(test)]
const START_READ: Duration = Duration::from_secs(3);
/// How long a landing poll's fetch may take.
const FETCH_WAIT: Duration = Duration::from_secs(120);
/// How long Provision may take to bring a Start's base over, when the shared repository doesn't hold it yet. A
/// first download of a large main took 98 s on one host, so this is long. It runs in the effect, off the
/// dispatch loop (ov-1058 re-review).
#[cfg(not(test))]
const SEED_WAIT: Duration = Duration::from_secs(900);
#[cfg(test)]
const SEED_WAIT: Duration = Duration::from_secs(8);
/// Said when Provision's download of the landing target's main ran out its limit. Git keeps nothing of a download it stops, so a
/// new start downloads again; what it already holds of main is offered as had, and only the rest is sent.
pub(crate) const UNFETCHED_TARGET: &str = "The landing remote answered, but its main couldn’t be downloaded within 15 minutes, so the ticket failed before anything was made. Start it again.";
/// Where a download of the landing target stopped, and what was said there (ov-1712). Each is a sentence of its own:
/// one sentence for all of them hid why carson's first download failed.
enum Unfetched {
    /// Git was never run.
    Unstarted(String),
    /// The limit was reached.
    TimedOut,
    /// Git ran and failed, or couldn't be seen to finish: how it ended, and the end of what it said.
    Failed(String),
    /// The remote's main arrived in the private repository and didn't get into the shared one.
    Unimported(String),
}
impl Unfetched {
    fn sentence(&self) -> String {
        const AFTER: &str = "so the ticket failed before anything was made. Start it again.";
        match self {
            Self::Unstarted(why) => format!("The download of the landing remote’s main couldn’t be started, {AFTER} Cause: {why}"),
            Self::TimedOut => UNFETCHED_TARGET.to_string(),
            Self::Failed(why) => format!("Downloading the landing remote’s main failed, {AFTER} {why}"),
            Self::Unimported(why) => format!("The landing remote’s main was downloaded but couldn’t be copied into this repository, {AFTER} Cause: {why}"),
        }
    }
}
/// What git adds after any connection that failed. Left in, it fills the three lines kept and pushes out the cause.
const ADVICE: [&str; 2] = ["Please make sure you have the correct access rights", "and the repository exists."];
/// The end of what git said, as one line short enough for a ticket's failure.
pub(in crate::workflow_runtime) fn said(output: &[u8]) -> String {
    let text = String::from_utf8_lossy(output);
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty() && !ADVICE.contains(l)).collect();
    let tail: String = lines[lines.len().saturating_sub(3)..].join(" / ").chars().filter(|c| !c.is_control()).collect();
    if tail.is_empty() { return "git said nothing".into(); }
    tail.chars().skip(tail.chars().count().saturating_sub(300)).collect()
}
/// A read of the landing target that didn't answer.
pub(in crate::workflow_runtime) struct Unread {
    /// The git command, how it ended and what it said, for the ticket (ov-1787).
    pub why: String,
    /// What a caller that doesn't show git's words gets.
    pub error: Error,
    /// Another try may answer. False for a refusal that stays until a person changes something.
    pub again: bool,
    /// The landing remote is what didn't answer, or refused; otherwise it is something on this machine.
    pub remote: bool,
}
impl From<Error> for Unread {
    fn from(error: Error) -> Self { Self { why: error.to_string(), again: !matches!(error, Error::Domain(_)), remote: false, error } }
}
impl Unread {
    /// The remote gave no answer: `why`, with all git said in `log`, which tells an outage from a refusal.
    pub(in crate::workflow_runtime) fn remote(why: String, log: &[u8], error: Error) -> Self {
        Self { why, error, again: super::coding_verbs::sign_in_refusal(&String::from_utf8_lossy(log)).is_none(), remote: true }
    }
}
/// `git` with `args`, as a ticket names it.
pub(in crate::workflow_runtime) fn named(args: &[impl AsRef<str>]) -> String {
    format!("`git {}`", args.iter().map(AsRef::as_ref).collect::<Vec<&str>>().join(" "))
}
/// How a git that ran against the remote ended, and the end of what it said.
pub(in crate::workflow_runtime) fn how_ended(args: &[String], limit: Duration, ran: &std::result::Result<Option<i32>, crate::effect_runner::ProcessFailure>, output: &[u8]) -> String {
    let ended = match ran {
        Ok(Some(code)) => format!("exited with {code}"),
        Ok(None) => "was stopped before it finished".into(),
        Err(failure) if failure.timed_out => format!("didn’t finish within {} seconds", limit.as_secs()),
        Err(failure) if !failure.started => format!("couldn’t be started ({})", failure.error),
        Err(failure) => match failure.code {
            Some(code) => format!("exited with {code}"),
            None => format!("couldn’t be seen to finish ({})", failure.error),
        },
    };
    format!("{} {ended}: {}", named(args), said(output))
}
/// Run a local git in `dir` and read its answer. A failure says the command, its exit and its stderr; `refused` is
/// what a caller that keeps git's words to itself gets.
pub(in crate::workflow_runtime) async fn git_said(dir: &Path, args: &[&str], refused: &'static str) -> std::result::Result<String, Unread> {
    match crate::git::git(dir, args).await {
        Ok(output) if output.ok => Ok(output.stdout.trim().into()),
        Ok(output) => {
            tracing::debug!(operation = args[0], stderr = %output.stderr, "a read of the landing target was refused by Git");
            Err(Unread { why: refusal(args, &output), error: Error::Refused(refused), again: true, remote: false })
        }
        Err(_) => Err(Unread { why: unanswered(args), error: Error::Refused("Git invocation failed or timed out"), again: true, remote: false }),
    }
}
/// How a local git that ran and failed ended, and the end of its stderr.
pub(in crate::workflow_runtime) fn refusal(args: &[&str], output: &crate::git::GitOutput) -> String {
    let exit = output.code.map_or_else(|| "was killed".into(), |code| format!("exited with {code}"));
    format!("{} {exit}: {}", named(args), said(output.stderr.as_bytes()))
}
/// Said of a local git that has no exit: it couldn't be started, or ran out its limit.
pub(in crate::workflow_runtime) fn unanswered(args: &[&str]) -> String {
    format!("{} couldn’t be started, or didn’t finish within {} seconds", named(args), crate::git::timeout().as_secs())
}
/// One remote's first downloads, taken one at a time. `failed` is held for the whole download and says why the last
/// one failed; `ended` counts the downloads that have ended, so a waiter knows whether the one it read ended while
/// it waited, or long before it came.
#[derive(Default)]
pub(in crate::workflow_runtime) struct Seeding {
    ended: std::sync::atomic::AtomicU64,
    failed: tokio::sync::Mutex<Option<String>>,
}
/// Said of a landing remote that gave no answer when asked what it holds.
pub(in crate::workflow_runtime) const CANNOT_BE_READ: &str = "the landing remote cannot be read";
/// What is known of a push that was sent, when the remote then gave no answer.
pub(in crate::workflow_runtime) const SENT: &str = "The push was sent, and whether it landed isn’t known yet; it won’t be sent again.";
/// Said when the landing remote's main no longer holds the commit a ticket started from.
const REWRITTEN_TARGET: &str = "The landing remote’s main was rewritten after this ticket started, so the commit it started from is gone and nothing was made. Start it again.";
/// Said when Provision couldn't read this repository's own settings for the landing remote.
const UNREAD_SETTINGS: &str = "This repository’s Git settings couldn’t be read, so the ticket failed before anything was made. Start it again.";
/// Said when a shared repository's config would send the landing remote's calls somewhere else.
const REDIRECTED_TRANSPORT: &str = "This repository’s Git config redirects the landing remote’s address, so the ticket wasn’t started. Remove the URL rewrite or include from that config, then start it again.";
fn unread_target() -> Error { Error::Domain(farcooler_core::error::DomainError::refused(UNREAD_TARGET.into())) }

pub(in crate::workflow_runtime) fn redirects_transport(config: &str) -> bool {
    config.lines().any(|l| l.starts_with("url.") || l.starts_with("include.") || l.starts_with("includeif."))
}

/// Run `command` with `input` on stdin, fed while its output is read so neither pipe can fill and stall the other.
async fn fed(mut command: tokio::process::Command, input: Vec<u8>) -> std::io::Result<std::process::Output> {
    let mut child = command.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped()).spawn()?;
    let mut stdin = child.stdin.take().ok_or_else(|| std::io::Error::other("no stdin"))?;
    let feed = tokio::spawn(async move { use tokio::io::AsyncWriteExt; let _ = stdin.write_all(&input).await; });
    let output = child.wait_with_output().await?;
    let _ = feed.await;
    Ok(output)
}

/// A push refspec: the candidate commit onto the target ref.
pub(crate) fn push_target(candidate: &str, target: &str) -> String {
    format!("{candidate}:{target}")
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LandingFact {
    binding: Binding,
    identity: CodingLanding,
    candidate: String,
    log_digest: String,
}
impl Exec {
    pub(in crate::workflow_runtime) fn remote_fact(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.landing.json", digest(&binding.effect)))
    }
    pub(in crate::workflow_runtime) fn remote_log(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.push.output", digest(&binding.effect)))
    }
    /// The git program and the whole environment a local push or fetch runs with: nothing inherited,
    /// the repository's guard pins, and no global or system configuration. It holds no credential, and may hold none:
    /// it is for calls in the shared repository, whose config is an agent's to write.
    pub(in crate::workflow_runtime) async fn git_environment(&self) -> Result<(String, std::collections::BTreeMap<String, String>)> {
        Self::pinned_environment(&self.repository(), Vec::new()).await
    }
    async fn pinned_environment(directory: &Path, more: Vec<(&'static str, String)>) -> Result<(String, std::collections::BTreeMap<String, String>)> {
        let git = crate::git_launch::git_launch().map_err(|_| Error::Refused("git unavailable"))?;
        let mut command = std::process::Command::new(&git.program);
        command.env_clear();
        let mut pins = crate::git::guard_pins(directory).await.map_err(|_| Error::Refused("landing guard pins unavailable"))?;
        pins.push(("protocol.file.allow".into(), "always".into()));
        // A repository with an alternates file runs this through a shell on a fetch into it; the shared repository's
        // config is an agent's to write. Pinned to a program that lists nothing (ov-1026).
        pins.push(("core.alternateRefsCommand".into(), "/usr/bin/true".into()));
        pins.extend(more.into_iter().map(|(k, v)| (k.into(), v.into())));
        crate::git_guard::apply(&mut command, &pins);
        command.env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", "/dev/null");
        let environment = command.get_envs().filter_map(|(k,v)| v.map(|v| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())))
            .collect();
        Ok((git.program.to_string_lossy().into_owned(), environment))
    }
    /// The private landing repository, and the git program and environment for a call from it to `remote`, where pull
    /// request branches go. An `https://` or `ssh://` remote is allowed that one transport, and the credentials it signs
    /// in with; every other transport stays refused.
    ///
    /// Such a call signs in with the owner's login, so it reads no config an agent can write: one that set `http.proxy`
    /// and `http.sslVerify` in the shared repository would be shown the login (ov-2140). Looking at that config first
    /// is no help, since a running step can change it in between. The call is only ever made in the directory returned.
    pub(in crate::workflow_runtime) async fn branch_environment(&self, remote: &str) -> Result<(PathBuf, String, std::collections::BTreeMap<String, String>)> {
        let private = self.landing_repository().await?;
        let listing = self.landing_git(&["config", "--list", "--show-scope"]).await?.ok_or(Error::Refused("the landing config could not be read"))?;
        steering(&listing)?;
        let (mut pins, mut signed_in) = Default::default();
        if let Some(pr) = self.coding.as_ref().and_then(|c| c.pull_request.as_ref()) {
            let agent = if remote.starts_with("ssh://") { crate::session_agent::socket().await } else { None };
            (pins, signed_in) = super::coding_pr::transport(remote, &pr.gh.argv[0], &pr.gh.environment, agent);
        }
        // As in `landing_environment`: this repository's config stays as git made it.
        #[cfg(test)]
        pins.push(("maintenance.auto", "false".into()));
        let (program, mut environment) = Self::pinned_environment(&private, pins).await?;
        environment.append(&mut signed_in);
        environment.insert("GIT_DIR".into(), private.to_string_lossy().into_owned());
        if cfg!(target_os = "linux") { only_the_systems_programs(&mut environment); }
        Ok((private, program, environment))
    }
    /// The daemon's own bare repository that every call to a network landing remote runs in (ov-1026). Agents
    /// write the shared repository's config, where keys such as `remote.<url>.pushurl` or
    /// `core.alternateRefsCommand` would steer a fetch or a push, or run a program next to the runner's
    /// credentials. This one is made with no template under the private runtime root and is never handed to an
    /// agent, so its config is empty. Objects reach it, and come back, only by a local transfer that carries
    /// no credentials.
    pub(in crate::workflow_runtime) async fn landing_repository(&self) -> Result<PathBuf> {
        let path = self.root.join("landing.git");
        if !path.join("HEAD").is_file() {
            let (program, environment) = self.git_environment().await?;
            let mut init = tokio::process::Command::new(program);
            init.current_dir(&self.root).env_clear().envs(&environment)
                .args(["init", "--bare", "--quiet", "--template="]).arg(&path).stdin(std::process::Stdio::null());
            // Made first, as git may write only in it.
            match std::fs::create_dir(&path) { Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error.into()), _ => {} }
            Writes::within(&[&path]).confine(init.as_std_mut())?;
            let output = init.output().await?;
            // Another read starting at the same moment may be making it: wait for it to finish, which is as good.
            if !output.status.success() {
                for _ in 0..40 {
                    if path.join("HEAD").is_file() && path.join("config").is_file() { break; }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                if !path.join("HEAD").is_file() { return Err(Error::Refused("the private landing repository could not be made")); }
            }
        }
        if path.symlink_metadata()?.file_type().is_symlink() || path.canonicalize()? != path {
            return Err(Error::Refused("the private landing repository is an alias"));
        }
        Ok(path)
    }
    /// The git program and environment for a call to the network landing remote `url`, run in the private
    /// landing repository. The one transport the URL names is allowed, and git signs in with the runner user's
    /// own setup (their home, their system and global git config, their ssh config and agent), exactly as it
    /// would in their terminal. The engine adds no credential of its own, so none is written to a receipt.
    pub(in crate::workflow_runtime) async fn landing_environment(&self, url: &str) -> Result<(String, std::collections::BTreeMap<String, String>)> {
        let private = self.landing_repository().await?;
        let git = crate::git_launch::git_launch().map_err(|_| Error::Refused("git unavailable"))?;
        let mut command = std::process::Command::new(&git.program);
        command.env_clear();
        let mut pins = crate::git::guard_pins(&private).await.map_err(|_| Error::Refused("landing guard pins unavailable"))?;
        let scheme = if url.starts_with("https://") { "https" } else { "ssh" };
        pins.push((format!("protocol.{scheme}.allow").into(), "always".into()));
        // A test removes the runtime root as soon as it ends, and maintenance detached by the last fetch here can
        // keep the folder alive (ov-1529). This repository's config must stay as git made it, so it's a pin.
        #[cfg(test)]
        pins.push(("maintenance.auto".into(), "false".into()));
        crate::git_guard::apply(&mut command, &pins);
        let mut environment: std::collections::BTreeMap<String, String> = command.get_envs()
            .filter_map(|(k, v)| v.map(|v| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))).collect();
        environment.insert("GIT_DIR".into(), private.to_string_lossy().into_owned());
        environment.insert("HOME".into(), self.user_home()?.to_string_lossy().into_owned());
        environment.entry("PATH".into()).or_insert_with(|| crate::landing_templates::GATE_PATH.into());
        // The login session's agent when the runner has none of its own: the standalone runner is a launchd job
        // outside the session, and the app's runner pushed with the keys that agent holds (ov-1633).
        let agent = crate::session_agent::socket().await;
        tracing::info!(?agent, "the landing remote's SSH agent");
        if let Some(socket) = agent { environment.insert("SSH_AUTH_SOCK".into(), socket); }
        let program = git.program.to_string_lossy().into_owned();
        let mut listing = tokio::process::Command::new(&program);
        listing.current_dir(&private).env_clear().envs(&environment)
            .args(["config", "--list", "--show-scope", "--includes", "-z"]).stdin(std::process::Stdio::null());
        Writes::none().confine(listing.as_std_mut())?;
        let output = listing.output().await?;
        if !output.status.success() { return Err(Error::Refused("the landing config could not be read")); }
        // Each setting is `<scope> NUL <key> LF <value> NUL`; one with no value is only its key, and is true.
        let listing = String::from_utf8_lossy(&output.stdout);
        let fields: Vec<&str> = listing.split('\0').collect();
        let settings: Vec<(&str, &str, &str)> = fields.chunks_exact(2)
            .map(|pair| { let (key, value) = pair[1].split_once('\n').unwrap_or((pair[1], "true")); (pair[0], key, value) }).collect();
        steering(&settings.iter().map(|(scope, key, _)| format!("{scope}\t{key}=\n")).collect::<String>())?;
        // Agents run as this user and can write its git config, or put another in its place at any moment (ov-2140). So
        // on Linux, where they can't read the login, git reads none of it: it is given what was checked just now.
        if cfg!(target_os = "linux") {
            let home = self.user_home()?;
            let global = settings.iter().filter(|(scope, ..)| *scope == "global").map(|(_, key, value)| (*key, *value));
            let trusted = |path: &Path| {
                // A test's ssh is a stand-in in the home the test made.
                #[cfg(test)]
                if self.seams.user_home.as_ref().is_some_and(|home| path.starts_with(home.join(".ssh"))) { return Some(path.to_path_buf()); }
                roots_alone(path)
            };
            let kept = carried(global, &home, &trusted)?;
            let pins: Vec<(&str, &str)> = kept.iter().map(|(key, value)| (key.as_str(), value.as_str())).collect();
            super::coding::agent_github::pin_git(&mut environment, &pins);
            environment.insert("GIT_CONFIG_GLOBAL".into(), "/dev/null".into());
            only_the_systems_programs(&mut environment);
        }
        Ok((program, environment))
    }
    /// Run git against the network landing remote `url`, in the private landing repository. Its exit, `None`
    /// when it ran out of time or could not start.
    ///
    /// What it may write isn't limited (ov-2188). It starts the owner's ssh or `gh`, with whatever a `ProxyCommand` or a
    /// `ControlPath` of theirs names, and those write where they were set up to. No step can write this repository, so
    /// none can put a link in it; what git wrote through one is what a limit is for.
    pub(in crate::workflow_runtime) async fn remote_git(&self, url: &str, args: &[String], log: &Path, limit: Duration, cancel: tokio::sync::watch::Receiver<bool>)
        -> Result<(Vec<String>, std::collections::BTreeMap<String, String>, Option<i32>)>
    {
        let (argv, environment, ran) = self.remote_git_ran(url, args, log, limit, cancel).await?;
        Ok((argv, environment, ran.ok().flatten()))
    }
    /// `remote_git`, keeping why there is no exit: whether git started, whether the limit passed, and how it ended.
    pub(in crate::workflow_runtime) async fn remote_git_ran(&self, url: &str, args: &[String], log: &Path, limit: Duration, cancel: tokio::sync::watch::Receiver<bool>)
        -> Result<(Vec<String>, std::collections::BTreeMap<String, String>,
            std::result::Result<Option<i32>, crate::effect_runner::ProcessFailure>)>
    {
        let (program, environment) = self.landing_environment(url).await?;
        let argv: Vec<String> = std::iter::once(program).chain(args.iter().cloned()).collect();
        let _ = std::fs::remove_file(log);
        durable(log, b"")?;
        let ran = crate::effect_runner::owned(&self.landing_repository().await?, &argv, &environment, log, limit, cancel, None).await;
        Ok((argv, environment, ran))
    }
    /// The environment of a local transfer between the shared repository and the private landing one: no
    /// credentials and no user config, as `git_environment`, and nothing that runs after the transfer (gc,
    /// maintenance, a commit graph). A serving side may hand out a commit by its hash.
    pub(in crate::workflow_runtime) async fn transfer_environment(&self) -> Result<(String, std::collections::BTreeMap<String, String>)> {
        let (program, mut environment) = self.git_environment().await?;
        let count: usize = environment.get("GIT_CONFIG_COUNT").and_then(|c| c.parse().ok()).ok_or(Error::Refused("unpinned transfer"))?;
        let extra = [("gc.auto", "0"), ("maintenance.auto", "false"), ("fetch.writeCommitGraph", "false"),
            ("uploadpack.allowAnySHA1InWant", "true"), ("transfer.bundleURI", "false"), ("fetch.bundleURI", "")];
        for (i, (key, value)) in extra.iter().enumerate() {
            environment.insert(format!("GIT_CONFIG_KEY_{}", count + i), (*key).into());
            environment.insert(format!("GIT_CONFIG_VALUE_{}", count + i), (*value).into());
        }
        environment.insert("GIT_CONFIG_COUNT".into(), (count + extra.len()).to_string());
        Ok((program, environment))
    }
    /// Bring `head`, already in the private landing repository, into the shared repository's objects, for the fold
    /// to build on. Not a fetch: a fetch into the shared repository runs a ref transaction even when it writes no
    /// ref, and an agent may race a `reference-transaction` hook name into that config past the guard pins. A pack
    /// made in the private repository is indexed there instead, which updates no ref and so fires no hook. It
    /// leaves out what the shared repository holds of what was staged from it or imported before. The private
    /// repository's record of that is only where to look: one moved to another machine, or beside a new checkout,
    /// names commits the shared repository never had, and leaving those out sends an empty pack (ov-1712).
    /// When the commit didn't arrive, the inner error is the sentence that says why.
    pub(in crate::workflow_runtime) async fn import_said(&self, head: &str, environment: &std::collections::BTreeMap<String, String>, program: &str)
        -> Result<std::result::Result<(), String>>
    {
        if !super::coding::sha(head) { return Ok(Err("the downloaded head isn’t a commit hash".into())); }
        self.stage_local_main().await;
        let known = self.landing_git(&["for-each-ref", "--format=%(objectname)", "refs/farcooler/push", "refs/farcooler/check", "refs/farcooler/shared"])
            .await?.unwrap_or_default();
        let known: String = known.lines().filter(|l| super::coding::sha(l)).map(|l| format!("{l}\n")).collect();
        let mut check = tokio::process::Command::new(program);
        check.current_dir(self.repository()).env_clear().envs(environment).env("GIT_NO_REPLACE_OBJECTS", "1")
            .args(["cat-file", "--batch-check"]);
        Writes::none().confine(check.as_std_mut())?;
        let checked = fed(check, known.into_bytes()).await?;
        if !checked.status.success() { return Ok(Err(format!("git cat-file: {}", said(&checked.stderr)))); }
        // `<sha> commit <size>` for one it holds, `<sha> missing` for one it doesn't.
        let held = String::from_utf8_lossy(&checked.stdout).lines()
            .filter_map(|l| l.split_once(' ').filter(|(_, what)| what.starts_with("commit ")).map(|(sha, _)| format!("^{sha}\n")))
            .collect::<String>();
        let packed = self.landing_output(&["pack-objects", "--revs", "--stdout", "--quiet"], format!("{head}\n{held}").into_bytes()).await?;
        if !packed.status.success() { return Ok(Err(format!("git pack-objects: {}", said(&packed.stderr)))); }
        let mut index = tokio::process::Command::new(program);
        index.current_dir(self.repository()).env_clear().envs(environment).args(["index-pack", "--stdin"]);
        // Every step writes the shared repository, and could put a link where a pack goes.
        Writes::of(&self.repository(), &["index-pack"]).confine(index.as_std_mut())?;
        let indexed = fed(index, packed.stdout).await?;
        if !indexed.status.success() { return Ok(Err(format!("git index-pack: {}", said(&indexed.stderr)))); }
        if adapters::git(&self.repository(), &["cat-file", "-e", &format!("{head}^{{commit}}")]).await.is_err() {
            return Ok(Err("git took the pack, and the repository still doesn’t hold the commit".into()));
        }
        let _ = self.landing_git(&["update-ref", &format!("refs/farcooler/shared/{}", &head[..16]), head]).await;
        Ok(Ok(()))
    }
    /// Git in the private landing repository with `input` on stdin.
    async fn landing_output(&self, args: &[&str], input: Vec<u8>) -> Result<std::process::Output> {
        let private = self.landing_repository().await?;
        let (program, mut environment) = self.transfer_environment().await?;
        environment.insert("GIT_DIR".into(), private.to_string_lossy().into_owned());
        environment.insert("GIT_NO_REPLACE_OBJECTS".into(), "1".into());
        let mut command = tokio::process::Command::new(program);
        command.current_dir(&private).env_clear().envs(&environment).args(args);
        Writes::within(&[&private]).confine(command.as_std_mut())?;
        Ok(fed(command, input).await?)
    }
    /// Git in the private landing repository alone, with no credentials and no replace objects: what it answers is
    /// not the shared repository's to change. `None` when git refused.
    async fn landing_git(&self, args: &[&str]) -> Result<Option<String>> {
        let output = self.landing_git_output(args).await?;
        Ok(output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_string()))
    }

    async fn landing_git_output(&self, args: &[&str]) -> Result<std::process::Output> {
        let private = self.landing_repository().await?;
        let (program, mut environment) = self.transfer_environment().await?;
        environment.insert("GIT_DIR".into(), private.to_string_lossy().into_owned());
        environment.insert("GIT_NO_REPLACE_OBJECTS".into(), "1".into());
        let mut command = tokio::process::Command::new(program);
        command.current_dir(&private).env_clear().envs(&environment)
            .args(args).stdin(std::process::Stdio::null()).kill_on_drop(true);
        Writes::within(&[&private]).confine(command.as_std_mut())?;
        Ok(command.output().await?)
    }
    /// Put `candidate` and its history in the private landing repository, so a push from there can send it. What
    /// arrived is read there: a transfer the shared config redirected stages nothing.
    pub(in crate::workflow_runtime) async fn stage_candidate(&self, binding: &Binding, candidate: &str) -> Result<String> {
        let reference = format!("refs/farcooler/push/{}", &digest(&binding.effect)[4..20]);
        self.stage(candidate, &reference).await?;
        Ok(reference)
    }
    /// `stage_candidate` for a pull request's branch, which goes to `remote` and is to be merged into its `base`.
    ///
    /// Git copies nothing from a clone that lacks objects this repository doesn't hold either. From a shallow clone it
    /// says so, makes no ref, and exits 0; from a partial one (`--filter=blob:none`) it fails, as a repository serving
    /// a fetch never downloads what it lacks. The remote has what such a clone left out, so the base is fetched from
    /// there first, and where that isn't enough every branch: a ticket may build on another. `--update-shallow` would
    /// take a shallow clone's commit too, and leave this repository shallow, where `builds_on` reads ancestry. The
    /// error is the sentence for the ticket.
    pub(in crate::workflow_runtime) async fn stage_for_branch(&self, binding: &Binding, candidate: &str, remote: &str, base: &str,
        cancel: tokio::sync::watch::Receiver<bool>) -> std::result::Result<(), String>
    {
        let Err(error) = self.stage_candidate(binding, candidate).await else { return Ok(()) };
        let failed = |why: String| format!("The ticket's commit couldn’t be copied for its push, so nothing was sent. {why}");
        let Some((clone, whole)) = self.left_out().await else { return Err(failed(format!("The runner said: {error}."))) };
        let log = self.root.join("receipts").join(format!("{}.branch-base.output", digest(&binding.effect)));
        let kept = format!("refs/farcooler/base/{}", &digest(&(remote, base))[4..20]);
        let every = format!("refs/farcooler/branches/{}", &digest(&remote)[4..20]);
        let mut fetched = Ok(None);
        for refspec in [format!("+refs/heads/{base}:{kept}"), format!("+refs/heads/*:{every}/*")] {
            fetched = self.fetch_branches(remote, refspec, &log, cancel.clone()).await;
            // Whatever became of the fetch: another ticket's may have brought the same history.
            if self.stage_candidate(binding, candidate).await.is_ok() { return Ok(()); }
            // Out of time, or stopped.
            if fetched.is_err() { break; }
        }
        Err(failed(match fetched {
            Ok(Some(0)) => format!("This repository is {clone}, and history it leaves out isn’t on any branch of the remote. \
                Run “{whole}” in it, then try again."),
            Ok(_) => format!("This repository is {clone}, and the history it leaves out couldn’t be fetched: {}",
                said(&self.bytes(&log).unwrap_or_default())),
            Err(error) => format!("This repository is {clone}, and the history it leaves out couldn’t be fetched: {error}"),
        }))
    }
    /// What kind of clone the shared repository is if it leaves objects out, and the command that brings them. Read from
    /// config an agent can write, so it decides only whether to fetch, and what to say.
    async fn left_out(&self) -> Option<(&'static str, &'static str)> {
        let repo = self.repository();
        let shallow = adapters::git(&repo, &["rev-parse", "--is-shallow-repository"]).await.is_ok_and(|said| said == "true");
        let partial = adapters::git(&repo, &["config", "--get-regexp", r"^(extensions\.partialclone|remote\..*\.(promisor|partialclonefilter))$"]).await.is_ok();
        match (shallow, partial) {
            (true, false) => Some(("a shallow clone", "git fetch --unshallow")),
            (false, true) => Some(("a partial clone", "git fetch --refetch --no-filter")),
            (true, true) => Some(("a shallow, partial clone", "git fetch --unshallow --refetch --no-filter")),
            (false, false) => None,
        }
    }
    /// Fetch branches of the pull request remote into the private landing repository, as its pushes are sent from there.
    async fn fetch_branches(&self, remote: &str, refspec: String, log: &Path, cancel: tokio::sync::watch::Receiver<bool>) -> Result<Option<i32>> {
        let (private, program, environment) = self.branch_environment(remote).await?;
        // Pruned, or a branch `a/b` made after `a` was deleted couldn't be kept. Only refs the refspec names are.
        let argv = vec![program, "fetch".into(), "--quiet".into(), "--prune".into(), "--no-tags".into(), "--no-recurse-submodules".into(),
            "--no-write-fetch-head".into(), remote.into(), refspec];
        let _ = std::fs::remove_file(log);
        durable(log, b"")?;
        // All of the history, the first time: as long as Provision's first download may take.
        Ok(self.branch_git(&private, remote, false, &argv, &environment, log, SEED_WAIT, cancel).await?)
    }
    /// Run git in the private landing repository, which is `private`, for a pull request branch at `remote`. Where that is
    /// a folder on this machine, it may write in the private repository, and there too if it `sends`; hooks there lift
    /// that (`Writes::push`). For one on the network, see [`Self::remote_git`].
    #[allow(clippy::too_many_arguments)] // Those of `configured`, and what decides the limit.
    pub(in crate::workflow_runtime) async fn branch_git(&self, private: &Path, remote: &str, sends: bool, argv: &[String],
        environment: &std::collections::BTreeMap<String, String>, log: &Path, limit: Duration, cancel: tokio::sync::watch::Receiver<bool>)
        -> std::io::Result<Option<i32>>
    {
        let writes = Path::new(remote).is_absolute().then(|| Writes::within(&[private]))
            .and_then(|own| if sends { Writes::push(own, Path::new(remote)) } else { Some(own) });
        crate::effect_runner::configured_with(private, argv, environment, log, limit, cancel,
            |command| writes.as_ref().map_or(Ok(()), |writes| writes.confine(command))).await
    }
    /// Push from the shared repository to the one at `to`, on this machine. It may write in those two (`Writes::push`).
    pub(in crate::workflow_runtime) async fn local_push(&self, to: &Path, argv: &[String],
        environment: &std::collections::BTreeMap<String, String>, log: &Path, cancel: tokio::sync::watch::Receiver<bool>)
        -> std::io::Result<Option<i32>>
    {
        let writes = Writes::push(Writes::of(&self.repository(), &["push"]), to);
        crate::effect_runner::configured_with(&self.repository(), argv, environment, log, Duration::from_secs(60), cancel,
            |command| writes.as_ref().map_or(Ok(()), |writes| writes.confine(command))).await
    }
    /// The fetch runs in the private repository, whose config is the engine's; the shared one only serves objects,
    /// which runs no hook.
    pub(in crate::workflow_runtime) async fn stage(&self, candidate: &str, reference: &str) -> Result<()> {
        if !super::coding::sha(candidate) { return Err(Error::Refused("missing landing candidate")); }
        let shared = self.repository().to_string_lossy().into_owned();
        let staged = self.landing_git(&["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head",
            "--upload-pack=git-upload-pack", &shared, &format!("+{candidate}:{reference}")]).await?.is_some();
        if !staged || self.landing_git(&["rev-parse", "--verify", "--quiet", reference]).await?.as_deref() != Some(candidate) {
            return Err(Error::Refused("the candidate could not be staged for the landing remote"));
        }
        Ok(())
    }
    /// Whether `candidate` builds on `base`, read in the private landing repository. The shared repository's
    /// replace refs, grafts and branches are an agent's to write, and there one `git replace --graft` makes any
    /// commit look like a descendant (ov-1026 review). Either commit missing here is brought over from the shared
    /// repository by its hash first, which carries its real parents.
    pub(in crate::workflow_runtime) async fn builds_on(&self, base: &str, candidate: &str) -> Result<bool> {
        for commit in [base, candidate] {
            if !super::coding::sha(commit) { return Ok(false); }
            self.hold(commit).await?;
        }
        Ok(self.landing_git(&["merge-base", "--is-ancestor", base, candidate]).await?.is_some())
    }
    /// Every best common ancestor of two commits, one to a line, read where `builds_on` reads. `None` when
    /// they share none.
    pub(in crate::workflow_runtime) async fn common_ancestor(&self, one: &str, other: &str) -> Result<Option<String>> {
        for commit in [one, other] {
            if !super::coding::sha(commit) { return Ok(None); }
            self.hold(commit).await?;
        }
        self.landing_git(&["merge-base", "--all", one, other]).await
    }
    /// Bring `commit`, a full hash, into the private landing repository if it isn't there.
    async fn hold(&self, commit: &str) -> Result<()> {
        if self.landing_git(&["cat-file", "-e", &format!("{commit}^{{commit}}")]).await?.is_none() {
            self.stage(commit, &format!("refs/farcooler/check/{}", &commit[..16])).await?;
        }
        Ok(())
    }
    /// Push `candidate` onto the network target from the private landing repository. A plain refspec, never a
    /// force or a lease: the remote itself refuses anything that isn't a fast-forward of what it holds.
    pub(in crate::workflow_runtime) async fn push_remote(&self, url: &str, identity: &CodingLanding, candidate: &str,
        log: &Path, cancel: tokio::sync::watch::Receiver<bool>) -> Result<(Vec<String>, std::collections::BTreeMap<String, String>, Option<i32>)>
    {
        self.remote_git(url, &["push".into(), "--porcelain".into(), "--no-follow-tags".into(), "--recurse-submodules=no".into(),
            "--signed=false".into(), url.into(), push_target(candidate, &identity.target)], log, Duration::from_secs(120), cancel).await
    }
    /// The runner user's home, where git and ssh find their own configuration: the daemon's `HOME`, else the
    /// account's home directory.
    pub(in crate::workflow_runtime) fn user_home(&self) -> Result<PathBuf> {
        #[cfg(test)]
        if let Some(home) = &self.seams.user_home { return Ok(home.clone()); }
        if let Some(home) = std::env::var_os("HOME").filter(|h| Path::new(h).is_absolute()) { return Ok(home.into()); }
        // SAFETY: getpwuid returns a pointer into static storage, read at once and copied.
        let entry = unsafe { libc::getpwuid(libc::geteuid()) };
        if entry.is_null() { return Err(Error::Refused("the runner user has no home")); }
        let dir = unsafe { std::ffi::CStr::from_ptr((*entry).pw_dir) };
        Ok(PathBuf::from(<std::ffi::OsStr as std::os::unix::ffi::OsStrExt>::from_bytes(dir.to_bytes())))
    }
    /// The commit at the landing target, asked of wherever it lives, waiting out a network remote that doesn't answer.
    /// It only reads, so a push may be settled by it: once
    /// that was `sent`, a stop ends the waiting between two reads, and never a read, which may be the only one to say
    /// that it landed.
    pub(in crate::workflow_runtime) async fn target_head_waited(&self, binding: &Binding, identity: &CodingLanding, log: &Path,
        sent: bool, cancel: &tokio::sync::watch::Receiver<bool>) -> Result<std::result::Result<String, Stopped>>
    {
        let Some(url) = super::coding::landing_url(identity) else {
            return Ok(Ok(adapters::git(&identity.repository, &["rev-parse", &identity.target]).await?));
        };
        let (_hold, unstopped) = tokio::sync::watch::channel(false);
        let mut wait = self.remote_wait(binding);
        loop {
            let reading = if sent { unstopped.clone() } else { cancel.clone() };
            let unread = match self.head_said(url, &identity.target, log, Duration::from_secs(60), reading).await {
                Ok(Some(head)) => return Ok(Ok(head)),
                Ok(None) => Unread { why: format!("The remote has no {}.", identity.target), error: unread_target(), again: false, remote: true },
                Err(unread) => unread,
            };
            if let Some(stopped) = wait.after(unread, cancel).await { return Ok(Err(stopped)); }
        }
    }
    /// Whether `candidate` is on the landing target. A network remote's head is fetched and read here. A remote
    /// that cannot be read is an error, never an answer of "no".
    pub(in crate::workflow_runtime) async fn on_target(&self, identity: &CodingLanding, candidate: &str, log: &Path) -> Result<bool> {
        self.on_target_said(identity, candidate, log).await.map_err(|unread| unread.error)
    }
    /// `on_target`, waiting out a remote that doesn't answer. A stop ends the waiting, never a read: see `target_head_waited`.
    async fn on_target_waited(&self, binding: &Binding, identity: &CodingLanding, candidate: &str, log: &Path,
        cancel: &tokio::sync::watch::Receiver<bool>) -> std::result::Result<bool, Stopped>
    {
        let mut wait = self.remote_wait(binding);
        loop {
            match self.on_target_said(identity, candidate, log).await {
                Ok(landed) => return Ok(landed),
                Err(unread) => if let Some(stopped) = wait.after(unread, cancel).await { return Err(stopped); }
            }
        }
    }
    /// `on_target`, keeping why the target couldn't be read.
    async fn on_target_said(&self, identity: &CodingLanding, candidate: &str, log: &Path) -> std::result::Result<bool, Unread> {
        let Some(url) = super::coding::landing_url(identity) else {
            return Ok(super::coding_verbs::on_remote(&identity.repository, &identity.target, candidate).await?);
        };
        let (_hold, cancel) = tokio::sync::watch::channel(false);
        let head = self.fetch_private(identity, url, log, FETCH_WAIT, cancel).await?
            .map_err(|why| Unread { error: Error::Refused(CANNOT_BE_READ), ..self.unfetched(&named(&["fetch", url, &identity.target]), why, FETCH_WAIT, log) })?;
        if head == candidate { return Ok(true); }
        // Read in the private repository, where the shared one's replace refs and rewrites don't reach. The candidate
        // is there if this runner pushed it; if not, it is staged first, and one it can't stage was not pushed from here.
        if self.landing_git(&["cat-file", "-e", &format!("{candidate}^{{commit}}")]).await?.is_none() {
            self.stage(candidate, &format!("refs/farcooler/check/{}", candidate.get(..16).unwrap_or(candidate))).await?;
        }
        match self.landing_git_output(&["merge-base", "--is-ancestor", candidate, &head]).await?.status.code() {
            Some(0) => Ok(true),
            Some(1) => Ok(false),
            _ => Err(Error::Refused("the landing target's history cannot be read").into()),
        }
    }
    /// Why the `fetch` that ended so brought nothing, and whether waiting may mend it.
    fn unfetched(&self, fetch: &str, why: Unfetched, wait: Duration, log: &Path) -> Unread {
        let output = self.bytes(log).unwrap_or_default();
        let error = Error::Refused("landing head could not be fetched");
        match why {
            Unfetched::Unstarted(why) => Unread { why: format!("{fetch} couldn’t be started ({why})"), error, again: true, remote: false },
            Unfetched::TimedOut => Unread::remote(format!("{fetch} didn’t finish within {} seconds: {}", wait.as_secs(), said(&output)), &output, error),
            Unfetched::Failed(why) | Unfetched::Unimported(why) => Unread::remote(format!("{fetch} failed. {why}"), &output, error),
        }
    }
    /// Where a ticket starts on a network landing (ov-1059): the hash of the target's head as the remote has it now,
    /// by a plain ask that takes a moment. The objects behind it are brought over by Provision (`ensure_start_objects`),
    /// not here: this runs on the dispatch loop under a claim lease, and a first download of main is far longer
    /// (ov-1058 re-review). `None` for a landing on this machine, whose tickets start at the local landing ref as
    /// before. A remote that can't be asked refuses the start: never the stale local main instead.
    pub(in crate::workflow_runtime) async fn start_head(&self, log: &Path) -> Result<Option<String>> {
        self.start_head_within(log, START_READ).await
    }
    pub(in crate::workflow_runtime) async fn start_head_within(&self, log: &Path, wait: Duration) -> Result<Option<String>> {
        let (_hold, cancel) = tokio::sync::watch::channel(false);
        // A Start says only that the remote couldn't be read; why is for the runner's log (ov-1854).
        self.start_head_said(log, wait, cancel).await.map_err(|unread| unread.error)
    }
    /// `start_head_within`, ended by `cancel`, keeping what git said when the remote's head couldn't be read.
    pub(in crate::workflow_runtime) async fn start_head_said(&self, log: &Path, wait: Duration, cancel: tokio::sync::watch::Receiver<bool>)
        -> std::result::Result<Option<String>, Unread>
    {
        let Some((identity, url)) = self.start_landing().await? else { return Ok(None) };
        self.head_said(url, &identity.target, log, wait, cancel).await?.map(Some)
            .ok_or_else(|| Unread { why: format!("The remote has no {}.", identity.target), error: unread_target(), again: false, remote: true })
    }
    /// Ask the network remote `url` for the commit at `reference`. `None` when it answered that there is none.
    pub(in crate::workflow_runtime) async fn head_said(&self, url: &str, reference: &str, log: &Path, wait: Duration,
        cancel: tokio::sync::watch::Receiver<bool>) -> std::result::Result<Option<String>, Unread>
    {
        let args = ["ls-remote".to_string(), "--refs".into(), url.into(), reference.into()];
        let (_, _, ran) = self.remote_git_ran(url, &args, log, wait, cancel).await.map_err(|error| {
                tracing::warn!(%error, "the landing remote couldn't be asked for its head");
                Unread { why: format!("{} couldn’t be started ({error})", named(&args)), error: unread_target(),
                    again: matches!(error, Error::Io(_)), remote: false }
            })?;
        let unstarted = matches!(&ran, Err(failure) if !failure.started);
        let why = how_ended(&args, wait, &ran, &self.bytes(log).unwrap_or_default());
        // A read git finished with 0 is the remote's answer even when what it left behind wasn't proved gone within
        // the supervisor's second: an ls-remote writes nothing, so there is nothing of it to settle. Throwing the head
        // away failed ov-2007's security review on its retry, the head in its log (ov-2023).
        let exit = match ran {
            Ok(exit) => exit,
            Err(failure) => {
                if failure.code == Some(0) && !failure.timed_out {
                    tracing::warn!(error = %failure.error, "the landing remote gave its head; the read's processes weren't proved gone");
                } else {
                    tracing::warn!(error = %failure.error, timed_out = failure.timed_out, code = ?failure.code,
                        "the landing remote's read didn't end cleanly");
                }
                failure.code.filter(|_| !failure.timed_out)
            }
        };
        let output = self.bytes(log).unwrap_or_default();
        if exit != Some(0) {
            tracing::warn!(?exit, output = %said(&output), "the landing remote didn't give its head");
            return Err(Unread { remote: !unstarted, ..Unread::remote(why, &output, unread_target()) });
        }
        // Notices on stderr share the log: only a line that is exactly `<sha> TAB <ref>` is an answer.
        Ok(String::from_utf8_lossy(&output).lines().find_map(|l| l.split_once('\t')
            .filter(|(sha, name)| *name == reference && super::coding::sha(sha)).map(|(sha, _)| sha.to_string())))
    }
    /// Make sure the shared repository holds `base`, a Start's pinned base, for the worktree to be made at. A
    /// landing on this machine always does. Otherwise the target is fetched with the long limit, after the local
    /// main is staged into the private repository so the transfer carries only what is new, and imported by hash.
    ///
    /// A failure is the sentence for the ticket. Nothing has been made by then, so it is a plain failure to try again,
    /// never an unknown outcome (ov-1058 review 3). One download per remote runs at a time; a Provision that waited
    /// for another finds the base already held, or fails with it.
    pub(in crate::workflow_runtime) async fn ensure_start_objects(&self, base: &str, log: &Path) -> std::result::Result<(), String> {
        let landing = self.start_landing().await.map_err(|unread| match unread.error {
            Error::Domain(refused) => refused.to_string(),
            _ => UNREAD_SETTINGS.to_string(),
        })?;
        let Some((identity, url)) = landing else { return Ok(()) };
        let held = || async { adapters::git(&self.repository(), &["cat-file", "-e", &format!("{base}^{{commit}}")]).await.is_ok() };
        if held().await { return Ok(()); }
        let seed = self.seeding.lock().unwrap_or_else(std::sync::PoisonError::into_inner).entry(url.to_string()).or_default().clone();
        let seen = seed.ended.load(std::sync::atomic::Ordering::Acquire);
        let mut last = seed.failed.lock().await;
        // A download that ended while this one waited, and failed, is this one's answer too: trying again at once
        // would cost each waiter the whole limit in turn, each holding an effect slot (ov-1058 review 4).
        if seed.ended.load(std::sync::atomic::Ordering::Acquire) != seen && let Some(why) = last.as_ref() {
            return Err(why.clone());
        }
        if held().await { return Ok(()); }
        self.stage_local_main().await;
        let fetched = self.seed(identity, url, log).await.map_err(|why| {
            let sentence = why.sentence();
            // The log holds all git said of the fetch; what stopped any other step is added to it.
            let mut kept = self.bytes(log).unwrap_or_default();
            kept.extend_from_slice(format!("farcooler: {sentence}\n").as_bytes());
            if let Err(error) = crate::effect_runner::save_tail(log, &kept) { tracing::warn!(%error, "the fetch log couldn’t be written"); }
            tracing::warn!(%base, log = %log.display(), why = %sentence, "the first download of the landing target failed");
            sentence
        });
        *last = fetched.as_ref().err().cloned();
        seed.ended.fetch_add(1, std::sync::atomic::Ordering::Release);
        fetched?;
        // The remote sent its main, and the start isn't in it: main was rewritten since the Start.
        if held().await { Ok(()) } else { Err(REWRITTEN_TARGET.to_string()) }
    }
    /// Provision's download: the fetch into the private repository, then the import into the shared one.
    async fn seed(&self, identity: &CodingLanding, url: &str, log: &Path) -> std::result::Result<(), Unfetched> {
        let (_hold, cancel) = tokio::sync::watch::channel(false);
        let head = self.fetch_private(identity, url, log, SEED_WAIT, cancel).await.map_err(|e| Unfetched::Unstarted(e.to_string()))??;
        let imported = async {
            let (program, environment) = self.transfer_environment().await?;
            self.import_said(&head, &environment, &program).await
        }.await;
        imported.map_err(|e| Unfetched::Unimported(e.to_string()))?.map_err(Unfetched::Unimported)
    }
    /// Put the shared repository's own landing ref in the private one, as objects it already holds, so that a fetch
    /// from the network offers them as already had.
    async fn stage_local_main(&self) {
        let local = adapters::git(&self.repository(), &["rev-parse", "--verify", "--quiet", self.landing_ref()]).await.ok()
            .filter(|l| super::coding::sha(l));
        if let Some(local) = local { let _ = self.stage(&local, "refs/farcooler/shared/local").await; }
    }
    /// The landing a Start reads, after the guard every read of the remote passes: a shared config that redirects
    /// transport stops it first. `None` for a landing on this machine.
    async fn start_landing(&self) -> std::result::Result<Option<(&CodingLanding, &str)>, Unread> {
        let Some(identity) = self.coding.as_ref().and_then(|c| c.landing.as_ref()) else { return Ok(None) };
        let Some(url) = super::coding::landing_url(identity) else { return Ok(None) };
        let config = git_said(&self.repository(), &["config", "--list"], "the repository's config could not be read").await?;
        if redirects_transport(&config) {
            return Err(Error::Domain(farcooler_core::error::DomainError::refused(REDIRECTED_TRANSPORT.into())).into());
        }
        Ok(Some((identity, url)))
    }
    /// The private ref a landing target's head is fetched into, for a landing on this machine.
    pub(in crate::workflow_runtime) fn base_ref(identity: &CodingLanding) -> String {
        format!("refs/farcooler/base/{}", &digest(&(&identity.repository, &identity.target))[4..20])
    }
    /// The private ref one read of a network remote lands in: its own, apart from the one `base_ref` names.
    pub(in crate::workflow_runtime) fn read_ref(identity: &CodingLanding, log: &Path) -> String {
        format!("refs/farcooler/read/{}-{}", &digest(&(&identity.repository, &identity.target))[4..12], &digest(&log.to_string_lossy().to_string())[4..16])
    }
    /// Fetch the target's head of the network remote `url` into the private landing repository, bring it into the
    /// shared one by its hash, and read it. `None` when the fetch failed.
    pub(in crate::workflow_runtime) async fn fetch_target(&self, identity: &CodingLanding, url: &str, log: &Path) -> Result<Option<String>> {
        self.fetch_target_within(identity, url, log, FETCH_WAIT).await
    }
    pub(in crate::workflow_runtime) async fn fetch_target_within(&self, identity: &CodingLanding, url: &str, log: &Path, wait: Duration) -> Result<Option<String>> {
        let (_hold, cancel) = tokio::sync::watch::channel(false);
        self.fetch_target_said(identity, url, log, wait, cancel).await.map(std::result::Result::ok)
    }
    /// `fetch_target_within`, ended by `cancel`, saying what stopped the commit arriving, and whether waiting may mend it.
    pub(in crate::workflow_runtime) async fn fetch_target_said(&self, identity: &CodingLanding, url: &str, log: &Path, wait: Duration,
        cancel: tokio::sync::watch::Receiver<bool>) -> Result<std::result::Result<String, Unread>>
    {
        let fetch = named(&["fetch", url, &identity.target]);
        let head = match self.fetch_private(identity, url, log, wait, cancel).await? {
            Ok(head) => head,
            Err(why) => return Ok(Err(self.unfetched(&fetch, why, wait, log))),
        };
        // The shared repository gets the commit for the fold to build on, by its hash, and no ref.
        let (program, environment) = self.transfer_environment().await?;
        Ok(self.import_said(&head, &environment, &program).await?.map(|()| head)
            .map_err(|why| Unread { why: format!("The landing target’s head was downloaded but couldn’t be copied into this repository: {why}"),
                error: Error::Refused("landing head could not be fetched"), again: true, remote: false }))
    }
    /// Fetch the target's head into the private landing repository only, and read it there. Each fetch has a ref of
    /// its own, named for its log and dropped once read: a Provision and a poll fetching together would otherwise
    /// take the same ref's lock, and one would fail for nothing (ov-1058 review).
    async fn fetch_private(&self, identity: &CodingLanding, url: &str, log: &Path, wait: Duration, cancel: tokio::sync::watch::Receiver<bool>)
        -> Result<std::result::Result<String, Unfetched>>
    {
        let local = Self::read_ref(identity, log);
        let (_, _, ran) = self.remote_git_ran(url, &["fetch".into(), "--quiet".into(), "--no-tags".into(), "--no-recurse-submodules".into(),
            "--no-write-fetch-head".into(), url.into(), format!("+{}:{local}", identity.target)], log, wait, cancel).await?;
        let ended = match ran {
            Ok(Some(0)) => None,
            Ok(Some(code)) => Some(format!("Git exited with {code}")),
            Ok(None) => Some("Git was stopped before it finished".into()),
            Err(failure) if failure.timed_out => return Ok(Err(Unfetched::TimedOut)),
            Err(failure) if !failure.started => return Ok(Err(Unfetched::Unstarted(failure.error.to_string()))),
            // Git's own failure is the news, even when something it started is still unaccounted for.
            Err(failure) => Some(match failure.code {
                Some(code) if code != 0 => format!("Git exited with {code}"),
                _ => format!("Git ran, and couldn’t be seen to finish ({})", failure.error),
            }),
        };
        if let Some(ended) = ended {
            return Ok(Err(Unfetched::Failed(format!("{ended}: {}", said(&self.bytes(log).unwrap_or_default())))));
        }
        let head = self.landing_git(&["rev-parse", "--verify", "--quiet", &local]).await?.filter(|h| super::coding::sha(h));
        let _ = self.landing_git(&["update-ref", "-d", &local]).await;
        Ok(head.ok_or_else(|| Unfetched::Failed("Git reported success and left no head to read".into())))
    }
    /// Push the candidate to the landing target, once, and keep what settles it. What the step comes to when the
    /// remote's silence, or a stop, ended it before anything was sent; `None` once it landed.
    pub(in crate::workflow_runtime) async fn land_remote(&self, binding: &Binding, cancelled: tokio::sync::watch::Receiver<bool>) -> Result<Option<Outcome>> {
        let Some(identity) = self.coding.as_ref().and_then(|c| c.landing.as_ref()) else {
            self.record_land_send(binding)?;
            return Ok(None);
        };
        self.coding.as_ref().unwrap().validate()?;
        let candidate = binding.effect.candidate.as_deref().ok_or(Error::Refused("missing landing candidate"))?;
        let url = super::coding::landing_url(identity);
        let read_log = |tag: &str| self.root.join("receipts").join(format!("{}.target-{tag}.output", digest(&binding.effect)));
        // Nothing has been sent, so a remote that doesn't answer is waited for first (ov-2329).
        match self.target_head_waited(binding, identity, &read_log("before"), false, &cancelled).await? {
            Ok(head) if head == binding.base => {}
            Ok(_) => return Err(Error::Refused("remote landing base moved")),
            Err(stopped) => return Ok(Some(stopped.outcome())),
        }
        if url.is_none() && adapters::git(&identity.repository, &["rev-parse", "--is-bare-repository"]).await? != "true" {
            return Err(Error::Refused("landing transport is not bare"));
        }
        if !self.builds_on(&binding.base, candidate).await? {
            return Err(Error::Refused("the landing candidate does not build on the target"));
        }
        // Disable global/system configuration and refuse URL rewriting/includes
        // in the selected local repository. No named-remote or provider lookup.
        let config = self.git_recorded(binding, &self.repository(), &["config", "--list"]).await?;
        if config.lines().any(|l| l.starts_with("url.") || l.starts_with("include.") || l.starts_with("includeif.")) {
            return Err(Error::Refused("local landing config redirects transport"));
        }
        let log = self.remote_log(binding);
        let (argv, environment, exit) = if let Some(url) = url {
            self.stage_candidate(binding, candidate).await?;
            if *cancelled.borrow() { return Ok(Some(Outcome::Interrupted)); }
            self.record_land_send(binding)?;
            self.push_remote(url, identity, candidate, &log, cancelled.clone()).await?
        } else {
            let (program, environment) = self.git_environment().await?;
            let target = push_target(candidate, &identity.target);
            let argv = vec![program, "push".into(), "--porcelain".into(),
                // Local push policy must not expand this one-ref operation to tags,
                // submodule remotes or signing machinery outside its pinned identity.
                "--no-follow-tags".into(), "--recurse-submodules=no".into(), "--signed=false".into(),
                identity.repository.to_string_lossy().into_owned(), target];
            durable(&log, b"")?;
            self.record_land_send(binding)?;
            let exit = self.local_push(&identity.repository, &argv, &environment, &log, cancelled.clone()).await?;
            (argv, environment, exit)
        };
        durable(&self.root.join("receipts").join(format!("{}.push-process.json", digest(&binding.effect))),
            &serde_json::to_vec(&serde_json::json!({"binding": binding, "identity": identity, "argv": argv,
                "environment": environment, "exit": exit, "log_digest": digest(&self.bytes(&log)?)}))?)?;
        if exit != Some(0) { return Err(Error::Refused("local landing push failed; inspect receipt")); }
        match self.target_head_waited(binding, identity, &read_log("after"), true, &cancelled).await? {
            Ok(head) if head == candidate => {}
            Ok(_) => return Err(Error::Refused("remote accepted SHA unknown")),
            Err(stopped) => return Err(stopped.after_send(SENT)),
        }
        self.record_landing(binding, identity, candidate)?;
        Ok(None)
    }
    fn record_landing(&self, binding: &Binding, identity: &CodingLanding, candidate: &str) -> Result<()> {
        durable(&self.remote_fact(binding), &serde_json::to_vec(&LandingFact { binding: binding.clone(),
            identity: identity.clone(), candidate: candidate.into(), log_digest: digest(&self.bytes(&self.remote_log(binding))?) })?)
    }
    /// Whether this Land's own push to a network remote reported success, so reading the remote can settle it (ov-2329).
    pub(in crate::workflow_runtime) fn land_reported(&self, binding: &Binding) -> bool {
        self.landing().is_ok_and(|identity| super::coding::landing_url(identity).is_some()
            && matches!(self.push_receipt(binding, identity), Ok(Some((Some(0), _)))))
    }
    /// Settle a Land whose push reported success and whose remote, or runner, was gone before it could be read back.
    /// It only reads.
    pub(in crate::workflow_runtime) async fn settle_land(&self, binding: &Binding) -> Result<Outcome> {
        if !self.land_reported(binding) { return Err(Error::Refused("the landing push didn't report success; inspect receipt")); }
        let identity = self.landing()?;
        let candidate = binding.effect.candidate.as_deref().filter(|c| super::coding::sha(c)).ok_or(Error::Refused("missing landing candidate"))?;
        let log = self.root.join("receipts").join(format!("{}.settle.fetch.output", digest(&binding.effect)));
        if !self.on_target(identity, candidate, &log).await? {
            return Err(Error::Refused("the landing push reported success, but the landing target doesn't hold the candidate"));
        }
        if !self.remote_fact(binding).try_exists()? { self.record_landing(binding, identity, candidate)?; }
        if !self.git_settlement(binding).try_exists()? { self.record_git_settlement(binding)?; }
        self.reconcile_coding(binding).await
    }
    /// Read the landing back from the remote. With `waiting`, a network remote that doesn't answer is waited for until
    /// that stops; recovery looks once, and again later by itself.
    pub(in crate::workflow_runtime) async fn verify_remote_landing(&self, binding: &Binding, waiting: Option<&tokio::sync::watch::Receiver<bool>>)
        -> Result<std::result::Result<(), Stopped>>
    {
        let Some(identity) = self.coding.as_ref().and_then(|c| c.landing.as_ref()) else { return Ok(Ok(())) };
        self.coding.as_ref().unwrap().validate()?;
        let candidate = binding.effect.candidate.as_deref().ok_or(Error::Refused("missing remote candidate"))?;
        // CI's own binding differs. It verifies current identity/SHA while Land
        // alone consumes the exact original push settlement. No push on recovery.
        if matches!(binding.effect.kind, EffectKind::Execute(StageKind::Land)) {
            let fact: LandingFact = serde_json::from_slice(&self.bytes(&self.remote_fact(binding))?)?;
            if fact.binding != *binding || fact.identity != *identity || fact.candidate != candidate
                || fact.log_digest != digest(&self.bytes(&self.remote_log(binding))?) {
                return Err(Error::Refused("foreign local landing settlement"));
            }
        }
        // Later landings by other items may sit on top; the candidate only has to be in history.
        let log = self.root.join("receipts").join(format!("{}.verify.fetch.output", digest(&binding.effect)));
        let landed = super::coding::sha(candidate) && match waiting.filter(|_| super::coding::landing_url(identity).is_some()) {
            Some(cancel) => match self.on_target_waited(binding, identity, candidate, &log, cancel).await {
                Ok(landed) => landed,
                Err(stopped) => return Ok(Err(stopped)),
            },
            None => self.on_target(identity, candidate, &log).await?,
        };
        if !landed { return Err(Error::Refused("remote landing SHA changed")); }
        Ok(Ok(()))
    }
}

/// Where `path` really is, if only root can change it or put something else there. That place is what to use: `path`
/// itself may be a link an agent can point elsewhere.
fn roots_alone(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path).ok().filter(|real| real.ancestors().all(|at|
        std::fs::symlink_metadata(at).is_ok_and(|m| m.uid() == 0 && m.permissions().mode() & 0o022 == 0)))
}

/// A program git or ssh finds by name is the system's, never one from a folder an agent can write.
fn only_the_systems_programs(environment: &mut std::collections::BTreeMap<String, String>) {
    let Some(path) = environment.get_mut("PATH") else { return };
    let system = std::env::split_paths(path.as_str()).filter_map(|folder| roots_alone(&folder)).chain(["/usr/bin", "/bin"].map(PathBuf::from));
    if let Ok(joined) = std::env::join_paths(system) { *path = joined.to_string_lossy().into_owned(); }
}

/// What a landing takes from the owner's global git config: how it signs in and connects, and nothing that runs a program
/// an agent could have put there, shows the login to another server, or writes it down (ov-2140). A setting it would need
/// and can't trust refuses the call, by name and never with its value; what it doesn't need is left out. `trusted` says
/// where a file really is, if no agent can change it, and that is what git is given.
pub(in crate::workflow_runtime) fn carried<'a>(global: impl Iterator<Item = (&'a str, &'a str)>, home: &Path, trusted: &dyn Fn(&Path) -> Option<PathBuf>)
    -> Result<Vec<(String, String)>>
{
    const HELPERS: [&str; 8] = ["store", "cache", "libsecret", "gnome-keyring", "osxkeychain", "manager", "manager-core", "oauth"];
    const GH: [&str; 4] = ["/usr/bin/gh", "/usr/local/bin/gh", "/bin/gh", "/run/current-system/sw/bin/gh"];
    let refuse = |key: &str, why: &str| Err(Error::Domain(farcooler_core::error::DomainError::refused(format!(
        "This runner’s global git config sets {key}, which {why}. Agents on this runner could have changed it, so the engine doesn’t \
        sign in with it. Remove it, or set it in the system’s git config."))));
    let plain = |word: &str| word.chars().all(|c| c.is_ascii_alphanumeric() || "/._-+@~=".contains(c));
    let program = |path: &str| trusted(Path::new(path).is_absolute().then_some(Path::new(path))?).map(|p| p.to_string_lossy().into_owned()).filter(|p| plain(p));
    let mut kept = Vec::new();
    for (key, value) in global {
        let lower = key.to_ascii_lowercase();
        let name = lower.rsplit('.').next().unwrap_or_default();
        let value = if lower.starts_with("credential.") {
            match name {
                "helper" if value.is_empty() => String::new(),
                // Asked for a login and never told one: `store` would write it to a file, and `cache` offer it on a socket,
                // that a step already running can see.
                "helper" if HELPERS.contains(&value) => format!("!f() {{ test \"$1\" = get && git credential-{value} get; }}; f"),
                "helper" => {
                    // As `gh auth setup-git` writes it.
                    let gh = value.strip_prefix('!').and_then(|v| v.strip_suffix(" auth git-credential")).map(|v| v.trim_matches(['\'', '"']));
                    let gh = if gh == Some("gh") { GH.into_iter().find_map(program) } else { gh.and_then(program).filter(|gh| gh.ends_with("/gh")) };
                    let Some(gh) = gh else { return refuse(key, "runs a program that isn’t only the system’s to change") };
                    format!("!{gh} auth git-credential")
                }
                "username" | "usehttppath" => value.into(),
                _ => continue,
            }
        } else if lower == "core.sshcommand" {
            // The system's ssh, with a key named from the folder no agent sees.
            let words: Vec<&str> = value.split(' ').filter(|w| !w.is_empty()).collect();
            let keys = format!("{}/.ssh/", home.display());
            let ssh = words.first().and_then(|ssh| if *ssh == "ssh" { Some("ssh".to_owned()) } else { program(ssh) }).filter(|_| words.iter().all(|word| plain(word))
                && words[1..].chunks(2).all(|pair| match pair {
                    ["-i", key] => (key.starts_with("~/.ssh/") || key.starts_with(&keys)) && !key.contains(".."),
                    ["-o", option] => option.eq_ignore_ascii_case("IdentitiesOnly=yes"),
                    _ => false,
                }));
            let Some(ssh) = ssh else { return refuse(key, "runs a program or an option that isn’t only the system’s to change") };
            std::iter::once(ssh.as_str()).chain(words[1..].iter().copied()).collect::<Vec<_>>().join(" ")
        } else if lower.starts_with("http.") {
            match name {
                // git always checks whose server it signs in to: `sslVerify` isn't carried, so a proxy sees no login.
                "proxy" if value.contains('@') => return refuse(key, "holds a sign-in"),
                "sslcainfo" | "sslcapath" => match Path::new(value).is_absolute().then(|| trusted(Path::new(value))).flatten() {
                    Some(real) => real.to_string_lossy().into_owned(),
                    None => return refuse(key, "names who git trusts in a file that isn’t only the system’s to change"),
                },
                // It would be written to the landing's receipt.
                "extraheader" => return refuse(key, "can hold a sign-in"),
                "proxy" | "version" | "postbuffer" | "lowspeedlimit" | "lowspeedtime" => value.into(),
                _ => continue,
            }
        } else { continue };
        kept.push((key.to_owned(), value));
    }
    Ok(kept)
}

/// The refusal a `git config --list --show-scope` listing of the private landing repository earns, if any. Its own
/// config holds only what `git init` wrote; anything more was put there by someone else. The runner user's system
/// and global config is theirs, except that nothing may send a call for the landing URL somewhere else: a URL
/// rewrite, or a remote named by a URL.
pub(in crate::workflow_runtime) fn steering(listing: &str) -> Result<()> {
    const MADE_BY_INIT: [&str; 6] = ["core.repositoryformatversion", "core.filemode", "core.bare", "core.ignorecase",
        "core.precomposeunicode", "core.logallrefupdates"];
    for line in listing.lines() {
        let Some((scope, entry)) = line.split_once('\t') else { continue };
        let key = entry.split('=').next().unwrap_or("").to_ascii_lowercase();
        if key.starts_with("url.") || (key.starts_with("remote.") && key.contains("://")) {
            return Err(Error::Refused("git config sends the landing URL somewhere else; a landing remote is reached exactly as written"));
        }
        if matches!(scope, "local" | "worktree") && !MADE_BY_INIT.contains(&key.as_str()) {
            return Err(Error::Refused("the private landing repository's config was changed"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::{coding_tests::{configured, admitted}, tests::{enqueue, finish}};
    pub(super) async fn remote() -> (tempfile::TempDir, Runtime) {
        let (dir, mut runtime) = configured(false, "pass").await;
        let bare = dir.path().join("private-remote.git"); std::fs::create_dir(&bare).unwrap();
        adapters::git(&bare, &["init", "--bare", "--quiet"]).await.unwrap();
        super::super::coding_tests::no_background_git(&bare).await;
        let repo = runtime.repository();
        // Initial private remote population is test setup, never an external push.
        let status = tokio::process::Command::new("/usr/bin/git").current_dir(&repo)
            .args(["-c", "core.hooksPath=/dev/null", "push", bare.to_str().unwrap(), "HEAD:refs/heads/main"])
            .status().await.unwrap(); assert!(status.success());
        let root = runtime.root.clone();
        let config = runtime.coding.as_mut().unwrap();
        config.landing = Some(CodingLanding { job: "landing-928".into(), repository: bare.canonicalize().unwrap(),
            target: "refs/heads/main".into(), config_digest: digest(&std::fs::read(bare.join("config")).unwrap()) });
        std::fs::write(root.join("coding.json"), serde_json::to_vec(config).unwrap()).unwrap();
        drop(runtime);
        (dir, Runtime::open(&root).unwrap())
    }
    #[tokio::test]
    async fn workflow_coding_retained_private_remote_exact_sha_and_repeated_bases() {
        let (_dir, mut runtime) = remote().await;
        let definition = runtime.configured_definition().unwrap();
        for item in ["one", "two"] {
            enqueue(&mut runtime, "w", item, definition.clone());
            let state = finish(&mut runtime, "w").await;
            assert_eq!(state.items[item].phase, Phase::Done);
            let identity = runtime.coding.as_ref().unwrap().landing.as_ref().unwrap();
            assert_eq!(adapters::git(&identity.repository, &["rev-parse", &identity.target]).await.unwrap(),
                state.items[item].candidate.clone().unwrap());
        }
    }
    #[tokio::test]
    async fn workflow_coding_retained_remote_crash_receipt_and_changed_base_refusal() {
        for crash in [true, false] {
            let (_dir, mut runtime) = remote().await;
            let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
            for time in 2..6 { runtime.pump(time).await.unwrap(); }
            let binding = admitted(&runtime).await;
            let identity = runtime.coding.as_ref().unwrap().landing.as_ref().unwrap();
            let candidate = binding.effect.candidate.as_ref().unwrap();
            if !crash {
                // Visible exact candidate alone is not this operation's push receipt.
                let status = tokio::process::Command::new("/usr/bin/git").current_dir(runtime.repository())
                    .args(["push", identity.repository.to_str().unwrap(), &push_target(candidate, &identity.target)])
                    .status().await.unwrap(); assert!(status.success());
            }
            let (_hold, cancelled) = tokio::sync::watch::channel(false);
            let result = runtime.execute_coding("w", &binding, cancelled).await;
            assert_eq!(result.is_ok(), crash);
            let root = runtime.root.clone(); drop(runtime);
            let mut runtime = Runtime::open(&root).unwrap(); runtime.pump(200).await.unwrap();
            if crash { assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Done); }
            else { assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain); }
        }
    }
    #[tokio::test]
    async fn workflow_coding_remote_missing_settlement_after_acceptance_never_pushes_again() {
        let (_dir, mut runtime) = remote().await;
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        for time in 2..6 { runtime.pump(time).await.unwrap(); }
        let binding = admitted(&runtime).await;
        let (_hold, cancelled) = tokio::sync::watch::channel(false);
        runtime.execute_coding("w", &binding, cancelled).await.unwrap();
        std::fs::remove_file(runtime.remote_fact(&binding)).unwrap();
        let before = std::fs::read(runtime.remote_log(&binding)).unwrap();
        let root = runtime.root.clone(); drop(runtime);
        let mut runtime = Runtime::open(&root).unwrap(); runtime.pump(200).await.unwrap();
        assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
        assert_eq!(runtime.pump(201).await.unwrap(), 0);
        assert_eq!(std::fs::read(runtime.remote_log(&binding)).unwrap(), before);
    }
}

#[cfg(test)]
mod failure_tests {
    use super::*;
    use super::tests::remote;
    use super::super::{coding_tests::admitted, tests::enqueue};
    #[tokio::test]
    async fn workflow_coding_remote_rejected_update_records_exit_without_acceptance() {
        let (_dir, mut runtime) = remote().await;
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        for time in 2..6 { runtime.pump(time).await.unwrap(); }
        let binding = admitted(&runtime).await;
        let identity = runtime.coding.as_ref().unwrap().landing.as_ref().unwrap();
        let lock = identity.repository.join("refs/heads/main.lock"); std::fs::write(&lock, b"private test lock").unwrap();
        let (_hold, cancelled) = tokio::sync::watch::channel(false);
        assert!(runtime.execute_coding("w", &binding, cancelled).await.is_err());
        let fact: serde_json::Value = serde_json::from_slice(&std::fs::read(runtime.root.join("receipts")
            .join(format!("{}.push-process.json", digest(&binding.effect)))).unwrap()).unwrap();
        assert_ne!(fact["exit"], 0);
        assert_eq!(adapters::git(&identity.repository, &["rev-parse", &identity.target]).await.unwrap(), binding.base);
        assert!(!runtime.remote_fact(&binding).exists());
        std::fs::remove_file(lock).unwrap();
        assert!(runtime.reconcile_coding(&binding).await.is_err(), "recovery must not retry the rejected push");
    }
}

#[cfg(test)]
#[path = "coding_security_tests.rs"]
mod security_tests;
