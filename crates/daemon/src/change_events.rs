//! The one way the runner watches files: it hears of changes, never of reads (ov-1816).
//!
//! notify's inotify mask asks the kernel for `IN_OPEN` too, and hands each open on as an event naming the file. Every
//! watcher here answers an event by reading what it named, and that read opens the file, which is the next event. The
//! session projectors' watch went round that loop for as long as any session was open: 61,000 opens a second of one
//! transcript, and over a core of the daemon, with nothing written. The worktree watch did it at git's speed: each
//! `git status` the runner ran marked the tree it had just read as moved.
//!
//! macOS doesn't show it (FSEvents reports no opens), so a watcher that goes round notify directly passes its tests
//! there. `nothing_else_builds_a_watcher` refuses one.
//!
//! What is dropped is only what can't be a change: an open, a read, and the close of a file that wasn't open for
//! writing. The backends disagree about which kind a change surfaces as, so every other kind is passed on unread.

use notify::event::{AccessKind, AccessMode, EventKind};

/// `notify::recommended_watcher`, whose `handler` never hears of a read.
pub(crate) fn watcher(
    mut handler: impl FnMut(notify::Result<notify::Event>) + Send + 'static,
) -> notify::Result<notify::RecommendedWatcher> {
    notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if event.as_ref().is_ok_and(only_read) {
            return;
        }
        handler(event);
    })
}

fn only_read(event: &notify::Event) -> bool {
    match event.kind {
        EventKind::Access(AccessKind::Close(AccessMode::Write)) => false,
        // A rescan says events were lost, whatever kind it comes as.
        EventKind::Access(_) => !event.need_rescan(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;
    use std::time::{Duration, Instant};

    use notify::Watcher as _;
    use notify::event::{AccessKind, AccessMode, EventKind};

    use super::{only_read, watcher};

    /// The kernel's own events, not made-up ones: reading a watched file and listing its directory says nothing,
    /// and an append after them is heard.
    #[test]
    fn a_read_says_nothing_and_an_append_is_heard() {
        let dir = farcooler_core::scratch::dir("change-events");
        let file = dir.join("s.jsonl");
        std::fs::write(&file, "one\n").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut watching = watcher(move |event| {
            let _ = tx.send(event);
        })
        .unwrap();
        watching.watch(&dir, notify::RecursiveMode::NonRecursive).unwrap();
        // FSEvents may still report the write from before the watch, so start from quiet.
        while rx.recv_timeout(Duration::from_millis(500)).is_ok() {}
        for _ in 0..5 {
            std::fs::read(&file).unwrap();
            std::fs::read_dir(&dir).unwrap().count();
        }
        let heard = rx.recv_timeout(Duration::from_millis(500));
        assert!(heard.is_err(), "a read was reported as a change: {heard:?}");
        writeln!(std::fs::OpenOptions::new().append(true).open(&file).unwrap(), "two").unwrap();
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            let event = rx.recv_timeout(until.saturating_duration_since(Instant::now())).expect("the append was never heard");
            if event.is_ok_and(|event| event.paths.iter().any(|path| path.ends_with("s.jsonl"))) {
                break;
            }
        }
    }

    #[test]
    fn only_what_cannot_be_a_change_is_dropped() {
        use notify::event::{CreateKind, Flag, ModifyKind};
        let read = |kind| only_read(&notify::Event::new(EventKind::Access(kind)));
        assert!(read(AccessKind::Open(AccessMode::Any)) && read(AccessKind::Read) && read(AccessKind::Close(AccessMode::Read)));
        assert!(!read(AccessKind::Close(AccessMode::Write)));
        for kind in [EventKind::Any, EventKind::Other, EventKind::Create(CreateKind::Any), EventKind::Modify(ModifyKind::Any)] {
            assert!(!only_read(&notify::Event::new(kind)), "{kind:?}");
        }
        assert!(!only_read(&notify::Event::new(EventKind::Access(AccessKind::Any)).set_flag(Flag::Rescan)));
    }

    /// A watcher built straight from notify reads, hears its own read, and reads again.
    #[test]
    fn nothing_else_builds_a_watcher() {
        fn sources(dir: &std::path::Path, into: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    sources(&path, into);
                } else if path.extension().is_some_and(|x| x == "rs") {
                    into.push(path);
                }
            }
        }
        let mut files = Vec::new();
        sources(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
        assert!(files.len() > 100, "the daemon's sources weren't found");
        let direct: Vec<_> = files
            .iter()
            .filter(|path| !path.ends_with("change_events.rs"))
            .filter(|path| {
                let text = std::fs::read_to_string(path).unwrap();
                let shipped = text.find("\n#[cfg(test)]\nmod ").map_or(text.as_str(), |at| &text[..at]);
                shipped.lines().filter(|line| !line.trim_start().starts_with("//"))
                    .any(|line| line.contains("recommended_watcher(") || line.contains("RecommendedWatcher::new("))
            })
            .collect();
        assert!(direct.is_empty(), "build these with `change_events::watcher`: {direct:?}");
    }
}
