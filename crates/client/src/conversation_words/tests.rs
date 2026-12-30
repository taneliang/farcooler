use super::*;

#[test]
fn the_agent_is_named() {
    let codex = words("Codex");
    assert_eq!(codex.refused["busy"], "Codex takes messages only between turns, so this one wasn’t sent. Send it again when the turn ends.");
}

/// ov-2235: a refusal the runner or the link can give, with no sentence, is
/// "Not sent. The words are still in the box." and no reason.
#[test]
fn every_refusal_has_its_own_sentence() {
    let w = words("the agent");
    let mut said = std::collections::BTreeMap::new();
    for word in farcooler_core::refusals::all() {
        let sentence = w.refused.get(word).unwrap_or_else(|| panic!("no sentence for {word}"));
        assert!(sentence.ends_with('.') && !sentence.contains(". the"), "{word}: {sentence}");
        if let Some(other) = said.insert(sentence, word) {
            assert_eq!((other, word), ("not_an_agent", "not_running"), "{sentence}");
        }
    }
}
