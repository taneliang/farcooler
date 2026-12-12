//! The wire for read state on the runner (ov-113).

use crate::capability;

#[test]
fn read_state_is_one_advertised_capability_owning_its_write() {
    assert_eq!(capability::BOARD_READS, "board_reads");
    assert!(capability::ALL.contains(&capability::BOARD_READS), "the daemon would not advertise it");
    assert_eq!(capability::for_method("workspace.mark_read"), Some(capability::BOARD_READS));
}
