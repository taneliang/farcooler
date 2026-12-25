use farcooler_store::process_cleanups::LeftProcess;

use super::{Answer, BLIND, FLAG, Held, Leader, Leftover, Lineage, Seen, ask_blocking, detached, judge, leftover_reason, seen, signal_group};
#[cfg(target_os = "macos")]
use super::responsibility;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A hold run as `farcoolerd` runs it in a pane, here without a terminal.
struct Hold { child: std::process::Child, socket: PathBuf, dir: farcooler_core::scratch::Scratch }
impl Drop for Hold {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_some() { return; }
        let _ = ask_blocking(&self.socket, "end", Duration::from_secs(7));
        // If the hold cannot yet settle, leave it accounting for orphans
        // rather than killing the one process that can end the owned group.
        if !self.socket.exists() { let _ = self.child.wait(); }
    }
}
fn hold(script: &str) -> Hold { hold_with(script, &[]) }
fn hold_with(script: &str, env: &[(&str, &str)]) -> Hold {
    launch_hold(script, env, false)
}
fn launch_hold(script: &str, env: &[(&str, &str)], ignore_sigchld: bool) -> Hold {
    let dir = farcooler_core::scratch::short("h");
    let socket = dir.path().join("t.hold.sock");
    let mut command = std::process::Command::new(crate::test_binary::daemon_binary().expect("build farcoolerd before this test"));
    command.args([FLAG, socket.to_str().unwrap(), "--", "/bin/sh", "-c", script])
        .envs(env.iter().copied()).current_dir(dir.path()).stdin(std::process::Stdio::null());
    if ignore_sigchld {
        // SAFETY: signal with a fixed disposition is async-signal-safe.
        unsafe { command.pre_exec(|| { libc::signal(libc::SIGCHLD, libc::SIG_IGN); Ok(()) }); }
    }
    let mut child = command.spawn().unwrap();
    for _ in 0..500 {
        if ask_blocking(&socket, "ready", Duration::from_secs(1)) == Answer::Said("ready".into()) { return Hold { child, socket, dir }; }
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = child.kill();
    let _ = child.wait();
    panic!("the hold never answered");
}
fn alive(pid: i32) -> bool { unsafe { libc::kill(pid, 0) == 0 } }

#[cfg(target_os = "linux")]
fn job_exited(pid: i32) -> bool {
    // kill(pid, 0) still succeeds for an unreaped zombie.
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => {
            let state = stat.rsplit_once(')').and_then(|(_, fields)| fields.split_whitespace().next())
                .expect("job stat contains a process state");
            matches!(state, "Z" | "X" | "x")
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound || error.raw_os_error() == Some(libc::ESRCH) => true,
        Err(error) => panic!("could not read process state for job {pid}: {error}"),
    }
}

#[cfg(not(target_os = "linux"))]
fn job_exited(pid: i32) -> bool { !alive(pid) }

fn pid_in(dir: &Path, name: &str) -> i32 {
    for _ in 0..500 {
        if let Ok(text) = std::fs::read_to_string(dir.join(name)) && let Ok(pid) = text.trim().parse() { return pid; }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("no {name}");
}
/// Ask the hold to stop its group, retrying while it answers `unsettled`: its own wait for the kernel to stop every
/// member is bounded, and a loaded runner can exceed it. A hold that never stops the group still fails, at the deadline.
fn stop_settled(socket: &Path) -> Answer {
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        let answer = ask_blocking(socket, "stop", Duration::from_secs(5));
        if answer != Answer::Said("unsettled".into()) || std::time::Instant::now() >= deadline { return answer; }
    }
}
fn wait_for_ticks(dir: &Path, count: usize) {
    for _ in 0..1500 {
        if ticks(dir) >= count { return; }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("the job never reached {count} ticks");
}
/// The job is signalled by the hold but reaped by init or the runner's reaper, which a loaded host runs late.
fn wait_for_exit(pid: i32) {
    for _ in 0..1500 {
        if job_exited(pid) { return; }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("the job {pid} did not end with the group");
}
fn ticks(dir: &Path) -> usize { std::fs::read(dir.join("ticks")).map_or(0, |t| t.len()) }

/// ov-1835: the census lists a hold once, as the process that answers on its socket. On macOS the pane's process is a
/// relay with the hold's own command line; listed too, a hold was counted twice and stopped through its relay.
#[test]
fn the_census_lists_a_hold_once_as_the_process_that_answers_on_its_socket() {
    let held = hold("sleep 600");
    let found = super::census::holds(held.dir.path()).expect("the process table");
    assert_eq!(found.len(), 1, "{found:?}");
    let stream = UnixStream::connect(&held.socket).unwrap();
    assert_eq!(super::peer(&stream), Some(found[0].pid), "{found:?}");
    #[cfg(target_os = "macos")]
    assert_ne!(found[0].pid, held.child.id() as i32, "the relay was listed, not the hold");
}

#[test]
fn a_hold_stops_continues_and_ends_its_agents_group() {
    let mut h = hold("/bin/sh -c 'while :; do echo t >> ticks; sleep 0.02; done' & echo $! > job; wait");
    let job = pid_in(h.dir.path(), "job");
    // Stop only a job that is demonstrably running; a fixed sleep can end before a loaded runner has run it at all.
    wait_for_ticks(h.dir.path(), 1);
    assert_eq!(stop_settled(&h.socket), Answer::Said("stopped".into()));
    let at = ticks(h.dir.path());
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(ticks(h.dir.path()), at, "the whole group stopped");
    assert_eq!(ask_blocking(&h.socket, "cont", Duration::from_secs(5)), Answer::Said("continued".into()));
    wait_for_ticks(h.dir.path(), at + 1);
    assert_eq!(ask_blocking(&h.socket, "end", Duration::from_secs(30)), Answer::Said("ended".into()));
    assert!(!h.socket.exists(), "the socket goes once the group is empty");
    wait_for_exit(job);
    assert_eq!(h.child.wait().unwrap().code(), Some(128 + libc::SIGTERM), "the agent's status, as a shell reports it");
    assert_eq!(ask_blocking(&h.socket, "stop", Duration::from_secs(1)), Answer::Gone, "an ended hold stops nothing");
}

/// ov-1712: an orphan the hold adopts is reaped while the agent still runs. A zombie left there keeps its group in
/// being, so a command that kills a group of its own could never see it go.
#[cfg(target_os = "linux")]
#[test]
fn a_hold_reaps_the_orphans_it_adopts_while_its_agent_runs() {
    // The inner shell exits at once, leaving its job to the hold.
    let h = hold("/bin/sh -c '/bin/sleep 0.2 & echo $! > orphan'; sleep 30");
    let orphan = pid_in(h.dir.path(), "orphan");
    for _ in 0..1500 {
        if !alive(orphan) { break; }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!alive(orphan), "the orphan {orphan} is still a zombie under the hold");
    assert_eq!(ask_blocking(&h.socket, "ready", Duration::from_secs(5)), Answer::Said("ready".into()), "the agent still runs");
}

/// Ends the tmux server on this socket when the test does, however it does.
#[cfg(target_os = "linux")]
struct Server(String);
#[cfg(target_os = "linux")]
impl Drop for Server { fn drop(&mut self) { farcooler_tmux::reap::reap_server(&self.0); } }

/// ov-1731: a tmux server daemonizes, so one a held test starts is reparented to the hold. Once it exits the hold must
/// reap it, or the test's teardown reads the zombie as a server that survived SIGKILL.
#[cfg(target_os = "linux")]
#[test]
fn a_hold_reaps_a_reparented_tmux_server() {
    let Some(tmux) = farcooler_core::programs::find("tmux") else { return };
    let server = Server(format!("hold-reap-{}", std::process::id()));
    let start = format!("{} -L {} -f /dev/null", farcooler_core::shell::shell_quote(&tmux.to_string_lossy()), server.0);
    let h = hold(&format!("{start} new-session -d 'sleep 60' && {start} display-message -p '#{{pid}}' > server; sleep 30"));
    let pid = pid_in(h.dir.path(), "server");
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
    let parent = stat.rsplit_once(')').unwrap().1.split_whitespace().nth(1).unwrap();
    assert_eq!(parent, h.child.id().to_string(), "the server was reparented to the hold");
    farcooler_tmux::reap::reap_server(&server.0);
    assert!(!alive(pid), "the tmux server {pid} is still a zombie under the hold");
}

/// ov-1731: the same once the agent has exited, while the hold waits on what left its group. The exited leader stays
/// unreaped, and must not keep the hold from reaping the others.
#[cfg(target_os = "linux")]
#[test]
fn a_hold_reaps_the_orphans_it_adopts_after_its_agent_exits() {
    // The stray outlives the agent, and the hold's first signal to stop it. Its inner shell exits at once, leaving that
    // shell's job to the hold.
    let h = hold("setsid /bin/sh -c 'trap \"\" TERM; echo $$ > stray; while [ ! -e go ]; do sleep 0.02; done; \
        /bin/sh -c \"/bin/sleep 0.2 & echo \\$! > orphan\"; exec sleep 30' & while [ ! -s stray ]; do sleep 0.02; done");
    let stray = Stray(pid_in(h.dir.path(), "stray"));
    let leader: i32 = match ask_blocking(&h.socket, "group", Duration::from_secs(5)) {
        Answer::Said(group) => group.parse().unwrap(),
        other => panic!("no group: {other:?}"),
    };
    wait_for_exit(leader);
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    let orphan = pid_in(h.dir.path(), "orphan");
    for _ in 0..1500 {
        if !alive(orphan) { break; }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!alive(orphan), "the orphan {orphan} is still a zombie under the hold");
    drop(stray);
}

/// The agent exiting by itself ends what it left in its group, and the hold exits with its status, so the pane dies
/// as it did before the hold existed.
#[test]
fn an_agent_that_exits_takes_its_group_with_it() {
    let mut h = hold("/bin/sleep 30 & echo $! > job; while [ ! -f go ]; do sleep 0.01; done; exit 7");
    let job = pid_in(h.dir.path(), "job");
    let was_alive = !job_exited(job);
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    assert_eq!(h.child.wait().unwrap().code(), Some(7));
    assert!(was_alive, "the job was alive before the agent exited");
    assert!(job_exited(job), "the job it left in its group ended");
    assert!(!h.socket.exists());
}

#[test]
fn a_finished_builder_kills_a_job_that_ignores_sigterm_and_records_the_command() {
    let mut h = hold(r#"/bin/sh -c "trap '' TERM; echo \$\$ > job; exec /bin/sleep 60" &
        while [ ! -f go ]; do sleep 0.01; done; exit 0"#);
    let job = pid_in(h.dir.path(), "job");
    assert!(alive(job));
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let answer = loop {
        if let Some(status) = h.child.try_wait().unwrap() { break status; }
        assert!(std::time::Instant::now() < deadline, "the builder did not end");
        std::thread::sleep(Duration::from_millis(10));
    };
    assert!(answer.success());
    assert!(job_exited(job), "the TERM-resistant job is gone");
    let reason = super::cleanup_reason(&h.socket).expect("the hold recorded its cleanup");
    assert!(reason.contains(&format!("sleep 60 (PID {job})")), "{reason}");
}

#[test]
fn ov_1475_a_hold_restores_child_accounting_when_its_launcher_ignored_sigchld() {
    let mut h = launch_hold("echo $$ > agent; while [ ! -f go ]; do sleep 0.01; done; exit 0", &[], true);
    let agent = pid_in(h.dir.path(), "agent");
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    for _ in 0..300 {
        if let Some(status) = h.child.try_wait().unwrap() {
            assert_eq!(status.code(), Some(0));
            assert!(!h.socket.exists());
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    // Clean up the test's hold only after the agent is gone.
    if job_exited(agent) {
        let _ = h.child.kill();
        let _ = h.child.wait();
    }
    panic!("the hold never observed its agent's exit");
}

#[test]
fn a_hangup_ends_the_agent_and_exits_the_hold() {
    let mut h = hold("echo $$ > agent; exec /bin/sleep 30");
    let agent = pid_in(h.dir.path(), "agent");
    assert!(alive(agent));
    // SAFETY: the hold (the relay on macOS) is our own unreaped child.
    assert_eq!(unsafe { libc::kill(h.child.id() as i32, libc::SIGHUP) }, 0);
    for _ in 0..500 {
        if let Some(status) = h.child.try_wait().unwrap() {
            assert_eq!(status.code(), Some(128 + libc::SIGTERM));
            assert!(!alive(agent), "the hold reaped its agent");
            assert!(!h.socket.exists(), "the hold removed its socket");
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = ask_blocking(&h.socket, "end", Duration::from_secs(5));
    h.child.wait().unwrap();
    panic!("the hold did not exit on SIGHUP");
}

/// Set in the held copy of this test binary that makes itself into a wedge.
#[cfg(target_os = "linux")]
const WEDGE: &str = "FARCOOLER_TEST_VFORK_WEDGE";

/// What macOS does to a stop (ov-2085), on a scripted kernel: the group reads as stopped, and then a fork or an exec
/// that was under way puts a running process in it. Only another look finds that one, and only another stop stops it.
#[test]
fn a_stop_is_not_settled_until_what_was_under_way_has_landed() {
    use std::cell::Cell;
    // The newcomer lands after look `lands`. Says whether the group settled, and whether the newcomer was then stopped.
    let stop = |still_looks: u32, lands: u32| {
        let (looks, newcomer_runs, landed) = (Cell::new(0), Cell::new(false), Cell::new(false));
        let settled = super::settle(still_looks, |signal| newcomer_runs.set(landed.get() && signal == libc::SIGCONT), || {
            looks.set(looks.get() + 1);
            !newcomer_runs.get()
        }, || if looks.get() == lands && !landed.replace(true) { newcomer_runs.set(true); });
        // An answer given before it landed never stopped it.
        (settled, landed.get() && !newcomer_runs.get())
    };
    assert_eq!(stop(1, 1), (true, false), "one look answers before it lands");
    assert_eq!(stop(3, 1), (true, true));
    assert_eq!(stop(3, 2), (true, true));
    assert!(!super::settle(3, |_| {}, || false, || {}), "a group that never stops is unsettled");
    let turn = Cell::new(false);
    assert!(!super::settle(3, |_| {}, || turn.replace(!turn.get()), || {}), "nor is one that is stopped every other look");
}

/// Runs only as a hold's program. Forks a single-threaded child that `vfork`s a grandchild which stops itself before
/// it could exec: the state a SIGSTOP leaves a shell in when it lands while the shell is starting a command.
#[cfg(target_os = "linux")]
#[test]
fn a_vfork_wedge_for_a_hold_to_stop() {
    if std::env::var_os(WEDGE).is_none() { return; }
    // SAFETY: after `fork`, only raw system calls, on a path made before it.
    unsafe {
        if libc::fork() == 0 {
            // `CLONE_VFORK` without `CLONE_VM`: the parent waits as `vfork`'s does, on a private copy of memory.
            let flags = libc::c_long::from(libc::CLONE_VFORK | libc::SIGCHLD);
            if libc::syscall(libc::SYS_clone, flags, 0, 0, 0, 0) == 0 {
                libc::kill(libc::syscall(libc::SYS_getpid) as i32, libc::SIGSTOP);
                libc::_exit(0);
            }
            libc::close(libc::open(c"released".as_ptr(), libc::O_CREAT | libc::O_WRONLY, 0o600));
            loop { libc::pause(); }
        }
    }
    loop { std::thread::sleep(Duration::from_secs(60)); }
}

/// ov-1504: the group could never settle, so the hold refused the pause. Deterministic here; on CI the shell of the
/// native pause test was caught this way by chance.
#[cfg(target_os = "linux")]
#[test]
fn a_stop_settles_a_group_caught_between_vfork_and_exec() {
    let exe = std::env::current_exe().unwrap();
    let script = format!("exec {} --exact native_hold::tests::a_vfork_wedge_for_a_hold_to_stop",
        farcooler_core::shell::shell_quote(&exe.to_string_lossy()));
    let h = hold_with(&script, &[(WEDGE, "1")]);
    let group: i32 = match ask_blocking(&h.socket, "group", Duration::from_secs(5)) {
        Answer::Said(word) => word.parse().unwrap(),
        other => panic!("no group: {other:?}"),
    };
    let wedged = || std::fs::read_dir("/proc").unwrap().flatten().any(|entry| {
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { return false };
        let Some((_, rest)) = stat.rsplit_once(')') else { return false };
        let fields: Vec<_> = rest.split_whitespace().collect();
        fields[0] == "D" && fields[2].parse() == Ok(group)
    });
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while !wedged() {
        assert!(std::time::Instant::now() < deadline, "the parent never waited on its stopped vfork child");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!h.dir.path().join("released").exists());
    assert_eq!(ask_blocking(&h.socket, "stop", Duration::from_secs(10)), Answer::Said("stopped".into()));
    assert!(!wedged(), "stopped means every member is stopped");
    assert_eq!(ask_blocking(&h.socket, "cont", Duration::from_secs(5)), Answer::Said("continued".into()));
}

/// One reply line from a raw client.
fn reply(stream: &UnixStream) -> String {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).unwrap();
    line.trim().to_owned()
}

/// ov-1330 review: a landing gate tells the hold `stop` and then `cont` without waiting for either answer. If the
/// stop's words arrive after the continue's, the stop must still be done first, or the builder stays stopped with no
/// gate left to continue it.
#[test]
fn a_stop_asked_first_is_done_first_even_when_its_words_arrive_last() {
    let mut h = hold("/bin/sh -c 'while :; do echo t >> ticks; sleep 0.02; done' & wait");
    std::thread::sleep(Duration::from_millis(100));
    let mut stop = UnixStream::connect(&h.socket).unwrap();
    let mut cont = UnixStream::connect(&h.socket).unwrap();
    cont.write_all(b"cont\n").unwrap();
    // The continue has arrived; the stop, asked first, has not.
    std::thread::sleep(Duration::from_millis(300));
    stop.write_all(b"stop\n").unwrap();
    assert_eq!(reply(&stop), "stopped");
    assert_eq!(reply(&cont), "continued");
    let at = ticks(h.dir.path());
    std::thread::sleep(Duration::from_millis(300));
    assert!(ticks(h.dir.path()) > at, "the later continue was done last, so the group runs");
    assert_eq!(ask_blocking(&h.socket, "end", Duration::from_secs(30)), Answer::Said("ended".into()));
    h.child.wait().unwrap();
}

/// Disconnect after the stop reply but before confirming it, both with and without an earlier gate.
#[test]
fn an_unconfirmed_pause_rolls_back_only_its_own_stop() {
    let mut h = hold("while :; do sleep 0.02; done");
    let wait = Duration::from_secs(5);
    for gate in [false, true] {
        if gate {
            assert_eq!(ask_blocking(&h.socket, "stop", wait), Answer::Said("stopped".into()));
        }
        let mut manual = UnixStream::connect(&h.socket).unwrap();
        manual.write_all(b"pause\n").unwrap();
        assert_eq!(reply(&manual), "stopped");
        drop(manual);
        let expected = Answer::Said(if gate { "stopped" } else { "unsettled" }.into());
        let mut state = ask_blocking(&h.socket, "stopped", wait);
        for _ in 0..20 {
            if state == expected { break; }
            std::thread::sleep(Duration::from_millis(10));
            state = ask_blocking(&h.socket, "stopped", wait);
        }
        assert_eq!(state, expected);
    }
    assert_eq!(ask_blocking(&h.socket, "end", wait), Answer::Said("ended".into()));
    h.child.wait().unwrap();
}

/// A command that leaves the agent's group (a new session) and ignores the agent's termination, appending to `work`
/// until it is killed.
const STRAY: &str = "perl -MPOSIX -e 'setsid; $SIG{TERM} = q(IGNORE); $SIG{HUP} = q(IGNORE); \
    while (1) { open(F, q(>>work)); print F 1; close F; select(undef, undef, undef, 0.02) }'";

/// The test's own stray, killed when the test ends however it ends, in case the hold never ended it.
struct Stray(i32);
impl Drop for Stray { fn drop(&mut self) { unsafe { libc::kill(self.0, libc::SIGKILL); } } }
fn work(dir: &Path) -> usize { std::fs::read(dir.join("work")).map_or(0, |w| w.len()) }
fn working(dir: &Path) -> bool {
    let at = work(dir);
    std::thread::sleep(Duration::from_millis(200));
    work(dir) > at
}

/// Some macOS launch environments report each process as responsible for itself.
/// Probe with a child independent of the hold so a broken relay cannot hide a regression.
#[cfg(target_os = "macos")]
fn inherits_responsibility() -> bool {
    let mut child = std::process::Command::new("/bin/sh")
        .args(["-c", "echo ready; read -r stop || :"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn().unwrap();
    let mut ready = String::new();
    let read = BufReader::new(child.stdout.take().unwrap()).read_line(&mut ready);
    let pid = child.id() as i32;
    let responsible = responsibility::of(pid);
    drop(child.stdin.take());
    assert!(child.wait().unwrap().success(), "the responsibility probe exited cleanly");
    read.unwrap();
    assert_eq!(ready.trim(), "ready");
    if responsible == Some(pid) {
        eprintln!("macOS reports the probe child as responsible for itself; inherited responsibility is unavailable");
        return false;
    }
    assert_eq!(responsible, responsibility::of(std::process::id() as i32));
    assert!(responsible.is_some(), "macOS must identify the probe child's responsible process");
    true
}

/// The stray ignores `SIGTERM` and `SIGHUP`, so only the hold's own kill ends it (ov-1816). `ended` is said only once
/// it is gone, as it always was (ov-1330 review); the hold no longer waits for someone else to end it.
fn ends_the_stray(mut h: Hold) {
    let stray = Stray(pid_in(h.dir.path(), "stray"));
    for _ in 0..100 { if work(h.dir.path()) > 0 { break; } std::thread::sleep(Duration::from_millis(10)); }
    // It is given a moment first, and until it is gone nothing says the agent has ended.
    let now = ask_blocking(&h.socket, "end-now", Duration::from_secs(30));
    assert_eq!(now, Answer::Said("unsettled".into()), "a stray at work is not an ended agent");
    let answer = ask_blocking(&h.socket, "end", Duration::from_secs(30));
    // The hold also looks by itself. It can finish before this request gets a reply.
    assert!(answer == Answer::Said("ended".into()) || answer == Answer::Gone, "{answer:?}");
    assert!(!h.socket.exists());
    assert!(!working(h.dir.path()), "`ended` was said of work that went on");
    assert_eq!(h.child.wait().unwrap().code(), Some(128 + libc::SIGTERM));
    assert!(job_exited(stray.0), "the stray outlived its hold");
    let outcome = super::leftovers_outcome(&h.socket);
    assert_eq!(outcome.left, None, "a finished cleanup asks for nothing (ov-2083)");
    let said = outcome.done.first().expect("the ticket is told what was stopped");
    assert!(said.starts_with("The engine stopped processes the agent left running: ") && said.contains(&format!("(PID {})", stray.0)), "{said}");
}

/// What the engine reads of a hold that is still looking after its agent has gone: how it exited, and what of it is
/// still running (ov-1882: only the engine's real-pane tests reached this before).
#[test]
fn a_hold_says_how_its_agent_exited_and_what_is_still_running() {
    let mut h = hold(&format!("{STRAY} & echo $! > stray; while [ ! -f go ]; do sleep 0.01; done; exit 3"));
    let stray = Stray(pid_in(h.dir.path(), "stray"));
    for _ in 0..500 { if work(h.dir.path()) > 0 { break; } std::thread::sleep(Duration::from_millis(10)); }
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    // The stray ignores SIGTERM, so the hold is still there to ask for its whole grace.
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let (code, natural, group_empty, leftovers) = loop {
        let Answer::Said(said) = ask_blocking(&h.socket, "status", Duration::from_secs(5)) else { panic!("the hold went first") };
        if let super::HoldStatus::Exited { code, natural, group_empty, leftovers, .. } = serde_json::from_str(&said).unwrap() {
            break (code, natural, group_empty, leftovers);
        }
        assert!(std::time::Instant::now() < deadline, "the agent never exited");
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_eq!((code, natural, group_empty), (3, true, true));
    assert!(leftovers.iter().any(|left| left.pid == stray.0), "{:?}", leftovers.iter().map(|l| l.pid).collect::<Vec<_>>());
    assert_eq!(h.child.wait().unwrap().code(), Some(3));
}

/// While a hold is still stopping a stray, it says which of the rest are meant to go on running, and what is under them,
/// so a build released then asks nobody to stop those (ov-2083).
#[cfg(target_os = "linux")]
#[test]
fn ov_2083_a_hold_says_which_leftovers_it_keeps() {
    let mut h = hold(&format!("printf '#!/usr/bin/perl\\nuse POSIX; setsid; if (!fork) {{ exec qw(sleep 600) }} \
        open(F, q(>cache)); print F $$; close F; sleep 600;\\n' > sccache; chmod 700 sccache; ./sccache & \
        {STRAY} & echo $! > stray; while [ ! -s cache ] || [ ! -s work ]; do sleep 0.01; done; exit 0"));
    let (cache, stray) = (Stray(pid_in(h.dir.path(), "cache")), Stray(pid_in(h.dir.path(), "stray")));
    let under = Stray(super::children_of(cache.0).unwrap()[0]);
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let (leftovers, kept) = loop {
        let Answer::Said(said) = ask_blocking(&h.socket, "status", Duration::from_secs(5)) else { panic!("the hold went first") };
        if let super::HoldStatus::Exited { leftovers, kept, .. } = serde_json::from_str(&said).unwrap() { break (leftovers, kept); }
        assert!(std::time::Instant::now() < deadline, "the agent never exited");
        std::thread::sleep(Duration::from_millis(10));
    };
    let set = |pids: Vec<i32>| pids.into_iter().collect::<std::collections::BTreeSet<_>>();
    assert_eq!(set(leftovers.iter().map(|left| left.pid).collect()), set(vec![cache.0, under.0, stray.0]));
    assert_eq!(set(kept.clone()), set(vec![cache.0, under.0]));
    let said = super::released_outcome(&leftovers, &kept);
    assert!(said.left.unwrap().text.ends_with(&format!("To stop it, run: kill {}", stray.0)));
    assert!(said.done[0].contains(&format!("(PID {})", cache.0)), "{:?}", said.done);
    assert_eq!(h.child.wait().unwrap().code(), Some(0));
    assert!(alive(cache.0) && alive(under.0));
}

/// A compile cache's server that a step started in its view serves that step alone, and could write no other's tree. So
/// it ends with the step, where one outside a view is kept ([`ov_2083_a_hold_says_which_leftovers_it_keeps`], ov-2140).
#[cfg(target_os = "linux")]
#[test]
fn a_compile_cache_started_in_a_view_ends_with_its_step() {
    let view = "bwrap --unshare-user --dev-bind / /";
    let works = std::process::Command::new("/bin/sh").args(["-c", &format!("{view} -- true")]).stderr(std::process::Stdio::null()).status();
    if !works.is_ok_and(|status| status.success()) { eprintln!("bwrap can't make a view here; skipped"); return; }
    let mut h = hold(&format!("printf '#!/usr/bin/perl\\nuse POSIX; exit if fork; setsid; \
        open(C, qq(/proc/$$/comm)); open(N, q(>name)); print N <C>; close N; open(F, q(>cache)); print F $$; close F; sleep 600;\\n' > sccache; chmod 700 sccache; {view} -- ./sccache; \
        while [ ! -s cache ]; do sleep 0.01; done; exit 0"));
    let cache = Stray(pid_in(h.dir.path(), "cache"));
    assert_eq!(h.child.wait().unwrap().code(), Some(0));
    assert_eq!(std::fs::read_to_string(h.dir.path().join("name")).unwrap(), "sccache\n", "the hold knows it by this name");
    assert!(job_exited(cache.0), "the server outlived the step whose view it was in");
    let outcome = super::leftovers_outcome(&h.socket);
    assert!(outcome.left.is_none() && outcome.done.iter().any(|said| said.starts_with("The engine stopped") && said.contains(&format!("(PID {})", cache.0))),
        "{:?}", outcome.done);
}

/// A VM a builder left is its owner's to stop (ov-1604), so the hold leaves it, and what runs under it, going.
#[test]
fn a_vm_the_agent_left_is_spared_with_everything_under_it() {
    let mut h = hold("perl -MPOSIX -e 'setsid; exec @ARGV' /bin/bash -c 'sleep 600 & echo $! > under; wait; :' \
        /opt/homebrew/bin/limactl hostagent --pidfile /x/.lima/fcdiag/ha.pid fcdiag & echo $! > vm; \
        while [ ! -f go ]; do sleep 0.01; done; exit 0");
    let (vm, under) = (Stray(pid_in(h.dir.path(), "vm")), Stray(pid_in(h.dir.path(), "under")));
    settled(vm.0);
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    assert_eq!(h.child.wait().unwrap().code(), Some(0));
    assert!(!job_exited(vm.0), "the VM was stopped");
    assert!(!job_exited(under.0), "what runs under the VM was stopped");
}

/// ov-1330 review: the group being empty is not quiescence while something the agent started outside it still works.
#[test]
fn a_process_that_left_the_group_is_ended_before_end_succeeds() {
    ends_the_stray(hold(&format!("{STRAY} & echo $! > stray; while :; do sleep 1; done")));
}

/// The same when the stray's parent exited long before `end`: on Linux it was reparented to the hold, on macOS to
/// launchd, where the kernel still names the parent it was forked by.
#[test]
fn a_stray_whose_parent_exited_first_is_still_ended() {
    // Publish the stray's PID only after the subshell that started it has exited.
    let h = hold(&format!("( {STRAY} & echo $! > forked; sleep 0.5 ); mv forked stray; while :; do sleep 1; done"));
    ends_the_stray(h);
}

/// ov-1330 review (fix round 2): the stray's parent exits at once, so the hold may never have seen it, and here it
/// certainly has not: the hold is started blind (it learns no lineage; debug builds only). On macOS only
/// responsibility can then find the stray, on Linux the subreaper; either way `end` must not say `ended` while it
/// writes.
#[test]
fn a_stray_whose_parent_the_hold_never_saw_is_ended_before_end_succeeds() {
    #[cfg(target_os = "macos")]
    if !inherits_responsibility() { return; }
    ends_the_stray(hold_with(&format!("( {STRAY} & echo $! > stray ); while :; do sleep 1; done"), &[(BLIND, "1")]));
}

/// macOS: the pane's process is a relay; the hold it starts is responsible for itself, and so for everything the
/// agent starts, while the relay is not.
#[cfg(target_os = "macos")]
#[test]
fn the_hold_is_responsible_for_its_agent_and_the_relay_is_not() {
    if !inherits_responsibility() { return; }
    let mut h = hold("echo $PPID > hold; echo $$ > agent; while :; do sleep 1; done");
    let (relay, held, agent) = (h.child.id() as i32, pid_in(h.dir.path(), "hold"), pid_in(h.dir.path(), "agent"));
    let (held_responsibility, agent_responsibility, relay_responsibility) =
        (responsibility::of(held), responsibility::of(agent), responsibility::of(relay));
    assert_eq!(ask_blocking(&h.socket, "end", Duration::from_secs(30)), Answer::Said("ended".into()));
    assert_eq!(h.child.wait().unwrap().code(), Some(128 + libc::SIGTERM), "the relay exits with the hold's status");
    assert_ne!(relay, held, "tmux's process relays to a hold of its own");
    assert_eq!(held_responsibility, Some(held));
    assert_eq!(agent_responsibility, Some(held));
    assert_ne!(relay_responsibility, Some(held));
}

/// An agent that ends what it started outside its group on SIGTERM (as Codex does) ends cleanly.
#[test]
fn an_agent_that_ends_its_own_stray_ends() {
    let mut h = hold(&format!("{STRAY} & S=$!; echo $S > stray; trap 'kill -9 $S; exit 0' TERM; while :; do sleep 0.05; done"));
    let stray = Stray(pid_in(h.dir.path(), "stray"));
    for _ in 0..100 { if work(h.dir.path()) > 0 { break; } std::thread::sleep(Duration::from_millis(10)); }
    assert_eq!(ask_blocking(&h.socket, "end", Duration::from_secs(30)), Answer::Said("ended".into()));
    assert_eq!(h.child.wait().unwrap().code(), Some(0));
    assert!(!working(h.dir.path()), "the stray is gone");
    drop(stray);
}

/// ov-1583: a fixture the agent's tests leaked (here a stray naming a file in this test's own scratch root, as a test
/// tmux server names its config) left the group, but it is the run's, and ending the run ends it. A cancel used to
/// wait on one in Uncertain ("Waiting for processes left by the agent to exit: tmux") until someone killed it by hand.
#[test]
fn ending_a_run_ends_the_test_fixtures_it_leaked_in_the_temp_folder() {
    let config = farcooler_core::scratch::dir("fixture").join("tmux.conf");
    let quoted = farcooler_core::shell::shell_quote(config.to_str().unwrap());
    let mut h = hold(&format!("{STRAY} {quoted} & echo $! > stray; while :; do sleep 1; done"));
    let stray = Stray(pid_in(h.dir.path(), "stray"));
    for _ in 0..100 { if work(h.dir.path()) > 0 { break; } std::thread::sleep(Duration::from_millis(10)); }
    assert_eq!(ask_blocking(&h.socket, "end-now", Duration::from_secs(30)), Answer::Said("ended".into()),
        "the leaked fixture kept the run from ending");
    assert!(!h.socket.exists());
    assert_eq!(h.child.wait().unwrap().code(), Some(128 + libc::SIGTERM));
    for _ in 0..200 { if job_exited(stray.0) { break; } std::thread::sleep(Duration::from_millis(10)); }
    assert!(job_exited(stray.0), "the fixture (PID {}) outlived the run", stray.0);
    drop(stray);
}

/// Only a command that names a test scratch root (`farcooler_core::scratch`) under the temp folder is a fixture.
#[test]
fn a_fixture_names_a_test_scratch_root_in_the_temp_folder() {
    let temps = ["/var/folders/ab/xyz/T".to_owned(), "/private/var/folders/ab/xyz/T".to_owned()];
    for fixture in [
        "tmux -L farcooler-1 -f /var/folders/ab/xyz/T/fc-t4512-3fa9c/fixture-0/tmux.conf new-session -d",
        "/usr/bin/perl /private/var/folders/ab/xyz/T/fc-t77-0/x",
        "farcoolerd --home /var/folders/ab/xyz/T//fc-t12-ab",
    ] {
        assert!(super::names_fixture(fixture, &temps), "{fixture}");
    }
    for other in [
        "/bin/sh -c while :; do sleep 0.2; done",
        "tmux -L farcooler-1 -f /Users/me/Library/tmux.conf",
        "cat /var/folders/ab/xyz/T/fc-tmp/file",
        "cat /var/folders/ab/xyz/T/fc-t/file",
        "cat /var/folders/ab/xyz/T/fc-t12/file",
        "cat /fixture/fc-t12-ab/file",
        "cat /var/folders/ab/xyz/Tother/fc-t12-ab",
    ] {
        assert!(!super::names_fixture(other, &temps), "{other}");
    }
}

/// A pid stops being the agent's the moment the hold reaps it, so the hold signals nothing after that, even when the
/// number is (as here) a live process.
#[test]
fn a_reaped_leader_is_never_signalled() {
    let mut other = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
    let pid = other.id() as i32;
    let held = Held { leader: Leader(pid), reaped: Some(0), lineage: Lineage::new().unwrap(), gate_stop: false, strays: Default::default(), leftovers: Default::default(), end_requested: false, reported_kill: false };
    assert!(!signal_group(&held, libc::SIGKILL));
    std::thread::sleep(Duration::from_millis(50));
    assert!(alive(pid));
    other.kill().unwrap();
    other.wait().unwrap();
}

/// Where a native agent is signalled, and what each file may do.
const NATIVE: [(&str, Rule); 10] = [
    ("src/native_hold/census.rs", Rule::NoSignals),
    ("src/workflow_runtime/recovery/hold_reconcile.rs", Rule::NoSignals),
    ("src/native_hold/leftovers.rs", Rule::NoSignals),
    ("src/native_hold/strays.rs", Rule::OnlySignalStray),
    ("src/workflow_runtime/native/coding_native.rs", Rule::NoSignals),
    ("src/workflow_runtime/native/coding_native_quiesce.rs", Rule::NoSignals),
    ("src/workflow_runtime/native/native_control.rs", Rule::NoSignals),
    ("src/native_hold.rs", Rule::OnlySignalGroup),
    ("src/yielding.rs", Rule::NoProcessListing),
    ("src/yielding/heavy_queue.rs", Rule::NoSignals),
];
#[derive(Clone, Copy)]
enum Rule { NoSignals, OnlySignalGroup, OnlySignalStray, NoProcessListing }
const SIGNALS: [&str; 6] = ["libc::kill(", "killpg(", "libc::raise(", "sigqueue(", "Command::new(\"kill\")", "pidfd_send_signal"];
const LISTINGS: [&str; 3] = ["under_tty(", "proc_table::", "foreground::parse("];

/// What `rule` finds wrong with a file's text. Test modules are left out: they assert with `kill(pid, 0)`.
fn violations(text: &str, rule: Rule) -> Vec<String> {
    let shipped = text.find("\n#[cfg(test)]\nmod ").or_else(|| text.find("\n#[cfg(test)]\npub(super) mod ")).map_or(text, |at| &text[..at]);
    let found = |needles: &[&str]| -> Vec<String> {
        shipped.lines().filter(|l| !l.trim_start().starts_with("//"))
            .filter(|l| needles.iter().any(|n| l.contains(n))).map(str::to_owned).collect()
    };
    match rule {
        Rule::NoSignals => found(&SIGNALS),
        Rule::NoProcessListing => found(&LISTINGS),
        // A gate's pause outside the group (ov-1732): one signal in each platform's `signal_proven`, to a pidfd, or to
        // a pid just proven to be the one meant.
        Rule::OnlySignalStray => {
            let calls = found(&SIGNALS);
            let confirmed = shipped.split("fn signal_proven(").skip(1)
                .map(|rest| rest.split("\n}\n").next().unwrap_or("").lines()
                    .filter(|l| l.contains("SYS_pidfd_send_signal, fd,")
                        || l.contains("unsafe { libc::kill(pid, signal) == 0 }")).count())
                .sum::<usize>();
            if calls.len() == confirmed && confirmed <= 2 { Vec::new() } else { calls }
        }
        Rule::OnlySignalGroup => {
            // The group signal inside `signal_group`, and on macOS the relay passing a hangup to the hold it spawned
            // and has not reaped; nothing else.
            let calls = found(&SIGNALS);
            let body = |name: &str| shipped.split(name).nth(1).and_then(|rest| rest.split("\n}\n").next()).unwrap_or("");
            let only = |name: &str| shipped.matches(name).count() == 1;
            let group = body("fn signal_group(").lines().filter(|l| l.contains("libc::killpg(held.leader.0,")).count();
            let relay = body("fn relay(");
            let relayed = relay.lines().filter(|l| l.contains("libc::kill(hold,")).count();
            let spawned = relay.matches("libc::posix_spawn(&mut hold,").count() == 1 && relay.matches("hold =").count() == 0;
            // A fixture the agent's tests leaked (ov-1583): one signal in each platform's `signal_fixture`, at the pid
            // it has just confirmed is still that fixture.
            let fixture: usize = shipped.split("fn signal_fixture(").skip(1)
                .map(|rest| rest.split("\n}\n").next().unwrap_or("").lines()
                    .filter(|l| SIGNALS.iter().any(|n| l.contains(n))).count())
                .sum();
            let confirmed: usize = shipped.split("fn signal_fixture(").skip(1)
                .map(|rest| rest.split("\n}\n").next().unwrap_or("").lines()
                    .filter(|l| l.contains("libc::kill(pid, libc::SIGKILL)") || l.contains("SYS_pidfd_send_signal, fd,")).count())
                .sum();
            let relay_ok = only("fn relay(") && relayed == 1 && spawned;
            let fine = only("fn signal_group(") && group == 1 && fixture == confirmed && fixture <= 2
                && (calls.len() == 1 + fixture || (relay_ok && calls.len() == 2 + fixture));
            if fine { Vec::new() } else { calls }
        }
    }
}

/// ov-1330: no native signal targets a pid found by looking. Only the hold signals, only through `signal_group`,
/// whose only target is the leader it forked and has not reaped.
#[test]
fn the_native_engine_signals_only_its_own_group() {
    for (file, rule) in NATIVE {
        let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(file)).unwrap();
        let bad = violations(&text, rule);
        assert!(bad.is_empty(), "{file} signals outside the hold's own group (ov-1330): {bad:#?}");
    }
}

/// The check above fails on each thing it forbids.
#[test]
fn the_signal_check_catches_what_it_forbids() {
    let pane = "fn quiesce() {\n    for pid in table.under_tty(tty) { unsafe { libc::kill(pid, libc::SIGKILL); } }\n}\n";
    assert!(!violations(pane, Rule::NoSignals).is_empty());
    assert!(!violations(pane, Rule::NoProcessListing).is_empty());
    assert!(!violations("fn f() { unsafe { libc::killpg(g, 9); } }\n", Rule::NoSignals).is_empty());
    let hold = "fn signal_group(held: &Held, signal: i32) -> bool {\n    unsafe { libc::killpg(held.leader.0, signal) == 0 }\n}\n";
    assert!(violations(hold, Rule::OnlySignalGroup).is_empty());
    let fixture = "fn signal_fixture(pid: i32, id: u64) -> bool {\n    unsafe { libc::kill(pid, libc::SIGKILL) == 0 }\n}\n";
    assert!(violations(&format!("{hold}{fixture}"), Rule::OnlySignalGroup).is_empty(), "a confirmed fixture");
    let other = "fn signal_fixture(pid: i32, id: u64) -> bool {\n    unsafe { libc::kill(pid, libc::SIGTERM) == 0 }\n}\n";
    assert!(!violations(&format!("{hold}{other}"), Rule::OnlySignalGroup).is_empty(), "another signal in it");
    let second = format!("{hold}fn other(pid: i32) {{ unsafe {{ libc::killpg(pid, 9); }} }}\n");
    assert!(!violations(&second, Rule::OnlySignalGroup).is_empty(), "a second signal call");
    let elsewhere = "fn signal_group(held: &Held, signal: i32) -> bool {\n    unsafe { libc::killpg(found_pid, signal) == 0 }\n}\n";
    assert!(!violations(elsewhere, Rule::OnlySignalGroup).is_empty(), "a target other than the forked leader");
    let relay = "fn relay() -> i32 {\n    let mut hold: i32 = 0;\n    libc::posix_spawn(&mut hold, p, a, e);\n    unsafe { libc::kill(hold, libc::SIGHUP); }\n}\n";
    assert!(violations(&format!("{hold}{relay}"), Rule::OnlySignalGroup).is_empty(), "the relay's hangup to its own child");
    let found = relay.replace("let mut hold: i32 = 0;", "let mut hold: i32 = 0;\n    hold = found_pid;");
    assert!(!violations(&format!("{hold}{found}"), Rule::OnlySignalGroup).is_empty(), "the relay signalling a pid it did not spawn");
    let unspawned = relay.replace("libc::posix_spawn(&mut hold, p, a, e);", "");
    assert!(!violations(&format!("{hold}{unspawned}"), Rule::OnlySignalGroup).is_empty(), "a relay that spawned nothing");
    // Test modules may assert with `kill(pid, 0)`.
    assert!(violations("fn f() {}\n#[cfg(test)]\nmod tests { fn g() { unsafe { libc::kill(1, 0); } } }\n", Rule::NoSignals).is_empty());
}


// A macOS observation gap: when responsibility comes back as self and the
// intermediary exits between snapshots, the orphan carries neither link.
#[cfg(target_os = "macos")]
#[test]
fn ov_1475_self_responsibility_cannot_identify_an_unseen_orphan() {
    let mut lineage = Lineage::new().unwrap();
    // Disclaim explicitly so this also exercises the gap in an environment
    // that normally inherits responsibility. The intermediate parent exits
    // before the first lineage snapshot.
    let mut parent = std::process::Command::new("/usr/bin/python3").args(["-c", r#"
import ctypes as c
import os
lib = c.CDLL(None)
attr = c.c_void_p()
assert lib.posix_spawnattr_init(c.byref(attr)) == 0
assert lib.responsibility_spawnattrs_setdisclaim(c.byref(attr), 1) == 0
program = b'/usr/bin/python3'
script = b'''
import os
with open("/dev/null", "r+b") as null:
    for fd in (0, 1, 2):
        os.dup2(null.fileno(), fd)
os.setsid()
os.execv("/bin/sleep", ["sleep", "3"])
'''
argv = (c.c_char_p * 4)(program, b'-c', script, None)
env = (c.c_char_p * (len(os.environb) + 1))(*(k + b'=' + v for k, v in os.environb.items()), None)
pid = c.c_int()
assert lib.posix_spawn(c.byref(pid), program, None, c.byref(attr), argv, env) == 0
assert lib.posix_spawnattr_destroy(c.byref(attr)) == 0
print(pid.value)
    "#]).stdout(std::process::Stdio::piped()).spawn().unwrap();
    let leader = parent.id() as i32;
    // Read one line without waiting for the child's inherited stdout to close.
    let mut pid = String::new();
    BufReader::new(parent.stdout.take().unwrap()).read_line(&mut pid).unwrap();
    assert!(parent.wait().unwrap().success());
    let pid: i32 = pid.trim().parse().unwrap();
    let row = (0..100).find_map(|_| {
        let row = super::rows()?.into_iter().find(|row| row.pid == pid && row.pgid == pid);
        if row.is_none() { std::thread::sleep(Duration::from_millis(10)); }
        row
    }).expect("the detached sleep is still alive after reparenting");
    assert_eq!(responsibility::of(pid), Some(pid));
    assert!(!row.responsible);
    assert_ne!(row.parent, lineage.me);
    assert!(lineage.look(leader).unwrap().strays.iter().all(|child| child.pid != pid));
}

/// A client that sees the hold's socket can connect to it (ov-1539): `listen`
/// links the file into place only once it accepts. With `UnixListener::bind`
/// the file appeared before listen(2), and a client racing it was refused.
#[test]
fn a_hold_socket_accepts_from_the_moment_it_appears() {
    let dir = farcooler_core::scratch::dir("hold-listen");
    for round in 0..300 {
        let socket = dir.join(format!("{round}.sock"));
        let watch = socket.clone();
        let client = std::thread::spawn(move || {
            while !watch.exists() { std::hint::spin_loop(); }
            UnixStream::connect(&watch).map(drop)
        });
        let listener = super::listen(&socket).unwrap();
        let connected = client.join().unwrap();
        drop(listener);
        std::fs::remove_file(&socket).unwrap();
        assert!(connected.is_ok(), "round {round}: a client that saw the socket was refused: {connected:?}");
    }
    assert!(super::listen(&dir.join("taken")).is_ok());
    assert!(super::listen(&dir.join("taken")).is_err(), "a socket already there is not replaced");
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Wait until the kernel gives back `pid`'s arguments (ov-1617). `KERN_PROCARGS2` fails with EIO while the process
/// execs, and a read in that window found no VM. The tests below spawn `/bin/bash` itself, never `/bin/sh`: on macOS
/// `sh` is a trampoline that execs `/bin/bash` some time after the spawn returns, and its argv already holds
/// `hostagent` before that exec, so this wait passed and a later read still hit the window (ov-1685: the macOS shard
/// failed on it, and under parallel load on the Mac here, with the lane's read `None` and a direct read fine a moment
/// later).
fn settled(pid: i32) {
    let until = std::time::Instant::now() + Duration::from_secs(10);
    while crate::process_reads::command_of(pid).is_none_or(|(_, args)| !args.contains(" hostagent ")) {
        assert!(std::time::Instant::now() < until, "PID {pid}'s arguments never read back: {:?}", crate::process_reads::command_of(pid));
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// ov-1604: a VM a builder left under the owner's own Lima home is the owner's to stop, so the step names how.
#[test]
fn ov_1604_a_leftover_lima_vm_is_named_with_the_command_that_stops_it() {
    // A long-lived child whose command line reads as Lima's hostagent does.
    let mut child = std::process::Command::new("/bin/bash").args(["-c", "read line; :", "/opt/homebrew/bin/limactl", "hostagent",
        "--pidfile", "/Users/o'neil/My Files/.lima/fcdiag/ha.pid", "--socket", "/x/ha.sock", "fcdiag"])
        .stdin(std::process::Stdio::piped()).spawn().unwrap();
    settled(child.id() as i32);
    let left = [Leftover { pid: child.id() as i32, command: "limactl".into(), started: None }];
    let (waiting, released) = (leftover_reason(&left).unwrap(), detached(&left).text);
    let _ = child.kill();
    let _ = child.wait();
    let stop = r#"LIMA_HOME='/Users/o'\''neil/My Files/.lima' limactl stop --force fcdiag"#;
    assert!(waiting.starts_with("Waiting for processes left by the agent to exit: limactl (PID "), "{waiting}");
    assert!(waiting.ends_with(&format!(" To stop the VM, run: {stop}")), "{waiting}");
    assert!(released.ends_with(&format!(" To stop the VM, run: {stop}")), "{released}");
}

/// ov-1608: whatever is truly left over, the step names the command that stops it: `kill` for a process, Lima's own
/// stop for a VM.
#[test]
fn ov_1608_a_leftover_process_is_named_with_the_command_that_stops_it() {
    let spawn = |args: &[&str]| std::process::Command::new("/bin/bash").args(args).stdin(std::process::Stdio::piped()).spawn().unwrap();
    let mut one = spawn(&["-c", "read line; :"]);
    let mut two = spawn(&["-c", "read line; :"]);
    let mut vm = spawn(&["-c", "read line; :", "/opt/homebrew/bin/limactl", "hostagent", "--pidfile", "/Users/me/.lima/fcdiag/ha.pid", "fcdiag"]);
    let (a, b, v) = (one.id() as i32, two.id() as i32, vm.id() as i32);
    settled(v);
    let left = |pids: &[i32]| pids.iter().map(|&pid| Leftover { pid, command: "sh".into(), started: None }).collect::<Vec<_>>();
    let alone = leftover_reason(&left(&[a])).unwrap();
    let both = leftover_reason(&left(&[a, b])).unwrap();
    let mixed = leftover_reason(&left(&[v, a])).unwrap();
    let released = detached(&left(&[a, b])).text;
    for child in [&mut one, &mut two, &mut vm] { let _ = child.kill(); let _ = child.wait(); }
    assert!(alone.ends_with(&format!("sh (PID {a}). To stop it, run: kill {a}")), "{alone}");
    assert!(both.ends_with(&format!(". To stop them, run: kill {a} {b}")), "{both}");
    assert!(released.ends_with(&format!(". To stop them, run: kill {a} {b}")), "{released}");
    assert!(mixed.ends_with(&format!(". To stop the VM, run: LIMA_HOME='/Users/me/.lima' limactl stop --force fcdiag To stop the rest, run: kill {a}")), "{mixed}");
}

/// ov-2083: a process recorded as left is told from another that has its number since, and from none.
#[test]
fn ov_2083_a_left_process_is_known_by_its_pid_and_command_line() {
    let mut child = std::process::Command::new("/bin/sleep").arg("600").spawn().unwrap();
    let pid = child.id() as i32;
    let left = || detached(&[Leftover { pid, command: "sleep".into(), started: None }]).processes.remove(0);
    let recorded = || left().command;
    // Until it has exec'd, its command line is this test's (see `settled`).
    let until = std::time::Instant::now() + Duration::from_secs(10);
    while recorded() != "/bin/sleep 600" && std::time::Instant::now() < until { std::thread::sleep(Duration::from_millis(5)); }
    let same = left();
    let of = |command: &str, started| seen(&LeftProcess { pid, command: command.into(), started });
    let earlier = same.started.map(|at| at - 60_000_000);
    let found = [seen(&same), of("sleep", None), of("sshd: x", None), of("sshd: x", earlier), of("sleep", earlier),
        of("/bin/sleep 600", earlier)];
    // A hold's record of an earlier process with its number: nothing says to stop this one.
    let reused = detached(&[Leftover { pid, command: "sshd: x".into(), started: earlier }]);
    let _ = child.kill();
    let _ = child.wait();
    assert!(same.started.is_some() && same.command == "/bin/sleep 600", "{same:?}");
    assert_eq!(found, [Seen::Running, Seen::Running, Seen::Gone, Seen::Gone, Seen::Gone, Seen::Running]);
    assert!(reused.text.ends_with(&format!(": sshd: x (PID {pid}).")), "{}", reused.text);
    assert_eq!(seen(&same), Seen::Gone, "it has ended");
}

/// ov-2083: a process whose command line can't be read is the one recorded only if it started when that one did. A look
/// the host didn't answer in time says neither.
#[test]
fn ov_2083_an_unreadable_process_is_not_taken_for_the_one_left() {
    let left = |started| LeftProcess { pid: 7, command: "/bin/sleep 600".into(), started };
    let (unreadable, late) = (|| Some(None), || None);
    assert_eq!(judge(&left(Some(5)), Some(5), unreadable), Seen::Running);
    assert_eq!(judge(&left(Some(5)), Some(6), unreadable), Seen::Gone);
    assert_eq!(judge(&left(Some(5)), Some(6), late), Seen::Gone);
    assert_eq!(judge(&left(None), Some(6), unreadable), Seen::Gone, "nothing shows it is the same one");
    assert_eq!(judge(&left(Some(5)), None, unreadable), Seen::Unread);
    assert_eq!(judge(&left(Some(5)), None, late), Seen::Unread);
    assert_eq!(judge(&left(None), Some(6), late), Seen::Unread);
}

/// ov-1732: agents run each command in a session of its own. A gate's stop must reach it, and its cont must continue
/// what it stopped and nothing a command had stopped itself.
#[test]
fn a_gate_stop_reaches_what_left_the_group_and_cont_continues_only_that() {
    // Perl rather than `setsid(1)`, which macOS lacks. The second command is stopped before the gate is.
    let detach = |name: &str| format!("perl -MPOSIX -e 'POSIX::setsid(); open F, \">{name}\"; print F \"$$\\n\"; close F; \
        while (1) {{ open T, \">>{name}.ticks\"; print T \".\"; close T; select(undef, undef, undef, 0.02) }}' &");
    let h = hold(&format!("{} {} while :; do sleep 0.1; done", detach("job"), detach("own")));
    let (job, own) = (Stray(pid_in(h.dir.path(), "job")), Stray(pid_in(h.dir.path(), "own")));
    let ticks = || std::fs::metadata(h.dir.path().join("job.ticks")).map_or(0, |m| m.len());
    let grows = |from: u64| (0..500).any(|_| { std::thread::sleep(Duration::from_millis(10)); ticks() > from });
    assert!(grows(0), "the detached command runs");
    unsafe { libc::kill(own.0, libc::SIGSTOP); }
    for _ in 0..500 { if is_stopped(own.0) { break; } std::thread::sleep(Duration::from_millis(10)); }
    assert_eq!(stop_settled(&h.socket), Answer::Said("stopped".into()));
    for _ in 0..500 {
        if is_stopped(job.0) { break; }
        stop_settled(&h.socket); // as the gate's sweep does
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(is_stopped(job.0), "a gate leaves the detached command running");
    let paused = ticks();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(ticks(), paused);
    assert_eq!(ask_blocking(&h.socket, "cont", Duration::from_secs(5)), Answer::Said("continued".into()));
    assert!(grows(paused), "cont continues it");
    assert!(is_stopped(own.0), "what the gate did not stop stays stopped");
    // An end while the gate holds it continues the detached command first, so it is never left stopped.
    for _ in 0..500 {
        assert_eq!(stop_settled(&h.socket), Answer::Said("stopped".into()));
        if is_stopped(job.0) { break; }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(is_stopped(job.0), "the gate stops it again");
    // Counted while it is stopped: once the agent is gone the hold ends it too, 2 seconds later, which a slow machine
    // could take to look.
    let paused = ticks();
    assert_eq!(ask_blocking(&h.socket, "end-now", Duration::from_secs(30)), Answer::Said("unsettled".into()));
    assert!(grows(paused), "end continues it, until the hold stops it with the rest of what the agent left");
}

fn is_stopped(pid: i32) -> bool {
    // The test is not a hold, so a complete read of the table is all `rows` needs of it.
    super::rows().is_some_and(|rows| rows.iter().any(|row| row.pid == pid && row.stopped))
}

/// The CPU time `pid` has used, in clock ticks (Linux).
#[cfg(target_os = "linux")]
fn cpu_ticks(pid: i32) -> u64 {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
    let fields: Vec<&str> = stat.rsplit_once(')').unwrap().1.split_whitespace().collect();
    // utime and stime, fields 14 and 15 of the whole line.
    fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap()
}

/// ov-1770: a hold whose agent sits waiting (a Held ticket, a session between turns) used to wake 50 times a second
/// and read every process on the machine twice a second: a tenth of a core each on a busy builder. It waits for its
/// child to exit instead, and keeps its record from its own descendants.
#[cfg(target_os = "linux")]
#[test]
fn ov_1770_an_idle_hold_uses_almost_no_cpu() {
    let h = hold("/bin/sleep 60 & while :; do sleep 30; done");
    let pid = h.child.id() as i32;
    // Past its start, and enough looks to be counted.
    std::thread::sleep(Duration::from_millis(500));
    let (from, at) = (cpu_ticks(pid), std::time::Instant::now());
    std::thread::sleep(Duration::from_secs(5));
    let used = cpu_ticks(pid) - from;
    // SAFETY: sysconf takes no pointers.
    let per_second = unsafe { libc::sysconf(libc::_SC_CLK_TCK) } as f64;
    let share = used as f64 / per_second / at.elapsed().as_secs_f64();
    assert!(share < 0.01, "an idle hold used {:.1}% of a core ({used} ticks in {:?})", share * 100.0, at.elapsed());
}

/// The hold's own zombies: exited children it hasn't reaped (Linux).
#[cfg(target_os = "linux")]
fn zombies_under(hold: i32) -> Vec<i32> {
    super::children_of(hold).unwrap_or_default().into_iter().filter(|&pid| job_exited(pid) && alive(pid)).collect()
}

/// How long a hold may stay once its agent has exited.
const AGENT_GONE: Duration = Duration::from_secs(10);

/// ov-1816: a hold is gone within 10 seconds of its agent, whatever the agent left running and though no runner asks
/// anything of it. On Dec 11 nineteen holds were still there up to four days after their agents had exited, each with
/// a zombie `claude` and a few leaked servers. The stray here ignores every signal but `SIGKILL`, and has a child.
#[test]
fn ov_1816_a_hold_exits_soon_after_its_agent_and_ends_what_it_left() {
    let mut h = hold(&format!("{STRAY} & echo $! > stray; perl -MPOSIX -e 'setsid; exec @ARGV' /bin/sh -c 'sleep 600 & echo $! > child; wait' & \
        echo $$ > agent; while [ ! -s work ] || [ ! -s child ] || [ ! -f go ]; do sleep 0.02; done; exit 3"));
    let (stray, child) = (Stray(pid_in(h.dir.path(), "stray")), Stray(pid_in(h.dir.path(), "child")));
    let agent = pid_in(h.dir.path(), "agent");
    assert!(alive(agent) && h.child.try_wait().unwrap().is_none());
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    wait_for_exit(agent);
    let exited = std::time::Instant::now();
    let status = loop {
        if let Some(status) = h.child.try_wait().unwrap() { break status; }
        assert!(exited.elapsed() < AGENT_GONE, "the hold outlived its agent by {:?}", exited.elapsed());
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(status.code(), Some(3), "the agent's own status");
    assert!(!h.socket.exists());
    for (what, pid) in [("the stray", stray.0), ("the stray's child", child.0)] {
        wait_for_exit(pid);
        assert!(job_exited(pid), "{what} outlived the hold");
    }
    assert!(!alive(agent), "the agent was never reaped");
}

/// ov-1816: what an agent leaves is reaped as it exits, the whole time the hold stops the rest, so a hold never holds
/// a zombie but its agent, and that only until it exits itself.
#[cfg(target_os = "linux")]
#[test]
fn ov_1816_a_hold_stopping_leftovers_keeps_no_zombie_but_its_agent() {
    let h = hold(&format!("for i in 1 2 3 4 5; do setsid sleep 600 & done; {STRAY} & echo $! > stray; \
        while [ ! -s work ]; do sleep 0.02; done; echo $$ > agent"));
    let stray = Stray(pid_in(h.dir.path(), "stray"));
    let (agent, pid) = (pid_in(h.dir.path(), "agent"), h.child.id() as i32);
    let until = std::time::Instant::now() + Duration::from_secs(60);
    let mut lasting = 0;
    while h.socket.exists() {
        assert!(std::time::Instant::now() < until, "the hold never finished");
        // A child may be a zombie for as long as the hold takes to wake, not for longer.
        let others = |pids: Vec<i32>| pids.into_iter().filter(|&pid| pid != agent).collect::<Vec<_>>();
        lasting = if others(zombies_under(pid)).is_empty() { 0 } else { lasting + 1 };
        assert!(lasting < 100, "zombies stay under the hold: {:?}", others(zombies_under(pid)));
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(stray);
}

/// ov-1816: an agent's command can start the runner (any CLI call does, when none is running), and the tmux servers of
/// other agents are then this hold's descendants. They are recognised by the config they name.
#[test]
fn ov_1816_a_tmux_server_the_runner_configured_is_not_the_agents() {
    let socket = Path::new("/home/me/.local/share/farcoolercanary/workflow/h-0123456789ab.sock");
    let ours = |args: &str| super::leftovers::configured_by_runner(args, socket);
    assert!(ours("/usr/bin/tmux -L farcooler-workflow-1 -f /home/me/.local/share/farcoolercanary/workflow/tmux.conf new-session -d"));
    assert!(ours("tmux -L farcooler-1 -f /home/me/.local/share/farcoolercanary/tmux.conf"));
    assert!(!ours("tmux -L farcooler-1 -f /home/me/scratch/fc-t12-ab/tmux.conf new-session"));
    assert!(!ours("tmux new-session -d vi /home/me/.local/share/farcoolercanary/tmux.conf"));
    assert!(!ours("tmux -f /home/me/.local/share/farcoolercanary/tmux.conf.mine"));
}

/// ov-1816: a hold whose agent started the runner exits without stopping it, or anything else it can't tell from the
/// runner's. A listener stands in for the runner, on the socket the hold would look for.
#[cfg(target_os = "linux")]
#[test]
fn ov_1816_a_hold_leaves_the_runner_its_agent_started() {
    let root = farcooler_core::scratch::short("hr");
    let engine = root.path().join("workflow");
    std::fs::create_dir(&engine).unwrap();
    let socket = engine.join("t.hold.sock");
    // `farcoolerd` by name, as the hold's cheap first look wants. It accepts, as a runner does: a hold that asks again
    // and again who listens would otherwise fill the backlog and block, and never say what it did.
    let program = root.path().join("farcoolerd");
    std::fs::write(&program, "#!/usr/bin/perl\nuse POSIX; use IO::Socket::UNIX; setsid;\n\
        my $s = IO::Socket::UNIX->new(Local => $ARGV[0], Listen => 5) or die; open(F, '>', $ARGV[1]); print F $$; close F; alarm 600; 1 while $s->accept;\n").unwrap();
    std::fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    // Each writes its own pid once it has left the agent's group, and the agent waits for both before it exits:
    // what is still in the group then is the agent's to end (ov-1847).
    let mut child = std::process::Command::new(crate::test_binary::daemon_binary().unwrap())
        .args([FLAG, socket.to_str().unwrap(), "--", "/bin/sh", "-c",
            "./farcoolerd farcoolerd.sock runner & setsid /bin/sh -c 'echo $$ > beside; exec sleep 600' & \
             while [ ! -s runner ] || [ ! -s beside ]; do sleep 0.02; done"])
        .current_dir(root.path()).stdin(std::process::Stdio::null()).spawn().unwrap();
    let (runner, beside) = (Stray(pid_in(root.path(), "runner")), Stray(pid_in(root.path(), "beside")));
    let until = std::time::Instant::now() + Duration::from_secs(30);
    while child.try_wait().unwrap().is_none() {
        assert!(std::time::Instant::now() < until, "the hold waits on the runner");
        std::thread::sleep(Duration::from_millis(20));
    }
    // The hold names a process in this record before it signals it, so this is everything it stopped and left.
    let record: serde_json::Value = serde_json::from_slice(&std::fs::read(socket.with_extension("leftovers"))
        .expect("the hold's record of what was left")).unwrap();
    let pids = |list: &str| -> std::collections::BTreeSet<i64> {
        record[list].as_array().unwrap().iter().map(|left| left["pid"].as_i64().unwrap()).collect()
    };
    assert!(pids("stopped").is_empty(), "the hold stopped the runner, or what might be the runner's: {record}");
    assert_eq!(pids("kept"), [i64::from(runner.0)].into(), "{record}");
    assert_eq!(pids("left"), [i64::from(beside.0)].into(), "{record}");
    // Nobody is told to stop the runner (ov-2083).
    let outcome = super::leftovers_outcome(&socket);
    assert!(outcome.done[0].contains(&format!("(PID {})", runner.0)), "{:?}", outcome.done);
    let left = outcome.left.expect("what could be the agent's is asked about");
    assert!(left.text.starts_with("The agent also started the runner, so check that each")
        && left.text.ends_with(&format!("To stop it, run: kill {}", beside.0)), "{}", left.text);
    assert_eq!(left.processes.iter().map(|p| p.pid).collect::<Vec<_>>(), [beside.0]);
}

/// ov-1770: once the runner has settled a step it has no use for what is left, so a released hold stops it at once
/// rather than giving it time to finish (ov-1816: it used to leave it running). What a gate had stopped ends too. A
/// hold whose agent still runs refuses.
#[test]
fn ov_1770_a_released_hold_stops_what_is_left_and_exits() {
    let mut h = hold(&format!("{STRAY} & echo $! > stray; while [ ! -s work ] || [ ! -f go ]; do sleep 0.02; done; exit 3"));
    let stray = Stray(pid_in(h.dir.path(), "stray"));
    assert_eq!(ask_blocking(&h.socket, "release", Duration::from_secs(5)), Answer::Said("running".into()));
    std::fs::write(h.dir.path().join("go"), "").unwrap();
    let released = (0..1500).any(|_| {
        std::thread::sleep(Duration::from_millis(10));
        ask_blocking(&h.socket, "release", Duration::from_secs(5)) != Answer::Said("running".into())
    });
    assert!(released, "the agent exited, and the hold still said it was running");
    assert_eq!(h.child.wait().unwrap().code(), Some(3));
    assert!(!h.socket.exists(), "a released hold takes its socket away");
    assert!(!h.socket.with_extension("proc").exists(), "and its record, so nothing waits on it");
    wait_for_exit(stray.0);
}
