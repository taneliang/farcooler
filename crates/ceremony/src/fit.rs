//! Fitting a reply into its code by giving things up in order, never by
//! refusing first (ov-485 H1).
//!
//! A reply that grants every runner through the relay with its address beside
//! it costs about 255 bytes a runner, so [`super::BUDGET`] holds six. A fleet
//! that doesn't fit that way degrades:
//!
//! 1. Why a runner is pending goes first (ov-828).
//! 2. Then alternatives, in the order the runners are listed, which on every
//!    app is the order they were added: the oldest-paired runner loses its
//!    address beside the relay first. It still has the relay.
//! 3. Then a relayed runner with an address goes as that address alone,
//!    furthest-reaching first ([`reaches`]: public, then tailnet, then
//!    LAN-only), each group in list order, and is reported
//!    ([`Fitted::address_only`]) so no app grants one silently (ov-485 N1).
//!    An address's record is larger than the relay's, so this step never
//!    makes a reply fit that step 2 left too large; it is the last resort a
//!    smaller route would need.
//! 4. A reply that still doesn't fit is refused.
//!
//! A reply of addresses alone, as the runners were picked, is what a native
//! device is granted after the writes too. So an app calls the reply ONCE
//! BEFORE it writes anything, with the runners as picked: a refusal there is
//! the only refusal the reply after the writes can give, and it comes before
//! a key reaches any `authorized_keys`.

use super::{CeremonyError, Manifest, Offer, Reach, RunnerEntry, manifest, manifest_fits};

/// A reply that fits, and the runners it had to give the relay up for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fitted {
    pub manifest: Manifest,
    /// The ids of runners granted through the relay that go as their address
    /// alone. Every app names these to the person (ov-485 N1).
    pub address_only: Vec<String>,
}

/// The reply for `runners`, degraded as the module says until it fits.
pub fn fit_manifest(
    offer: &Offer,
    runners: Vec<RunnerEntry>,
    budget_bytes: usize,
) -> Result<Fitted, CeremonyError> {
    fit_manifest_from(offer, runners, None, budget_bytes)
}

/// [`fit_manifest`] for a reply that names whose runners these are
/// ([`Manifest::granted_by`]): a teammate's (ov-525). The name is never
/// given up to make room, since it's what the teammate's device confirms
/// against; it costs what it costs, like a long label.
pub fn fit_manifest_from(
    offer: &Offer,
    runners: Vec<RunnerEntry>,
    granted_by: Option<&str>,
    budget_bytes: usize,
) -> Result<Fitted, CeremonyError> {
    let mut reply = manifest(offer, runners);
    reply.granted_by = granted_by.map(str::to_string);
    let fitted = |reply: &Manifest, address_only: &[String]| Fitted {
        manifest: reply.clone(),
        address_only: address_only.to_vec(),
    };
    if manifest_fits(&reply, budget_bytes) {
        return Ok(fitted(&reply, &[]));
    }
    // Why a runner is pending goes first (ov-828): the grant is the same
    // without it, and the reply after the writes must fit wherever the one
    // measured before them did.
    let mut said_why = false;
    for runner in &mut reply.runners {
        said_why |= runner.pending_why.take().is_some();
    }
    if said_why && manifest_fits(&reply, budget_bytes) {
        return Ok(fitted(&reply, &[]));
    }
    let original = reply.runners.clone();
    for i in 0..original.len() {
        if reply.runners[i].alternative.take().is_some() && manifest_fits(&reply, budget_bytes) {
            return Ok(fitted(&reply, &[]));
        }
    }
    let mut order: Vec<(usize, &str)> = original
        .iter()
        .enumerate()
        .filter_map(|(i, runner)| match (&runner.reach, &runner.alternative) {
            (Reach::Relay, Some(Reach::Direct { host, .. })) => Some((i, host.as_str())),
            _ => None,
        })
        .collect();
    // Stable: list order within each group.
    order.sort_by_key(|(_, host)| reaches(host));
    let mut address_only = Vec::new();
    for (i, _) in order {
        reply.runners[i].reach = original[i].alternative.clone().expect("filtered on Some");
        address_only.push(original[i].id.clone());
        if manifest_fits(&reply, budget_bytes) {
            return Ok(fitted(&reply, &address_only));
        }
    }
    Err(CeremonyError::TooLarge)
}

/// How far an address is likely to answer, judged from its shape alone: what
/// a device away from home can still reach. Ordered best first, so the
/// runners whose address reaches furthest give up the relay first (ov-530
/// R2-2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Reaches {
    /// A public name or address: answers from any network.
    Anywhere,
    /// A Tailscale address (100.64/10, `fd7a:115c:a1e0::/48`, `*.ts.net`):
    /// answers only from a device on the same tailnet. It is also
    /// carrier-grade NAT space, which nobody outside can reach, so it ranks
    /// below a public address and above a LAN one.
    Tailnet,
    /// Only on the network it was written on.
    Lan,
}

