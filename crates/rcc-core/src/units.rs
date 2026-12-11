//! Units and constants.

/// Indian broad gauge, in millimetres. All generated networks are broad gauge.
pub const BROAD_GAUGE_MM: u32 = 1676;

/// Converts km/h to m/s.
pub fn kmh_to_ms(kmh: f64) -> f64 {
    kmh / 3.6
}

/// Converts m/s to km/h.
pub fn ms_to_kmh(ms: f64) -> f64 {
    ms * 3.6
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_speeds_both_ways() {
        assert!((kmh_to_ms(36.0) - 10.0).abs() < 1e-12);
        assert!((ms_to_kmh(kmh_to_ms(110.0)) - 110.0).abs() < 1e-9);
    }
}
