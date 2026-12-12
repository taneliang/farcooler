//! The wire for when a task starts (ov-212) and who works it (ov-213).

use crate::capability;

/// Two capabilities, so either half can ship alone, each advertised and
/// each owning its methods.
#[test]
fn waits_and_workers_are_two_advertised_capabilities() {
    assert_eq!(capability::TASK_WAITS, "task_waits");
    assert_eq!(capability::TASK_WORKERS, "task_workers");
    assert!(capability::ALL.contains(&capability::TASK_WAITS), "the daemon would not advertise it");
    assert!(capability::ALL.contains(&capability::TASK_WORKERS), "the daemon would not advertise it");
    assert_eq!(capability::for_method("task.set_wait"), Some(capability::TASK_WAITS));
    assert_eq!(capability::for_method("task.set_line"), Some(capability::TASK_WAITS));
    assert_eq!(capability::for_method("task.worker"), Some(capability::TASK_WORKERS));
}
