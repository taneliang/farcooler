//! What the contract's panes run: each behaviour as a shell command, for real tmux, and as a fake program.

use std::time::Duration;

use crate::pane_runner::fake::{Event, Os, Program};

pub(super) struct Act { pub(super) command: String, pub(super) program: fn() -> Program }

/// A program that does `start` and then only lives.
fn starts(start: fn(&mut Os<'_>)) -> Program {
    Box::new(move |event, os| if matches!(event, Event::Start) { start(os) })
}

fn sleeps() -> Program { starts(|_| {}) }

/// What `sums` says of a line: each byte times its place, so that order counts.
pub(super) fn sum(bytes: &[u8]) -> u64 { (1..).zip(bytes).map(|(at, &byte)| at * u64::from(byte)).sum() }

impl Act {
    fn new(command: impl Into<String>, program: fn() -> Program) -> Self { Self { command: command.into(), program } }

    pub(super) fn idle() -> Self {
        Self::new("echo ready; exec sleep 600", || starts(|os| {
            os.say("ready\n");
            os.becomes("sleep 600");
        }))
    }

    /// Says back each line it reads, in a terminal that edits and echoes it first.
    pub(super) fn lines() -> Self {
        Self::new("echo ready; exec cat", || Box::new(|event, os| says_lines(event, os)))
    }

    pub(super) fn reads_late() -> Self {
        Self::new("sleep 0.5; echo ready; exec cat", || Box::new(|event, os| match event {
            Event::Start => os.after(Duration::from_millis(500)),
            Event::Timer => says_lines(Event::Start, os),
            event => says_lines(event, os),
        }))
    }

    /// Says each byte it reads, in hex, from a raw terminal.
    pub(super) fn keys() -> Self {
        let perl = r#"$|=1; print "ready\r\n"; while (sysread STDIN, $b, 512) { printf "%02x ", $_ for unpack "C*", $b }"#;
        Self::new(format!("stty raw -echo; exec perl -e '{perl}'"), || Box::new(|event, os| match event {
            Event::Start => {
                os.raw();
                os.say("ready\r\n");
                os.read();
            }
            Event::Input(bytes) => os.say(&bytes.iter().map(|byte| format!("{byte:02x} ")).collect::<String>()),
            _ => {}
        }))
    }

    /// Says how much each line it reads was, and its [`sum`], from a raw terminal.
    pub(super) fn sums() -> Self {
        let perl = r#"$|=1; print "ready\r\n"; while (sysread STDIN, $b, 512) { for (unpack "C*", $b) { $n++; $s += $n * $_;
            if ($_ == 10) { print "got $n sum $s\r\n"; $n = $s = 0; } } }"#;
        Self::new(format!("stty raw -echo; exec perl -e '{perl}'"), || {
            let mut line = Vec::new();
            Box::new(move |event, os| match event {
                Event::Start => {
                    os.raw();
                    os.say("ready\r\n");
                    os.read();
                }
                Event::Input(bytes) => {
                    for byte in bytes {
                        line.push(byte);
                        if byte == b'\n' { os.say(&format!("got {} sum {}\r\n", line.len(), sum(&line))); line.clear(); }
                    }
                }
                _ => {}
            })
        })
    }

    /// Counts for as long as it runs, starting a command between one number and the next, as a shell's loop does.
    pub(super) fn ticks() -> Self {
        Self::new("n=0; while :; do n=$((n+1)); echo \"tick $n\"; sleep 0.02; done", || {
            let mut n = 0;
            Box::new(move |event, os| {
                if matches!(event, Event::Start) { os.catch(libc::SIGCHLD); }
                n += 1;
                os.say(&format!("tick {n}\n"));
                os.vfork("sleep 0.02", Box::new(|event, os| match event {
                    Event::Start => os.after(Duration::from_millis(20)),
                    _ => os.exit(0),
                }));
            })
        })
    }

    pub(super) fn exits(code: i32) -> Self {
        Self::new(format!("echo bye; exit {code}"), match code {
            0 => || starts(|os| { os.say("bye\n"); os.exit(0); }),
            3 => || starts(|os| { os.say("bye\n"); os.exit(3); }),
            7 => || starts(|os| { os.say("bye\n"); os.exit(7); }),
            _ => panic!("no fake exits with {code} yet"),
        })
    }

    pub(super) fn kills_itself() -> Self {
        Self::new("echo bye; kill -9 $$", || starts(|os| {
            os.say("bye\n");
            os.kill(os.pid(), libc::SIGKILL);
        }))
    }

    pub(super) fn says_where() -> Self {
        Self::new("pwd; exec sleep 600", || starts(|os| {
            let dir = os.dir();
            os.say(&format!("{}\n", dir.display()));
        }))
    }

    pub(super) fn styles() -> Self {
        let text = r"plain \033[1mB\033[0m \033[2mD\033[0m \033[4mU\033[0m \033[7mV\033[0m \033[31mR\033[0m \033[1;32;44mM\033[0m end\nready\n";
        Self::new(format!("printf '{text}'; exec sleep 600"), || starts(|os| {
            os.say("plain \x1b[1mB\x1b[0m \x1b[2mD\x1b[0m \x1b[4mU\x1b[0m \x1b[7mV\x1b[0m \x1b[31mR\x1b[0m \x1b[1;32;44mM\x1b[0m end\nready\n");
        }))
    }

    pub(super) fn moves_the_cursor() -> Self {
        Self::new(r"printf '\033[2J\033[5;10Hhere'; exec sleep 600", || starts(|os| os.say("\x1b[2J\x1b[5;10Hhere")))
    }

    pub(super) fn sets_modes() -> Self {
        Self::new(r"printf '\033[?1049h\033[?1h\033[?1002h\033[?1006h\033[?2004h\033[?25lready'; exec sleep 600", || starts(|os| {
            os.say("\x1b[?1049h\x1b[?1h\x1b[?1002h\x1b[?1006h\x1b[?2004h\x1b[?25lready");
        }))
    }

    pub(super) fn counts_to(last: u32) -> Self {
        assert_eq!(last, 60, "the fake counts to 60");
        Self::new(format!("i=0; while [ $i -lt {last} ]; do i=$((i+1)); echo \"line $i\"; done; exec sleep 600"), || starts(|os| {
            for line in 1..=60 { os.say(&format!("line {line}\n")); }
        }))
    }

    /// Says its rows and columns each time they change.
    pub(super) fn says_its_size() -> Self {
        Self::new("trap 'stty size' WINCH; echo ready; while :; do sleep 0.05; done", || Box::new(|event, os| match event {
            Event::Start => {
                os.catch(libc::SIGWINCH);
                os.say("ready\n");
            }
            Event::Signal(libc::SIGWINCH) => {
                let (columns, rows) = os.size();
                os.say(&format!("{rows} {columns}\n"));
            }
            _ => {}
        }))
    }

    pub(super) fn titles_itself() -> Self {
        Self::new(r"printf '\033]2;hard at work\007ready\n'; exec sleep 600", || starts(|os| {
            os.say("\x1b]2;hard at work\x07ready\n");
        }))
    }

    pub(super) fn has_a_child() -> Self {
        Self::new("sleep 600 & echo \"child $!\"; wait", || starts(|os| {
            let child = os.spawn("sleep 600", sleeps());
            os.say(&format!("child {child}\n"));
        }))
    }

    /// Starts something in a session of its own.
    pub(super) fn has_a_stray() -> Self {
        let perl = r#"$|=1; $p = fork; if (!$p) { POSIX::setsid(); exec "sleep", "600" } print "stray $p\n"; sleep 600"#;
        Self::new(format!("exec perl -MPOSIX -e '{perl}'"), || starts(|os| {
            let stray = os.spawn_session("sleep 600", sleeps());
            os.say(&format!("stray {stray}\n"));
        }))
    }

    /// Asked to end, says so and exits with 3.
    pub(super) fn says_goodbye() -> Self {
        Self::new("trap 'echo goodbye; exit 3' TERM; echo ready; while :; do sleep 0.05; done", || Box::new(|event, os| match event {
            Event::Start => {
                os.catch(libc::SIGTERM);
                os.say("ready\n");
            }
            Event::Signal(libc::SIGTERM) => {
                os.say("goodbye\n");
                os.exit(3);
            }
            _ => {}
        }))
    }

    pub(super) fn is_stubborn() -> Self {
        Self::new("trap '' TERM HUP; echo ready; while :; do sleep 0.05; done", || starts(|os| {
            os.ignore(libc::SIGTERM);
            os.ignore(libc::SIGHUP);
            os.say("ready\n");
        }))
    }

    /// An agent whose child has started a command with `vfork`, which was stopped before it could exec. Says `released`
    /// once the command has started after all.
    pub(super) fn is_wedged() -> Self {
        let exe = std::env::current_exe().expect("this test's program");
        let exe = farcooler_core::shell::shell_quote(&exe.to_string_lossy());
        Self::new(format!("exec env {WEDGE}=1 {exe} --exact tmux_runner::contract::acts::a_vfork_wedge"), || starts(|os| {
            os.spawn("a shell", Box::new(|event, os| match event {
                Event::Start => {
                    let child = os.vfork("sleep 600", sleeps());
                    os.kill(child, libc::SIGSTOP);
                    os.after(Duration::ZERO);
                }
                _ => os.say("released\n"),
            }));
        }))
    }
}

