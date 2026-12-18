//! Which devices may log in to this runner: `client.list`, `client.enroll`,
//! `client.revoke`, and `client.rekey` (in `enrollment/rekey.rs`).
//!
//! The policy layer above `fence`, which owns the bytes. Free functions taking
//! the service rather than methods on it, the shape `review_ops` already uses:
//! the dispatch table stays a table, and this stays testable without a wire
//! frame around it.
//!
//! **The file is the authority.** Nothing here caches what is enrolled, and
//! nothing writes an enrollment anywhere else. A record in a database that
//! disagreed with `authorized_keys` would be a screen telling somebody their
//! phone has access when sshd says otherwise, and the file is the one of the
//! two that decides.
//!
//! Every call here runs the file work on the blocking pool. `fence::update`
//! takes an advisory lock, `fsync`s twice and can sleep in a bounded retry, and
//! a runtime worker is not the thread to do that on. It also holds that lock
//! across the decision it hands back here, which is what makes two enrollments
//! landing together safe — see `fence::update` — and one more reason none of this
//! belongs on a runtime worker.

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{ClientEnroll, ClientEnrollResult, ClientList, ClientRevoke, Scope};

use farcooler_fence::{self as fence, Entry, FenceError, Rejected};
use crate::service::Service;
use crate::wire;

mod added;
mod grant;
mod node_keys;
mod rekey;
mod session_keys;
pub use added::{ADD_LIMIT, Caller, revoke_as, revoke_keeping};
pub(crate) use added::{Guard, revoke_guarded};
pub use grant::{Attempt, may_grant};
pub use node_keys::strip_node_keys;
pub use rekey::rekey;
pub use session_keys::{enroll_session_key, revoke_session_key};

/// Every line in this runner's fence, ours and otherwise.
/// Each line with the device that added it (ov-838).
pub async fn list(svc: &Service) -> Result<ClientList> {
    let path = svc.authorized_keys().to_path_buf();
    let listed = blocking(move || Ok(listing(&read(&path)?))).await?;
    let mut listed = added::with_added_by(svc, listed);
    let used = crate::client_last_used::all(svc.root_dir());
    for item in listed.items.iter_mut() {
        item.last_used_at = used.get(&item.client_id).copied().unwrap_or(0);
    }
    Ok(listed)
}

/// The name `client_id` was enrolled under, from its line's comment.
///
/// Not the label the device sent: `fence::render` filters it to ASCII letters,
/// digits and `_` (the rest become `-`) and wraps it in `farcooler-…-<short
/// fingerprint>`, and `fence::device_name` unwraps that. So "E-Liang's iPad"
/// comes back "E-Liang-s-iPad".
///
/// `None` for a device with no line, a line with no comment, or a fence that
/// could not be read: the caller has a word for an unnamed device, and a
/// reason to say nothing about why. On the blocking pool, as every read here.
pub async fn label_for(svc: &Service, client_id: &str) -> Option<String> {
    let path = svc.authorized_keys().to_path_buf();
    let client_id = client_id.to_string();
    blocking(move || {
        Ok(read(&path)?
            .into_iter()
            .filter(|e| e.client_id == client_id)
            .find_map(|e| fence::device_name(&e.label).map(str::to_string)))
    })
    .await
    .ok()
    .flatten()
}

/// Add a device's key, or report the grant it already has.
///
/// One call writes ONE line. A Mac calls twice — once for Key A, the restricted
/// line the app and the CLI use, and once for Key B, the plain line Zed, git and
/// Terminal use — with the same client id both times, which is what ties them
/// together for `list` and `revoke`. See `fence::Grant`.
///
/// **Those two calls may land in either order, or in the same instant.** The
/// whole read-modify-write happens inside `fence::update`'s lock hold, so neither
/// can rebuild the block from a snapshot that predates the other. It used to be
/// the caller's job not to overlap them — a rule stated in a comment here and
/// obeyed in a comment in the Mac app, which is not a rule that is enforced.
pub async fn enroll(svc: &Service, request: &ClientEnroll) -> Result<ClientEnrollResult> {
    enroll_as(svc, request, None, None).await
}

/// What `client.enroll` from a member's device runs before a line is written
/// (ov-719): `Store::record_member_enrolled`, so the device is nobody's, and
/// refused every call (ov-758), until a runner admin binds it. Handed the
/// device id the line will carry.
pub type MemberEnrolled = Box<dyn FnOnce(&str) -> Result<()> + Send>;

