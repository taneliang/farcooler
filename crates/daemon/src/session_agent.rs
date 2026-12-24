//! The SSH agent of the account's login session, for a runner that launchd started outside it (ov-1633).
//!
//! The app's runner is a job in the `gui/<uid>` domain, and launchd hands every job there the
//! session's `SSH_AUTH_SOCK` (the agent macOS starts on demand, which holds the keys the owner
//! unlocked at login). The standalone runner is a job in the `user/<uid>` domain, so it can
//! run before anyone logs in, and that domain has no such variable. Its git over ssh then
//! signs in with whatever the account's keys allow without an agent, which is not what the
//! app's runner did. So a runner without the variable reads the session's from launchd, each
//! time it is asked: the socket changes at every login, and the runner may have started
//! before one.
//!
//! Linux is the same problem in systemd's words (ov-1659). The runner is a user unit, which gets
//! the user manager's environment and not a login shell's, so it has an `SSH_AUTH_SOCK` only when
//! something put one there: a desktop session's agent (`gcr-ssh-agent`, GNOME Keyring), or
//! OpenSSH's own `ssh-agent.service`. A runner without one asks the manager each time, then looks
//! for those agents' sockets in the user's runtime directory, which lingering keeps after logout.

#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::path::Path;

/// The agent a git call over ssh signs in with: this process's own `SSH_AUTH_SOCK`, else the
/// login session's (`session`).
pub async fn socket() -> Option<String> {
    #[cfg(test)]
    if let Some((own, session)) = FAKE.with(|f| f.borrow().clone()) { return own.or(session); }
    match own() {
        Some(socket) => Some(socket),
        None => tokio::task::spawn_blocking(session).await.ok().flatten(),
    }
}

/// Every agent `socket` could answer with: what is kept from a workflow step, which could push with one (ov-2140).
pub async fn every() -> Vec<String> {
    #[cfg(test)]
    if let Some((own, session)) = FAKE.with(|f| f.borrow().clone()) { return own.into_iter().chain(session).collect(); }
    tokio::task::spawn_blocking(every_now).await.unwrap_or_default()
}
/// `every`, for a caller that may wait on a process.
pub fn every_now() -> Vec<String> { own().into_iter().chain(session()).collect() }

/// For this test thread's `socket` calls: the process's own `SSH_AUTH_SOCK` and the login session's agent, in place
/// of the real environment and launchd's. A test of a runner whose job has no agent must not pass or fail with the
/// variable of the shell that ran `cargo test`.
#[cfg(test)]
pub(crate) fn fake_for_test(own: Option<&str>, session: Option<&str>) {
    FAKE.with(|f| *f.borrow_mut() = Some((own.map(str::to_string), session.map(str::to_string))));
}
#[cfg(test)]
thread_local! {
    static FAKE: std::cell::RefCell<Option<(Option<String>, Option<String>)>> = const { std::cell::RefCell::new(None) };
}

/// This process's `SSH_AUTH_SOCK`, when it has a non-empty one.
pub fn own() -> Option<String> {
    std::env::var("SSH_AUTH_SOCK").ok().filter(|s| !s.is_empty())
}

/// The login session's agent socket, as launchd gives it to the `gui/<uid>` domain's jobs, when
/// there is a session and its socket is this account's. On Linux, the systemd user manager's, or
/// a known agent's in the runtime directory (`linux_session`). `None` elsewhere.
pub fn session() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        // SAFETY: getuid has no preconditions.
        let uid = unsafe { libc::getuid() };
        let output = std::process::Command::new("/bin/launchctl").arg("print").arg(format!("gui/{uid}"))
            .env_clear().stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output().ok()?;
        if !output.status.success() { return None; }
        from_domain_print(&String::from_utf8_lossy(&output.stdout)).filter(|path| owned_socket(Path::new(path), uid))
    }
    #[cfg(target_os = "linux")]
    {
        linux_session()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    None
}

/// Where the agents a Linux user may run keep their socket, under the runtime directory
/// (`$XDG_RUNTIME_DIR`, `/run/user/<uid>`), most specific first: OpenSSH's `ssh-agent.service`
/// (Debian and Ubuntu name it `openssh_agent`; the unit many guides write names it
/// `ssh-agent.socket`), then GNOME's `gcr-ssh-agent` and the older GNOME Keyring one.
pub const RUNTIME_AGENTS: [&str; 4] = ["openssh_agent", "ssh-agent.socket", "gcr/ssh", "keyring/ssh"];

