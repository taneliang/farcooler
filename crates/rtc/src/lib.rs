//! The runner's end of a web session over WebRTC (ov-1535).
//!
//! A browser reaches this runner's sshd through a WebRTC data channel. The
//! relay carries the offer, the answer and the trickled candidates over the
//! runner's outbound WebSocket ([`link`]); [`door::Door`] checks the device,
//! answers, and splices the channel labelled `ssh` to sshd on loopback. SSH
//! runs inside unchanged, so the browser still checks the pinned host key and
//! sshd still checks the device's key.

pub mod door;
pub mod ice;
pub mod keep;
pub mod link;
pub mod signal;
pub mod turn_tcp;

pub use door::{Config, Door, Enrollment, Network};
pub use signal::{Inbound, Outbound};
