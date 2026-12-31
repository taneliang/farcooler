//! Stored JSON already decoded, kept while its text stays the same (ov-2290).
//!
//! The workflow engine looks at every board once a second, and each look decoded a board's whole state from JSON
//! several times over, whether or not anything had changed. Each entry here is the text a row held and what it
//! decoded to. It is used only when the row's text is still exactly that, so whoever wrote the row, and whether or
//! not they moved its revision, a stale value is never returned. Comparing the text is a small part of decoding it.
use std::sync::{Arc, Mutex, PoisonError};

/// How many rows are kept: more than a runner has boards, or bundles in use at a time.
const KEPT: usize = 16;

struct Entry<T> { key: String, text: String, value: Arc<T> }

/// The last used is last.
pub(crate) struct Decoded<T> {
    kept: Mutex<Vec<Entry<T>>>,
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
        let at = kept.iter().position(|entry| entry.key == key && entry.text == text)?;
        kept[at..].rotate_left(1);
        kept.last().map(|entry| entry.value.clone())
    }

    /// Keep what `text` decoded to, in place of what `key` had and, when full, of the entry unused the longest.
    pub(crate) fn keep(&self, key: &str, text: String, value: T) -> Arc<T> {
        #[cfg(any(test, feature = "testing"))]
        self.decodes.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let value = Arc::new(value);
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        kept.retain(|entry| entry.key != key);
        if kept.len() >= KEPT { kept.remove(0); }
        kept.push(Entry { key: key.into(), text, value: value.clone() });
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
    fn the_entry_unused_the_longest_goes_first() {
        let kept = Decoded::default();
        for n in 0..KEPT { kept.keep(&n.to_string(), String::new(), n); }
        kept.get("0", "").unwrap();
        kept.keep("new", String::new(), 99);
        assert!(kept.get("0", "").is_some(), "the one just used went");
        assert!(kept.get("1", "").is_none());
        assert_eq!(kept.kept.lock().unwrap().len(), KEPT);
    }
}
