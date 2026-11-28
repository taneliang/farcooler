//! A spawned `farcooler runner pipe <id>` as the byte stream SSH runs over.
//!
//! This is what a `ProxyCommand` is, done by the client core instead of by
//! `ssh`. The Mac app links this core without the tunnel archive (the archive
//! is 47 MB and the CLI already carries it), so the app cannot dial a tunnel
//! itself. The CLI can, and `~/.ssh/config` already names it for exactly this:
//! `ProxyCommand <cli> runner pipe <id>`. Spawning that same command and
//! speaking SSH over its stdin and stdout is the narrowest way to give the
//! conversation view the route the config gives `ssh`, with nothing about the
//! tunnel copied into the app.
//!
//! **The CLI no longer has this command** (ov-1537): it reaches a runner over
//! plain `ssh` and has no tunnel in it. What spawns this serves the Mac app
//! alone, and goes when the app does. With this tree's CLI beside the app, the
//! child exits at once on an unrecognized subcommand.
//!
//! **Not a general ProxyCommand.** [`argv_is_a_runner_pipe`] is the only shape
//! the core will spawn, so a config line, a pasted JSON or a bug upstream can
//! name a program but never a different subcommand, and the id is held to the
//! same alphabet the CLI itself accepts.

use std::pin::Pin;
use std::process::Stdio;
use std::task::{Context, Poll};

use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

/// Whether `argv` is `<path>/farcooler runner pipe <id>`, the one thing this
/// spawns: an absolute path to a program named `farcooler`, so a caller cannot
/// get `env`, `sh` or an interpreter run with `runner` as its first argument.
pub fn argv_is_a_runner_pipe(argv: &[String]) -> bool {
    let [program, runner, pipe, id] = argv else { return false };
    let path = std::path::Path::new(program);
    path.is_absolute()
        && path.file_name().is_some_and(|name| name == "farcooler")
        && runner == "runner"
        && pipe == "pipe"
        && !id.is_empty()
        && id.len() <= 64
        && !id.starts_with(['-', '.'])
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// The child and its two pipes, as one duplex stream.
///
/// The child dies with the stream (`kill_on_drop`), so a session the app drops
/// leaves no `runner pipe` behind holding a tunnel open. Its stderr is
/// discarded: it is the CLI's own sentence for a terminal, and no raw error
/// string reaches a screen from here.
pub struct PipeStream {
    stdout: ChildStdout,
    stdin: ChildStdin,
    _child: Child,
}

impl PipeStream {
    pub fn spawn(argv: &[String]) -> std::io::Result<Self> {
        debug_assert!(argv_is_a_runner_pipe(argv));
        let mut command = Command::new(&argv[0]);
        command
            .args(&argv[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        // SAFETY: the closure runs between fork and exec and calls only
        // `fcntl`, which is async-signal-safe, and no allocator or lock.
        //
        // **Nothing above stderr is inherited.** Marked close-on-exec rather
        // than closed: std reports a failed exec to the parent over its own
        // descriptor, and closing that one would turn "no such program" into
        // a spawn that looks like it worked. Descriptors the app holds
        // (another child's pipe not yet spawned, the control socket) are not
        // close-on-exec, and a tunnel child lives for hours: it would hold a
        // pipe's write end open so its reader never sees EOF.
        unsafe {
            command.pre_exec(|| {
                let limit = libc::getdtablesize().clamp(3, 65_536);
                for fd in 3..limit {
                    libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
                }
                Ok(())
            });
        }
        let mut child = command.spawn()?;
        let stdout = child.stdout.take().ok_or_else(|| std::io::Error::other("no stdout"))?;
        let stdin = child.stdin.take().ok_or_else(|| std::io::Error::other("no stdin"))?;
        no_sigpipe(&stdin);
        Ok(Self { stdout, stdin, _child: child })
    }
}

/// Make a write to `stdin` fail with `EPIPE` once the child is gone, rather
/// than raise SIGPIPE in this process (ov-800).
///
/// A Rust binary starts with SIGPIPE ignored, but this core is linked into the
/// Mac and iOS apps as a static library and inherits the host's disposition.
/// The Mac app ignores it at launch; its test runner does not, and a stand-in
/// CLI that exits without reading made the first SSH banner write kill the
/// whole suite with signal 13. Per-descriptor, so it holds in any host.
fn no_sigpipe(stdin: &ChildStdin) {
    #[cfg(target_vendor = "apple")]
    {
        use std::os::fd::AsRawFd as _;
        // `F_SETNOSIGPIPE` from <fcntl.h>; the libc crate does not export it.
        const F_SETNOSIGPIPE: libc::c_int = 73;
        // SAFETY: `fcntl` on a descriptor this value owns.
        unsafe { libc::fcntl(stdin.as_raw_fd(), F_SETNOSIGPIPE, 1) };
    }
    #[cfg(not(target_vendor = "apple"))]
    let _ = stdin;
}

impl AsyncRead for PipeStream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdout).poll_read(cx, buf)
    }
}

