use std::path::PathBuf;

use clap::Subcommand;

use crate::{runner_connect, runner_move, runner_proof};
#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::runner_retire;

#[derive(Subcommand)]
pub(crate) enum RunnerCmd {
    /// Copy the daemon and CLI to a Linux host and register a user service.
    Install {
        target: String,
        /// The Linux binaries to install. Defaults to ./dist/<arch>-linux/.
        #[arg(long)]
        from: Option<PathBuf>,
    },
    /// Update this computer's standalone canary runner and its CLI: a Mac's, or a Linux one's. Parses everywhere.
    Update {
        /// Wait for in-flight landing checks and pushes to finish.
        #[arg(long)]
        wait: bool,
    },
    /// The installed standalone runner build and the newest build its feed offers.
    Version,
    /// Activate an already verified standalone runner payload.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[command(hide = true)]
    StandaloneActivate {
        #[arg(long)]
        build: u64,
        #[arg(long)]
        payload: PathBuf,
        #[arg(long)]
        migrate_app: Option<PathBuf>,
        #[arg(long)]
        wait: bool,
        /// Run the move's checks and print what it would change, changing nothing.
        #[arg(long)]
        dry_run: bool,
    },
    /// Point a copied runner's state at this machine's paths (docs/runners.md, "Move a runner to another machine").
    ///
    /// Run on the new runner, as its Unix user, while its daemon is stopped, over a copy of the old runner's
    /// runtime directory. Rewrites the paths the database stores, publishes each workflow again with its paths
    /// moved, and runs `git worktree repair`. Refuses while an engine run is running or queued, or a daemon
    /// holds the copy. Never reads or writes the old runner's files.
    ///
    /// Run it with `--begin` before copying: it stops this runner, and nothing starts it until the move is done.
    Move(runner_move::Args),
    /// Stop this computer's runner for good, as after moving it to another machine.
    ///
    /// Turns its service off, stops its daemon, and marks it retired, so no command, login or reboot starts it
    /// again. Changes none of its data. `--undo` turns it back on. Ends no agent: those run in tmux.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    Retire(runner_retire::Args),
    /// Report what is installed and running on a runner.
    Status { target: String },
    /// Report what a runner IS, changing nothing on it.
    ///
    /// The platform, whether tmux is there, what would keep the daemon alive,
    /// and what is already installed.
    Probe { target: String },
    /// Keep a first-key code's hash where the daemon reads it (ov-988), and
    /// print `kept`, `waiting` (one was made before) or `used`.
    ///
    /// What `runner install` runs on the runner. Never replaces a code that
    /// was kept, so no command here makes a second one; the code itself is
    /// only ever on the computer the installer ran on.
    #[command(hide = true)]
    KeepFirstKey { hash: String },
    /// Sign a request to put this runner in a team.
    ///
    /// Signs with the key of the runner it runs on, so with `--runner` it runs
    /// there over ssh and the box signs. Prints the proof as JSON; the private
    /// key is never printed.
    #[command(hide = true)]
    SignRegistration(runner_proof::ProofArgs),
    /// Connect this runner to your Far Cooler account with a code you type in
    /// a signed-in browser.
    ///
    /// Prints a code to type at the web app's /connect page, waits for it to be
    /// confirmed there, names the account that confirmed it and asks before
    /// finishing. It lets no browser in: add one afterwards with the command
    /// the web app shows (docs/runners.md).
    Connect(runner_connect::Args),
    /// Take this runner over: sign a claim to move it to another account's team.
    ///
    /// Anyone who can run as this runner's Unix user can do this, and that is
    /// the trust boundary (docs/runners.md). With `--runner` it runs there over
    /// ssh, as `sign-registration` does. Prints the proof as JSON for the
    /// relay's `runners/claim`.
    Claim(runner_proof::ProofArgs),
}

/// What `runner update` and `runner version` say where there is no standalone runner to update: neither a Mac nor Linux.
#[cfg(any(not(any(target_os = "macos", target_os = "linux")), test))]
pub(crate) const UPDATE_MAC_ONLY: &str = "The standalone runner update is only available on a Mac or Linux.";

#[cfg(test)]
mod update_tests {
    use clap::Parser;

    #[test]
    fn runner_update_parses_on_every_platform_and_refuses_elsewhere() {
        let cli = crate::Cli::try_parse_from(["farcooler", "runner", "update", "--wait"]).expect("parses everywhere");
        assert!(matches!(cli.command, crate::Command::RunnerCmd(super::RunnerCmd::Update { wait: true })));
        assert!(super::UPDATE_MAC_ONLY.contains("only available on a Mac or Linux"));
        assert!(!super::UPDATE_MAC_ONLY.contains("error"));
    }

    /// The orchestrator updates the runner it lives on after each green main (the manager
    /// skill's `runner update --wait`, held to the clap tree by `tasks_skill_tests`). The Mac
    /// app's `app update` and `app version` went with the app (ov-1547): they no longer parse,
    /// so nothing can reach for an app socket that no longer exists.
    #[test]
    fn the_runner_commands_replace_the_app_ones() {
        for argv in [&["farcooler", "--json", "runner", "update", "--wait"][..], &["farcooler", "runner", "update"]] {
            let cli = crate::Cli::try_parse_from(argv).expect("the orchestrator's update parses");
            assert!(matches!(cli.command, crate::Command::RunnerCmd(super::RunnerCmd::Update { .. })), "{argv:?}");
        }
        let cli = crate::Cli::try_parse_from(["farcooler", "--json", "runner", "version"]).expect("version parses");
        assert!(matches!(cli.command, crate::Command::RunnerCmd(super::RunnerCmd::Version)));
        for gone in [&["farcooler", "app", "update", "--wait"][..], &["farcooler", "app", "version"]] {
            assert!(crate::Cli::try_parse_from(gone).is_err(), "{gone:?} still parses");
        }
    }
}
