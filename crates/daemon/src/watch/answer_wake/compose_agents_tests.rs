//! What `terminal.compose` does the same way, or differently on purpose, for
//! claude (`compose_tests`) and codex (`compose_codex_tests`): one table a
//! behaviour, a row an agent, each on a board of its own (ov-1851).

use std::path::PathBuf;

use super::compose_codex_tests::{PNG, idle_codex, rollout};
use super::compose_tests::{hook_on_submit, idle_claude};
use super::tell_tests::refused_with;
use super::*;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Agent {
    Claude,
    Codex,
}

/// An idle agent on a board of its own, and what says it took a message:
/// claude's hook, or the rollout codex holds.
struct Idle {
    b: Board,
    terminal: Terminal,
    si: StandIn,
    rollout: Option<PathBuf>,
}

impl Idle {
    /// With `confirms`, claude's hook speaks, and codex keeps a rollout.
    async fn new(agent: Agent, confirms: bool) -> Idle {
        let b = board().await;
        b.watcher.with_timing(|t| t.told_spacing = crate::watch::Timing::SHORT);
        let (terminal, si, rollout) = match agent {
            Agent::Claude => {
                let (terminal, si) = idle_claude(&b).await;
                if confirms {
                    drop(hook_on_submit(&b, &si));
                }
                (terminal, si, None)
            }
            Agent::Codex if confirms => {
                let path = rollout(&b);
                let (terminal, si) = idle_codex(&b, &path, false).await;
                (terminal, si, Some(path))
            }
            Agent::Codex => {
                let terminal = b.agent("Agent 2", "codex").await;
                let si = b.stand_in(&terminal, "codex", "codex").await;
                b.doing(terminal.id, AgentActivity::Idle).await;
                (terminal, si, None)
            }
        };
        Idle { b, terminal, si, rollout }
    }

    async fn compose(&self, text: &str, images: &[(String, Vec<u8>)]) -> Result<Turn> {
        self.b.watcher.compose_into(self.terminal.id, text, images).await
    }
}

/// Lines with a blank one between, idle: pasted once, read back, submitted,
/// and Sent once the agent says it took it.
#[tokio::test]
async fn multi_line_text_is_sent_once_the_agent_says_it_took_it() {
    for (agent, text, submitted) in [
        (Agent::Claude, "fix the flaky test\r\nin tests.rs\n\nthen land it\n", "fix the flaky test\\nin tests.rs\\n\\nthen land it"),
        (Agent::Codex, "fix the flaky test\r\n\nthen land it\n", "fix the flaky test\\n\\nthen land it"),
    ] {
        let a = Idle::new(agent, true).await;
        assert_eq!(a.compose(text, &[]).await.expect("sent"), Turn::Between, "{agent:?}: {}", a.si.log());
        assert_eq!(a.si.log().matches("PASTE ").count(), 1, "{agent:?}, one paste: {}", a.si.log());
        assert_eq!(a.si.submitted(), [submitted], "{agent:?}: {}", a.si.log());
    }
}

/// A backslash before Enter is a line break to claude, never a send: refused
/// untyped, a command's arguments too. codex 0.153.4 sends it as typed.
#[tokio::test]
async fn a_backslash_at_the_end_is_claude_s_to_refuse_and_codex_s_to_send() {
    for (agent, text, refusal) in [
        (Agent::Claude, "see C:\\ \n", Some("backslash")),
        (Agent::Claude, "/init the docs\\", Some("backslash")),
        (Agent::Codex, "look in C:\\", None),
    ] {
        let a = Idle::new(agent, true).await;
        let sent = a.compose(text, &[]).await;
        match refusal {
            Some(why) => {
                assert_eq!(refused_with(sent), why, "{agent:?} {text:?}");
                nothing_typed(&a.si);
            }
            None => {
                assert_eq!(sent.expect("sent"), Turn::Between, "{agent:?}: {}", a.si.log());
                assert_eq!(a.si.submitted(), [text], "{agent:?}: {}", a.si.log());
            }
        }
    }
}