/// [`enroll`], by a member's device when `by_member` is given (ov-719).
///
/// Inside the lock, and only when a line is about to be written: a device
/// already enrolled is answered as before and marked nothing, so a member
/// re-enrolling the owner's phone can't demote it. Before the write, so a
/// line a member wrote is never the owner's for a moment; if the write then
/// fails, the id is left released with no line, which grants nothing.
///
/// A member's device may not add a line under a device id that already has
/// one in the other shape (`device_taken`): the owner's Mac with only its
/// Key B would otherwise gain a Key A line that's someone else's key, and
/// marking that id released would take the owner's Mac with it.
///
/// `caller` is the session the request arrived on, when it came over a
/// connection. Its device revoked since that session opened, the enroll is
/// refused under the lock and writes nothing (ov-826): a revoke closes the
/// session only after its write, so an enroll already waiting on the lock
/// would otherwise put the revoked device's line straight back.
///
/// Every line written records its enroller (ov-838): the caller's device,
/// or none for this runner's own socket. A caller below `host_admin` adds
/// at most [`ADD_LIMIT`] devices a day, and may not take an id a revoke marked.
pub async fn enroll_as(
    svc: &Service,
    request: &ClientEnroll,
    by_member: Option<MemberEnrolled>,
    caller: Option<Caller>,
) -> Result<ClientEnrollResult> {
    enroll_held(svc, request, by_member, caller, || ()).await
}

/// [`enroll_as`] for Add Teammate in one write (ov-856): `by_member` marks the
/// device pending, as ever, and `bind` then binds it to the person and access
/// the request names, in the same lock hold and before the line is written. A
/// refusal from either writes nothing; a write that then fails leaves a
/// binding with no line, which grants nothing and which the same enroll
/// replaces.
pub(crate) async fn enroll_bound(
    svc: &Service,
    request: &ClientEnroll,
    by_member: MemberEnrolled,
    bind: MemberEnrolled,
    caller: Option<Caller>,
) -> Result<ClientEnrollResult> {
    let marks: MemberEnrolled = Box::new(move |id: &str| {
        by_member(id)?;
        bind(id)
    });
    enroll_held(svc, request, Some(marks), caller, || ()).await
}

/// [`enroll_held`] for another module's race tests (ov-856): `caller` on its
/// session, parked at `held` on its way into the fence lock.
#[cfg(test)]
pub(crate) async fn enroll_held_for_tests(
    svc: &Service,
    request: &ClientEnroll,
    caller: Caller,
    held: impl FnOnce() + Send + 'static,
) -> Result<ClientEnrollResult> {
    enroll_held(svc, request, None, Some(caller), held).await
}