#[cfg(target_os = "linux")]
fn linux_session() -> Option<String> {
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    let runtime = runtime_directory(std::env::var("XDG_RUNTIME_DIR").ok().as_deref(), uid);
    // systemctl finds the user manager by `XDG_RUNTIME_DIR` (its `systemd/private` socket, then the bus there or at
    // `DBUS_SESSION_BUS_ADDRESS`), and the unit's own copy of either can be another account's: a user manager hands
    // its services what PAM gave it, and pam_env reads /etc/environment, which a GitHub runner's image fills with its
    // `runner` account's `XDG_RUNTIME_DIR=/run/user/1001`. Asked there, systemctl answered "Failed to connect to bus:
    // Permission denied", so the daemon found no agent and its push was refused (ov-1855). So it asks this account's.
    let shown = std::process::Command::new("systemctl").args(["--user", "show-environment"])
        .env("XDG_RUNTIME_DIR", &runtime).env_remove("DBUS_SESSION_BUS_ADDRESS")
        .stdin(std::process::Stdio::null()).output();
    match &shown {
        Ok(output) if output.status.success() => {}
        Ok(output) => tracing::warn!(status = %output.status, stderr = %String::from_utf8_lossy(&output.stderr).trim(),
            "the user manager didn't show its environment"),
        Err(error) => tracing::warn!(%error, "systemctl couldn't be run to find the SSH agent"),
    }
    let manager = shown.ok().filter(|output| output.status.success())
        .and_then(|output| from_manager_environment(&String::from_utf8_lossy(&output.stdout)));
    manager.into_iter()
        .chain(RUNTIME_AGENTS.iter().map(|name| format!("{runtime}/{name}")))
        .find(|path| owned_socket(Path::new(path), uid))
}

/// This account's runtime directory: `XDG_RUNTIME_DIR` when it names a directory `uid` owns, else logind's
/// `/run/user/<uid>`. An inherited one can be another account's (`linux_session`).
#[cfg(target_os = "linux")]
fn runtime_directory(inherited: Option<&str>, uid: u32) -> String {
    use std::os::unix::fs::MetadataExt;
    inherited.filter(|dir| dir.starts_with('/'))
        .filter(|dir| std::fs::metadata(dir).is_ok_and(|m| m.is_dir() && m.uid() == uid))
        .map_or_else(|| format!("/run/user/{uid}"), str::to_string)
}

/// `SSH_AUTH_SOCK` from `systemctl --user show-environment`: one `KEY=value` a line, an absolute
/// path only. A value systemd had to quote (`$'…'`) is not a path a socket is kept at.
pub fn from_manager_environment(text: &str) -> Option<String> {
    text.lines().find_map(|line| line.strip_prefix("SSH_AUTH_SOCK="))
        .filter(|value| value.starts_with('/')).map(str::to_string)
}

/// `SSH_AUTH_SOCK` from the domain's own `environment` block of `launchctl print gui/<uid>`: the
/// block one tab in, never a service's nested one.
pub fn from_domain_print(text: &str) -> Option<String> {
    from_print(text, "environment")
}

/// `SSH_AUTH_SOCK` from the `block` (`environment`, or a job's `inherited environment`) one tab in
/// of a `launchctl print`.
pub fn from_print(text: &str, block: &str) -> Option<String> {
    let header = format!("\t{block} = {{");
    let mut lines = text.lines().skip_while(|line| *line != header).skip(1);
    lines.by_ref().take_while(|line| *line != "\t}").find_map(|line| {
        let (key, value) = line.strip_prefix("\t\t")?.split_once(" => ")?;
        (key == "SSH_AUTH_SOCK" && value.starts_with('/')).then(|| value.to_string())
    })
}

/// A Unix socket that `uid` owns: what an agent this account started looks like.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn owned_socket(path: &Path, uid: u32) -> bool {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_socket() && m.uid() == uid)
}

#[cfg(test)]
mod tests {
    use super::{from_domain_print, from_manager_environment, from_print};
    #[cfg(target_os = "macos")]
    use super::{Path, session};

    const DOMAIN: &str = "gui/502 = {\n\ttype = gui\n\thandle = 502\n\tenvironment = {\n\t\tSSH_AUTH_SOCK => /var/run/com.apple.launchd.IaXBFZYzvT/Listeners\n\t}\n\n\tservices = {\n\t}\n}\n";

