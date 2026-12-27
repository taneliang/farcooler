//! A landing group's fold or gate that the machine stopped (a full disk, a deleted tree, a dead daemon) is tried
//! again as it was, with no split and no rework.
use super::*;

#[tokio::test]
async fn enospc_during_cherry_pick_retries_the_fold_without_split_or_rework() {
    use std::os::unix::fs::PermissionsExt;
    struct RestoreGit;
    impl Drop for RestoreGit {
        fn drop(&mut self) { crate::git::PROGRAM.with(|p| *p.borrow_mut() = None); }
    }
    for staged in [false, true] {
        let (dir, mut runtime) = lander("pass").await;
        let definition = batched_push(&runtime, "any", 5000);
        for item in ["ahead", "one", "two"] { at_join(&mut runtime, item, &definition).await; }
        // Fail exactly one fold pick, either before it writes anything or after it
        // stages the patch but before it can commit. Other Git calls remain real.
        let wrapper = dir.path().join("git-enospc.sh");
        let marker = dir.path().join("enospc");
        // A shell script, not Python: every Git call of the runtime goes through it, and a Python start-up each
        // made this test most of its time.
        std::fs::write(&wrapper, format!(r#"#!/bin/sh
case " $* " in
*" cherry-pick "*)
  case " $* " in *" -x "*) pick=1;; *) pick=;; esac
  if [ -n "$pick" ] && [ ! -e {marker:?} ]; then
    echo injected > {marker:?}
    if {staged}; then
      n=$#; i=1
      while [ $i -lt $n ]; do a=$1; shift; set -- "$@" "$a"; i=$((i+1)); done
      last=$1; shift
      /usr/bin/git "$@" --no-commit "$last" || exit $?
    fi
    echo 'fatal: cannot write index: No space left on device' >&2
    exit 128
  fi;;
esac
exec /usr/bin/git "$@"
"#, marker = marker.to_str().unwrap(), staged = staged)).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        let _restore = RestoreGit;
        crate::git::PROGRAM.with(|p| *p.borrow_mut() = Some(wrapper.into_os_string()));
        for item in ["ahead", "one", "two"] { command(&runtime, Command::Queue { item: item.into() }); }
        let state = until(&mut runtime, |s| matches!(phase_of(s, "two"), Some(Phase::Done | Phase::Failed))).await;
        assert!(marker.exists(), "the cherry-pick fault was exercised");
        for item in ["ahead", "one", "two"] {
            assert_eq!(phase_of(&state, item), Some(Phase::Done), "staged={staged}, {item}");
        }
        assert_eq!(outbox(&runtime, StageKind::Fold), 3, "two original groups and one fold retry, no Split");
        assert_eq!(outbox(&runtime, StageKind::Build), 3, "no member was sent to rework");
        let facts: Vec<_> = std::fs::read_dir(runtime.root.join("receipts")).unwrap()
            .map(|e| e.unwrap().path()).filter(|p| p.to_string_lossy().ends_with(".verb.json"))
            .map(|p| serde_json::from_slice::<serde_json::Value>(&std::fs::read(p).unwrap()).unwrap()).collect();
        assert!(facts.iter().all(|f| f["label"] != "conflict"), "infrastructure writes no conflict fact");
    }
}

