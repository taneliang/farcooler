//! The wire for cost on the plan (ov-307): experimental, additive, removable
//! with the layer. Budgets ride the two updates that exist, so the capability
//! owns no method.

use crate::capability;
use crate::method::Method;

/// Advertised, and owning no method: nothing but the two updates carries it.
#[test]
fn cost_is_an_advertised_capability_with_no_method_of_its_own() {
    assert_eq!(capability::BOARD_COST, "board_cost");
    assert!(capability::ALL.contains(&capability::BOARD_COST), "the daemon would not advertise it");
    assert_eq!(Method::ALL.iter().filter(|m| m.capability() == capability::BOARD_COST).count(), 0);
}