/// [`enroll_as`], running `held` on the blocking thread just before it takes
/// the fence lock: where a test parks an enroll while a revoke runs.
async fn enroll_held(
    svc: &Service,
    request: &ClientEnroll,
    by_member: Option<MemberEnrolled>,
    caller: Option<Caller>,
    held: impl FnOnce() + Send + 'static,
) -> Result<ClientEnrollResult> {
    let path = svc.authorized_keys().to_path_buf();
    // Which SHAPE, and nothing else about the bytes: `fence::render` builds both
    // from the same decoded key material, so this chooses between two lines this
    // daemon writes rather than between writing and being written to.
    let grant = if request.shell_access { fence::Grant::Shell } else { fence::Grant::FarCooler };
    // Rendered before the file is opened, so a request that could never produce
    // a line does not create a `.ssh` directory or a backup on its way to being
    // refused.
    let line = fence::render(
        &request.public_key,
        &request.label,
        &request.client_id,
        Scope::try_from(request.scope).unwrap_or(Scope::Unspecified),
        grant,
    )
    .map_err(refused)?;
    // A passkey on a runner whose sshd can't verify a browser's signatures
    // (older than OpenSSH 8.4) would be a line that admits nobody (ov-765).
    if !passkey_takes(&request.public_key) {
        return Err(refused(Rejected::Algorithm));
    }
    // Read the line just rendered with the parser that will read it back out of
    // the file, rather than parsing the key a second way here. Two readers of
    // one line is two answers about what is enrolled.
    let mut mine = read_back(&line).ok_or_else(|| {
        tracing::error!("a rendered line did not parse back as an entry");
        DomainError::OperationFailed
    })?;
    mine.account = local_account();

    let now = now_millis();
    let said_model = farcooler_store::device_added_by::clean_model(&request.model);
    let sessions = svc.sessions().clone();
    let store = svc.store.clone();
    // A line this call writes for the runner's owner is bound to them, and an
    // owner's device is one that no member's device and no Add Teammate made
    // (ov-856): the enroller is the owner's own device or this runner's socket.
    let member_enrolls = by_member.is_some();
    // The new device's step-up key (ov-856, B3): trusted from this write only
    // when a device that stepped up for this enroll asked, with its own
    // trusted key, and the device is its own person's. Every other key is a
    // proposal, and waits for an approval with someone present: the runner's
    // socket's too, since the process walk is all it knows of its caller
    // (ov-980).
    let step_key = request.step_up_key.clone().map(|key| {
        let trusted = caller.as_ref().is_some_and(|c| c.session.client_id().is_some() && c.stepped_up.is_some() && !request.for_teammate);
        (key, trusted)
    });
    let owner_binds = by_member.is_none() && !request.for_teammate;
    // And vouched for (ov-974, B1) when the owner's own vouched device stepped
    // up for this enroll: the owner was there, so the new key may sign a
    // cutover grant.
    let vouched_by = caller.as_ref().and_then(|c| c.stepped_up.as_ref())
        .filter(|s| owner_binds && s.method == "client.enroll" && !s.browser && crate::cutover_grant::owners_vouched_device(&store, &s.device))
        .map(|s| s.device.clone());
    let enrolled = blocking(move || {
        held();
        let bind = std::cell::Cell::new(None);
        // Read and write under ONE lock hold. Two enrollments landing in the same
        // instant used to each rebuild the block from a snapshot taken before the
        // other's write, and the loser's key was silently gone — a device
        // Settings says is enrolled and that cannot connect. A Mac is two
        // enrollments of one client id, so the window was reachable from the
        // product's ordinary path, not only in theory. See `fence::update`.
        let out = fence::update_then(&path, fence::AUTHORIZED_KEYS, fence::Placement::Last, |entries| {
            // First, before either answer: a revoke marks under this lock,
            // so one that got here first is seen (ov-826). Refused as a
            // closed session's request is, and nothing is written or admitted.
            if caller.as_ref().is_some_and(|c| c.session.revoked_since_open()) {
                tracing::warn!(client = %mine.client_id, "refused an enroll from a session whose device was revoked while it ran");
                return Err(Refusal(DomainError::AuthRequired));
            }
            // And what the caller was when it was decided is still what it is:
            // an access, a cap or a binding changed since is `access_changed`
            // (ov-856, S2).
            if let Some(c) = caller.as_ref() {
                c.recheck(&store).map_err(Refusal)?;
            }
            // Less any session key whose passkey's line is gone, which must
            // not stand for the device being enrolled (ov-1899).
            let entries = session_keys::without_orphans(attributed(entries));
            // Either identity already being present is "already enrolled".
            //
            // The FINGERPRINT, whatever shape either line has, because a key
            // already in the file can already log in — including as a foreign
            // line somebody added by hand, where sshd matches their unrestricted
            // line first and ours would be dead weight granting nothing while the
            // device got a shell. **One key, one line, for the same reason:** sshd
            // takes the first line whose key matches, so the same key written both
            // plain and restricted would make "does this device get a shell" a
            // question about line order in a text file. A Mac's two keys are two
            // different keys.
            //
            // The CLIENT ID only within the same shape, because two lines naming
            // one device in one shape leave the daemon unable to say which of them
            // a session arrived on and every audit answer after that is a guess —
            // while two lines naming one device in DIFFERENT shapes is exactly
            // what a Mac is, and refusing that (as an earlier version of this
            // check did) is refusing the second key it needs.
            //
            // Under the lock now, so a device that raced past this check a
            // microsecond ago is a device this check can see.
            if let Some(existing) = entries.iter().find(|e| {
                (!e.fingerprint.is_empty() && e.fingerprint == mine.fingerprint)
                    || (!e.client_id.is_empty()
                        && e.client_id == mine.client_id
                        && e.shell_access == mine.shell_access)
            }) {
                // The grant it HAS, not the one that was asked for, and nothing is
                // written — `Change::Leave` rather than a rewrite of what was just
                // read, which would take a fresh backup over the one copy of the
                // file from before the last real change. Answering with the
                // requested scope would tell a person their phone is read-only
                // while the file still says control, and rewriting the line to
                // match would let a second ceremony silently widen an existing
                // device's access.
                return Ok((
                    fence::Change::Leave,
                    ClientEnrollResult { client: Some(wire::enrolled_client(existing, 0)), already_enrolled: true },
                ));
            }

            // Who may add another line, and how many, decided where the
            // write is, so two enrolls can't both count under the limit.
            let has_line = entries.iter().any(|e| !e.client_id.is_empty() && e.client_id == mine.client_id);
            added::may_add(&store, &sessions, caller.as_ref(), &mine.client_id, has_line).map_err(Refusal)?;
            // A bind is insert-only (ov-856, S5): a new line under an id with
            // any row left (a binding, a cap, a key, a mark) is refused, even
            // from the socket, so it can't inherit an earlier person or key.
            // A Mac's second key, in the other shape, is the same device.
            let fresh_key_a = !mine.shell_access && !entries.iter().any(|e| !e.client_id.is_empty() && e.client_id == mine.client_id && !e.shell_access);
            let leftover = match member_enrolls {
                // A member's enroll supersedes the older marks itself.
                true => store.device_has_access_rows(&mine.client_id),
                false => store.device_has_rows(&mine.client_id),
            };
            if (!has_line || fresh_key_a) && leftover.map_err(Refusal)? {
                tracing::warn!(client = %mine.client_id, "refused: an enrollment under an id that still has rows");
                return Err(Refusal(DomainError::Conflict { what: "device_taken" }));
            }
            bind.set((owner_binds && fresh_key_a).then_some(mine.scope));
            if let Some(mark) = by_member {
                if entries.iter().any(|e| !e.client_id.is_empty() && e.client_id == mine.client_id) {
                    return Err(Refusal(DomainError::Conflict { what: "device_taken" }));
                }
                mark(&mine.client_id).map_err(Refusal)?;
            }
            // Before the write, so no line is ever without its enroller; one
            // that can't be recorded is refused (ov-838).
            store.record_added_by(&mine.client_id, caller.as_ref().and_then(|c| c.session.client_id()).unwrap_or("")).map_err(Refusal)?;
            store.record_paired_via(&mine.client_id, Caller::paired_via(caller.as_ref())).map_err(Refusal)?;
            // Key A's call says it; Key B's, with none, leaves what Key A said (ov-989).
            if !said_model.is_empty() {
                store.record_device_model(&mine.client_id, &said_model).map_err(Refusal)?;
            }
            let (mut ours, foreign) = sorted(&entries);
            ours.push(line);
            Ok((
                fence::Change::Write { entries: ours, foreign },
                ClientEnrollResult {
                    // The only moment this runner can honestly stamp a time: the
                    // file records none, so every later read of this entry
                    // reports 0.
                    client: Some(wire::enrolled_client(&mine, now)),
                    already_enrolled: false,
                },
            ))
        }, |done| {
            // The owner's positive binding, once the line has landed: a line
            // with no row reads as the owner's anyway, while a row with no
            // line would keep the id taken.
            match (bind.get(), done.already_enrolled) {
                (Some(scope), false) if store.access_migrated()? => {
                    store.bind_owner_device(&mine.client_id, crate::person_access::owner_cap(scope)).map_err(Refusal)?
                }
                _ => {}
            }
            // And its step-up key, after the bind (the bind refuses an id
            // with any row left, a key's included).
            match (&step_key, done.already_enrolled) {
                (Some((key, trusted)), false) => {
                    store.put_step_up_key(&mine.client_id, &key.alg, &key.public_key, *trusted, now).map_err(Refusal)?;
                    match &vouched_by {
                        Some(by) if *trusted => store.vouch_step_up_key(&mine.client_id, by).map_err(Refusal),
                        _ => Ok(()),
                    }
                }
                _ => Ok(()),
            }
        })?;
        // A real enrollment of this id: a device revoked earlier is served
        // again (ov-820 review S4). Only once the write has landed, so a
        // write that failed leaves the revoke's mark where it was.
        if !out.already_enrolled {
            sessions.readmit(&mine.client_id).map_err(Refusal)?;
        }
        Ok(out)
    })
    .await;
    // Every new device is pushed to the owner's phones (ov-1948, the ov-1927
    // review's S-1): only the owner can tell theirs from one a page or a
    // stolen session added.
    if let Ok(ClientEnrollResult { client: Some(added), already_enrolled: false }) = &enrolled {
        crate::push::key_notice::tell_owner(svc, crate::push::key_notice::Added::Device, &added.label, &added.client_id);
    }
    enrolled
}

