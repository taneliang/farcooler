use super::*;
use crate::yielding::TEST_QUEUE_NAME;

/// A holder this test stops must not outlive it: a stopped process never ends by itself (ov-1736).
fn dies_with_the_test(command: &mut tokio::process::Command) -> &mut tokio::process::Command {
    command.kill_on_drop(true);
    #[cfg(target_os = "linux")]
    // SAFETY: `prctl` is async-signal-safe and touches only the child.
    unsafe {
        command.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
            Ok(())
        });
    }
    command
}

#[tokio::test]
async fn workflow_get_names_the_paused_holder_after_five_minutes_in_the_heavy_queue() {
    workflow_get_names_paused_heavy_holder(false).await;
}

#[tokio::test]
async fn workflow_get_names_a_paused_legacy_holder_when_landing_is_first_in_the_new_queue() {
    workflow_get_names_paused_heavy_holder(true).await;
}

async fn workflow_get_names_paused_heavy_holder(legacy: bool) {
    let (dir, mut runtime) = lander("gate-slow").await;
    let queue = runtime.root.join(TEST_QUEUE_NAME);
    std::fs::create_dir(&queue).unwrap();
    let legacy_tmp = runtime.root.join("old temp");
    let (holder_dir, mut holder) = if legacy {
        let holder_dir = legacy_tmp.join(TEST_QUEUE_NAME);
        std::fs::create_dir_all(&holder_dir).unwrap();
        let ready = legacy_tmp.join("ready");
        let child = dies_with_the_test(&mut tokio::process::Command::new("python3"))
            .args(["-c", "import pathlib, sys, time; pathlib.Path(sys.argv[1]).touch(); time.sleep(60)"])
            .arg(&ready).env("TMPDIR", &legacy_tmp).spawn().unwrap();
        // The system Python launcher can still be replacing itself after spawn returns.
        assert!(wait_until(tokio::time::Instant::now() + Duration::from_secs(3), Duration::from_millis(10), || ready.exists()).await, "legacy holder did not start");
        (holder_dir, child)
    } else {
        let child = dies_with_the_test(&mut tokio::process::Command::new("/bin/sleep")).arg("60").spawn().unwrap();
        (queue.clone(), child)
    };
    let pid = holder.id().unwrap();
    unsafe { libc::kill(pid as i32, libc::SIGSTOP); }
    assert!(wait_until(tokio::time::Instant::now() + Duration::from_secs(3), Duration::from_millis(10), || crate::proc_table::stopped_or_gone(pid as i32)).await);
    let holder_ticket = holder_dir.join(format!("{:020}-{pid}.ticket", 1));
    std::fs::write(&holder_ticket, format!("worktree /fixture/paused-builder, PID {pid}, started earlier, running tests\n")).unwrap();
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    let state = until(&mut runtime, |s| s.items.values().any(|g|
        g.group_of.is_some() && g.definition.stages[g.stage].kind == StageKind::Run)).await;
    let group = group_id(&state);
    let read = runtime.exec.clone();
    let ticket_dir = queue.clone();
    let effect = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s|
        s.active && s.effect.item == group && s.effect.kind == EffectKind::Execute(StageKind::Run)).unwrap().effect;
    let owner = runtime.root.join("receipts").join(format!("{}.owner.json", digest(&effect)));
    let diagnosis = async {
        assert!(wait_until(tokio::time::Instant::now() + Duration::from_secs(4), Duration::from_millis(10), || owner.exists()).await, "gate failed to launch in {:?}", dir.path());
        let owner: crate::effect_runner::Owner = serde_json::from_slice(&std::fs::read(&owner).unwrap()).unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let waiter = ticket_dir.join(format!("{now:020}-{}.ticket", owner.pid));
        std::fs::write(&waiter, "landing ticket").unwrap();
        let get = || read.read_get("w").unwrap()["state"]["items"][&group]["execution"]["heavy_lock_wait"].clone();
        assert!(get().is_null(), "a recent wait stays quiet");
        std::fs::rename(waiter, ticket_dir.join(format!("{:020}-{}.ticket", now - Duration::from_secs(301).as_nanos(), owner.pid))).unwrap();
        let message = get();
        std::fs::remove_file(holder_ticket).unwrap();
        assert!(get().is_null(), "the diagnostic clears when the holder releases the ticket");
        message
    };
    let message = tokio::select! {
        answer = diagnosis => answer,
        result = runtime.pump(1) => panic!("gate ended before the wait could be inspected: {result:?}"),
    };
    holder.kill().await.unwrap();
    let message = message.as_str().unwrap_or_default();
    assert!(message.contains(&format!("PID {pid}")) && message.contains("/fixture/paused-builder")
        && message.contains("paused"), "expected the paused holder, got {message:?}");
}

/// ov-2068: a landing whose check ran beside a builder let run on for its lock keeps that in its log.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_landings_log_names_the_builder_the_engine_let_run_on() {
    let (dir, mut runtime) = lander("pass").await;
    let (lock, ready) = (dir.path().join(".package-cache"), dir.path().join("seed-ready"));
    let mut seed = dies_with_the_test(&mut tokio::process::Command::new("perl"))
        .args(["-e", "open my $f, '>>', $ARGV[0] or die; flock($f, 2) or die; open my $t, '>', $ARGV[1] or die; sleep 60"])
        .arg(&lock).arg(&ready).process_group(0).spawn().unwrap();
    let pid = seed.id().unwrap();
    assert!(wait_until(tokio::time::Instant::now() + Duration::from_secs(10), Duration::from_millis(10), || ready.exists()).await);
    let _seed = runtime.exec.yielding.unassigned().register(crate::yielding::Target::Group { pid,
        started: crate::effect_runner::Owner::started_at(pid).unwrap() });
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    seed.kill().await.unwrap();
    let logs = runtime.exec.retained_process_logs("w", runtime.state("w").unwrap().as_ref(), None).unwrap();
    let said = format!("its process {pid} held Cargo's package-cache lock.");
    assert!(logs.iter().any(|log| log["tail"].as_str().unwrap().trim_end().ends_with(&said)), "{logs:#?}");
}
