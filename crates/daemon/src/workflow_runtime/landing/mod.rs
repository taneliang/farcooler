//! Landing: candidates, the gate, CI, folding and closing the run.
use super::*;
pub(super) mod pass_carry;
pub(super) mod coding_landing;
pub(super) mod coding_candidate;
pub(super) mod coding_ci_rerun;
pub(super) mod close_run;
pub(super) mod fold_trees;
#[cfg(test)]
pub(super) mod coding_landing_head_tests;
#[cfg(test)]
pub(super) mod coding_fold_skip_tests;
#[cfg(test)]
pub(super) mod coding_gate_tests;
#[cfg(test)]
pub(super) mod coding_red_base_tests;
#[cfg(test)]
pub(super) mod coding_setup_rerun_tests;
#[cfg(test)]
pub(super) mod coding_candidate_tests;
#[cfg(test)]
pub(super) mod coding_ci_rerun_tests;
#[cfg(test)]
pub(super) mod coding_remote_tests;
#[cfg(test)]
pub(super) mod landing_templates_tests;
#[cfg(test)]
pub(super) mod gate_tests;
#[cfg(test)]
pub(super) mod pass_carry_tests;
#[cfg(test)]
pub(super) mod landed_tests;
#[cfg(test)]
pub(super) mod landed_red_ci_tests;
#[cfg(test)]
pub(super) mod fold_trees_tests;
#[cfg(test)]
pub(super) mod main_bundle_tests;