/// [`revoke`] for many devices at once (ov-783, the released devices'
/// sweep): every line of each of `client_ids` that `still` admits, decided
/// and taken out under one lock hold in ONE write, then each one's sessions
/// closed.
///
/// `still` is asked inside the lock, so a device it no longer admits (bound
/// to a member since the caller listed it) keeps its line. A device with no
/// line is skipped, not refused. Answers with the devices whose lines went;
/// on a failure, no line went and no session was closed.
pub async fn revoke_many(
    svc: &Service,
    client_ids: Vec<String>,
    still: impl Fn(&str) -> bool + Send + 'static,
) -> Result<Vec<String>> {
    let path = svc.authorized_keys().to_path_buf();
    let sessions = svc.sessions().clone();
    let store = svc.store.clone();
    let revoked = blocking(move || {
        fence::update_then(&path, fence::AUTHORIZED_KEYS, fence::Placement::Last, |entries| {
            let entries = attributed(entries);
            // Never an empty id: a foreign line has none (see `revoke`).
            let revoked: Vec<String> = client_ids
                .into_iter()
                .filter(|id| !id.is_empty() && entries.iter().any(|e| e.client_id == *id) && still(id))
                .collect();
            if revoked.is_empty() {
                return Ok((fence::Change::Leave, revoked));
            }
            // Marked under the fence lock, ordered against a re-enrollment's
            // `readmit` (ov-820 review S4).
            for id in &revoked {
                sessions.mark_revoked(id);
            }
            let remaining: Vec<Entry> = entries.into_iter().filter(|e| !revoked.contains(&e.client_id)).collect();
            let (ours, foreign) = sorted(&remaining);
            Ok::<_, Refusal>((fence::Change::Write { entries: ours, foreign }, revoked))
        }, |revoked| revoked.iter().try_for_each(|id| store.clear_device_rows(id)).map_err(Refusal))
    })
    .await?;
    // After the write, for `revoke`'s reason: the file is the authority.
    for device in &revoked {
        let closed = svc.sessions().close(device);
        tracing::info!(client = %device, closed, "revoked a released device and closed its live sessions");
    }
    Ok(revoked)
}

