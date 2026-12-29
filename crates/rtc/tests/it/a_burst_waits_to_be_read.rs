//! A burst that arrives before the runner reads it is still there (ov-2199).
//!
//! What a socket cannot hold is lost, and SCTP sends it again only after
//! timeouts that start at 1 s and double. Here the whole burst is sent first
//! and read after, so the order does not depend on how busy the machine is.
//!
//! No buffer size is assumed. The burst is sized from what a socket left at the
//! default holds here, and what a larger request grants is read back and
//! printed (`--nocapture` shows it on a pass).

use std::net::{SocketAddr, UdpSocket};
use std::time::Duration;

use socket2::SockRef;
use webrtc::peer_connection::bind_udp_socket;

/// A full SCTP packet on an ordinary path.
const DATAGRAM: usize = 1200;
/// More than any default buffer holds, to find how much this one does.
const FLOOD: usize = 8000;

fn socket() -> UdpSocket {
    UdpSocket::bind("127.0.0.1:0").expect("a socket")
}

fn buffer(of: &UdpSocket) -> usize {
    SockRef::from(of).recv_buffer_size().expect("the receive buffer's size")
}

/// Send `count` datagrams to a socket nothing is reading, then count them.
fn held(to: &UdpSocket, count: usize) -> usize {
    let from = socket();
    let addr: SocketAddr = to.local_addr().unwrap();
    for _ in 0..count {
        from.send_to(&[0; DATAGRAM], addr).expect("send");
    }
    to.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
    let mut buf = [0; 2048];
    std::iter::from_fn(|| to.recv(&mut buf).ok()).count()
}

#[test]
fn a_burst_sent_before_anything_reads_arrives_whole() {
    let plain = socket();
    let default = buffer(&plain);
    // What the system gives whoever asks for the runner's 4 MB. It may give
    // less, or refuse and leave the default.
    let asker = socket();
    let refused = SockRef::from(&asker).set_recv_buffer_size(4 * 1024 * 1024).err();
    let grants = buffer(&asker);

    let runner = bind_udp_socket("127.0.0.1:0".parse().unwrap()).expect("the runner's socket");
    let has = buffer(&runner);

    let holds = held(&plain, FLOOD);
    assert!((1..FLOOD).contains(&holds), "a default socket held {holds} of {FLOOD}; send more");
    let burst = holds + holds / 2;
    println!(
        "UDP receive buffer: default {default} bytes, holds {holds} datagrams of {DATAGRAM}; asking for 4 MB grants {grants} \
         (refused: {refused:?}); the runner's socket has {has}; burst {burst}"
    );
    assert_eq!(has, grants, "the runner's socket did not get what the system grants");

    let got = held(&runner, burst);
    if grants < default * 2 {
        println!("NOT CHECKED: the system granted too little to hold the burst; {got} of {burst} arrived");
        return;
    }
    println!("{got} of {burst} arrived");
    assert_eq!(got, burst, "the runner's socket lost part of a burst nothing had read yet");
}