fn says_lines(event: Event, os: &mut Os<'_>) {
    match event {
        Event::Start => {
            os.say("ready\n");
            os.becomes("cat");
            os.read();
        }
        Event::Input(line) if line.is_empty() => os.exit(0),
        Event::Input(line) => os.say(&String::from_utf8_lossy(&line)),
        Event::Timer | Event::Signal(_) => {}
    }
}

/// Set where this test binary is run as [`Act::is_wedged`].
const WEDGE: &str = "FARCOOLER_TEST_CONTRACT_WEDGE";

/// Real `vfork`, stopped between it and the exec. Does nothing as a test: `is_wedged` runs it in a pane.
#[cfg(target_os = "linux")]
#[test]
fn a_vfork_wedge() {
    if std::env::var_os(WEDGE).is_none() { return; }
    let (program, args) = (c"/bin/sleep", [c"sleep".as_ptr(), c"600".as_ptr(), std::ptr::null()]);
    // SAFETY: after `fork`, only system calls, on memory made before it.
    unsafe {
        if libc::fork() == 0 {
            // `CLONE_VFORK` without `CLONE_VM`: the parent waits as `vfork`'s does, on a private copy of memory.
            let flags = libc::c_long::from(libc::CLONE_VFORK | libc::SIGCHLD);
            if libc::syscall(libc::SYS_clone, flags, 0, 0, 0, 0) == 0 {
                libc::kill(libc::syscall(libc::SYS_getpid) as i32, libc::SIGSTOP);
                libc::execv(program.as_ptr(), args.as_ptr());
                libc::_exit(127);
            }
            let said = b"\nreleased\n";
            libc::write(1, said.as_ptr().cast(), said.len());
            loop { libc::pause(); }
        }
    }
    loop { std::thread::sleep(Duration::from_secs(60)); }
}
