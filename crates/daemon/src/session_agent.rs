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

#[cfg(target_os = "macos")]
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
/// there is a session and its socket is this account's. `None` off macOS.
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
    #[cfg(not(target_os = "macos"))]
    None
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
#[cfg(target_os = "macos")]
fn owned_socket(path: &Path, uid: u32) -> bool {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_socket() && m.uid() == uid)
}

#[cfg(test)]
mod tests {
    use super::{from_domain_print, from_print};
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
        let nested = "gui/502 = {\n\tservices = {\n\t\tenvironment = {\n\t\t\tSSH_AUTH_SOCK => /tmp/x\n\t\t}\n\t}\n}\n";
        assert_eq!(from_domain_print(nested), None, "a service's environment is not the session's");
        assert_eq!(from_domain_print("gui/502 = {\n\tenvironment = {\n\t\tSSH_AUTH_SOCK => relative\n\t}\n}\n"), None);
        let job = "gui/502/x = {\n\tinherited environment = {\n\t\tSSH_AUTH_SOCK => /var/run/a/Listeners\n\t}\n}\n";
        assert_eq!(from_print(job, "inherited environment").as_deref(), Some("/var/run/a/Listeners"));
        assert_eq!(from_domain_print(job), None);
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
