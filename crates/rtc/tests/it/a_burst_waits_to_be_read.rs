//! A burst that arrives before the runner reads it is still there (ov-2199).
//!
//! What a socket cannot hold is lost, and SCTP sends it again only after
//! timeouts that start at 1 s and double. Here the whole burst is sent first
//! and read after, so the order does not depend on how busy the machine is.
//! The second test does the same through the runner's TURN shim, each way.
//!
//! No buffer size is assumed. The burst is sized from what a socket left at the
//! default holds here, and what a larger request grants is read back and
//! printed (`--nocapture` shows it on a pass).

use std::net::{SocketAddr, UdpSocket};
use std::time::Duration;

use farcooler_rtc::turn_tcp::{public_roots, Server, Shim, Wire};
use socket2::SockRef;
use webrtc::peer_connection::bind_udp_socket;

/// A full SCTP packet on an ordinary path.
const DATAGRAM: usize = 1200;
/// More than any default buffer holds, to find how much this one does.
const FLOOD: usize = 8000;
/// The shim queues each sender's datagrams, this many at most, and drops what
/// does not fit (`turn_tcp::run`). A burst through it has to stay under this.
const SHIM_QUEUE: usize = 256;
/// The datagrams sent through the shim: large, so that a burst a default socket
/// cannot hold is still under [`SHIM_QUEUE`]. macOS sends at most 9216.
const LARGE: usize = 8000;

fn socket() -> UdpSocket {
    UdpSocket::bind("127.0.0.1:0").expect("a socket")
}

fn buffer(of: &UdpSocket) -> usize {
    SockRef::from(of).recv_buffer_size().expect("the receive buffer's size")
}

/// Send `count` datagrams of `size` bytes to a socket nothing is reading, then
/// count them.
fn held(to: &UdpSocket, count: usize, size: usize) -> usize {
    let from = socket();
    let addr: SocketAddr = to.local_addr().unwrap();
    for _ in 0..count {
        from.send_to(&vec![0; size], addr).expect("send");
    }
    to.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
    let mut buf = vec![0; 65536];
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

    let holds = held(&plain, FLOOD, DATAGRAM);
    assert!((1..FLOOD).contains(&holds), "a default socket held {holds} of {FLOOD}; send more");
    let burst = holds + holds / 2;
    println!(
        "UDP receive buffer: default {default} bytes, holds {holds} datagrams of {DATAGRAM}; asking for 4 MB grants {grants} \
         (refused: {refused:?}); the runner's socket has {has}; burst {burst}"
    );
    assert_eq!(has, grants, "the runner's socket did not get what the system grants");

    let got = held(&runner, burst, DATAGRAM);
    if grants < default * 2 {
        println!("NOT CHECKED: the system granted too little to hold the burst; {got} of {burst} arrived");
        return;
    }
    println!("{got} of {burst} arrived");
    assert_eq!(got, burst, "the runner's socket lost part of a burst nothing had read yet");
}

/// A socket at one end of the shim, with all the room the system grants, so
/// that only the shim's sockets can lose.
fn far_end() -> UdpSocket {
    bind_udp_socket("127.0.0.1:0".parse().unwrap()).expect("a socket")
}

fn tokio_of(socket: &UdpSocket) -> tokio::net::UdpSocket {
    let socket = socket.try_clone().expect("a second handle");
    socket.set_nonblocking(true).expect("nonblocking");
    tokio::net::UdpSocket::from_std(socket).expect("on the runtime")
}

/// How many datagrams reach `to` before it has been quiet for half a second.
async fn arrivals(to: &tokio::net::UdpSocket) -> usize {
    let mut buf = vec![0; 65536];
    let mut got = 0;
    while let Ok(Ok(_)) = tokio::time::timeout(Duration::from_millis(500), to.recv_from(&mut buf)).await {
        got += 1;
    }
    got
}

/// One thread: a burst sent with no `.await` in it is all sent before the shim
/// reads any of it.
#[tokio::test(flavor = "current_thread")]
async fn a_burst_through_the_turn_shim_arrives_whole_each_way() {
    let plain = socket();
    let default = buffer(&plain);
    let holds = held(&plain, FLOOD, LARGE);
    let burst = holds + holds / 2;
    let grants = buffer(&far_end());
    println!(
        "UDP receive buffer: default {default} bytes, holds {holds} datagrams of {LARGE}; asking for 4 MB grants {grants}; \
         burst through the shim {burst}"
    );
    assert!(holds > 0, "a default socket held nothing");
    if grants < default * 2 || burst >= SHIM_QUEUE {
        println!("NOT CHECKED: the system grants too little, or a burst past the default would overflow the shim's queue of {SHIM_QUEUE}");
        return;
    }

    let (server, client) = (far_end(), far_end());
    let (server_end, client_end) = (tokio_of(&server), tokio_of(&client));
    let at = server.local_addr().unwrap();
    let shim = Shim::start(Server { host: at.ip().to_string(), port: at.port(), wire: Wire::Udp, tls: public_roots() }).await.expect("a shim");

    // One datagram each way first: it opens the flow, and tells the server
    // which port the shim sends from.
    let mut buf = vec![0; 65536];
    let within = Duration::from_secs(5);
    client_end.send_to(&[0; 4], shim.local_addr()).await.expect("send");
    let (_, port) = tokio::time::timeout(within, server_end.recv_from(&mut buf)).await.expect("reaches the server").expect("read");
    server_end.send_to(&[0; 4], port).await.expect("send");
    tokio::time::timeout(within, client_end.recv_from(&mut buf)).await.expect("reaches the client").expect("read");

    for _ in 0..burst {
        client.send_to(&[0; LARGE], shim.local_addr()).expect("send");
    }
    let to_server = arrivals(&server_end).await;
    for _ in 0..burst {
        server.send_to(&[0; LARGE], port).expect("send");
    }
    let to_client = arrivals(&client_end).await;
    println!("{to_server} of {burst} arrived at the server, {to_client} of {burst} at the client");
    assert_eq!((to_server, to_client), (burst, burst), "the shim lost part of a burst nothing had read yet (to the server, to the client)");
}