/// Remove a device's lines, close the sessions it was holding, and answer with
/// what is left.
///
/// **Every line under that client id**, which for a Mac is both of its keys —
/// the restricted one and the plain one Zed, git and Terminal use — in one write.
/// That is the whole reason a plain line carries the id in its comment: two
/// calls could half fail and leave a device that is gone from the app and still
/// holds a shell. It is also why the removal copy says the Mac loses SSH access
/// to this runner entirely rather than only its access to Far Cooler.
///
/// The plain line's removal contains NOTHING that is already running. Nothing
/// arrives on it that this daemon can see, so there is no session of ours to
/// close, and a shell that is already open stays open — and can put both lines
/// back. That is stated rather than hidden: revoke, then audit the runner.
///
/// **In that order, and the order is the point.** sshd reads `authorized_keys`
/// at authentication and never again, so deleting the line stops the next login
/// and does nothing at all to a session the device already holds. Answering
/// before those are closed would report a containment that had not happened,
/// to somebody who is going to act on the answer.
///
/// **What this contains:** every connection this daemon is serving that carries
/// the revoked client id — the device's control connection, and any relayed
/// stdio session piped into this daemon, since those arrive on this socket like
/// any other. When the daemon closes one, the relay's copy loop reaches EOF and
/// the `farcoolerd --stdio` process that sshd launched exits with it, which ends
/// the ssh session too.
///
/// **What it does not:** anything this daemon is not serving. A daemon in
/// another `FARCOOLER_HOME` has its own registry, and a multiplexed ssh master
/// is a client-side object on the device's own machine that no runner can
/// reach — it can keep opening channels for `ControlPersist` seconds, and each
/// new channel runs the forced command again with the same `--client`. That is
/// why `crates/cli/src/remote.rs` disables `ControlMaster` when an identity is
/// named: the containment a runner can offer is per connection, so the
/// connections must not be shared.
pub async fn revoke(svc: &Service, request: &ClientRevoke) -> Result<ClientList> {
    revoke_keeping(svc, request, |_| Ok(true)).await
}

