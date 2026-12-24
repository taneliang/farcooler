//! What a reviewer that ended its turn left running (ov-2127).
//!
//! Claude ends its turn beside a command it put in the background, and starts another when that command exits. So a
//! reviewer that is waiting for its tests waits at its prompt, and the step waits with it. ov-2105's reviewer waited
//! like that on a `cargo test` that hung, and held its slot for over an hour.
//!
//! **Told apart by two things.**
//! - *Is the turn over?* Only a Claude at its idle prompt with background shells counted on its mode line gets here
//!   (`ClaudeStop::idle`). One that is working, a command in the foreground included, never does.
//! - *Is the command doing anything?* Its CPU time, with that of everything else under the agent's hold but the agent
//!   itself, read every [`READ_EVERY`]. Under 2% of one core, or three seconds in all, is nothing
//!   ([`crate::engine_stuck::Quiet`]). The agent's own is left out, since its terminal ticks over by itself.
//!   Children that have exited count, through whoever reaped them: a loop over short tests does all its work in
//!   processes that no read may ever see. One that a read did see is counted again when it's reaped, so its end can
//!   start the time again. That happens once for each, and an end is something happening.
//!
//! The reviewer is asked once to finish, whatever its command is doing: only it knows whether it still needs that.
//! Then the step ends once nothing has happened for [`NOTHING_FOR`]: no hook from the agent, and no work by what it
//! left. Its hold stops what is left, which it does for every agent, and which reaches nothing else.
use super::*;
use crate::engine_stuck::{Quiet, cpu_time};
use crate::pane_runner::{Beside, Command, Pane, PaneRunner};

/// How long nothing may happen after the reviewer was asked to finish.
pub(in crate::workflow_runtime) const NOTHING_FOR: Duration = Duration::from_secs(10 * 60);
/// How often what it left is read.
pub(in crate::workflow_runtime) const READ_EVERY: Duration = Duration::from_secs(30);

/// What the reviewer is told, once.
pub(in crate::workflow_runtime) const WIND_UP: &str = "[Far Cooler] Your turn ended, but a command you left in the background is \
    still running, and this review waits for it. If you can decide without it, stop it, record your verdict and end your \
    turn. If you still need it, check that it's getting somewhere. After 10 minutes with nothing happening, the step \
    stops it and ends, with or without your verdict.";

/// How long a reviewer's turn has been over with nothing happening.
#[derive(Default)]
pub(in crate::workflow_runtime) struct LeftRunning { asked: bool, heard: Duration, read: Option<Duration>, quiet: Quiet }

impl LeftRunning {
    pub(in crate::workflow_runtime) fn asked(&self) -> bool { self.asked }
    /// It was asked to finish, and has the whole time from now.
    pub(in crate::workflow_runtime) fn was_asked(&mut self) { self.asked = true; self.restart(); }
    /// It is working again.
    pub(in crate::workflow_runtime) fn restart(&mut self) { (self.read, self.quiet) = (None, Quiet::default()); }

    /// Whether what it left should be read at `now`. `heard` is when its last hook came: a new one starts the time again.
    pub(in crate::workflow_runtime) fn due(&mut self, now: Duration, heard: Duration) -> bool {
        if heard > self.heard { self.heard = heard; self.restart(); }
        self.read.is_none_or(|at| now.saturating_sub(at) >= READ_EVERY)
    }

    /// One read of what it left, at `now`: true once nothing has happened for [`NOTHING_FOR`]. A read that failed
    /// (`None`) starts the time again, as it isn't "nothing".
    pub(in crate::workflow_runtime) fn see(&mut self, now: Duration, beside: Option<&Beside>) -> bool {
        self.read = Some(now);
        // The hold's orphans go under 0, which is no command's pid.
        let cpu = beside.map(|b| b.commands.iter().map(|c| (c.pid, c.cpu)).chain([(0, b.orphans)]).collect());
        self.quiet.look(now, 0, cpu, NOTHING_FOR)
    }
}

/// Everything running under `pane`'s hold but the agent itself.
pub(in crate::workflow_runtime) async fn beside(runner: &dyn PaneRunner, pane: &Pane) -> Option<Beside> {
    #[cfg(test)]
    if let Some(beside) = runner.beside(pane) { return Some(beside); }
    beside_leader(runner.group(pane).await?).await
}

