//! Whose a `farcooler web` client is (ov-2186).
//!
//! A token says a client was given it, not that it is the owner's browser, and a session is the owner's whole: it reaches
//! the daemon as the bridge, outside every view. So a client on this computer that runs in an engine step's view is
//! refused whatever it holds, as the daemon's own socket refuses it (`step_caller`, ov-2140).
//!
//! TCP names no process, so it is found: the client's end of the connection in `/proc/net/tcp` and `tcp6`, then each
//! process that holds that socket. It is admitted only if one of this user's processes is seen to hold it and none of
//! those is in a view. A step can hide its socket from that look (in flight in a message to itself), and every process
//! in a view can be read from outside it, so "none seen" is refused.
//!
//! **What this also refuses**, since it is another user namespace or unreadable: a sandboxed browser with a user
//! namespace of its own (Flatpak's), and `ssh -L` to the bridge (sshd's processes can't be read).
//!
//! macOS has no view.

use std::net::SocketAddr;

/// Whether the client at `client`, connected to the bridge at `server`, is to be refused. `in_a_view` answers for a pid.
pub fn refused(client: SocketAddr, server: SocketAddr, in_a_view: fn(i32) -> bool) -> bool {
    #[cfg(target_os = "linux")]
    return linux::refused(client, server, in_a_view);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (client, server, in_a_view);
        false
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::net::{IpAddr, Ipv6Addr, SocketAddr};

    /// One socket of `/proc/net/tcp`: whose, and which.
    pub(super) struct Row {
        pub uid: u32,
        pub inode: u64,
    }

    pub(super) fn refused(client: SocketAddr, server: SocketAddr, in_a_view: fn(i32) -> bool) -> bool {
        // A read of a table that is changing can pass a row over, so a missing one is looked for again.
        let found = (0..3).find_map(|_| {
            ["/proc/net/tcp", "/proc/net/tcp6"]
                .iter()
                .find_map(|table| row(&std::fs::read_to_string(table).ok()?, client, server))
        });
        let Some(Row { uid, inode }) = found else {
            // No process here holds it. Under WSL's mirrored networking that is the Windows browser; a step's own
            // socket is in the table for as long as it can read an answer.
            return std::env::var_os("WSL_DISTRO_NAME").is_none();
        };
        // Closed already: nothing left to say whose it was.
        if inode == 0 {
            return true;
        }
        // SAFETY: takes nothing and returns this process's user.
        if uid != unsafe { libc::geteuid() } {
            // Another user's, or WSL's own relay. A step runs as this user.
            return false;
        }
        let holders = holders(inode);
        holders.is_empty() || holders.into_iter().any(in_a_view)
    }

    /// The row of `table` for the socket whose own address is `local` and whose other end is `remote`.
    pub(super) fn row(table: &str, local: SocketAddr, remote: SocketAddr) -> Option<Row> {
        table.lines().skip(1).find_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            if address(fields.get(1)?)? != local || address(fields.get(2)?)? != remote {
                return None;
            }
            Some(Row { uid: fields.get(7)?.parse().ok()?, inode: fields.get(9)?.parse().ok()? })
        })
    }

    /// `0100007F:1F90`: each four bytes of the address as the machine holds them, and the port. An IPv4 address a socket
    /// of IPv6 reached is read as the IPv4 one.
    fn address(text: &str) -> Option<SocketAddr> {
        let (ip, port) = text.split_once(':')?;
        let mut bytes = Vec::with_capacity(16);
        for at in (0..ip.len()).step_by(8) {
            bytes.extend(u32::from_str_radix(ip.get(at..at + 8)?, 16).ok()?.to_ne_bytes());
        }
        let ip = match bytes.len() {
            4 => IpAddr::from(<[u8; 4]>::try_from(bytes).ok()?),
            16 => Ipv6Addr::from(<[u8; 16]>::try_from(bytes).ok()?).to_canonical(),
            _ => return None,
        };
        Some(SocketAddr::new(ip, u16::from_str_radix(port, 16).ok()?))
    }

    /// Every process this one can see holding the socket `inode`.
    fn holders(inode: u64) -> Vec<i32> {
        let socket = format!("socket:[{inode}]");
        let holds = |pid: &i32| {
            std::fs::read_dir(format!("/proc/{pid}/fd"))
                .into_iter()
                .flatten()
                .flatten()
                .any(|fd| std::fs::read_link(fd.path()).is_ok_and(|to| to.as_os_str() == socket.as_str()))
        };
        std::fs::read_dir("/proc")
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| entry.file_name().to_str()?.parse().ok())
            .filter(holds)
            .collect()
    }
}

#[cfg(all(test, target_os = "macos"))]
mod mac_tests {
    #[test]
    fn a_mac_has_no_view_to_refuse() {
        let (client, server) = ("127.0.0.1:40000".parse().unwrap(), "127.0.0.1:8080".parse().unwrap());
        assert!(!super::refused(client, server, |_| true));
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::linux::row;

    #[test]
    fn a_client_is_found_in_either_table() {
        let v4 = "  sl  local_address rem_address   st\n   0: 0100007F:9C40 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1000        0 4242 1\n";
        let v6 = "  sl  local_address rem_address   st\n   0: 0000000000000000FFFF00000100007F:9C40 0000000000000000FFFF00000100007F:1F90 01 00000000:00000000 00:00000000 00000000  1000        0 4343 1\n";
        let (client, server) = ("127.0.0.1:40000".parse().unwrap(), "127.0.0.1:8080".parse().unwrap());
        assert_eq!(row(v4, client, server).map(|r| (r.uid, r.inode)), Some((1000, 4242)));
        assert_eq!(row(v6, client, server).map(|r| r.inode), Some(4343), "a step may connect with an IPv6 socket");
        assert!(row(v4, server, client).is_none(), "the bridge's own end isn't the client's");
    }
}
