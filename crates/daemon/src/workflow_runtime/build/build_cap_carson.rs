//! Shown on carson (ov-1776): four concurrent Rust builds keep the main disk above the build floor.
//!
//! Not run by default: it builds this repository four times over, for real, in `$FARCOOLER_BUILD_DIR`'s volume.
//! Run it on the machine with
//! `cargo test -p farcooler-daemon --lib build_cap_carson -- --ignored --nocapture`.
//! Each build is admitted by the engine's own rule (free space at least the floor plus the most this folder and the
//! running ones may still grow), its folder is held to the cap by `look()` about every two seconds, a build `look()`
//! says is over while cargo builds is killed, as the engine stops its step, and a finished build's folder is removed,
//! as the engine removes it when the step settles. The free space is sampled throughout and printed. Set
//! `CARSON_FLOOR_GIB` a few GiB under what is free, so admission has to hold a build back: the run fails if it
//! never does.
use super::*;
use super::super::machine_limits::DiskFloor;
use std::process::{Child, Command};

fn free(path: &Path) -> u64 {
    let stat = rustix::fs::statvfs(path).unwrap();
    stat.f_bavail.saturating_mul(stat.f_frsize)
}

fn gib(bytes: u64) -> String { format!("{:.1}", bytes as f64 / GIB as f64) }

/// What one builder runs, one cargo command after another, with an idle gap between them as an agent leaves one.
const COMMANDS: &[&[&str]] = &[
    &["build", "-p", "farcooler-store"],
    &["test", "--no-run", "-p", "farcooler-store"],
    &["test", "--no-run", "-p", "farcooler-workflow"],
    &["test", "--no-run", "-p", "farcooler-protocol"],
];

