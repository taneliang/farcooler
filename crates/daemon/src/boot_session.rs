//! Which boot of this machine is running (ov-1620).
//!
//! A reboot ends every process the last boot had, whatever files those processes left behind. The kernel names each
//! boot: macOS with `kern.bootsessionuuid`, Linux with `/proc/sys/kernel/random/boot_id`. Both are new at every boot
//! and fixed until the next, so a record written under another boot's name was written by processes that are gone.
//! The time the boot started (`kern.boottime`, `btime` in `/proc/stat`) dates files written before a boot's name was
//! kept with them: a file last changed before this boot began was last changed by an earlier one.

use std::time::{Duration, SystemTime};

/// The running boot: its name, and when it started.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Boot {
    pub(crate) id: String,
    pub(crate) started: SystemTime,
}

/// The running boot, read once. `None` where the kernel won't say, so nothing is ever judged to be from another boot.
pub(crate) fn current() -> Option<Boot> {
    static CURRENT: std::sync::OnceLock<Option<Boot>> = std::sync::OnceLock::new();
    CURRENT.get_or_init(|| Some(Boot { id: id()?, started: started()? })).clone()
}

#[cfg(target_os = "macos")]
fn id() -> Option<String> {
    let mut buffer = [0u8; 64];
    let mut size = buffer.len();
    // SAFETY: the name is NUL-terminated, and the buffer and its length are valid for the call.
    let result = unsafe { libc::sysctlbyname(c"kern.bootsessionuuid".as_ptr(), buffer.as_mut_ptr().cast(), &mut size,
        std::ptr::null_mut(), 0) };
    if result != 0 || size == 0 || size > buffer.len() { return None; }
    let id = std::str::from_utf8(&buffer[..size]).ok()?.trim_end_matches('\0').trim();
    (!id.is_empty()).then(|| id.to_owned())
}

#[cfg(target_os = "macos")]
fn started() -> Option<SystemTime> {
    let mut time = libc::timeval { tv_sec: 0, tv_usec: 0 };
    let mut size = std::mem::size_of::<libc::timeval>();
    // SAFETY: as above, with a timeval the size the kernel writes.
    let result = unsafe { libc::sysctlbyname(c"kern.boottime".as_ptr(), (&raw mut time).cast(), &mut size,
        std::ptr::null_mut(), 0) };
    if result != 0 || size != std::mem::size_of::<libc::timeval>() || time.tv_sec <= 0 { return None; }
    let micros = u64::try_from(time.tv_usec).ok().filter(|&us| us < 1_000_000)?;
    Some(SystemTime::UNIX_EPOCH + Duration::from_secs(u64::try_from(time.tv_sec).ok()?) + Duration::from_micros(micros))
}

#[cfg(target_os = "linux")]
fn id() -> Option<String> {
    let id = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
    let id = id.trim();
    (!id.is_empty()).then(|| id.to_owned())
}

#[cfg(target_os = "linux")]
fn started() -> Option<SystemTime> {
    let seconds: u64 = std::fs::read_to_string("/proc/stat").ok()?.lines()
        .find_map(|line| line.strip_prefix("btime ")?.trim().parse().ok())?;
    (seconds > 0).then(|| SystemTime::UNIX_EPOCH + Duration::from_secs(seconds))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn id() -> Option<String> { None }

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn started() -> Option<SystemTime> { None }

#[cfg(test)]
mod tests {
    #[test]
    fn this_machine_names_its_boot_and_when_it_started() {
        let boot = super::current().expect("the kernel names the running boot");
        assert!(!boot.id.is_empty());
        assert!(boot.started < std::time::SystemTime::now());
        assert_eq!(super::current(), Some(boot), "a boot's name is fixed until the next boot");
    }
}
