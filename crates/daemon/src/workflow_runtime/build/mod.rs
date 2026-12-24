//! The machine a run builds on: places, limits, build folders and their cleanup.
use super::*;
pub(super) mod builder_resources;
pub(super) mod build_cap;
pub(super) mod builder_vms;
pub(super) mod places;
pub(super) mod machine_limits;
pub(super) mod build_cleanup;
pub(super) mod dependency_seed;
pub(super) mod finished_trees;
pub(super) mod disk_usage;
pub(super) mod owned_directories;
pub(super) mod scratch_sweep;
#[cfg(test)]
pub(super) mod build_cleanup_tests;
