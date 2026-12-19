use super::*;

#[test]
fn the_agent_is_named() {
    let codex = words("Codex");
    assert_eq!(codex.refused["busy"], "Codex takes messages only between turns, so this one wasn’t sent. Send it again when the turn ends.");
}

#[test]
fn a_refusal_only_the_terminal_can_show_has_no_sentence() {
    let w = words("Claude");
    for word in ["prompt", "dialog", "handoff", "draft"] {
        assert!(!w.refused.contains_key(word), "{word}");
    }
}
