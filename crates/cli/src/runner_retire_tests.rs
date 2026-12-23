use std::cell::RefCell;
use std::os::unix::process::ExitStatusExt;

use super::*;

/// Records each command, and answers with the exit code `answer` gives it.
struct Fake<F: Fn(&str) -> i32> { ran: RefCell<Vec<String>>, answer: F }
impl<F: Fn(&str) -> i32> Fake<F> {
    fn new(answer: F) -> Self { Self { ran: RefCell::new(Vec::new()), answer } }
    fn run(&self, program: &str, args: &[&str]) -> std::io::Result<Output> {
        let line = format!("{} {}", program.rsplit('/').next().unwrap(), args.join(" "));
        let code = (self.answer)(&line);
        self.ran.borrow_mut().push(line);
        Ok(Output { status: std::process::ExitStatus::from_raw(code << 8), stdout: vec![], stderr: b"refused".to_vec() })
    }
    fn took(&self) -> Vec<String> { std::mem::take(&mut self.ran.borrow_mut()) }
}

fn systemd() -> Service { Service::Systemd("fc-test.service") }
fn launchd() -> Service {
    Service::Launchd { uid: 501, agents: vec![("com.test", "/Users/me/Library/LaunchAgents/com.test.plist".into())] }
}

#[tokio::test]
async fn retiring_marks_the_runner_and_turns_its_service_off_and_undo_takes_it_back() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let fake = Fake::new(|_| 0);
    let run = |p: &str, a: &[&str]| fake.run(p, a);
    let said = retire(root, Some(&systemd()), &run).await.unwrap();
    assert!(said.contains("runner retire --undo") && said.contains("its service is off"), "{said}");
    assert!(StartHold::Retired.is_set(root).unwrap());
    assert_eq!(fake.took(), ["systemctl --user disable --now fc-test.service"]);

    let (action, said) = undo(root, Some(&systemd()), &run).unwrap();
    assert_eq!(action, "undone", "{said}");
    assert!(!StartHold::Retired.is_set(root).unwrap());
    assert_eq!(fake.took(), ["systemctl --user enable fc-test.service", "systemctl --user start fc-test.service"]);

    assert_eq!(undo(root, Some(&systemd()), &run).unwrap().0, "not_retired");
    assert!(fake.took().is_empty(), "a runner that isn't retired is left alone");
}

#[test]
fn a_mac_job_is_disabled_before_it_is_unloaded_so_the_next_login_does_not_load_it() {
    // Loaded in the login session only, until it's unloaded.
    let fake = Fake::new(|line| if line.starts_with("launchctl print user/") { 113 } else { 0 });
    let run = |p: &str, a: &[&str]| fake.run(p, a);
    launchd().turn_off(&run).unwrap();
    assert_eq!(fake.took(), [
        "launchctl disable gui/501/com.test", "launchctl disable user/501/com.test",
        "launchctl print gui/501/com.test", "launchctl bootout gui/501/com.test", "launchctl print user/501/com.test",
    ]);
    // Unloaded now: undo enables it and loads its plist.
    let fake = Fake::new(|line| if line.starts_with("launchctl print") { 113 } else { 0 });
    let run = |p: &str, a: &[&str]| fake.run(p, a);
    launchd().turn_on(&run).unwrap();
    launchd().start(&run).unwrap();
    assert_eq!(fake.took(), [
        "launchctl enable gui/501/com.test", "launchctl enable user/501/com.test",
        "launchctl print gui/501/com.test", "launchctl bootstrap gui/501 /Users/me/Library/LaunchAgents/com.test.plist",
    ]);
}

#[tokio::test]
async fn a_service_that_will_not_turn_off_is_reported_and_the_runner_stays_marked() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::new(|_| 1);
    let run = |p: &str, a: &[&str]| fake.run(p, a);
    let said = retire(dir.path(), Some(&systemd()), &run).await.unwrap_err().to_string();
    assert!(said.contains("marked retired") && said.contains("refused"), "{said}");
    let said = undo(dir.path(), Some(&systemd()), &run).unwrap_err().to_string();
    assert!(said.contains("still retired"), "{said}");
    assert!(StartHold::Retired.is_set(dir.path()).unwrap());
}

#[test]
fn undo_starts_nothing_while_a_move_is_in_progress() {
    let dir = tempfile::tempdir().unwrap();
    StartHold::Retired.set(dir.path()).unwrap();
    StartHold::Moving.set(dir.path()).unwrap();
    let fake = Fake::new(|_| 0);
    let (_, said) = undo(dir.path(), Some(&systemd()), &|p: &str, a: &[&str]| fake.run(p, a)).unwrap();
    assert!(said.contains("being moved here"), "{said}");
    assert_eq!(fake.took(), ["systemctl --user enable fc-test.service"]);
}

#[test]
fn only_an_installed_service_is_touched() {
    let home = tempfile::tempdir().unwrap();
    assert!(Service::installed(home.path(), false).is_none());
    assert!(Service::installed(home.path(), true).is_none());
    let (units, agents) = (home.path().join(".config/systemd/user"), home.path().join("Library/LaunchAgents"));
    std::fs::create_dir_all(&units).unwrap();
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(units.join(runner_install::systemd_unit_name()), "").unwrap();
    std::fs::write(agents.join(format!("{}.plist", runner_install::launchd_label())), "").unwrap();
    assert!(matches!(Service::installed(home.path(), false), Some(Service::Systemd(_))));
    assert!(matches!(Service::installed(home.path(), true), Some(Service::Launchd { agents, .. }) if agents.len() == 1));
}