/// A fold that wrote its index and then stopped before its fact (the daemon died between them) goes on when
/// run again and folds to the same commit; an index that says something else stops it. A retried fold reaches
/// its own index only when it folds to the same commit, and cherry-picks of the same second do that by chance, so
/// this one's Git commits at a fixed time.
#[tokio::test]
async fn a_fold_run_again_over_its_own_index_goes_on_and_over_another_stops() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    for time in 2..40 {
        let active = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active);
        if active.is_some_and(|s| s.effect.kind == EffectKind::Execute(StageKind::Fold)) { break; }
        runtime.pump(time).await.unwrap();
    }
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Fold));
    let base = binding.effect.candidate.clone().unwrap();
    use std::os::unix::fs::PermissionsExt;
    let wrapper = _dir.path().join("git-fixed-time.sh");
    std::fs::write(&wrapper, "#!/bin/sh\nGIT_COMMITTER_DATE='2000-01-01T00:00:00Z' exec /usr/bin/git \"$@\"\n").unwrap();
    std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
    struct RestoreGit;
    impl Drop for RestoreGit {
        fn drop(&mut self) { crate::git::PROGRAM.with(|p| *p.borrow_mut() = None); }
    }
    let _restore = RestoreGit;
    crate::git::PROGRAM.with(|p| *p.borrow_mut() = Some(wrapper.into_os_string()));
    let fold = async |runtime: &Runtime| {
        let (_hold, cancel) = tokio::sync::watch::channel(false);
        let outcome = runtime.execute_verb(&binding, &StageKind::Fold, cancel).await.unwrap();
        let fact = std::fs::read(runtime.verb_path(&binding)).ok()
            .map(|raw| serde_json::from_slice::<serde_json::Value>(&raw).unwrap());
        (outcome, fact)
    };

    let (first, fact) = fold(&runtime).await;
    let fact = fact.expect("the fold wrote its fact");
    assert_eq!(fact["label"].as_str(), Some("passed"), "{first:?}");
    let folded = fact["candidate"].as_str().unwrap().to_owned();
    assert_ne!(folded, base);
    let index = runtime.fold_index(&binding, &folded);
    let written = std::fs::read(&index).unwrap();

    std::fs::remove_file(runtime.verb_path(&binding)).unwrap();
    let (again, fact) = fold(&runtime).await;
    assert_eq!(again, first, "the same fold over its own index goes on");
    assert_eq!(fact.unwrap()["label"], "passed");
    assert_eq!(std::fs::read(&index).unwrap(), written);

    std::fs::remove_file(runtime.verb_path(&binding)).unwrap();
    let mut other: serde_json::Value = serde_json::from_slice(&written).unwrap();
    other["base"] = serde_json::json!("0".repeat(40));
    std::fs::remove_file(&index).unwrap();
    std::fs::write(&index, serde_json::to_vec(&other).unwrap()).unwrap();
    let (refused, fact) = fold(&runtime).await;
    assert_eq!((refused, fact), (Outcome::SafeFailure, None), "an index that says another base is not overwritten");
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&std::fs::read(&index).unwrap()).unwrap(), other);
}

#[tokio::test]
async fn a_fold_tree_deleted_mid_gate_retries_the_gate_without_split() {
    let (dir, mut runtime) = lander("pass").await;
    let marker = dir.path().join("deleted-once");
    Adapter::of(dir.path()).before("gate", scripted::step(move |call| {
        let results = std::fs::read_dir(&call.tree).unwrap().flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("result-") && e.file_name().to_string_lossy().ends_with(".txt")).count();
        let code = if !marker.exists() && results > 1 {
            std::fs::write(&marker, "deleted").unwrap();
            std::fs::remove_dir_all(&call.tree).unwrap();
            Some(5)
        } else if std::fs::read_to_string(&marker).is_ok_and(|m| m == "deleted") {
            std::fs::write(&marker, "disk-full").unwrap();
            call.print("OSError: [Errno 28] No space left on device");
            Some(5)
        } else { None };
        async move { code }
    }));
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "ahead", &definition).await;
    at_join(&mut runtime, "one", &definition).await;
    at_join(&mut runtime, "two", &definition).await;
    command(&runtime, Command::Queue { item: "ahead".into() });
    command(&runtime, Command::Queue { item: "one".into() });
    command(&runtime, Command::Queue { item: "two".into() });
    let state = until(&mut runtime, |s| matches!(phase_of(s, "two"), Some(Phase::Done | Phase::Failed))).await;
    assert_eq!(phase_of(&state, "one"), Some(Phase::Done));
    assert_eq!(phase_of(&state, "two"), Some(Phase::Done));
    assert_eq!(outbox(&runtime, StageKind::Fold), 2, "one fold per original group, no split");
    assert_eq!(outbox(&runtime, StageKind::Run), 4, "the deleted tree and ENOSPC each retry only the gate");
}

