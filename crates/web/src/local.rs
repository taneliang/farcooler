//! A local core, reached through `farcooler web`'s loopback bridge (ov-1471).
//!
//! The hosted page signs in to a runner over SSH, and every channel the
//! session opens is an SSH exec of `farcoolerd --stdio`. On a local core there
//! is no SSH: the bridge serves this page from `127.0.0.1` and splices each
//! WebSocket it admits to the daemon's own socket. So a channel here is one
//! more WebSocket, and from the channel on the session is the same code the
//! hosted page runs: its control calls, a pane's `terminal.attach` stream,
//! replay and the writer lease.
//!
//! The opener is the page's (a JS function natively replaced by whatever a
//! test dials), and runs on this thread. The session asks for a channel from
//! wherever it runs, so the ask crosses as a message.

use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::sync::Arc;

use farcooler_client::ssh::{Exec, SshError, Streams};
use futures::StreamExt;
use futures::channel::{mpsc, oneshot};
use tokio::io::{AsyncRead, AsyncWrite};

use crate::liveness::Link;
use crate::wire::spawn;

type Opened = Result<Streams, String>;

/// Opens a channel to the local core for each `exec` the session makes.
pub struct LocalLink {
    asks: mpsc::UnboundedSender<oneshot::Sender<Opened>>,
}

/// The one command a session runs on a channel: the daemon's protocol. The
/// bridge speaks nothing else, so anything other is refused here rather than
/// sent as a protocol hello to a command that never ran.
fn is_protocol(command: &str) -> bool {
    command.ends_with(" --stdio")
}

impl Exec for LocalLink {
    fn exec<'a>(&'a self, command: &'a str) -> Pin<Box<dyn Future<Output = Result<Streams, SshError>> + Send + 'a>> {
        Box::pin(async move {
            if !is_protocol(command) {
                return Err(SshError::Exec(format!("a local core runs no command: {command}")));
            }
            let (reply, answer) = oneshot::channel();
            self.asks.unbounded_send(reply).map_err(|_| SshError::Exec("the local link closed".into()))?;
            match answer.await {
                Ok(Ok(streams)) => Ok(streams),
                Ok(Err(why)) => Err(SshError::Exec(why)),
                Err(_) => Err(SshError::Exec("the local link closed".into())),
            }
        })
    }
}

/// A link whose channels `open` dials, each counted as heard by `link`.
///
/// `first` is the connection the page already dialed, used for the first
/// channel (the control session), so a reconnect's dial is the one that
/// decides whether the core answers.
pub fn local_link<S, F, Fut>(first: Option<S>, open: F, link: Arc<Link>) -> LocalLink
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    F: Fn() -> Fut + 'static,
    Fut: Future<Output = Result<S, String>> + 'static,
{
    let (asks, mut asked) = mpsc::unbounded::<oneshot::Sender<Opened>>();
    let open = Rc::new(open);
    let mut first = first;
    spawn(async move {
        while let Some(reply) = asked.next().await {
            let ready = first.take();
            let (open, link) = (open.clone(), link.clone());
            spawn(async move {
                let stream = match ready {
                    Some(stream) => Ok(stream),
                    None => open().await,
                };
                let _ = reply.send(stream.map(|stream| {
                    let (read, write) = tokio::io::split(link.tap(stream));
                    Streams::over(read, Box::pin(write))
                }));
            });
        }
    });
    LocalLink { asks }
}

#[cfg(test)]
mod tests {
    use super::is_protocol;

    #[test]
    fn only_the_protocol_runs() {
        assert!(is_protocol("~/.local/bin/farcoolerd-canary --stdio"));
        assert!(!is_protocol("~/.local/bin/farcoolerd --stream 1"));
        assert!(!is_protocol("sh -c 'rm -rf ~' --stdio-ish"));
    }
}
