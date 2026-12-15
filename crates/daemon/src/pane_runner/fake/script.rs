//! A [`Program`] written as one async function, instead of a closure that keeps its own place between events (ov-1859).
//!
//! The function is polled once for each event its process is told, on the fake's clock and under its lock. It awaits
//! only what [`Script`] gives: something done to its process ([`Script::act`]), time ([`Script::sleep`]), what is typed
//! ([`Script::line`]), or work done off the lock ([`Script::away`]). Nothing else would ever wake it.

use std::collections::VecDeque;
use std::future::{Future, poll_fn};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use super::{Event, Os, Program};

type Act = Box<dyn FnOnce(&mut Os<'_>) + Send>;

#[derive(Default)]
struct Mail { acts: VecDeque<Act>, events: VecDeque<Event> }

/// The process a script runs in, as the script sees it.
#[derive(Clone, Default)]
pub(crate) struct Script(Arc<Mutex<Mail>>);

/// The program that runs `run`, and exits with the code it returns. One that panics says why on its terminal and exits
/// 1, as a script with an uncaught error does, so the test sees its agent fail and not go quiet.
pub(crate) fn program<F: Future<Output = i32> + Send + 'static>(run: impl FnOnce(Script) -> F) -> Program {
    let script = Script::default();
    let mail = script.0.clone();
    let mut running = Some(Box::pin(run(script)));
    Box::new(move |event, os| {
        let Some(future) = &mut running else { return };
        mail.lock().unwrap().events.push_back(event);
        loop {
            let polled = catch_unwind(AssertUnwindSafe(|| future.as_mut().poll(&mut Context::from_waker(Waker::noop()))));
            let code = match polled {
                Ok(Poll::Pending) => {
                    let Some(act) = mail.lock().unwrap().acts.pop_front() else { return };
                    act(os);
                    continue;
                }
                Ok(Poll::Ready(code)) => code,
                Err(panic) => {
                    let why = panic.downcast_ref::<String>().map(String::as_str).or(panic.downcast_ref::<&str>().copied());
                    os.say(&format!("the script panicked: {}\n", why.unwrap_or("no message")));
                    1
                }
            };
            running = None;
            return os.exit(code);
        }
    })
}

/// `program`, which takes `wait` to end once a SIGTERM or a hangup asks it to, as a real one takes a moment. Without
/// that, whoever goes on before the process has ended is never found out.
pub(crate) fn ends_after(wait: Duration, mut program: Program) -> Program {
    let mut ending = false;
    Box::new(move |event, os| match event {
        Event::Signal(libc::SIGTERM | libc::SIGHUP) if !ending => { ending = true; os.after(wait); }
        Event::Timer if ending => os.exit(128 + libc::SIGTERM),
        _ if ending => {}
        event => {
            if matches!(event, Event::Start) { for signal in [libc::SIGTERM, libc::SIGHUP] { os.catch(signal); } }
            program(event, os);
        }
    })
}

impl Script {
    /// Do `act` as this process, and have what it came to.
    pub(crate) async fn act<T: Send + 'static>(&self, act: impl FnOnce(&mut Os<'_>) -> T + Send + 'static) -> T {
        let came_to = Arc::new(Mutex::new(None));
        let slot = came_to.clone();
        self.0.lock().unwrap().acts.push_back(Box::new(move |os| { *slot.lock().unwrap() = Some(act(os)); }));
        poll_fn(move |_| came_to.lock().unwrap().take().map_or(Poll::Pending, Poll::Ready)).await
    }

    async fn event(&self) -> Event {
        poll_fn(|_| self.0.lock().unwrap().events.pop_front().map_or(Poll::Pending, Poll::Ready)).await
    }

    pub(crate) async fn sleep(&self, wait: Duration) {
        self.act(move |os| os.after(wait)).await;
        while !matches!(self.event().await, Event::Timer) {}
    }

    /// The next line typed at its terminal.
    pub(crate) async fn line(&self) -> Vec<u8> {
        self.act(|os| os.read()).await;
        loop { if let Event::Input(line) = self.event().await { return line; } }
    }

    /// Do `job`, which may block, on a thread of its own, and have what it came to ([`Os::away`]).
    pub(crate) async fn away<T: Send + 'static>(&self, job: impl FnOnce() -> T + Send + 'static) -> T {
        let came_to = Arc::new(Mutex::new(None));
        let slot = came_to.clone();
        self.act(move |os| os.away(move || { *slot.lock().unwrap() = Some(job()); })).await;
        while !matches!(self.event().await, Event::Done) {}
        came_to.lock().unwrap().take().expect("the job panicked")
    }
}