#[tokio::test]
async fn prelaunch_gate_enospc_retries_boundedly_without_split_or_rework() {
    use std::os::unix::fs::PermissionsExt;
    struct RestoreGit;
    impl Drop for RestoreGit {
        fn drop(&mut self) { crate::git::PROGRAM.with(|p| *p.borrow_mut() = None); }
    }
    for persistent in [false, true] {
        let (dir, mut runtime) = lander("pass").await;
        let definition = batched_push(&runtime, "any", 5000);
        for item in ["ahead", "one", "two"] { at_join(&mut runtime, item, &definition).await; }
        let wrapper = dir.path().join("git-prelaunch-enospc.sh");
        let marker = dir.path().join("prelaunch-failures");
        // Only the batch's pre-launch settlement fails. No gate process has started,
        // and the real Git error is returned through git_recorded as Error::Refused.
        std::fs::write(&wrapper, format!(r#"#!/bin/sh
if [ "$*" = "reset --hard --quiet" ]; then
  set -- result-*.txt
  if [ $# -gt 1 ]; then
    count=0; [ -f {marker:?} ] && count=$(cat {marker:?})
    if {persistent} || [ $count -eq 0 ]; then
      printf %s $((count + 1)) > {marker:?}
      echo 'fatal: cannot write index: No space left on device' >&2
      exit 128
    fi
  fi
  exec /usr/bin/git reset --hard --quiet
fi
exec /usr/bin/git "$@"
"#, marker = marker.to_str().unwrap(), persistent = persistent)).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        let _restore = RestoreGit;
        crate::git::PROGRAM.with(|p| *p.borrow_mut() = Some(wrapper.into_os_string()));
        for item in ["ahead", "one", "two"] { command(&runtime, Command::Queue { item: item.into() }); }
        let mut finished = None;
        for time in 2..200 {
            runtime.pump(time).await.unwrap();
            let effects = runtime.store.workflow_outbox("w").unwrap();
            assert!(effects.iter().filter(|s| s.effect.kind == EffectKind::Execute(StageKind::Run))
                .all(|s| s.dispatch_state != "uncertain"), "a pre-launch failure must be settled as safe immediately");
            let state = runtime.state("w").unwrap().unwrap();
            if matches!(phase_of(&state, "two"), Some(Phase::Done | Phase::Failed)) { finished = Some(state); break; }
        }
        let state = finished.expect("bounded gate retries must settle");
        assert_eq!(std::fs::read_to_string(marker).unwrap(), if persistent { "3" } else { "1" });
        assert_eq!(phase_of(&state, "ahead"), Some(Phase::Done));
        for item in ["one", "two"] {
            assert_eq!(phase_of(&state, item), Some(if persistent { Phase::Failed } else { Phase::Done }));
        }
        assert_eq!(outbox(&runtime, StageKind::Run), if persistent { 4 } else { 3 }, "at most two gate retries");
        assert_eq!(outbox(&runtime, StageKind::Fold), 2, "only the original groups fold, no Split");
        assert_eq!(outbox(&runtime, StageKind::Build), 3, "no member rework");
    }
}

/// A gate restores its missing tree. The daemon makes that tree's folder before git starts (`crate::git_writes`), so one
/// that ends in between leaves it empty, and recovery has the gate run again: it is a missing tree still (ov-2188).
#[tokio::test]
async fn a_gate_restores_a_tree_that_a_stopped_daemon_left_as_an_empty_folder() {
    for left_empty in [true, false] {
        let (_dir, mut runtime) = lander("pass").await;
        let definition = batched_push(&runtime, "any", 5000);
        at_join(&mut runtime, "one", &definition).await;
        command(&runtime, Command::Queue { item: "one".into() });
        for time in 2..4 { runtime.pump(time).await.unwrap(); }
        let binding = admitted(&runtime).await;
        assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Run));
        let tree = runtime.tree(&binding);
        std::fs::remove_dir_all(&tree).unwrap();
        if left_empty { std::fs::create_dir(&tree).unwrap(); }
        let root = runtime.root.clone(); drop(runtime);
        let mut runtime = Runtime::open(&root).unwrap();
        runtime.pump(200).await.unwrap();
        let state = until(&mut runtime, |s| matches!(phase_of(s, "one"), Some(Phase::Done | Phase::Failed | Phase::Uncertain))).await;
        assert_eq!(phase_of(&state, "one"), Some(Phase::Done), "left empty: {left_empty}");
        assert_eq!((outbox(&runtime, StageKind::Fold), outbox(&runtime, StageKind::Run)), (1, 2), "one more gate, on the same fold");
    }
}
