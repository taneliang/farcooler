//! The wire for rulings (ov-304), the plan layer's decided-for-you calls:
//! experimental, additive, removable with the layer.

use prost::Message;
use prost_types::FileDescriptorSet;

use crate::capability;
use crate::method::Method;

/// One advertised capability owns both writes.
#[test]
fn rulings_are_one_advertised_capability() {
    assert_eq!(capability::BOARD_RULINGS, "board_rulings");
    assert!(capability::ALL.contains(&capability::BOARD_RULINGS), "the daemon would not advertise it");
    for method in ["ruling.add", "ruling.set"] {
        assert_eq!(capability::for_method(method), Some(capability::BOARD_RULINGS), "{method}");
    }
    let owned = Method::ALL.iter().filter(|m| m.capability() == capability::BOARD_RULINGS).count();
    assert_eq!(owned, 2, "a method rulings own that this test does not name");
}

/// No message a task travels in has a field for a ruling.
#[test]
fn no_task_message_carries_a_ruling() {
    let set = FileDescriptorSet::decode(&include_bytes!(concat!(env!("OUT_DIR"), "/farcooler_descriptor.bin"))[..]).unwrap();
    let file = set.file.into_iter().find(|f| f.package() == "farcooler.v1").unwrap();
    for name in ["Task", "TaskDetail", "TaskList", "TaskNote", "TaskWorker", "TaskBlock", "Workspace"] {
        let message = file.message_type.iter().find(|m| m.name() == name).unwrap_or_else(|| panic!("no {name}"));
        for field in &message.field {
            assert!(
                !field.name().contains("ruling") && !field.type_name().ends_with(".BoardRuling"),
                "{name}.{} names a ruling",
                field.name()
            );
        }
    }
}

/// Keep All and the fields beside it are one more advertised capability, and
/// a runner without it is told apart from one with only `board_rulings`.
#[test]
fn the_owner_s_marks_are_their_own_capability() {
    assert_eq!(capability::BOARD_RULING_ACTIONS, "board_ruling_actions");
    assert!(capability::ALL.contains(&capability::BOARD_RULING_ACTIONS), "the daemon would not advertise it");
    assert_eq!(capability::for_method("ruling.keep_all"), Some(capability::BOARD_RULING_ACTIONS));
    assert_eq!(capability::for_method("ruling.set"), Some(capability::BOARD_RULINGS), "keeping rides the old method");
}