async fn beside_leader(leader: i32) -> Option<Beside> {
    let ps = tokio::process::Command::new("ps").args(["-axww", "-o", "pid=,ppid=,time=,args="]).kill_on_drop(true).output();
    let out = tokio::time::timeout(Duration::from_secs(5), ps).await.ok()?.ok()?;
    let (hold, mut commands) = commands_beside(&String::from_utf8_lossy(&out.stdout), leader)?;
    let reaped = crate::process_reads::reaped_time(commands.iter().map(|c| c.pid).chain([hold]).collect()).await?;
    for (command, reaped) in commands.iter_mut().zip(&reaped) { command.cpu += *reaped; }
    Some(Beside { commands, orphans: *reaped.last()? })
}

/// From `ps`'s `table`, the parent of `leader`, which is its hold, and everything under that but `leader`, each with
/// its own CPU time only. An orphan of the agent's has the hold for its parent on Linux.
fn commands_beside(table: &str, leader: i32) -> Option<(i32, Vec<Command>)> {
    let rows: Vec<(i32, Command)> = table.lines().filter_map(|line| {
        let mut rest = line;
        let mut word = || {
            let (word, after) = rest.trim_start().split_once(char::is_whitespace)?;
            rest = after;
            Some(word)
        };
        let (pid, parent, cpu) = (word()?.parse().ok()?, word()?.parse().ok()?, cpu_time(word()?)?);
        Some((parent, Command { pid, cpu, args: rest.trim().to_owned() }))
    }).collect();
    let hold = rows.iter().find(|(_, command)| command.pid == leader)?.0;
    // Not under init: that would be everything on the machine.
    if hold <= 1 { return None; }
    let agent = agent_layers(&rows, leader);
    let (mut found, mut parents) = (Vec::new(), vec![hold]);
    while let Some(above) = parents.pop() {
        for (_, command) in rows.iter().filter(|(parent, _)| *parent == above) {
            parents.push(command.pid);
            if !agent.contains(&command.pid) { found.push(command.clone()); }
        }
    }
    Some((hold, found))
}

/// The agent, with what its view puts in front of it (`agent_view`, ov-2140): the server of a review's commands, then
/// `bwrap`, then the agent. Without a view, the leader is the agent.
fn agent_layers(rows: &[(i32, Command)], leader: i32) -> Vec<i32> {
    let is_view = |command: &Command| command.args.split(' ').next().is_some_and(|program| program.ends_with("/bwrap"))
        && command.args.contains(" --args ");
    let mut layers = vec![leader];
    while let Some((_, at)) = rows.iter().find(|(_, command)| Some(&command.pid) == layers.last()) {
        let serves = at.args.contains(&format!(" {} ", crate::review_shells::SERVE));
        if layers.len() > 3 || !serves && !is_view(at) { break; }
        let Some((_, below)) = rows.iter().find(|(parent, below)| *parent == at.pid && (!serves || is_view(below))) else { break };
        layers.push(below.pid);
    }
    layers
}

/// Why the step ended, for the ticket.
pub(in crate::workflow_runtime) fn reason(commands: &[Command]) -> String {
    const NAMED: usize = 4;
    // A shell that only runs a command says less than the command does.
    let wrapper = |c: &Command| {
        let mut words = c.args.split(' ');
        let shell = words.next().and_then(|program| program.rsplit('/').next());
        matches!(shell, Some("sh" | "bash" | "zsh" | "dash" | "fish")) && words.next().is_some_and(|flag| flag.starts_with('-'))
    };
    let mut named: Vec<&Command> = commands.iter().filter(|c| !wrapper(c)).collect();
    if named.is_empty() { named = commands.iter().collect(); }
    let mut list = named.iter().take(NAMED).map(|c| {
        let args: String = c.args.chars().filter(|c| !c.is_control()).take(160).collect();
        format!("{args} (PID {})", c.pid)
    }).collect::<Vec<_>>().join(", ");
    if named.len() > NAMED { list.push_str(&format!(" and {} more", named.len() - NAMED)); }
    let still = if list.is_empty() { String::new() } else { format!(" Still running under it: {list}.") };
    format!("The reviewing agent ended its turn without recording a verdict, beside a command it left in the background. It \
        was asked to finish, and then nothing happened for {} minutes, so the step stopped the command and ended.{still}",
        NOTHING_FOR.as_secs() / 60)
}

#[cfg(test)]
#[path = "left_running_tests.rs"]
mod tests;