    #[test]
    fn the_session_agent_is_read_from_the_domain_environment() {
        assert_eq!(from_domain_print(DOMAIN).as_deref(), Some("/var/run/com.apple.launchd.IaXBFZYzvT/Listeners"));
    }

    #[test]
    fn a_session_without_an_agent_or_only_a_service_with_one_has_none() {
        assert_eq!(from_domain_print("gui/502 = {\n\tenvironment = {\n\t\tPATH => /usr/bin\n\t}\n}\n"), None);
        let nested = "gui/502 = {\n\tservices = {\n\t\tenvironment = {\n\t\t\tSSH_AUTH_SOCK => /fixture/x\n\t\t}\n\t}\n}\n";
        assert_eq!(from_domain_print(nested), None, "a service's environment is not the session's");
        assert_eq!(from_domain_print("gui/502 = {\n\tenvironment = {\n\t\tSSH_AUTH_SOCK => relative\n\t}\n}\n"), None);
        let job = "gui/502/x = {\n\tinherited environment = {\n\t\tSSH_AUTH_SOCK => /var/run/a/Listeners\n\t}\n}\n";
        assert_eq!(from_print(job, "inherited environment").as_deref(), Some("/var/run/a/Listeners"));
        assert_eq!(from_domain_print(job), None);
    }

    #[test]
    fn the_user_managers_agent_is_read_from_its_environment() {
        let shown = "HOME=/home/me\nLANG=C.UTF-8\nSSH_AUTH_SOCK=/run/user/1000/openssh_agent\nXDG_RUNTIME_DIR=/run/user/1000\n";
        assert_eq!(from_manager_environment(shown).as_deref(), Some("/run/user/1000/openssh_agent"));
        assert_eq!(from_manager_environment("HOME=/home/me\nPATH=/usr/bin\n"), None);
        assert_eq!(from_manager_environment("SSH_AUTH_SOCK=$'/run/user/1000/a\\nb'\n"), None, "a quoted value is no path");
        assert_eq!(from_manager_environment("SSH_AUTH_SOCK=relative\n"), None);
        assert_eq!(from_manager_environment("NOT_SSH_AUTH_SOCK=/x\n"), None);
    }

    /// On Linux, an agent socket of this account's in the runtime directory is found with nothing in the
    /// manager's environment; anything that isn't a socket, at the same path, is not.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_linux_agent_in_the_runtime_directory_is_found_and_a_plain_file_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("keyring/ssh");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "").unwrap();
        let uid = unsafe { libc::getuid() };
        assert!(!super::owned_socket(&path, uid), "a file is not an agent");
        std::fs::remove_file(&path).unwrap();
        let _listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        assert!(super::owned_socket(&path, uid));
        assert!(!super::owned_socket(&path, uid + 1), "another account's socket is not this one's agent");
    }

    /// An inherited `XDG_RUNTIME_DIR` is this account's only when it owns that directory: CI's user manager handed
    /// the runner the image's `runner` account's, where systemctl can't reach this account's manager (ov-1855).
    #[cfg(target_os = "linux")]
    #[test]
    fn another_accounts_runtime_directory_is_not_this_ones() {
        let dir = tempfile::tempdir().unwrap();
        let own = dir.path().to_str().unwrap();
        let uid = unsafe { libc::getuid() };
        assert_eq!(super::runtime_directory(Some(own), uid), own);
        assert_eq!(super::runtime_directory(Some(own), uid + 1), format!("/run/user/{}", uid + 1), "not this account's");
        assert_eq!(super::runtime_directory(None, uid), format!("/run/user/{uid}"));
        assert_eq!(super::runtime_directory(Some("relative"), uid), format!("/run/user/{uid}"));
        let file = dir.path().join("file");
        std::fs::write(&file, "").unwrap();
        assert_eq!(super::runtime_directory(file.to_str(), uid), format!("/run/user/{uid}"), "a file is no directory");
    }

    /// The live check: on a Mac with a login session that has an agent, a runner whose own
    /// environment has none still finds it.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_mac_login_session_with_an_agent_is_found() {
        let print = std::process::Command::new("/bin/launchctl")
            .arg("print").arg(format!("gui/{}", unsafe { libc::getuid() })).output().unwrap();
        let Some(listed) = from_domain_print(&String::from_utf8_lossy(&print.stdout)) else { return };
        if !Path::new(&listed).exists() { return; }
        assert_eq!(session(), Some(listed));
    }
}
