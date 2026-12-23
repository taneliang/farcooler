use crate::workflow_runtime::{Outcome, Phase, coding::CodingHarness, coding_native::tests::native, coding_tests::admitted, tests::{enqueue, finish}};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

fn tool(bin: &Path, name: &str, body: &str) {
    std::fs::create_dir_all(bin).unwrap();
    let path = bin.join(name);
    std::fs::write(&path, format!("#!/usr/bin/python3\nimport os, pathlib, signal, sys\n{body}")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn alive(pid: i32) -> bool {
    // SAFETY: signal 0 only asks whether the process is there.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// Ends the fake VM however the test ends.
struct Reap(std::path::PathBuf);
impl Drop for Reap {
    fn drop(&mut self) {
        if let Some(pid) = std::fs::read_to_string(&self.0).ok().and_then(|p| p.parse::<i32>().ok()).filter(|&p| p > 1) {
            if alive(pid) {
                // SAFETY: the fixture's own child, read from the file it wrote moments ago.
                unsafe { libc::kill(pid, libc::SIGKILL); }
            }
        }
    }
}

#[tokio::test]
async fn ov_1604_a_builders_vm_is_in_its_scratch_and_stopped_when_the_step_ends() {
    let (dir, mut runtime, _fake) = native("vm").await;
    let _reap = Reap(dir.path().join("vm-pid"));
    let bin = dir.path().join("bin");
    tool(&bin, "limactl", &format!(r#"
home = pathlib.Path(os.environ['LIMA_HOME'])
open({log:?}, 'a').write(str(home) + ' ' + ' '.join(sys.argv[1:]) + '\n')
assert sys.argv[1:3] == ['stop', '--force']
record = home / sys.argv[3] / 'ha.pid'
os.kill(int(record.read_text()), signal.SIGKILL)
record.unlink()
"#, log = dir.path().join("limactl.log")));
    // Docker, with one container on the build's scratch, one on its worktree, and the owner's own.
    tool(&bin, "docker", &format!(r#"
import json
if sys.argv[1] == 'ps':
    scratch = json.loads(pathlib.Path({env:?}).read_text())['FARCOOLER_SCRATCH']
    print('aaa\t' + scratch + '/data\t')
    print('bbb\tdbdata\t' + pathlib.Path({tree:?}).read_text())
    print('ccc\t/Users/owner/project,' + scratch + '-not\t/Users/owner/project')
else:
    open({log:?}, 'a').write(' '.join(sys.argv[1:]) + '\n')
"#, env = dir.path().join("vm-env"), tree = dir.path().join("tree"), log = dir.path().join("docker.log")));
    let Some(CodingHarness::Native { process, .. }) = runtime.coding.as_mut().map(|c| &mut c.harness) else { unreachable!() };
    process.environment.insert("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()));
    // An owner's own setting never reaches a builder.
    process.environment.insert("LIMA_HOME".into(), dir.path().join("owners-lima").to_string_lossy().into_owned());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    std::fs::write(dir.path().join("tree"), runtime.tree(&binding).to_str().unwrap()).unwrap();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let outcome = tokio::time::timeout(Duration::from_secs(60), runtime.execute_coding("w", &binding, cancelled)).await
        .expect("the build settles").unwrap();
    // Passed means the agent ended the turn itself, so what it wrote before its Stop is there to read (ov-1863).
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}");

    let env: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.path().join("vm-env")).unwrap()).unwrap();
    let scratch = env["FARCOOLER_SCRATCH"].as_str().expect("a build has scratch");
    assert_eq!(env["LIMA_HOME"].as_str(), Some(format!("{scratch}/l").as_str()), "{env}");
    assert_eq!(env["COLIMA_HOME"].as_str(), Some(format!("{scratch}/c").as_str()), "{env}");
    let pid: i32 = std::fs::read_to_string(dir.path().join("vm-pid")).unwrap().parse().unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while alive(pid) { tokio::time::sleep(Duration::from_millis(25)).await; }
    }).await.expect("the VM the builder left running is stopped with its step");
    assert_eq!(std::fs::read_to_string(dir.path().join("limactl.log")).unwrap(), format!("{scratch}/l stop --force fcdiag\n"));
    assert_eq!(std::fs::read_to_string(dir.path().join("docker.log")).unwrap(), "stop aaa\nstop bbb\n");
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Done, "{state:?}");
}

#[tokio::test]
async fn ov_1604_a_vm_the_engine_cant_stop_is_named_on_the_ticket_with_its_stop_command() {
    use farcooler_store::models::{Actor, NoteKind};
    let (dir, mut runtime, _fake) = native("vm").await;
    let _reap = Reap(dir.path().join("vm-pid"));
    let svc = crate::service::Service::open_in(dir.path().join("state")).await.unwrap();
    let root = svc.store.create_repository_root(svc.host_id, dir.path().to_str().unwrap(), 0).unwrap();
    let repo = svc.store.create_repository(svc.host_id, root.id, "private",
        runtime.repository().join(".git").to_str().unwrap(), "").unwrap();
    let workspace = svc.store.ensure_main_workspace(repo.id).unwrap().id;
    let task = svc.store.create_task(workspace, "VM fixture", Actor::Manager).unwrap();
    runtime.store = svc.store.clone();
    let bin = dir.path().join("bin");
    tool(&bin, "limactl", "sys.exit(1)");
    tool(&bin, "docker", "sys.exit(1)");
    let Some(CodingHarness::Native { process, .. }) = runtime.coding.as_mut().map(|c| &mut c.harness) else { unreachable!() };
    process.environment.insert("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()));
    let definition = runtime.configured_definition().unwrap();
    let (workspace, key) = (workspace.to_string(), task.key.clone());
    enqueue(&mut runtime, &workspace, &key, definition);
    runtime.pump(2).await.unwrap();
    let binding = crate::workflow_runtime::coding_tests::admitted_in(&runtime, &workspace).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let outcome = tokio::time::timeout(Duration::from_secs(60), runtime.execute_coding(&workspace, &binding, cancelled)).await
        .expect("the build settles").unwrap();
    // Passed means the agent ended the turn itself, so what it wrote before its Stop is there to read (ov-1863).
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}");
    let env: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.path().join("vm-env")).unwrap()).unwrap();
    let command = format!("LIMA_HOME='{}' limactl stop --force fcdiag", env["LIMA_HOME"].as_str().expect("LIMA_HOME is set"));
    let notes = svc.store.notes_for(task.id, None).unwrap();
    let note = notes.iter().find(|n| n.kind == NoteKind::Finding && n.actor == Actor::Runner)
        .unwrap_or_else(|| panic!("no finding: {notes:?}"));
    assert!(note.body.contains(&command), "{}", note.body);
    let mut asked = Vec::new();
    crate::engine_stuck::include_process_cleanups(&svc.store, &mut asked);
    assert!(asked.iter().any(|entry| entry.item == key && entry.question.contains(&command)), "Needs you says what to do: {asked:?}");
}

