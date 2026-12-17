//! Approve a browser from an existing SSH login on the runner.
use std::io::{BufRead, Write};

use farcooler_ceremony::{self as ceremony, Offer, RunnerEntry};
use farcooler_daemon_contracts::paths;
use farcooler_protocol::v1::{self as pb, request, result};

use crate::{Fallible, connect_to, expect_value, req, with};

#[derive(clap::Args)]
pub struct Args {
    /// Account ID displayed beside the browser's offer.
    #[arg(long)]
    account: String,
    /// Runner's SSH host public key from your trusted SSH configuration.
    #[arg(long)]
    host_key: String,
    /// SSH login on this runner.
    #[arg(long)]
    user: String,
    /// How the runner should appear in the browser.
    #[arg(long)]
    label: String,
}

pub async fn enroll(remote: Option<&str>, args: Args) -> Fallible {
    if remote.is_some() {
        return Err("Run this command on the runner over your existing SSH login.".into());
    }
    let host_key =
        ceremony::fingerprint(&args.host_key).ok_or("Expected a trusted SSH host public key.")?;
    eprintln!("Paste the browser offer on one line, then press Enter.");
    let mut lines = std::io::stdin().lock().lines();
    let encoded = lines
        .next()
        .transpose()?
        .ok_or("No browser offer received.")?;
    let offer = ceremony::accept_browser_offer(&encoded, &args.account)
        .map_err(|e| match e {
            ceremony::CeremonyError::NotABrowser => "Expected a browser offer with a passkey.".into(),
            other => Box::<dyn std::error::Error>::from(other),
        })?;
    eprint!(
        "Grant {} control on {}? Compare {} with the browser first. Type yes to continue: ",
        offer.name.escape_default(),
        args.label,
        ceremony::fingerprint(&offer.key_a).unwrap_or_default()
    );
    std::io::stderr().flush()?;
    if lines.next().transpose()?.as_deref() != Some("yes") {
        return Err("Browser enrollment cancelled.".into());
    }
    drop(lines);

    let (_, runner) = grant(&offer, &args.label, &args.user, &host_key).await?;
    let (sealed, code) = ceremony::seal_reply(&offer, &ceremony::manifest(&offer, vec![runner]))?;
    eprintln!("Paste the reply into the browser and compare this code: {code}");
    println!("{sealed}");
    Ok(())
}

/// Enroll the browser `offer` names on this runner, and answer what its
/// sealed reply grants: `describe`, then `add`.
pub(crate) async fn grant(offer: &Offer, label: &str, user: &str, host_key: &str) -> Result<(String, RunnerEntry), Box<dyn std::error::Error>> {
    let described = describe(label, user, host_key).await?;
    add(offer).await?;
    Ok(described)
}

/// This runner's install id and the entry a sealed reply grants for it.
/// Nothing is written. It refuses what `add` would, so `farcooler join` says
/// so before it asks anything: a runner too old for passkeys, and a pane.
pub(crate) async fn describe(label: &str, user: &str, host_key: &str) -> Result<(String, RunnerEntry), Box<dyn std::error::Error>> {
    let install = paths::load_or_create_install_id_in(&paths::ensure_runtime_dir()?)?;
    let mut link = connect_to(None).await?;
    if !link
        .daemon_capabilities()
        .iter()
        .any(|capability| capability == farcooler_protocol::capability::PASSKEY_KEYS)
    {
        return Err("This runner does not accept web passkeys. Check that the runner and OpenSSH are up to date.".into());
    }
    // `ceremony.authority` refuses a pane before it looks at anything else,
    // and writes nothing: the runner's own word on who is calling, asked
    // early. `client.enroll` makes the same check when it writes.
    let probe = with(req("ceremony.authority"), request::Payload::CeremonyAuthority(pb::CeremonyAuthorityRequest::default()));
    if let Err(farcooler_transport::ClientError::Daemon { what, .. }) = link.call(probe).await
        && what == "person_only"
    {
        return Err("Run this in your own terminal on the runner, not from a pane.".into());
    }
    let id = farcooler_daemon::service::stable_host_id(&install).to_string();
    Ok((install, ceremony::relayed_runner(&id, label, user, host_key)))
}

/// Write the browser's key on this runner, at Control, over the runner's own
/// socket. `offer` is one `accept_browser_offer` took.
pub(crate) async fn add(offer: &Offer) -> Result<(), Box<dyn std::error::Error>> {
    let mut link = connect_to(None).await?;
    let result::Value::ClientEnroll(_) = expect_value(link.call(enrollment(offer)?).await?.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    Ok(())
}

fn enrollment(offer: &Offer) -> Result<pb::Request, Box<dyn std::error::Error>> {
    let client_id = ceremony::client_id(&offer.key_a).ok_or("Invalid browser passkey.")?;
    Ok(with(
        req("client.enroll"),
        request::Payload::ClientEnroll(pb::ClientEnroll {
            public_key: offer.key_a.clone(),
            label: offer.name.clone(),
            client_id,
            scope: pb::Scope::Control as i32,
            ..Default::default()
        }),
    ))
}
