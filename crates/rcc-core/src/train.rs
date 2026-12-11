//! Train classes, priorities and performance.
//!
//! The figures are illustrative defaults for broad-gauge stock, not official
//! values. A later session moves them into configuration.

use serde::{Deserialize, Serialize};

/// Kind of train, in the order of the dispatcher's default priority.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum TrainClass {
    /// Premium express (Rajdhani, Shatabdi or Vande Bharat style).
    PremiumExpress,
    /// Suburban EMU.
    Suburban,
    /// Mail or express.
    MailExpress,
    /// Ordinary passenger or MEMU.
    Passenger,
    /// Goods train.
    Freight,
}

/// How a class of train accelerates, brakes and occupies track.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Performance {
    /// Maximum permitted speed, km/h.
    pub max_speed_kmh: f64,
    /// Acceleration, m/s².
    pub accel: f64,
    /// Service-brake deceleration, m/s².
    pub service_brake: f64,
    /// Train length, metres.
    pub length_m: f64,
}

impl TrainClass {
    pub const ALL: [TrainClass; 5] = [
        TrainClass::PremiumExpress,
        TrainClass::Suburban,
        TrainClass::MailExpress,
        TrainClass::Passenger,
        TrainClass::Freight,
    ];

    pub fn performance(self) -> Performance {
        let (max_speed_kmh, accel, service_brake, length_m) = match self {
            TrainClass::PremiumExpress => (130.0, 0.40, 0.60, 550.0),
            TrainClass::Suburban => (100.0, 0.80, 0.80, 250.0),
            TrainClass::MailExpress => (110.0, 0.30, 0.50, 600.0),
            TrainClass::Passenger => (100.0, 0.50, 0.60, 400.0),
            TrainClass::Freight => (75.0, 0.15, 0.30, 700.0),
        };
        Performance {
            max_speed_kmh,
            accel,
            service_brake,
            length_m,
        }
    }

    /// Default dispatch priority; 1 is highest.
    pub fn priority(self) -> u8 {
        match self {
            TrainClass::PremiumExpress => 1,
            TrainClass::Suburban => 2,
            TrainClass::MailExpress => 3,
            TrainClass::Passenger => 4,
            TrainClass::Freight => 5,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            TrainClass::PremiumExpress => "Premium express",
            TrainClass::Suburban => "Suburban EMU",
            TrainClass::MailExpress => "Mail / Express",
            TrainClass::Passenger => "Passenger / MEMU",
            TrainClass::Freight => "Goods",
        }
    }

    /// Inclusive range of illustrative five-digit numbers for generated timetables.
    pub fn number_range(self) -> (u32, u32) {
        match self {
            TrainClass::PremiumExpress => (12001, 12999),
            TrainClass::Suburban => (90001, 90999),
            TrainClass::MailExpress => (11001, 11999),
            TrainClass::Passenger => (51001, 51999),
            TrainClass::Freight => (80001, 80999),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::braking::stopping_distance;
    use crate::units::kmh_to_ms;

    #[test]
    fn every_class_stops_within_one_automatic_block() {
        // Automatic signals in the demo stand 1.2 km apart.
        for class in TrainClass::ALL {
            let p = class.performance();
            let d = stopping_distance(kmh_to_ms(p.max_speed_kmh), p.service_brake);
            assert!(d < 1200.0, "{class:?} needs {d:.0} m");
        }
    }

    #[test]
    fn priorities_follow_declaration_order() {
        let p = TrainClass::ALL.map(|c| c.priority());
        assert_eq!(p, [1, 2, 3, 4, 5]);
    }

    #[test]
    fn number_ranges_are_five_digit_and_disjoint() {
        let ranges: Vec<(u32, u32)> = TrainClass::ALL.map(|c| c.number_range()).to_vec();
        let five_digits = 10_000..=99_999;
        for (i, &(lo, hi)) in ranges.iter().enumerate() {
            assert!(five_digits.contains(&lo) && five_digits.contains(&hi));
            assert!(lo <= hi);
            for &(lo2, hi2) in &ranges[i + 1..] {
                assert!(hi < lo2 || hi2 < lo, "ranges overlap");
            }
        }
    }
}