/// Lima refuses a home whose instance sockets pass the 104-byte limit of a macOS socket path (ov-1604).
#[tokio::test]
async fn ov_1604_a_scratch_home_leaves_room_for_a_vms_sockets() {
    let (_dir, mut runtime) = crate::workflow_runtime::coding_tests::configured(false, "pass").await;
    let short = farcooler_core::scratch::short("v");
    let base = short.path().canonicalize().unwrap();
    runtime.seams.scratch_base = Some(base.clone());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let mut command = runtime.coding_command(&binding).unwrap();
    runtime.attach_owned_directory(&binding, &binding.effect.id, &mut command).unwrap();
    std::fs::remove_dir(&command.environment["FARCOOLER_SCRATCH"]).unwrap();
    for socket in [format!("{}/a-sixteen-letter/ssh.sock.1234567890123456", command.environment["LIMA_HOME"]),
        format!("{}/_lima/colima-profile/ssh.sock.1234567890123456", command.environment["COLIMA_HOME"])] {
        // As long as below the base an installed runner uses on a Mac, whose resolved name is 12 bytes.
        let installed = socket.strip_prefix(base.to_str().unwrap()).expect("scratch is under its base").len() + 12;
        assert!(installed < 104, "{installed} bytes: {socket}");
    }
}

/// Linux has no /private spelling of /tmp, so a mount has to match as Docker reports it too (ov-1605).
#[test]
fn ov_1605_a_mount_under_a_root_matches_as_docker_spells_it() {
    let listed = "aaa\t/tmp/s/data\t\nbbb\t/var/tmp/s\t\nccc\t/tmp/s-not\t"; // tmp-exempt: how Docker spells a mount is the subject
    let roots = [Path::new("/tmp/s"), Path::new("/var/tmp/s")]; // tmp-exempt: how Docker spells a mount is the subject
    assert_eq!(super::containers_under(listed, &roots), ["aaa", "bbb"]);
}

#[cfg(target_os = "macos")]
#[test]
fn ov_1605_a_mac_mount_reported_without_private_still_matches() {
    let listed = "aaa\t/tmp/s/data\t\nbbb\t/host_mnt/var/folders/s\t"; // tmp-exempt: how Docker spells a mount is the subject
    let roots = [Path::new("/private/tmp/s"), Path::new("/private/var/folders/s")]; // tmp-exempt: how Docker spells a mount is the subject
    assert_eq!(super::containers_under(listed, &roots), ["aaa", "bbb"]);
}