/// Typed and entered, with nothing ever saying the agent took it (no hook,
/// no record in the rollout): not Sent.
#[tokio::test]
async fn a_send_nothing_confirms_is_unconfirmed() {
    for agent in [Agent::Claude, Agent::Codex] {
        let a = Idle::new(agent, false).await;
        // Nothing is coming: a window that ends sooner says the same.
        a.b.watcher.with_timing(|t| t.compose_confirm = crate::watch::Timing::SHORT);
        assert_eq!(refused_with(a.compose("one\ntwo", &[]).await), "unconfirmed", "{agent:?}");
        a.si.submits(1).await;
        assert_eq!(a.si.submitted(), ["one\\ntwo"], "{agent:?}, it was typed: {}", a.si.log());
    }
}

/// A paste past the agent's threshold shows as a placeholder (claude's
/// `[Pasted text #N +K lines]`, codex's `[Pasted Content N chars]`): read
/// back as that, submitted whole, and confirmed by the whole text.
#[tokio::test]
async fn a_long_paste_is_read_back_as_its_placeholder() {
    let five = "step 1\nstep 2\nstep 3\nstep 4\nstep 5".to_string();
    for (agent, pastes) in [(Agent::Claude, vec![five, "word ".repeat(200)]), (Agent::Codex, vec!["word ".repeat(220)])] {
        let a = Idle::new(agent, true).await;
        let mut submitted = Vec::new();
        for paste in &pastes {
            assert_eq!(a.compose(paste, &[]).await.expect("sent"), Turn::Between, "{agent:?}: {}", a.si.log());
            submitted.push(paste.trim_end().replace('\n', "\\n"));
            a.si.submits(submitted.len()).await;
        }
        assert_eq!(a.si.submitted(), submitted, "{agent:?}: {}", a.si.log());
    }
}

/// An image: written to the runner's paste directory, its path pasted on its
/// own and read back as `[Image #N]`, then the text; the agent's prompt names
/// the image by that placeholder, and codex's rollout carries it.
#[tokio::test]
async fn an_image_goes_in_first_as_its_placeholder() {
    for (agent, submitted) in [(Agent::Claude, "[Image #1] what color is it"), (Agent::Codex, "[Image #1]  what color is it")] {
        let a = Idle::new(agent, true).await;
        let image = ("image/png".to_string(), PNG.to_vec());
        let turn = a.compose("what color is it", &[image]).await;
        assert_eq!(turn.expect("sent"), Turn::Between, "{agent:?}: {}", a.si.log());
        assert_eq!(a.si.submitted(), [submitted], "{agent:?}: {}", a.si.log());
        let pastes = crate::paths::pastes_dir_in(a.b.svc.root_dir()).unwrap();
        let written: Vec<_> = std::fs::read_dir(pastes).unwrap().filter_map(|e| e.ok()).filter(|e| e.path().is_file()).collect();
        assert_eq!(written.len(), 1, "{agent:?}: {written:?}");
        assert_eq!(std::fs::read(written[0].path()).unwrap(), PNG, "{agent:?}");
        if let Some(path) = &a.rollout {
            let recorded = farcooler_core::session_log::codex_prompts::prompts_from(path, 0);
            assert_eq!(recorded.iter().map(|p| p.images).collect::<Vec<_>>(), [1], "{recorded:?}");
        }
    }
}

/// What the agent would take as something other than a message, or can't be
/// read back, is refused before anything is typed. claude: a command that
/// opens a panel or acts at once, a shell escape, a path that reads as a
/// command. codex: any command; a last word starting `@` or `$`, which opens
/// a picker; `!`; a text taller than its box.
#[tokio::test]
async fn what_the_agent_wouldn_t_send_is_refused_untyped() {
    let tall = (1..=60).map(|n| format!("row {n}")).collect::<Vec<_>>().join("\n");
    let panels = ["/model", "/usage", "/config", "/resume", "/agents", "/status", "/cost", "/clear", "/compact now"];
    let mut claude: Vec<(&str, &str)> = panels.iter().map(|panel| (*panel, "handoff")).collect();
    claude.extend([("!ls", "command"), ("/fixture/x is full", "command")]);
    let codex = vec![
        ("/init focus on tests", "handoff"),
        ("/model", "handoff"),
        ("look at @src/main.rs", "picker"),
        ("use $skill-creator", "picker"),
        ("!ls", "command"),
        (tall.as_str(), "too_tall"),
    ];
    for (agent, refusals) in [(Agent::Claude, claude), (Agent::Codex, codex)] {
        let a = Idle::new(agent, true).await;
        for (text, why) in refusals {
            assert_eq!(refused_with(a.compose(text, &[]).await), why, "{agent:?} {text:?}");
        }
        nothing_typed(&a.si);
    }
}