/// [`Reaches`] for `host`.
///
/// - A name is `Anywhere` unless it has no dot, or ends in `.local`, `.lan`,
///   `.home`, `.internal`, `.localdomain` or `.home.arpa` (`Lan`), or ends in
///   `.ts.net` (`Tailnet`).
/// - An IPv4 literal is `Lan` when private (10/8, 172.16/12, 192.168/16),
///   loopback, link-local or unspecified, `Tailnet` in 100.64/10, else
///   `Anywhere`.
/// - An IPv6 literal is `Lan` when loopback, link-local (`fe80::/10`) or
///   unique-local (`fc00::/7`), except Tailscale's `fd7a:115c:a1e0::/48`,
///   which is `Tailnet`; else `Anywhere`.
/// - An IPv4-mapped literal (`::ffff:a.b.c.d`) is judged as the IPv4 address
///   it carries, so `::ffff:192.168.1.5` is `Lan`, not `Anywhere`.
pub fn reaches(host: &str) -> Reaches {
    let v4 = |ip: std::net::Ipv4Addr| {
        let octets = ip.octets();
        if ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() {
            Reaches::Lan
        } else if octets[0] == 100 && octets[1] & 0xc0 == 64 {
            Reaches::Tailnet
        } else {
            Reaches::Anywhere
        }
    };
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return v4(ip);
    }
    if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
        if let Some(mapped) = ip.to_ipv4_mapped() {
            return v4(mapped);
        }
        let segments = ip.segments();
        let first = segments[0];
        if segments[..3] == [0xfd7a, 0x115c, 0xa1e0] {
            return Reaches::Tailnet;
        }
        let lan = ip.is_loopback() || ip.is_unspecified() || first & 0xffc0 == 0xfe80 || first & 0xfe00 == 0xfc00;
        return if lan { Reaches::Lan } else { Reaches::Anywhere };
    }
    let name = host.trim_end_matches('.').to_ascii_lowercase();
    if name.ends_with(".ts.net") {
        return Reaches::Tailnet;
    }
    let lan = [".local", ".lan", ".home", ".internal", ".localdomain", ".home.arpa"];
    if name.contains('.') && !lan.iter().any(|suffix| name.ends_with(suffix)) {
        Reaches::Anywhere
    } else {
        Reaches::Lan
    }
}

#[cfg(test)]
mod tests {
    use super::super::{BUDGET, accept_manifest, encode_manifest, offer};
    use super::*;

    const KEY_A: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB1iLbeqDzK4CDeUC3t+ffVPDI9Gk+sBwIZqJZW1NfS5 device-a";
    /// A browser's passkey: only a browser may be granted the relay.
    const PASSKEY: &str = "sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20AAAAIbmlzdHAyNTYAAABBBGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfUAAAAYYXBwLmNhbmFyeS5mYXJjb29sZXIuY29t farcooler-web";

    fn a_browser() -> Offer {
        offer("Chrome on Mac", "acct_1", PASSKEY, None)
    }

    fn runner(i: usize, reach: Reach, alternative: Option<Reach>) -> RunnerEntry {
        RunnerEntry {
            id: format!("0198f0c3-0000-7000-8000-0000000000{i:02}"),
            label: format!("r{i}"),
            alias: format!("r{i}"),
            user: "you".into(),
            host_key: "SHA256:iDqoxaySm9gzxtvLrNXXpM5PimPLeBknaaNj0Rg7vz4".into(),
            reach,
            alternative,
            pending: false,
            pending_why: None,
        }
    }

    fn address(i: usize) -> Reach {
        Reach::Direct { host: format!("r{i}.tail-1234.ts.net"), port: 22 }
    }

    fn relayed(i: usize) -> RunnerEntry {
        runner(i, Reach::Relay, Some(address(i)))
    }

    /// The size of the reply for `runners` with nothing given up.
    fn size(device: &Offer, runners: Vec<RunnerEntry>) -> usize {
        encode_manifest(&manifest(device, runners)).len()
    }

    /// Seven runners, every one granted the relay with its address beside
    /// it: the reply the device takes keeps every runner.
    #[test]
    fn a_fleet_of_seven_relayed_runners_still_pairs() {
        let device = a_browser();
        let reply = fit_manifest(&device, (0..7).map(relayed).collect(), BUDGET).expect("fits").manifest;
        assert_eq!(reply.runners.len(), 7, "a runner was dropped");
        assert!(manifest_fits(&reply, BUDGET));
        accept_manifest(&encode_manifest(&reply), &device, false).expect("the device takes it");
    }

    /// Alternatives go before anything else, oldest first, and a reply that
    /// fits keeps everything. The budget is the whole reply less one byte, so
    /// giving up the first alternative is enough.
    #[test]
    fn alternatives_go_first_oldest_first() {
        let device = a_browser();
        let whole = size(&device, (0..4).map(relayed).collect());
        let kept = fit_manifest(&device, (0..4).map(relayed).collect(), whole).unwrap().manifest;
        assert!(kept.runners.iter().all(|r| r.alternative.is_some()), "dropped what fitted");

        let four = fit_manifest(&device, (0..4).map(relayed).collect(), whole - 1).unwrap();
        assert!(four.manifest.runners.iter().all(|r| r.reach == Reach::Relay), "a runner lost the relay");
        assert!(four.manifest.runners[0].alternative.is_none(), "the oldest kept its address beside");
        assert!(four.manifest.runners[1..].iter().all(|r| r.alternative.is_some()), "gave up more than it had to");
        assert!(four.address_only.is_empty());
    }

