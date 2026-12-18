//! One SSH login for every tab (ov-1898).
//!
//! A SharedWorker logs in to a runner once, with the passkey of the tab that
//! asked, and holds the connection. Each tab then runs its own session on it,
//! over channels the worker opens: to the tab a channel is a plain byte stream,
//! as `farcooler web`'s WebSockets are, so it uses `local::local_link` and the
//! same code from the hello on. sshd sees what it always did: one
//! authenticated connection, with a channel for each `farcoolerd --stdio`.

use farcooler_client::ssh::Exec;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};

use crate::error::WebError;
use crate::ssh::Connection;

/// Open a channel to the runner's daemon on `connection`. `Err` is a channel
/// the runner refused, as sshd does past its `MaxSessions`.
pub async fn channel(connection: &Connection) -> Result<farcooler_client::ssh::Streams, WebError> {
    let command = format!("~/.local/bin/{} --stdio", farcooler_protocol::CHANNEL.daemon_binary_name());
    connection.exec(&command).await.map_err(|e| WebError::Exec(e.to_string()))
}

/// Carry `channel`'s bytes to a tab's `stream` and back, until either ends.
/// Both are dropped then, which closes the channel at the runner.
pub async fn carry(channel: farcooler_client::ssh::Streams, stream: impl AsyncRead + AsyncWrite + Unpin) {
    let farcooler_client::ssh::Streams { mut reader, mut writer } = channel;
    let (mut from_tab, mut to_tab) = tokio::io::split(stream);
    {
        let down = std::pin::pin!(tokio::io::copy(&mut reader, &mut to_tab));
        let up = std::pin::pin!(tokio::io::copy(&mut from_tab, &mut writer));
        futures::future::select(down, up).await;
    }
    let _ = to_tab.shutdown().await;
}

/// How many more channels the runner takes on `connection`, up to `want`
/// (ov-1898): sshd's `MaxSessions` is the runner's own setting, and it only
/// shows it by refusing. Each is opened bare, so nothing runs for it, and is
/// closed again. The runner has freed them all when this answers: it handles
/// our messages in order, so its answer to a ping sent after the closes comes
/// after it freed each channel. (russh 0.65 forgets a channel it closed itself,
/// so the runner's `Close` back never reaches `Channel::wait`; waiting for it,
/// as russh 0.62 allowed, would hang.)
pub async fn room(connection: &Connection, want: usize) -> usize {
    let opening = (0..want).map(|_| connection.channel_open_session());
    let open: Vec<_> = futures::future::join_all(opening).await.into_iter().flatten().collect();
    let free = open.len();
    futures::future::join_all(open.iter().map(|channel| channel.close())).await;
    let _ = connection.send_ping().await;
    free
}