#[test]
#[ignore = "builds this repository four times over on the machine's disk"]
fn build_cap_carson_four_real_builds_keep_the_disk_above_the_floor() {
    let base = PathBuf::from(std::env::var("FARCOOLER_BUILD_DIR").expect("FARCOOLER_BUILD_DIR")).join("carson-demo");
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    // The floor the engine keeps, unless CARSON_FLOOR_GIB sets another (as when the machine is already under it).
    let floor = std::env::var("CARSON_FLOOR_GIB").ok().and_then(|v| v.parse::<u64>().ok())
        .map_or_else(DiskFloor::default, |gib| DiskFloor { need: gib * GIB, margin: 0 });
    let cap: u64 = std::env::var("CARSON_CAP_MIB").ok().and_then(|v| v.parse().ok()).unwrap_or(1024) * 1024 * 1024;
    let start = free(&base);
    println!("start: {} GiB free, floor (min_free) {} GiB, cap {} GiB", gib(start), gib(floor.min_free()), gib(cap));
    let live = LiveBuilds::default();
    let dirs: Vec<PathBuf> = (0..4).map(|n| base.join(format!("farcooler-build-{n}"))).collect();
    let mut step: Vec<usize> = vec![0; 4];
    let mut child: Vec<Option<Child>> = (0..4).map(|_| None).collect();
    let mut admitted = [false; 4];
    let mut held = [false; 4];
    let mut reserved: Vec<Option<Reservation>> = (0..4).map(|_| None).collect();
    let mut idle_since: Vec<Option<Instant>> = vec![None; 4];
    let (mut lowest, mut stops, mut clears, mut trims) = (start, 0, 0, 0);
    let mut biggest = 0u64;
    let began = Instant::now();
    let mut quiet = began;
    loop {
        // Admit a waiting build by the engine's rule, and run each one's commands in turn.
        for n in 0..4 {
            if !admitted[n] {
                let now = free(&base);
                let Some(place) = live.reserve(&base, &dirs[n], cap, now, floor.min_free()) else {
                    if !held[n] {
                        println!("{:>5.0}s build {n} waits: {} GiB free, {} GiB set aside", began.elapsed().as_secs_f64(),
                            gib(now), gib(live.reserved(&base)));
                    }
                    held[n] = true;
                    continue;
                };
                (admitted[n], reserved[n]) = (true, Some(place));
                println!("{:>5.0}s build {n} admitted at {} GiB free, {} GiB set aside", began.elapsed().as_secs_f64(),
                    gib(now), gib(live.reserved(&base)));
            }
            if let Some(running) = child[n].as_mut() {
                if running.try_wait().unwrap().is_some() { child[n] = None; step[n] += 1; idle_since[n] = Some(Instant::now()); }
            } else if step[n] < COMMANDS.len() && idle_since[n].is_none_or(|at| at.elapsed() > Duration::from_secs(4)) {
                child[n] = Some(Command::new("cargo").args(COMMANDS[step[n]]).current_dir(&repo)
                    .env("CARGO_TARGET_DIR", dirs[n].join("target"))
                    .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().unwrap());
            }
        }
        // Hold each running folder to the cap; a finished one goes, and stops counting.
        for n in 0..4 {
            if !admitted[n] { continue; }
            if step[n] >= COMMANDS.len() {
                if reserved[n].take().is_some() {
                    let _ = std::fs::remove_dir_all(&dirs[n]);
                    println!("{:>5.0}s build {n} finished, its folder removed", began.elapsed().as_secs_f64());
                }
                continue;
            }
            match look(&dirs[n], cap) {
                Some(Look::Fine(size) | Look::InUse(size, _)) => live.measured(&dirs[n], size),
                Some(Look::Trimmed(from, to)) => { trims += 1; biggest = biggest.max(from); live.measured(&dirs[n], to); }
                Some(Look::Cleared(from, to)) => {
                    clears += 1; biggest = biggest.max(from); live.measured(&dirs[n], to);
                    println!("{:>5.0}s build {n} cleared between commands: {} -> {} GiB", began.elapsed().as_secs_f64(), gib(from), gib(to));
                }
                Some(Look::Over(size) | Look::OverOutside(size, _) | Look::OverInUse(size, _) | Look::OverUnopened(size, _)) => {
                    stops += 1; biggest = biggest.max(size);
                    if let Some(mut running) = child[n].take() { let _ = running.kill(); let _ = running.wait(); }
                    println!("{:>5.0}s build {n} stopped over its cap at {} GiB", began.elapsed().as_secs_f64(), gib(size));
                    step[n] = COMMANDS.len();
                }
                None => {}
            }
        }
        let now = free(&base);
        lowest = lowest.min(now);
        if began.elapsed().as_secs() % 30 < 2 {
            let sizes: Vec<String> = dirs.iter().map(|d| gib(super::super::disk_usage::total_bytes([d.clone()]).unwrap_or(0))).collect();
            println!("{:>5.0}s free {} GiB, folders {:?} GiB, set aside {} GiB", began.elapsed().as_secs_f64(), gib(now), sizes,
                gib(live.reserved(&base)));
        }
        if (0..4).all(|n| admitted[n] && reserved[n].is_none()) { break; }
        // Given up only after a while with nothing running: a build that just finished makes room for the next look.
        if (0..4).any(|n| reserved[n].is_some()) { quiet = Instant::now(); }
        if quiet.elapsed() > Duration::from_secs(120) {
            println!("no build is running and the rest wait for space: {} GiB free under the floor", gib(now));
            break;
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    println!("done in {:.0}s: lowest free {} GiB (floor {} GiB, start {} GiB), biggest folder seen {} GiB, \
        {trims} trims, {clears} clears, {stops} stops, {} builds held back at admission",
        began.elapsed().as_secs_f64(), gib(lowest), gib(floor.min_free()), gib(start), gib(biggest),
        held.iter().filter(|&&h| h).count());
    let _ = std::fs::remove_dir_all(&base);
    assert!(lowest >= floor.min_free(), "the disk went under the floor: {} GiB", gib(lowest));
    assert!(held.contains(&true), "admission held nothing back: set CARSON_FLOOR_GIB closer to what is free");
    assert!(admitted.iter().all(|&a| a), "a held build never started");
}