/// [`revoke`], for `targets` (the device, and with `with_added` what it
/// added, ov-838) decided under the fence lock, and the store's leftovers
/// about each cleared with its line (`Store::clear_device_rows`).
async fn revoke_targets(
    svc: &Service,
    request: &ClientRevoke,
    guard: Guard,
    held: impl FnOnce() + Send + 'static,
    targets: impl FnOnce(&[Entry]) -> std::result::Result<Vec<String>, Refusal> + Send + 'static,
) -> Result<ClientList> {
    let path = svc.authorized_keys().to_path_buf();
    let client_id = request.client_id.clone();
    // A foreign line has no client id, so an empty one must not match all of
    // them and delete keys Far Cooler never wrote.
    if client_id.is_empty() {
        return Err(DomainError::InvalidArgument { what: "client_id" });
    }
    let closing_id = client_id.clone();
    let sessions = svc.sessions().clone();
    let store = svc.store.clone();
    let (remaining, gone) = blocking(move || {
        held();
        // Read and write under one lock hold, so that a revocation cannot rebuild
        // the block from a snapshot taken before a concurrent enrollment landed
        // and put the enrolled key back. See `fence::update`.
        let gone = fence::update_then(
            &path,
            fence::AUTHORIZED_KEYS,
            fence::Placement::Last,
            |entries| {
                // Whether the caller is still who they were, and may take this
                // device, decided where the write is (ov-856, S2).
                guard(&store).map_err(Refusal)?;
                let entries = attributed(entries);
                // NOT_FOUND rather than a cheerful success. "Revoked" from a runner
                // that revoked nothing is the one answer a person must never be given
                // about a device they are trying to cut off. Decided in here, and
                // `Refusal` is what carries it out — the file is not touched.
                if !entries.iter().any(|e| e.client_id == client_id) {
                    return Err(Refusal(DomainError::NotFound));
                }
                // The device, and what it added when asked (ov-838): each
                // with a line, decided under this lock.
                let gone = targets(&entries)?;
                // Marked under the fence lock (ov-820 review S4), as in `revoke_many`.
                for id in &gone {
                    sessions.mark_revoked(id);
                }
                let remaining: Vec<Entry> =
                    entries.into_iter().filter(|e| !gone.contains(&e.client_id)).collect();
                let (ours, foreign) = sorted(&remaining);
                Ok((fence::Change::Write { entries: ours, foreign }, gone))
            },
            // Every row about each device goes with its line, in the same hold
            // and only once the line is gone (ov-856, S5): a later enroll of
            // the id inherits no person, cap or key.
            |gone| gone.iter().try_for_each(|id| store.clear_device_rows(id)).map_err(Refusal),
        )?;
        // Read back rather than answering with what was just computed, the same
        // way a settings write does: what the file now says is the only claim
        // worth making about who may log in.
        //
        // Outside the lock on purpose, and not the hazard the lock is there for:
        // this is a report, not a decision. Nothing is rebuilt from it, so an
        // enrollment that lands between the write and this read shows up in the
        // answer — which is the file being the authority, not a lost update.
        Ok((listing(&read(&path)?), gone))
    })
    .await?;
    let remaining = added::with_added_by(svc, remaining);

    // Then the sessions, and only then the answer.
    //
    // After the write rather than before it, so a close that raced a failed
    // write could not have cut a device off while leaving its key in place —
    // the file is the authority, and it is made to say so first.
    //
    // Synchronous and complete when it returns: closing a session is a flag the
    // connection's next poll reads, not a request to something that might get
    // round to it.
    for device in &gone {
        let closed = svc.sessions().close(device);
        tracing::info!(client = %device, asked = %closing_id, closed, "revoked a device and closed its live sessions");
    }

    Ok(remaining)
}

/// This runner's fence, for the calls that only report it.
///
/// `list`, and `revoke`'s read-back — never the read half of a read-modify-write.
/// That one goes through `fence::update`, which does its reading inside the
/// writer's lock: reading here and writing afterwards is what used to let two
/// enrollments in the same instant each rebuild the block from a snapshot taken
/// before the other's write, losing the loser's key and with it a device's access.
fn read(path: &std::path::Path) -> std::result::Result<Vec<Entry>, FenceError> {
    Ok(attributed(&fence::read(path, fence::AUTHORIZED_KEYS)?))
}

/// Each line marked with the account whose file it was read from.
///
/// Done HERE because `fence` cannot do it: nothing in an `authorized_keys` line
/// names the account it grants — the file's location is what does — so the caller
/// that opened the file is the only one that knows. Which is also why the entries
/// `fence::update` hands a closure arrive without it, and every closure that
/// reports one puts it on first.
pub(crate) fn attributed(entries: &[Entry]) -> Vec<Entry> {
    let account = local_account();
    entries
        .iter()
        .map(|entry| Entry { account: account.clone(), ..entry.clone() })
        .collect()
}

