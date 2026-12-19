//! Raw-terminal decisions for a pane's writer lease.

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum WriterInput {
    Claiming,
    Writable,
    Viewing,
}

pub enum BufferedKeys {
    Keep,
    Wait,
    Flush,
    Clear,
    Refused,
}

pub fn writer_changed(previous: WriterInput, next: WriterInput, has_buffered_keys: bool) -> BufferedKeys {
    match (previous, next) {
        _ if previous == next => BufferedKeys::Keep,
        (_, WriterInput::Writable) => BufferedKeys::Flush,
        (_, WriterInput::Claiming) => BufferedKeys::Wait,
        (WriterInput::Claiming, WriterInput::Viewing) if has_buffered_keys => BufferedKeys::Refused,
        _ => BufferedKeys::Clear,
    }
}

pub enum RawKey {
    Ignore,
    Buffer,
    BufferFull,
    Write,
}

/// Hold up to a paste's worth while attaching or waiting for a writer lease.
pub fn raw_key(input: WriterInput, attaching: bool, buffered_bytes: usize, key_bytes: usize) -> RawKey {
    match input {
        WriterInput::Viewing => RawKey::Ignore,
        WriterInput::Writable if !attaching => RawKey::Write,
        _ if buffered_bytes.saturating_add(key_bytes) > 64 * 1024 => RawKey::BufferFull,
        _ => RawKey::Buffer,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use WriterInput::{Claiming, Viewing, Writable};

    #[test]
    fn a_repeated_claim_preserves_buffered_keys_until_it_resolves() {
        assert!(matches!(writer_changed(Claiming, Claiming, true), BufferedKeys::Keep));
        assert!(matches!(writer_changed(Claiming, Writable, true), BufferedKeys::Flush));
        assert!(matches!(writer_changed(Claiming, Viewing, true), BufferedKeys::Refused));
        assert!(matches!(writer_changed(Claiming, Viewing, false), BufferedKeys::Clear));
    }

    #[test]
    fn the_key_buffer_limit_applies_during_attach_and_claim() {
        for (input, attaching) in [(Claiming, false), (Writable, true)] {
            assert!(matches!(raw_key(input, attaching, 65_535, 1), RawKey::Buffer));
            assert!(matches!(raw_key(input, attaching, 65_535, 2), RawKey::BufferFull));
        }
        assert!(matches!(raw_key(Writable, false, 0, 1), RawKey::Write));
        assert!(matches!(raw_key(Viewing, false, 0, 1), RawKey::Ignore));
    }
}
