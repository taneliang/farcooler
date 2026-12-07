//! Putting a stand-in in a pane, and waiting until the daemon has read it.

use super::*;

impl Board {
    /// The stand-in for `agent` in `terminal`, run as a program named
    /// `as_name`: `agent` itself, or anything else for a process that
    /// isn't one.
    pub(super) async fn stand_in(&self, terminal: &Terminal, agent: &str, as_name: &str) -> StandIn {
        self.stand_in_with(terminal, agent, as_name, "").await
    }

    /// `stand_in`, with `env` (`NAME='value' …`) in its environment.
    pub(super) async fn stand_in_with(&self, terminal: &Terminal, agent: &str, as_name: &str, env: &str) -> StandIn {
        self.start_stand_in(terminal, agent, as_name, env, "").await
    }

    /// `stand_in`, started by the pane's shell running `before` first
    /// (`sleep 1; exec `): a program not yet in front when the sample after
    /// the respawn reads the pane, as Ubuntu's tmux 3.6 leaves every new pane
    /// while systemd puts it in a scope (ov-1697).
    pub(super) async fn stand_in_after(&self, terminal: &Terminal, agent: &str, as_name: &str, before: &str) -> StandIn {
        self.start_stand_in(terminal, agent, as_name, "", before).await
    }

    async fn start_stand_in(&self, terminal: &Terminal, agent: &str, as_name: &str, env: &str, before: &str) -> StandIn {
        let dir = self.dir.path().join(format!("si-{}", terminal.id.simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let program = dir.join(as_name);
        copy_program(&farcooler_core::programs::find("perl").expect("perl"), &program);
        std::fs::write(dir.join("stand_in.pl"), STAND_IN).unwrap();
        let si = StandIn::new(dir.join("control"), dir.join("log")).in_pane(&self.svc, terminal.id);
        std::fs::write(&si.control, "idle").unwrap();
        let q = |p: &std::path::Path| format!("'{}'", p.display());
        // Its own claude config, never the real one (`mid_turn`).
        std::fs::create_dir_all(dir.join("config")).unwrap();
        let command = format!(
            "{before}env {env} CLAUDE_CONFIG_DIR={} {} {} {agent} {} {}",
            q(&dir.join("config")),
            q(&program),
            q(&dir.join("stand_in.pl")),
            q(&si.control),
            q(&si.log)
        );
        self.run_in(terminal, &command).await;
        self.settle_stand_in(terminal, &si).await;
        si
    }

    /// Wait for a stand-in to draw its box, then draw it again: the redraw
    /// sets bracketing after the daemon has subscribed, which a stand-in's
    /// start may have beaten (`stand_in_set_bracketing_before_anyone_followed`
    /// is what that costs): drawn again, up to three times, while the record
    /// is unset (it read None for 15 s in nightly 40733569282).
    ///
    /// And read by the watcher once it's up, as its loop would over the next
    /// ticks: the sample `run_in` took right after the respawn may have seen
    /// the pane before the stand-in was in front, and its reading (no agent,
    /// `AgentActivity::None`) holds every wake as busy, with no loop here to
    /// read it again. Ubuntu's tmux 3.6 leaves every new pane on `tmux:
    /// server` while systemd makes it a scope, about 14 ms on carson and more
    /// under load (ov-1697). Sampled until the watcher reads it idle, which
    /// takes `CONFIRMATIONS` agreeing samples, with room for a screen that
    /// couldn't be read; a stand-in named as no agent never reads idle, and
    /// stops at the bound.
    pub(super) async fn settle_stand_in(&self, terminal: &Terminal, si: &StandIn) {
        self.screen_with(terminal.id, "stand-in").await;
        for _ in 0..750 {
            if si.log().contains("MODE idle") { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        for _ in 0..crate::watch::CONFIRMATIONS + 4 {
            if self.watcher.activity(terminal.id).await.0 == AgentActivity::Idle { break; }
            self.watcher.sample().await;
        }
        for _ in 0..3 {
            si.show("working").await;
            si.show("idle").await;
            for _ in 0..250 {
                if !self.follows(terminal.id) || self.svc.streamed_bracketed_paste(terminal.id).await == Some(true) { return; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        panic!("the stream record never said Some(true), in three redraws");
    }

    /// The stand-in run as Node runs an npm install: a copy of perl named
    /// `node`, running the stand-in from a script named `script`.
    pub(super) async fn node_stand_in(&self, terminal: &Terminal, script: &str) -> StandIn {
        let dir = self.dir.path().join(format!("si-{}", terminal.id.simple()));
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let node = dir.join("node");
        copy_program(&farcooler_core::programs::find("perl").expect("perl"), &node);
        let file = dir.join("bin").join(script);
        std::fs::write(&file, STAND_IN).unwrap();
        let si = StandIn::new(dir.join("control"), dir.join("log")).in_pane(&self.svc, terminal.id);
        std::fs::write(&si.control, "idle").unwrap();
        let q = |p: &std::path::Path| format!("'{}'", p.display());
        self.run_in(terminal, &format!("{} {} claude {} {}", q(&node), q(&file), q(&si.control), q(&si.log))).await;
        self.settle_stand_in(terminal, &si).await;
        si
    }
}
