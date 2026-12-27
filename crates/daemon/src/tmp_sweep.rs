//! The daily sweep of this runner's test leftovers (ov-1913).
//!
//! A runner that builds Far Cooler gives the daemon, and so every agent's tests,
//! a `TMPDIR` named `fc-tmp`, where killed runs leave folders (100,000 of them by
//! 27 Dec). `scripts/tmp-sweep.py` holds the rules for what may go, never
//! anything a process still uses; this runs it there once a day. A daemon whose
//! temp folder has any other name sweeps nothing.

use std::path::Path;
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(24 * 60 * 60);
const SWEEP: &str = include_str!("../../../scripts/tmp-sweep.py");

fn swept(folder: &Path) -> bool {
    cfg!(target_os = "linux") && folder.file_name().is_some_and(|name| name == "fc-tmp")
}

/// Runs the script on `folder` and returns what it said.
async fn once(folder: &Path) -> std::io::Result<String> {
    use tokio::io::AsyncWriteExt as _;
    let mut child = tokio::process::Command::new("nice")
        .args(["-n", "19", "python3", "-I", "-"])
        .arg(folder)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(SWEEP.as_bytes()).await?;
    }
    let out = child.wait_with_output().await?;
    let said = if out.status.success() {
        out.stdout
    } else {
        out.stderr
    };
    Ok(String::from_utf8_lossy(&said).trim().to_string())
}

/// For the life of the daemon: only the real daemon runs it.
pub async fn run() {
    let folder = std::env::temp_dir(); // leak-exempt: read, to sweep it
    if !swept(&folder) {
        return;
    }
    loop {
        match once(&folder).await {
            Ok(said) => tracing::info!("{said}"),
            Err(e) => tracing::warn!("tmp-sweep did not run: {e}"),
        }
        tokio::time::sleep(EVERY).await;
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{once, swept};
    use std::path::Path;

    #[test]
    fn only_an_fc_tmp_folder_is_swept() {
        assert!(swept(Path::new("/home/a/.cache/fc-tmp")));
        // tmp-exempt: a name the sweep must leave alone
        for other in ["/tmp", "/home/a/.cache", "/home/a/.cache/fc-tmp/g1"] {
            assert!(!swept(Path::new(other)), "{other}");
        }
    }

    #[tokio::test]
    async fn the_script_runs_as_the_daemon_runs_it_and_leaves_a_new_folder() {
        let dir = farcooler_core::scratch::temp("sweep");
        std::fs::create_dir(dir.join("new")).unwrap();
        let said = once(&dir).await.unwrap();
        assert!(said.starts_with("tmp-sweep:"), "{said}");
        assert!(dir.join("new").is_dir());
    }
}