    /// A relayed runner is never traded for its address to make room: the
    /// relay's record is the smaller of the two, so once every alternative is
    /// gone a reply that still doesn't fit is refused, with nothing
    /// downgraded on the way.
    #[test]
    fn a_reply_with_every_alternative_gone_that_still_doesnt_fit_is_refused() {
        let device = a_browser();
        let bare = size(&device, (0..4).map(|i| runner(i, Reach::Relay, None)).collect());
        let fitted = fit_manifest(&device, (0..4).map(relayed).collect(), bare).unwrap();
        assert!(fitted.manifest.runners.iter().all(|r| r.reach == Reach::Relay && r.alternative.is_none()));
        assert!(fitted.address_only.is_empty());
        assert_eq!(fit_manifest(&device, (0..4).map(relayed).collect(), bare - 1), Err(CeremonyError::TooLarge));
    }

    /// The table (ov-530 R2-2): public, tailnet, LAN, and IPv4-mapped IPv6
    /// judged as the IPv4 address inside.
    #[test]
    fn how_far_each_address_reaches() {
        use Reaches::{Anywhere, Lan, Tailnet};
        let table = [
            ("box.example.com", Anywhere),
            ("8.8.8.8", Anywhere),
            ("2606:4700::1111", Anywhere),
            ("::ffff:8.8.8.8", Anywhere),
            ("cosmo.tail23af.ts.net", Tailnet),
            ("COSMO.TAIL23AF.TS.NET.", Tailnet),
            ("100.64.0.1", Tailnet),
            ("100.101.102.103", Tailnet),
            ("100.127.255.254", Tailnet),
            ("fd7a:115c:a1e0::1", Tailnet),
            ("::ffff:100.101.102.103", Tailnet),
            ("100.64.0.0", Tailnet),
            ("100.63.255.255", Anywhere),
            ("100.128.0.0", Anywhere),
            ("100.128.0.1", Anywhere),
            ("evil-ts.net", Anywhere),
            ("cosmo.local", Lan),
            ("cosmo", Lan),
            ("nas.lan", Lan),
            ("box.home.arpa", Lan),
            ("192.168.1.180", Lan),
            ("10.0.0.4", Lan),
            ("172.20.1.1", Lan),
            ("127.0.0.1", Lan),
            ("169.254.1.1", Lan),
            ("fe80::1", Lan),
            ("fd12::1", Lan),
            ("::1", Lan),
            ("::ffff:192.168.1.5", Lan),
            ("::ffff:10.0.0.4", Lan),
            ("::ffff:127.0.0.1", Lan),
        ];
        for (host, expected) in table {
            assert_eq!(reaches(host), expected, "{host}");
        }
        assert!(Anywhere < Tailnet && Tailnet < Lan, "the order is the fallback order");
    }

    /// The reply with the runners as picked, before any writes, refuses only
    /// what the reply after them would refuse. Eight addresses don't fit;
    /// seven do.
    #[test]
    fn the_check_before_the_writes_is_the_address_only_reply() {
        let device = offer("iPhone", "acct_1", KEY_A, None);
        let picked = |n: usize| (0..n).map(|i| runner(i, address(i), None)).collect::<Vec<_>>();
        assert!(fit_manifest(&device, picked(7), BUDGET).is_ok());
        assert!(matches!(fit_manifest(&device, picked(8), BUDGET), Err(CeremonyError::TooLarge)));
    }

    /// Why a runner is pending travels when it fits, and is given up first
    /// when it doesn't, before any runner's route (ov-828): a reply measured
    /// before the writes, with no reasons, still fits after them.
    #[test]
    fn a_pending_reason_travels_and_is_given_up_first() {
        let device = a_browser();
        let pending = |i: usize| RunnerEntry { pending: true, pending_why: Some("not_allowed".into()), ..relayed(i) };
        let one = fit_manifest(&device, vec![pending(0)], BUDGET).unwrap().manifest;
        assert!(encode_manifest(&one).contains(r#""pending_why":"not_allowed""#));
        let taken = accept_manifest(&encode_manifest(&one), &device, false).unwrap();
        assert_eq!(taken.runners[0].pending_why.as_deref(), Some("not_allowed"));

        let measured = fit_manifest(&device, (0..3).map(relayed).collect(), BUDGET).unwrap().manifest;
        let room = encode_manifest(&measured).len();
        let written = fit_manifest(&device, (0..3).map(pending).collect(), room).unwrap();
        assert!(written.manifest.runners.iter().all(|r| r.pending_why.is_none()), "kept a reason over budget");
        assert!(written.manifest.runners.iter().all(|r| r.alternative.is_some()), "gave up a route for a reason");
        assert!(written.address_only.is_empty());
    }
}
