//! The runner's one Needs You rule, for every count it says.
//!
//! This module also composed the plan's glance, each board's name and its
//! tickets in Now, which a count notice carried to the relay for the watch,
//! the widgets and the Live Activity (ov-310). Those apps are retired, and a
//! board's name is a person's own words, so it is no longer sent (ov-2105).

/// Needs-you items plus themes asking the owner (ov-310 review M1), as each
/// client says it once its list is read. The runner's count on every notice
/// comes from here, so it and a board's own can't disagree about a theme's ask.
pub fn needs_you(items: usize, asks: u32) -> u32 {
    items as u32 + asks
}

#[cfg(test)]
#[path = "plan_glance_tests.rs"]
mod tests;
