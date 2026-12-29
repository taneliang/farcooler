//! A burst that arrives before the runner reads it is still there (ov-2199).
//!
//! What a socket cannot hold is lost, and SCTP sends it again only after
//! timeouts that start at 1 s and double. Here the whole burst is sent first
//! and read after, so the order does not depend on how busy the machine is.

use std::net::UdpSocket;
use std::time::Duration;

use webrtc::peer_connection::bind_udp_socket;

/// Full SCTP packets, more of them than the OS's default buffer holds.
///
/// Linux charges about 2.3 KB each and doubles what is asked for, so 150 pass
/// its 208 KB default and fit the 416 KB that even that `rmem_max` grants.
/// macOS's default is 768 KB.
const BURST: usize = if cfg!(target_os = "macos") { 1000 } else { 150 };

#[test]
fn a_burst_sent_before_anything_reads_arrives_whole() {
    let to = bind_udp_socket("127.0.0.1:0".parse().unwrap()).expect("the runner's socket");
    let from = UdpSocket::bind("127.0.0.1:0").unwrap();
    let addr = to.local_addr().unwrap();
    for _ in 0..BURST {
        from.send_to(&[0; 1200], addr).expect("send");
    }

    to.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
    let mut buf = [0; 2048];
    let got = std::iter::from_fn(|| to.recv(&mut buf).ok()).count();
    assert_eq!(got, BURST, "the socket lost part of a burst nothing had read yet");
}
