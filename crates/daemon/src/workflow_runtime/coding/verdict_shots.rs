//! Screenshots a reviewer keeps with its verdict (ov-1921): `workflow verdict --shot FILE`. The reviewer's scratch is
//! cleared when its step ends, so each picture is copied beside the step's receipt, which the engine keeps, and the
//! finding says where. The fix round's agent reads them there.
use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use super::{Error, Result};

/// The most pictures one verdict keeps, and the largest each may be.
pub const MAX_SHOTS: usize = 12;
pub const MAX_SHOT_BYTES: u64 = 4 << 20;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

fn refused(text: String) -> Error { Error::Domain(farcooler_core::error::DomainError::refused(text)) }

/// The folder a verdict's pictures go in: beside its receipt, named after it.
pub fn shots_dir(receipt: &Path) -> PathBuf {
    let name = receipt.file_name().map_or_else(|| "verdict".into(), |n| n.to_string_lossy().into_owned());
    receipt.with_file_name(format!("{}.shots", name.trim_end_matches(".json")))
}

/// Copy each picture beside the receipt under its own file name, which the summary's lines cite, and return the line
/// the summary ends with. Each must be a PNG file, not a link, and no two may share a name. Nothing is kept when any
/// is refused, so a verdict never names a picture it lost.
pub fn keep(receipt: &Path, shots: &[PathBuf]) -> Result<Option<String>> {
    if shots.is_empty() { return Ok(None); }
    if shots.len() > MAX_SHOTS { return Err(refused(format!("A verdict keeps at most {MAX_SHOTS} screenshots."))); }
    let mut read = Vec::new();
    for shot in shots {
        let name = shot.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let plain = !name.is_empty() && name.len() <= 128 && !name.starts_with('.')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        if !plain { return Err(refused(format!("{}: name a screenshot with letters, digits, dots, dashes and underscores.", shot.display()))); }
        if read.iter().any(|(n, _): &(String, Vec<u8>)| *n == name) { return Err(refused(format!("Two screenshots are named {name}."))); }
        // The reviewer names files in folders the code under review can write, and this runs in the daemon's hook
        // loop: a FIFO or a device put in a picture's place must not block the open (ov-1947). O_NONBLOCK returns at
        // once for those, and the open file's own type is checked, so nothing but a regular file is ever read, and a
        // regular file's read doesn't wait on anyone. O_NOCTTY so a terminal named here never becomes the daemon's.
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY)
            .open(shot).map_err(|e| refused(format!("{}: {e}", shot.display())))?;
        if !file.metadata()?.is_file() { return Err(refused(format!("{} isn't a file.", shot.display()))); }
        let mut bytes = Vec::new();
        file.take(MAX_SHOT_BYTES + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_SHOT_BYTES { return Err(refused(format!("{} is over {} MB.", shot.display(), MAX_SHOT_BYTES >> 20))); }
        if !bytes.starts_with(PNG) { return Err(refused(format!("{} isn't a PNG.", shot.display()))); }
        read.push((name, bytes));
    }
    let dir = shots_dir(receipt);
    match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        other => other?,
    }
    if !std::fs::symlink_metadata(&dir)?.is_dir() { return Err(refused(format!("{} isn't a folder.", dir.display()))); }
    for (name, bytes) in &read {
        let draft = dir.join(format!(".{name}.{}", uuid::Uuid::now_v7()));
        let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&draft)?;
        std::io::Write::write_all(&mut file, bytes)?;
        file.sync_all()?;
        std::fs::rename(&draft, dir.join(name))?;
    }
    Ok(Some(format!("Screenshots: {}/", dir.display())))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn png(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, [PNG, b"pixels"].concat()).unwrap();
        path
    }
    #[test]
    fn each_picture_is_kept_beside_the_receipt_under_its_own_name() {
        let dir = tempfile::tempdir().unwrap();
        let receipt = dir.path().join("wf1:abc.json");
        let shots = [png(dir.path(), "plan.390.dark.png"), png(dir.path(), "plan.1280.light.png")];
        let line = keep(&receipt, &shots).unwrap().unwrap();
        let kept = dir.path().join("wf1:abc.shots");
        assert_eq!(line, format!("Screenshots: {}/", kept.display()));
        for shot in &shots {
            assert_eq!(std::fs::read(kept.join(shot.file_name().unwrap())).unwrap(), std::fs::read(shot).unwrap());
        }
        // Given again, the verdict's last word stands.
        keep(&receipt, &shots[..1]).unwrap();
        assert_eq!(keep(&receipt, &[]).unwrap(), None);
    }
    #[test]
    fn what_isnt_a_plain_png_keeps_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let receipt = dir.path().join("wf1:abc.json");
        let good = png(dir.path(), "good.png");
        let text = dir.path().join("notes.png"); std::fs::write(&text, "not a picture").unwrap();
        let link = dir.path().join("link.png"); std::os::unix::fs::symlink(&good, &link).unwrap();
        let spaced = png(dir.path(), "a b.png");
        let big = dir.path().join("big.png"); std::fs::write(&big, [PNG, &vec![0; MAX_SHOT_BYTES as usize]].concat()).unwrap();
        let other = tempfile::tempdir().unwrap();
        let twin = png(other.path(), "good.png");
        let many: Vec<_> = (0..=MAX_SHOTS).map(|i| png(dir.path(), &format!("{i}.png"))).collect();
        for bad in [vec![good.clone(), text], vec![link], vec![spaced], vec![big], vec![good.clone(), twin],
            vec![dir.path().join("missing.png")], many] {
            assert!(keep(&receipt, &bad).is_err(), "{bad:?}");
        }
        assert!(!dir.path().join("wf1:abc.shots").exists(), "nothing was kept");
    }
    /// A FIFO with no writer, put where a picture was named, is refused at once rather than blocking the open: this
    /// runs in the daemon's hook loop, and a hung open would wedge the review's hooks and a daemon thread (ov-1947).
    #[test]
    fn a_fifo_in_a_pictures_place_is_refused_without_waiting() {
        let dir = tempfile::tempdir().unwrap();
        let receipt = dir.path().join("wf1:abc.json");
        let good = png(dir.path(), "good.png");
        let fifo = dir.path().join("plan.png");
        let c = std::ffi::CString::new(fifo.as_os_str().as_encoded_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0, "{}", std::io::Error::last_os_error());
        let (tx, rx) = std::sync::mpsc::channel();
        let (r, shots) = (receipt.clone(), vec![good, fifo]);
        std::thread::spawn(move || { let _ = tx.send(keep(&r, &shots).map_err(|e| e.to_string())); });
        let said = rx.recv_timeout(std::time::Duration::from_secs(10)).expect("keep returned without a writer");
        assert!(said.unwrap_err().contains("isn't a file"));
        assert!(!dir.path().join("wf1:abc.shots").exists(), "nothing was kept");
    }
}
