//! The wire for the line, agents and landings (ov-872): the fields `Plan`
//! carries from 16 on, and the methods `board_line` owns, in their own block.

use crate::capability;
use crate::method::Method;

const LINE_METHODS: [&str; 5] = ["line.set", "line.order", "agent.record", "agent.work", "agent.end"];

/// One advertised capability owns every method of the line, and the lane and
/// train words are retired, never advertised again.
#[test]
fn the_line_is_one_advertised_capability_owning_every_method() {
    assert_eq!(capability::BOARD_LINE, "board_line");
    assert!(capability::ALL.contains(&capability::BOARD_LINE), "the daemon would not advertise it");
    for method in LINE_METHODS {
        assert_eq!(capability::for_method(method), Some(capability::BOARD_LINE), "{method}");
    }
    let owned = Method::ALL.iter().filter(|m| m.capability() == capability::BOARD_LINE).count();
    assert_eq!(owned, LINE_METHODS.len(), "a method the line owns that this test does not name");
    for retired in ["board_trains", "board_train_phase", "board_agents", "terminal_lane"] {
        assert!(capability::RETIRED.contains(&retired), "{retired}");
    }
    for method in [
        "lane.create",
        "lane.update",
        "lane.cards",
        "lane.agent",
        "plan.set",
        "train.start",
        "train.set",
        "landing.start",
        "landing.set",
        "worktree.discover",
        "stack.set_parent",
    ] {
        assert!(capability::RETIRED_METHODS.contains(&method), "{method}");
        assert_eq!(capability::for_method(method), None, "{method} is no method now");
    }
}
