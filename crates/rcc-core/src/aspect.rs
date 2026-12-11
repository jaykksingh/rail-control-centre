//! Aspects of multiple-aspect colour-light signals (MACLS) in four-aspect
//! automatic block territory.

use serde::{Deserialize, Serialize};

/// The aspect shown by a four-aspect colour-light stop signal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum Aspect {
    /// Stop dead.
    Red,
    /// Proceed, prepared to stop at the next stop signal.
    Yellow,
    /// Proceed, prepared to pass the next signal at restricted speed.
    DoubleYellow,
    /// Proceed.
    Green,
}

impl Aspect {
    /// Aspect of an automatic signal, given how many consecutive clear block
    /// sections lie beyond it before the first occupied one.
    pub fn from_clear_blocks(clear: usize) -> Aspect {
        match clear {
            0 => Aspect::Red,
            1 => Aspect::Yellow,
            2 => Aspect::DoubleYellow,
            _ => Aspect::Green,
        }
    }

    /// Short code used in logs and the UI.
    pub fn code(self) -> &'static str {
        match self {
            Aspect::Red => "R",
            Aspect::Yellow => "Y",
            Aspect::DoubleYellow => "YY",
            Aspect::Green => "G",
        }
    }

    /// Whether a train may pass the signal.
    pub fn is_proceed(self) -> bool {
        self != Aspect::Red
    }
}

#[cfg(test)]
mod tests {
    use super::Aspect::*;
    use super::*;

    #[test]
    fn aspect_improves_with_each_clear_block() {
        let seen: Vec<Aspect> = (0..5).map(Aspect::from_clear_blocks).collect();
        assert_eq!(seen, vec![Red, Yellow, DoubleYellow, Green, Green]);
    }

    #[test]
    fn only_red_stops_a_train() {
        assert!(!Red.is_proceed());
        assert!(Yellow.is_proceed() && DoubleYellow.is_proceed() && Green.is_proceed());
    }

    #[test]
    fn codes_are_unique() {
        let codes = [Red, Yellow, DoubleYellow, Green].map(Aspect::code);
        assert_eq!(codes, ["R", "Y", "YY", "G"]);
    }
}
