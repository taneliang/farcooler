//! The fake's holds, answering at their sockets as `native_hold` does (ov-1859).
//!
//! The daemon speaks to a step's hold over its socket from its turn, its pause, its recovery and its landing gate, some
//! of it blocking. So each hold of a [`FakeRunner::for_step`] has a real socket and a real thread, and the production
//! code that asks it runs unchanged. The thread also plays its world every [`LOOK`], so an agent goes on while nobody
//! looks, as a process does, and goes on after the daemon that started it has gone.

use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::Duration;

use super::{FakeRunner, World};

const LOOK: Duration = Duration::from_millis(2);
/// As `native_hold::STRAY_WAIT`: how long `end` waits for what left the group.
const STRAY_WAIT: Duration = Duration::from_secs(5);

/// Listen at `socket` for the hold `pid` until it has ended. Bound before this returns, as a step's launch expects.
pub(super) fn serve(runner: &Arc<FakeRunner>, pid: i32, socket: PathBuf) {
    // An earlier attempt's, as `native_hold` clears it: it would be read as this one's.
    let _ = std::fs::remove_file(socket.with_extension("exit"));
    let listener = UnixListener::bind(&socket).expect("the fake hold's socket");
    listener.set_nonblocking(true).unwrap();
    let runner = Arc::downgrade(runner);
    // The test's own clock, so that pausing and advancing it is felt here too.
    let clock = tokio::runtime::Handle::try_current().ok();
    std::thread::Builder::new().name(format!("fake hold {pid}")).spawn(move || {
        let _clock = clock.as_ref().map(|clock| clock.enter());
        Served { runner, pid, socket, gate_stop: false }.run(&listener);
    }).unwrap();
}

struct Served { runner: Weak<FakeRunner>, pid: i32, socket: PathBuf, gate_stop: bool }

impl Served {
    fn run(&mut self, listener: &UnixListener) {
        while !self.finished() {
            match listener.accept() {
                Ok((stream, _)) => self.answer(&stream),
                Err(_) => std::thread::sleep(LOOK),
            }
        }
    }

    /// `None` once the runner, or the hold, has gone.
    fn world<T>(&self, act: impl FnOnce(&mut World, i32) -> T) -> Option<T> {
        self.runner.upgrade()?.with(|world| world.procs.get(&self.pid)?.hold.as_ref().map(|hold| hold.leader)
            .map(|leader| act(world, leader)))
    }

    /// Whether the hold has ended. Its agent's own exit is written down before the socket goes, as `native_hold::finish`
    /// does: a caller that finds no socket reads it next.
    fn finished(&self) -> bool {
        let Some(runner) = self.runner.upgrade() else { let _ = std::fs::remove_file(&self.socket); return true };
        let (ended, alive) = runner.with(|world| (world.ended.get(&self.pid).copied(), world.procs.contains_key(&self.pid)));
        // Killed: its socket stays, and refuses whoever connects, as a killed hold's does.
        let Some((code, natural)) = ended else { return !alive };
        if natural { let _ = std::fs::write(self.socket.with_extension("exit"), code.to_string()); }
        let _ = std::fs::remove_file(&self.socket);
        let _ = std::fs::remove_file(self.socket.with_extension("proc"));
        true
    }

    fn answer(&mut self, stream: &UnixStream) {
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let (mut reader, mut word) = (BufReader::new(stream), String::new());
        if reader.read_line(&mut word).is_err() { return; }
        let reply = match word.trim() {
            "ready" => self.world(|_, _| "ready".into()),
            "group" => self.world(|_, leader| leader.to_string()),
            "status" => self.world(|world, leader| status(world, self.pid, leader)),
            "stopped" => self.world(|world, leader| if world.group_stopped(leader) { "stopped" } else { "unsettled" }.into()),
            "stop" => {
                self.gate_stop = true;
                Some(if self.stop(true) { "stopped" } else { "unsettled" }.into())
            }
            "pause" => return self.pause(stream, &mut reader),
            "cont" => {
                self.gate_stop = false;
                self.world(|world, _| { world.thaw(self.pid); "continued".into() })
            }
            word @ ("end" | "end-now") => Some(self.end(if word == "end" { STRAY_WAIT } else { Duration::ZERO })),
            "release" => self.world(|world, leader| {
                if !world.group(leader).is_empty() { return "running".into(); }
                for stray in world.strays(self.pid) { world.signal(stray, libc::SIGKILL); }
                "released".into()
            }),
            _ => Some("unknown".into()),
        };
        let _ = writeln!(&*stream, "{}", reply.unwrap_or_else(|| "ended".into()));
    }

    /// `native_hold::stop`: let the group go and stop it again after every fifth look that finds it running (ov-1504).
    fn stop(&self, strays: bool) -> bool {
        for look in 1..=100 {
            let stopped = self.world(|world, leader| {
                world.signal_group(leader, libc::SIGSTOP);
                let stopped = world.group_stopped(leader);
                if stopped && strays { world.stop_strays(self.pid); }
                stopped
            });
            if stopped != Some(false) { return stopped.is_some(); }
            std::thread::sleep(LOOK);
            if look % 5 == 0 && look < 100 {
                self.world(|world, leader| world.signal_group(leader, libc::SIGCONT));
                std::thread::sleep(LOOK);
            }
        }
        false
    }

    /// `native_hold::answer_pause`: a pause its caller doesn't confirm is undone, unless a gate had stopped the agent.
    fn pause(&self, mut stream: &UnixStream, reader: &mut BufReader<&UnixStream>) {
        let stopped = self.stop(false);
        let reply: &[u8] = if stopped { b"stopped\n" } else { b"unsettled\n" };
        let mut ack = [0u8];
        let confirmed = stream.write_all(reply).is_ok() && stopped
            && reader.read_exact(&mut ack).is_ok() && ack == crate::native_hold::PAUSE_ACK;
        if !confirmed && !self.gate_stop { self.world(|world, leader| world.signal_group(leader, libc::SIGCONT)); }
    }

    /// End the agent, then wait for its group, and up to `wait` more for what left it.
    fn end(&self, wait: Duration) -> String {
        self.world(|world, _| world.ask_to_end(self.pid));
        let mut emptied = None;
        while !self.finished() {
            if self.world(|world, leader| world.group(leader).is_empty()) == Some(true)
                && emptied.get_or_insert_with(tokio::time::Instant::now).elapsed() >= wait { return "unsettled".into(); }
            std::thread::sleep(LOOK);
        }
        "ended".into()
    }
}

fn status(world: &World, pid: i32, leader: i32) -> String {
    if world.procs.contains_key(&leader) { return r#""Running""#.into(); }
    let leftovers: Vec<_> = world.strays(pid).into_iter()
        .map(|stray| serde_json::json!({ "pid": stray, "command": world.procs[&stray].args })).collect();
    let hold = world.procs[&pid].hold.as_ref().expect("a hold");
    serde_json::json!({ "Exited": { "code": hold.code, "natural": !hold.ended_early,
        "group_empty": world.group(leader).is_empty(), "leftovers": leftovers } }).to_string()
}