/// The fingerprint of the key `client_id`'s Far Cooler line enrolls, the one a
/// connection under that id authenticated with (ov-818): its restricted line,
/// never a Mac's plain Key B. `None` when it has none, or the file can't be read.
pub async fn key_of(svc: &Service, client_id: &str) -> Option<String> {
    if client_id.is_empty() {
        return None;
    }
    let path = svc.authorized_keys().to_path_buf();
    let id = client_id.to_string();
    let entries = blocking(move || read(&path).map_err(Refusal::from)).await.ok()?;
    entries
        .into_iter()
        .find(|e| e.client_id == id && !e.shell_access && !fence::is_session_key_line(e) && !e.fingerprint.is_empty())
        .map(|e| e.fingerprint)
}

fn listing(entries: &[Entry]) -> ClientList {
    ClientList { items: session_keys::listed(entries, now_millis() / 1000, |entry| wire::enrolled_client(entry, 0)) }
}

/// The local account this daemon runs as, which is whose file it writes.
///
/// From the environment rather than `getpwuid`, because the answer is only ever
/// shown beside a key in a list — an empty one costs a person nothing, and the
/// unsafe call to avoid it would be the only one in this module.
fn local_account() -> Option<String> {
    std::env::var("USER")
        .or_else(|_| std::env::var("LOGNAME"))
        .ok()
        .filter(|name| !name.is_empty())
}

/// Our lines and the ones we did not write, as `fence::write` wants them.
///
/// Foreign lines are carried through verbatim rather than dropped: dropping one
/// would delete a key somebody added by hand inside our block.
pub(crate) fn sorted(entries: &[Entry]) -> (Vec<String>, Vec<String>) {
    let (ours, foreign): (Vec<&Entry>, Vec<&Entry>) =
        entries.iter().partition(|e| !e.client_id.is_empty());
    (
        ours.into_iter().map(|e| e.line.clone()).collect(),
        foreign.into_iter().map(|e| e.line.clone()).collect(),
    )
}

/// One rendered line, as the parser reads it.
fn read_back(line: &str) -> Option<Entry> {
    let text = format!("{}\n{line}\n{}\n", fence::BEGIN, fence::END);
    fence::parse(&text).ok()?.into_iter().next()
}

/// Why a key was not enrolled, as a code a client already knows.
///
/// `Rejected` carries no payload by design, and this keeps it that way: the
/// `what` is a constant from this build, never a word from the request. The
/// parser's own message — built from bytes off the wire — went to the daemon
/// log inside `render` and stops there, because this string is rendered in
/// Settings.
fn refused(rejected: Rejected) -> DomainError {
    tracing::debug!(%rejected, "a key was refused enrollment");
    DomainError::InvalidArgument {
        what: match rejected {
            Rejected::MultiLine | Rejected::Unparseable => "public_key",
            Rejected::Algorithm => "public_key algorithm",
            Rejected::ClientId => "client_id",
            // For `ShellScope` the field that disagrees with `shell_access` is
            // `scope`, and naming it is what says which of the two to change.
            Rejected::Unscoped | Rejected::ShellScope => "scope",
        },
    }
}

/// Whether `public_key` is fine to enroll on this runner as far as its sshd
/// goes: anything but a passkey, or a passkey while `passkey_keys` is offered.
/// Only ever asked after `fence::render` accepted the key.
fn passkey_takes(public_key: &str) -> bool {
    let passkey = ssh_key::PublicKey::from_openssh(public_key)
        .is_ok_and(|key| key.algorithm() == ssh_key::Algorithm::SkEcdsaSha2NistP256);
    !passkey || farcooler_protocol::capability::offered(farcooler_protocol::capability::PASSKEY_KEYS)
}

/// A refusal on its way out of the blocking closure.
///
/// A newtype only so `?` can carry both a `FenceError` and a `DomainError`.
/// `DomainError` lives in `core`, which knows nothing about `authorized_keys`
/// and should not: an error type with a variant per file this daemon touches
/// would be a domain vocabulary defined by its plumbing.
pub(crate) struct Refusal(pub(crate) DomainError);

impl From<DomainError> for Refusal {
    fn from(error: DomainError) -> Self {
        Refusal(error)
    }
}

