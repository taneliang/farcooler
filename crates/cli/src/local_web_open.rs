//! How `farcooler web` hands its launch address to the browser (ov-2186).
//!
//! The address carries a launch token, and any process on the computer can read another's arguments, an engine step's
//! included. So the browser is given a file that redirects to the address, never the address: a `0600` page in a folder
//! every step's view hides. On Linux that is `/run/user/<uid>`, which the views of every runner on the computer show
//! empty; where there is none, and on macOS, it is `web-open` in the runtime folder, which the daemon hides from its own
//! steps.
//!
//! A browser confined so it can't read that folder (Ubuntu's snap Firefox) shows an error, and the owner opens the
//! address this command printed.

use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

/// Where this install's redirect page is, for the runtime folder `runtime`.
pub fn page_path(runtime: &Path) -> PathBuf {
    let name = crate::local_web_store::hex_digest(runtime.as_os_str().as_encoded_bytes());
    let dir = run_user().unwrap_or_else(|| runtime.join(farcooler_daemon_contracts::paths::WEB_OPEN));
    dir.join(format!("farcooler-web-{}.html", &name[..8]))
}

/// This user's own `/run/user` folder, if the computer has one.
fn run_user() -> Option<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    if !cfg!(target_os = "linux") {
        return None;
    }
    // SAFETY: takes nothing and returns this process's user.
    let uid = unsafe { libc::geteuid() };
    let dir = PathBuf::from(format!("/run/user/{uid}"));
    let meta = std::fs::symlink_metadata(&dir).ok()?;
    (meta.is_dir() && meta.uid() == uid && meta.mode() & 0o077 == 0).then_some(dir)
}

/// Write the page at `path` that sends the browser to `url`, for this user alone to read.
pub fn write_page(path: &Path, url: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
    let _ = std::fs::remove_file(path);
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    // `url` is `launch_url`'s: a number and hex digits, with nothing to escape.
    write!(
        file,
        "<!doctype html>\n<meta charset=\"utf-8\">\n<meta name=\"referrer\" content=\"no-referrer\">\n\
         <meta http-equiv=\"refresh\" content=\"0;url={url}\">\n<title>Far Cooler</title>\n<p><a href=\"{url}\">Open Far Cooler</a></p>\n"
    )
}

/// The programs that may open `page`, in the order to try them: the Windows browser under WSL, whose localhost reaches
/// this distro's loopback.
pub fn openers(page: &Path, macos: bool, wsl: bool) -> Vec<std::process::Command> {
    let command = |program: &str, lead: &[&str], last: &std::ffi::OsStr| {
        let mut command = std::process::Command::new(program);
        command.args(lead).arg(last);
        command
    };
    let page_arg = page.as_os_str();
    if macos {
        vec![command("open", &[], page_arg)]
    } else if wsl {
        let mut all = vec![command("wslview", &[], page_arg)];
        // Windows' own shell takes only a Windows path.
        if let Some(windows) = windows_path(page) {
            all.push(command("cmd.exe", &["/c", "start", ""], windows.as_ref()));
        }
        all
    } else {
        vec![command("xdg-open", &[], page_arg)]
    }
}

fn windows_path(page: &Path) -> Option<String> {
    let out = std::process::Command::new("wslpath").arg("-w").arg(page).output().ok()?;
    let path = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (out.status.success() && !path.is_empty()).then_some(path)
}

/// Open `url` in the person's browser, by way of the page at `page`.
pub fn open_browser(page: &Path, url: &str) {
    if let Err(error) = write_page(page, url) {
        eprintln!("Can’t write {}: {error}. Open the address above in your browser.", page.display());
        return;
    }
    let wsl = std::env::var_os("WSL_DISTRO_NAME").is_some();
    for mut command in openers(page, cfg!(target_os = "macos"), wsl) {
        let null = std::process::Stdio::null;
        if command.stdin(null()).stdout(null()).stderr(null()).spawn().is_ok() {
            eprintln!("If your browser doesn’t show Far Cooler, open the address above.");
            return;
        }
    }
    let _ = std::fs::remove_file(page);
    eprintln!("Open the address above in your browser.");
}
