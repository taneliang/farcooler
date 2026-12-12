//! The wire for the plan layer (ov-268): experimental, additive, removable.

use prost::Message;
use prost_types::FileDescriptorSet;

use crate::capability;
use crate::method::Method;

fn file() -> prost_types::FileDescriptorProto {
    let set = FileDescriptorSet::decode(&include_bytes!(concat!(env!("OUT_DIR"), "/farcooler_descriptor.bin"))[..])
        .expect("the build writes a descriptor");
    set.file.into_iter().find(|f| f.package() == "farcooler.v1").expect("farcooler.v1")
}

const LAYER_METHODS: [&str; 5] = ["plan.get", "plan.events", "board_theme.create", "board_theme.update", "board_theme.cards"];

/// The layer is one capability, advertised, and owns every one of its methods.
#[test]
fn the_layer_is_one_advertised_capability_owning_every_method() {
    assert_eq!(capability::BOARD_PLAN, "board_plan");
    assert!(capability::ALL.contains(&capability::BOARD_PLAN), "the daemon would not advertise it");
    for method in LAYER_METHODS {
        assert_eq!(capability::for_method(method), Some(capability::BOARD_PLAN), "{method}");
    }
    let owned = Method::ALL.iter().filter(|m| m.capability() == capability::BOARD_PLAN).count();
    assert_eq!(owned, LAYER_METHODS.len(), "a method the layer owns that this test does not name");
}

/// Nothing in the layer is a field of anything that exists: no message a task
/// travels in has a field naming it, which is what lets it be removed.
#[test]
fn no_task_message_carries_the_layer() {
    let file = file();
    for name in ["Task", "TaskDetail", "TaskList", "TaskNote", "TaskWorker", "TaskBlock", "Workspace"] {
        let message = file.message_type.iter().find(|m| m.name() == name).unwrap_or_else(|| panic!("no {name}"));
        for field in &message.field {
            let field_type = field.type_name();
            assert!(
                !(field.name().contains("lane") || field.name().contains("theme") || field.name().contains("plan"))
                    && !(field_type.ends_with(".Lane") || field_type.ends_with(".BoardTheme") || field_type.ends_with(".Plan")),
                "{name}.{} names the plan layer",
                field.name()
            );
        }
    }
}