/// A fence failure, as something a screen can say.
///
/// Never the underlying `io::Error`, and never the parser's account of the
/// damage. "Permission denied (os error 13)" tells a person nothing about which
/// file or what to do; the one thing they need to know is that nothing was
/// changed, and every one of these leaves the file exactly as it was.
impl From<FenceError> for Refusal {
    fn from(error: FenceError) -> Self {
        match &error {
            FenceError::Damaged(why) => {
                tracing::warn!(%why, "the fence in authorized_keys is damaged");
            }
            e => tracing::warn!(error = %e, "the fence could not be read or written"),
        }
        Refusal(DomainError::OperationFailed)
    }
}

/// Run the file work off the runtime.
///
/// The closure answers in `Refusal` so `?` works on both error types inside it;
/// callers all speak `DomainError`.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> std::result::Result<T, Refusal> + Send + 'static,
) -> Result<T> {
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(Refusal(error))) => Err(error),
        Err(e) => {
            tracing::warn!(error = %e, "the fence task did not finish");
            Err(DomainError::OperationFailed)
        }
    }
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod in_flight_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(client_id: &str, line: &str) -> Entry {
        Entry {
            fingerprint: "SHA256:whatever".into(),
            client_id: client_id.into(),
            scope: Scope::Read,
            label: "farcooler-phone-aaaaaaaa".into(),
            account: None,
            line: line.into(),
            shell_access: false,
        }
    }

    #[test]
    fn every_rejection_names_a_field_and_nothing_else() {
        // The whole point of `Rejected` having no payload: what reaches a
        // screen is chosen here, from constants, and can never be assembled out
        // of the bytes that were rejected.
        for rejected in [
            Rejected::MultiLine,
            Rejected::Algorithm,
            Rejected::Unparseable,
            Rejected::ClientId,
            Rejected::Unscoped,
            Rejected::ShellScope,
        ] {
            let DomainError::InvalidArgument { what } = refused(rejected) else {
                panic!("{rejected:?} did not map to an invalid argument");
            };
            assert!(
                ["public_key", "public_key algorithm", "client_id", "scope"]
                    .contains(&what),
                "{rejected:?} named {what}, which is not a field of the request"
            );
        }
    }

    #[test]
    fn a_rendered_line_reads_back_as_the_entry_it_describes() {
        // What `enroll` relies on to know the fingerprint it just wrote. If this
        // stopped holding, an enrollment would report a device it could not
        // find again.
        let key = "ssh-ed25519 \
                   AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA x";
        let line = fence::render(key, "iPhone", "c1", Scope::Control, fence::Grant::FarCooler)
            .expect("render");
        let entry = read_back(&line).expect("read back");
        assert_eq!(entry.client_id, "c1");
        assert_eq!(entry.scope, Scope::Control);
        assert!(!entry.shell_access);
        assert!(entry.fingerprint.starts_with("SHA256:"));
    }

    /// Key B is MANAGED, which is the whole reason it is enrolled here at all.
    ///
    /// A plain line looks exactly like a key somebody added by hand, and those
    /// are carried through verbatim and never revoked. If this stopped holding,
    /// `client.list` would report a Mac's shell key as a stranger's and
    /// `client.revoke` would leave it behind — which is the shell key getting
    /// added by hand and belonging to nobody, the thing this replaces.
    #[test]
    fn a_plain_line_of_ours_is_managed_rather_than_mistaken_for_a_strangers() {
        let key = "ssh-ed25519 \
                   AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA x";
        let line =
            fence::render(key, "MacBook Air", "mac-1", Scope::HostAdmin, fence::Grant::Shell)
                .expect("render");
        let entry = read_back(&line).expect("read back");
        assert_eq!(entry.client_id, "mac-1");
        assert!(entry.shell_access);
        let (ours, foreign) = sorted(&[entry]);
        assert_eq!(ours, vec![line]);
        assert!(foreign.is_empty(), "a plain line of ours was treated as a stranger's");
    }

    #[test]
    fn a_line_we_did_not_write_is_kept_apart_from_ours() {
        let ours = entry("c1", "restrict,command=\"x\" ssh-ed25519 AAAA farcooler-phone-aaaaaaaa");
        let theirs = entry("", "ssh-ed25519 BBBB me@laptop");
        let (mine, foreign) = sorted(&[ours.clone(), theirs.clone()]);
        assert_eq!(mine, vec![ours.line]);
        // Not an ordering detail: `fence::write` deletes everything in the block
        // that it is not handed, so a foreign line that failed to arrive in this
        // half is a key somebody added by hand and lost.
        assert_eq!(foreign, vec![theirs.line]);
    }
}
