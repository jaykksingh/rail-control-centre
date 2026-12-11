//! Constant-deceleration braking.
//!
//! The simulator keeps every train on a braking curve that ends before the
//! next red signal, so with correct inputs no signal is ever passed at danger.

/// Distance in metres to stop from `speed` (m/s) at constant deceleration
/// `decel` (m/s²).
pub fn stopping_distance(speed: f64, decel: f64) -> f64 {
    speed * speed / (2.0 * decel)
}

/// Highest speed a train may hold for the next `dt` seconds and still stop
/// within `distance` metres by braking at `decel` afterwards.
///
/// Solves `v * dt + v² / (2 * decel) = distance` for `v`.
pub fn max_safe_speed(distance: f64, decel: f64, dt: f64) -> f64 {
    if distance <= 0.0 {
        return 0.0;
    }
    if distance.is_infinite() {
        return f64::INFINITY;
    }
    decel * (-dt + (dt * dt + 2.0 * distance / decel).sqrt())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::units::kmh_to_ms;

    #[test]
    fn stopping_distance_matches_textbook_formula() {
        // 100 km/h at 0.5 m/s²: (27.777...)² / 1.0 = 771.6049 m
        let d = stopping_distance(kmh_to_ms(100.0), 0.5);
        assert!((d - 771.604_938).abs() < 1e-3, "got {d}");
    }

    #[test]
    fn safe_speed_uses_exactly_the_distance_available() {
        for &(d, b, dt) in &[(1000.0, 0.5, 0.5), (50.0, 0.3, 1.0), (1.0, 0.8, 0.1)] {
            let v = max_safe_speed(d, b, dt);
            let used = v * dt + stopping_distance(v, b);
            assert!((used - d).abs() < 1e-9, "d={d} used={used}");
        }
    }

    #[test]
    fn without_a_time_step_it_is_the_classic_braking_curve() {
        let v = max_safe_speed(800.0, 0.5, 0.0);
        assert!((v - 800.0_f64.sqrt()).abs() < 1e-12);
    }

    #[test]
    fn edge_cases() {
        assert_eq!(max_safe_speed(0.0, 0.5, 0.5), 0.0);
        assert_eq!(max_safe_speed(-3.0, 0.5, 0.5), 0.0);
        assert!(max_safe_speed(f64::INFINITY, 0.5, 0.5).is_infinite());
    }
}
