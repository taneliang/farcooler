//! ov-2235: every word this runner can refuse a message with is in the list
//! the apps' and the CLI's sentences are held to (`farcooler_core::refusals`),
//! or named here as something else's. Read from the sources, so a new
//! refusal fails here until it has a sentence.

use farcooler_core::refusals;

/// Words of these files that no message comes back with.
const ELSEWHERE: &[&str] = &[
    // A broken call, not a message: a field missing or impossible.
    "expected", "file offset", "file size", "kind", "over_draft", "payload", "actor", "to", "transfer id", "workspace",
    // Ask the Orchestrator's paste, which has no composer.
    "not_pasteable",
    // The trust dialog's Enter.
    "not_a_person",
    // `farcooler message`, an agent's own.
    "hub", "nobody", "no_rep", "not_lead", "rep_messenger", "self",
    // The check-in's own work, logged.
    "check_in_discovery_unreaped", "check_in_helper_unreaped", "check_in_owner_panicked",
];

fn sources() -> Vec<(String, String)> {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = vec![src.join("watch/answer_wake.rs"), src.join("pastes.rs"), src.join("terminal_writers.rs")];
    let mut dirs = vec![src.join("watch/answer_wake"), src.join("pastes")];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() { dirs.push(path) } else { files.push(path) }
        }
    }
    files.retain(|f| f.extension().is_some_and(|e| e == "rs") && !f.file_stem().unwrap().to_string_lossy().ends_with("tests"));
    files.into_iter().map(|f| (f.display().to_string(), std::fs::read_to_string(&f).unwrap())).collect()
}

/// Each `"word"` right after one of `starts` in `source`.
fn words<'a>(source: &'a str, starts: &'a [&str]) -> impl Iterator<Item = &'a str> {
    starts.iter().flat_map(|start| source.split(start).skip(1)).filter_map(|rest| rest.split('"').next())
}

#[test]
fn every_word_a_message_is_refused_with_is_in_the_shared_list() {
    let mut found = 0;
    for (file, source) in sources() {
        let mut starts = vec!["what: \"", "conflict(\"", "refuse(\"", "refused(\""];
        // `held_word`'s arms.
        if file.ends_with("answer_wake/tell.rs") {
            starts.push("=> \"");
        }
        for word in words(&source, &starts) {
            found += 1;
            assert!(refusals::all().any(|known| known == word) || ELSEWHERE.contains(&word), "{file} refuses with {word:?}, which has no sentence: add it to farcooler_core::refusals");
        }
    }
    assert!(found > 100, "the sources weren't read: {found}");
}
