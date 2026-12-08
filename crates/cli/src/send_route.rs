//! Where `terminal send` goes (ov-557), and why it can't go somewhere `terminal screen` reads (ov-1729).

use uuid::Uuid;

use crate::tasks::DispatchLink;

/// Where `terminal send` goes.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SendRoute {
    /// `--if-empty` (ov-557): through the daemon's composer gate, on this
    /// runner or another (`compose::run` dials it itself), which checks the
    /// box right before it types.
    Compose,
    /// Raw bytes for a remote runner's own CLI, over ssh.
    Proxy,
    /// Raw bytes into this runner's pane.
    Local,
}

/// The route of a `terminal send`. `--if-empty` comes first: a remote runner
/// must never get it as raw bytes with the flag dropped and no Return.
pub(crate) fn send_route(if_empty: bool, remote: bool) -> SendRoute {
    if if_empty {
        SendRoute::Compose
    } else if remote {
        SendRoute::Proxy
    } else {
        SendRoute::Local
    }
}

/// `terminal send` found no record for `terminal` (`missing`). If `terminal screen` would read it all the same, say
/// why it can't be sent to, rather than that there's no such terminal (ov-1729). `unrecorded` is whether this
/// runner's own tmux has a pane by that id, which `screen` reads with no record. Anything else is `screen`'s other
/// way in, an engine agent's whole terminal id, read through the runner on `link`.
pub(crate) async fn why_not<L: DispatchLink>(
    link: &mut L,
    terminal: &str,
    unrecorded: bool,
    missing: Box<dyn std::error::Error>,
) -> Box<dyn std::error::Error> {
    if unrecorded {
        return format!("{terminal} is a pane this runner has no terminal record for, so `terminal screen` can read it \
            but nothing can be sent to it").into();
    }
    let Ok(id) = Uuid::parse_str(terminal.trim()) else { return missing };
    match link.call(crate::req_for("terminal.screen", id)).await {
        Ok(_) => format!("{terminal} is an engine agent's terminal, which can be read but not typed into. send it a \
            message instead: `farcooler message <ticket> \"…\"`").into(),
        Err(_) => missing,
    }
}

/// `why_not`, for the error a send to `terminal` on `runner` ended with: only a terminal not found is explained.
pub(crate) async fn explain(runner: Option<&str>, terminal: &str, error: Box<dyn std::error::Error>) -> Box<dyn std::error::Error> {
    if !matches!(error.downcast_ref::<crate::Unresolved>(), Some(crate::Unresolved::Missing(_))) {
        return error;
    }
    let unrecorded = runner.is_none()
        && farcooler_daemon::runtime::Runtime::open().await.is_ok_and(|r| r.resolve_terminal(terminal).is_ok());
    match crate::connect_to(runner).await {
        Ok(mut link) => why_not(&mut link, terminal, unrecorded, error).await,
        Err(_) => error,
    }
}
