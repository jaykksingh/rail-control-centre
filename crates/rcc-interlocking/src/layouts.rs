//! Sample layouts for tests and demos. All names are fictional.

use crate::PointPosition::{Normal, Reverse};
use crate::Route;

/// A single-line crossing station with one main line and one loop line.
///
/// ```text
///  west block                                                 east block
///  ===WA===[S1]>==P1(101)======== MAIN ========P2(102)==<[S2]===EA===
///                       \                     /
///                        \======= LOOP ======/
/// ```
///
/// Up trains run west to east and are received by home signal S1; down trains
/// run east to west and are received by home signal S2. Starters S3 (main)
/// and S4 (loop) send up trains into the east block section; S5 (main) and S6
/// (loop) send down trains into the west block section.
pub fn crossing_station() -> Vec<Route> {
    vec![
        Route::new("S1-MAIN", "S1", &["P1", "MAIN"], &[("101", Normal)]),
        Route::new("S1-LOOP", "S1", &["P1", "LOOP"], &[("101", Reverse)]),
        Route::new("S2-MAIN", "S2", &["P2", "MAIN"], &[("102", Normal)]),
        Route::new("S2-LOOP", "S2", &["P2", "LOOP"], &[("102", Reverse)]),
        Route::new("S3-EAST", "S3", &["P2", "EA"], &[("102", Normal)]),
        Route::new("S4-EAST", "S4", &["P2", "EA"], &[("102", Reverse)]),
        Route::new("S5-WEST", "S5", &["P1", "WA"], &[("101", Normal)]),
        Route::new("S6-WEST", "S6", &["P1", "WA"], &[("101", Reverse)]),
    ]
}
