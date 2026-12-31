//! Stored JSON already decoded, kept while its text stays the same (ov-2290).
//!
//! The workflow engine looks at every board once a second, and each look decoded a board's whole state from JSON
//! several times over, whether or not anything had changed. Each entry here is the text a row held and what it
//! decoded to. It is used only when the row's text is still exactly that, so whoever wrote the row, and whether or
//! not they moved its revision, a stale value is never returned. Comparing the text is a small part of decoding it.
//!
//! There is no cap on how many are kept. The engine reads every board in turn, the same way each time, so with room
//! for one board fewer than there are, each would drop the one it needs next and nothing would ever be found. An
//! entry goes once nothing has read it for a while instead, such as a bundle no board or run uses any more.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

/// How long an entry is kept unread: far longer than the engine takes to come round to every board again.
const UNREAD: Duration = Duration::from_secs(600);

struct Entry<T> { text: String, value: Arc<T>, read: Instant }

pub(crate) struct Decoded<T> {
    kept: Mutex<HashMap<String, Entry<T>>>,
    /// How many times a row was decoded, for a test to see that an unchanged one wasn't.
    #[cfg(any(test, feature = "testing"))]
    pub(crate) decodes: std::sync::atomic::AtomicU64,
}

impl<T> Default for Decoded<T> {
    fn default() -> Self {
        Self { kept: Mutex::default(), #[cfg(any(test, feature = "testing"))] decodes: Default::default() }
    }
}

impl<T> Decoded<T> {
    /// What `key`'s row decoded to, if its text was `text` then.
    pub(crate) fn get(&self, key: &str, text: &str) -> Option<Arc<T>> {
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        let entry = kept.get_mut(key).filter(|entry| entry.text == text)?;
        entry.read = Instant::now();
        Some(entry.value.clone())
    }

    /// Keep what `text` decoded to, in place of what `key` had, and drop what has gone unread for `UNREAD`.
    pub(crate) fn keep(&self, key: &str, text: String, value: T) -> Arc<T> {
        self.keep_at(key, text, value, Instant::now())
    }

    fn keep_at(&self, key: &str, text: String, value: T, now: Instant) -> Arc<T> {
        #[cfg(any(test, feature = "testing"))]
        self.decodes.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let value = Arc::new(value);
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        kept.retain(|_, entry| now.saturating_duration_since(entry.read) < UNREAD);
        kept.insert(key.into(), Entry { text, value: value.clone(), read: now });
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_kept_only_for_the_text_it_came_from() {
        let kept = Decoded::default();
        let first = kept.keep("a", "1".into(), 1);
        assert!(Arc::ptr_eq(&first, &kept.get("a", "1").unwrap()));
        assert!(kept.get("a", "2").is_none(), "a changed row gave the old value");
        assert!(kept.get("b", "1").is_none(), "another row's value was given");
        kept.keep("a", "2".into(), 2);
        assert!(kept.get("a", "1").is_none());
        assert_eq!(*kept.get("a", "2").unwrap(), 2);
    }

    #[test]
    fn reading_every_row_in_turn_finds_them_all_however_many() {
        let kept = Decoded::default();
        for n in 0..500 { kept.keep(&n.to_string(), String::new(), n); }
        for n in 0..500 { assert_eq!(kept.get(&n.to_string(), "").as_deref(), Some(&n)); }
    }

    #[test]
    fn an_entry_nothing_reads_any_more_goes() {
        let kept = Decoded::default();
        let start = Instant::now();
        kept.keep_at("old", String::new(), 1, start);
        kept.keep_at("used", String::new(), 2, start + UNREAD / 2);
        kept.keep_at("new", String::new(), 3, start + UNREAD);
        assert!(kept.get("old", "").is_none());
        assert!(kept.get("used", "").is_some());
        assert_eq!(kept.kept.lock().unwrap().len(), 2);
    }
}