impl AsyncWrite for PipeStream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stdin).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|p| p.to_string()).collect()
    }

    #[test]
    fn only_a_runner_pipe_with_a_plain_id_is_spawned() {
        assert!(argv_is_a_runner_pipe(&argv(&["/x/farcooler", "runner", "pipe", "fc-0123abcd"])));
        for bad in [
            argv(&["/usr/bin/env", "runner", "pipe", "x"]),
            argv(&["/bin/sh", "runner", "pipe", "x"]),
            argv(&["relative/farcooler", "runner", "pipe", "x"]),
            argv(&["farcooler", "runner", "pipe", "x"]),
            argv(&["/x/farcooler2", "runner", "pipe", "x"]),
            argv(&[]),
            argv(&["/x/farcooler", "runner", "pipe"]),
            argv(&["/x/farcooler", "runner", "pipe", "a", "b"]),
            argv(&["/x/farcooler", "runner", "store-runners", "a"]),
            argv(&["/x/farcooler", "daemon", "pipe", "a"]),
            argv(&["", "runner", "pipe", "a"]),
            argv(&["/x/farcooler", "runner", "pipe", ""]),
            argv(&["/x/farcooler", "runner", "pipe", "-o"]),
            argv(&["/x/farcooler", "runner", "pipe", ".hidden"]),
            argv(&["/x/farcooler", "runner", "pipe", "a b"]),
            argv(&["/x/farcooler", "runner", "pipe", "a;b"]),
            argv(&["/x/farcooler", "runner", "pipe", &"a".repeat(65)]),
        ] {
            assert!(!argv_is_a_runner_pipe(&bad), "{bad:?}");
        }
    }

    /// The stream is the child's stdio, both ways, and the child is not left
    /// behind when it drops. `cat` stands in for the CLI: it is the same shape
    /// (bytes in, bytes out), and the real one is the e2e's.
    #[tokio::test]
    async fn bytes_go_in_and_come_out_of_the_child() {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let dir = tempfile::tempdir().unwrap();
        let shim = dir.path().join("farcooler");
        std::fs::write(&shim, "#!/bin/sh\nexec /bin/cat\n").unwrap();
        std::fs::set_permissions(&shim, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let mut stream = PipeStream::spawn(&argv(&[shim.to_str().unwrap(), "runner", "pipe", "x"])).unwrap();
        stream.write_all(b"SSH-2.0-hello\n").await.unwrap();
        let mut back = [0u8; 14];
        stream.read_exact(&mut back).await.unwrap();
        assert_eq!(&back, b"SSH-2.0-hello\n");
    }

    /// A descriptor the app holds open is not the child's. The shim tries to
    /// duplicate the leaked descriptor onto stdout and says whether it could.
    ///
    /// The descriptor is parked at 150 or above on purpose. A shell keeps its
    /// own bookkeeping descriptors from 10 upward (bash saves stderr there to
    /// run `{ ...; } 2>/dev/null`), so a probe of fd 10 or 11 can succeed on
    /// the shell's own descriptor and report a leak that is not there (ov-513).
    #[tokio::test]
    async fn the_child_inherits_nothing_above_stderr() {
        use std::os::fd::{AsRawFd as _, FromRawFd as _};
        use tokio::io::AsyncReadExt as _;
        let dir = tempfile::tempdir().unwrap();
        // `File::open` is close-on-exec; `F_DUPFD` hands back a copy that is
        // not, as an `NSPipe` end is not.
        let opened = std::fs::File::open(dir.path()).unwrap();
        let fd = unsafe { libc::fcntl(opened.as_raw_fd(), libc::F_DUPFD, 150) };
        assert!(fd >= 150, "no descriptor at 150 or above");
        let _leaked = unsafe { std::os::fd::OwnedFd::from_raw_fd(fd) };
        let shim = dir.path().join("farcooler");
        std::fs::write(&shim, format!("#!/bin/sh\nif {{ : >&{fd}; }} 2>/dev/null; then echo leaked; else echo closed; fi\n")).unwrap();
        std::fs::set_permissions(&shim, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let mut stream = PipeStream::spawn(&argv(&[shim.to_str().unwrap(), "runner", "pipe", "x"])).unwrap();
        let mut said = String::new();
        stream.read_to_string(&mut said).await.unwrap();
        assert_eq!(said.trim(), "closed", "fd {fd} reached the child");
    }

    #[tokio::test]
    async fn a_program_that_is_not_there_is_an_io_error() {
        assert!(PipeStream::spawn(&argv(&["/nonexistent/farcooler", "runner", "pipe", "x"])).is_err());
    }
}
