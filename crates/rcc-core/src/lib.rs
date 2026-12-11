//! Core model for Rail Control Centre.
//!
//! Distances are metres and speeds are m/s inside the engine; kilometres and
//! km/h appear only at the edges (config, UI). Everything here is
//! deterministic: same inputs, same bits, on every platform.

pub mod aspect;
pub mod braking;
pub mod checksum;
pub mod rng;
pub mod train;
pub mod units;
