//! Route-setting interlocking in the style of an Electronic Interlocking (EI).
//!
//! A route runs from an entry signal to the next stop signal. Before the entry
//! signal may show a proceed aspect, the interlocking proves that every track
//! section on the route and its overlap is clear and not locked by another
//! route, and that every set of points is free to move or already lies right.
//! Setting the route locks all of these. They are released section by section
//! as the train clears them (sectional route release).
//!
//! Approach locking, flank protection and level-crossing gates are not built yet;
//! see `docs/ROADMAP.md`.

pub mod layouts;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// Lie of a set of points.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum PointPosition {
    /// Set for the straight route.
    Normal,
    /// Set for the diverging route.
    Reverse,
}

/// A route from an entry signal to the next stop signal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    pub id: String,
    pub entry_signal: String,
    /// Track sections the train runs over, in order.
    pub sections: Vec<String>,
    /// Sections beyond the exit signal that must be clear in case of overrun.
    pub overlap: Vec<String>,
    /// Points the route needs, and the lie each must have.
    pub points: Vec<(String, PointPosition)>,
}

impl Route {
    pub fn new(
        id: &str,
        entry_signal: &str,
        sections: &[&str],
        points: &[(&str, PointPosition)],
    ) -> Self {
        Route {
            id: id.to_string(),
            entry_signal: entry_signal.to_string(),
            sections: sections.iter().map(|s| s.to_string()).collect(),
            overlap: Vec::new(),
            points: points
                .iter()
                .map(|(p, lie)| (p.to_string(), *lie))
                .collect(),
        }
    }

    pub fn with_overlap(mut self, overlap: &[&str]) -> Self {
        self.overlap = overlap.iter().map(|s| s.to_string()).collect();
        self
    }

    /// Running sections followed by overlap sections.
    pub fn all_sections(&self) -> impl Iterator<Item = &String> {
        self.sections.iter().chain(self.overlap.iter())
    }
}

/// Whether two routes may never be set at the same time: they share a track
/// section (running or overlap), or need the same points in different lies.
pub fn conflicts(a: &Route, b: &Route) -> bool {
    let shares_section = a.all_sections().any(|s| b.all_sections().any(|t| s == t));
    let opposing_points = a
        .points
        .iter()
        .any(|(p, lie)| b.points.iter().any(|(q, other)| p == q && lie != other));
    shares_section || opposing_points
}

/// Why the interlocking refused a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UnknownRoute(String),
    AlreadySet(String),
    NotSet(String),
    SectionOccupied(String),
    SectionLocked { section: String, by: String },
    PointLocked { point: String, by: String },
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Refusal::UnknownRoute(r) => write!(f, "no route called {r}"),
            Refusal::AlreadySet(r) => write!(f, "route {r} is already set"),
            Refusal::NotSet(r) => write!(f, "route {r} is not set"),
            Refusal::SectionOccupied(s) => write!(f, "track section {s} is occupied"),
            Refusal::SectionLocked { section, by } => {
                write!(f, "track section {section} is locked by route {by}")
            }
            Refusal::PointLocked { point, by } => {
                write!(f, "points {point} are locked by route {by}")
            }
        }
    }
}

impl std::error::Error for Refusal {}

/// Interlocking state. Ordered maps keep every iteration deterministic.
#[derive(Debug, Clone, Default)]
pub struct Interlocking {
    routes: BTreeMap<String, Route>,
    occupied: BTreeSet<String>,
    section_locks: BTreeMap<String, String>,
    points: BTreeMap<String, PointPosition>,
    point_locks: BTreeMap<String, BTreeSet<String>>,
    set_routes: BTreeSet<String>,
}

impl Interlocking {
    /// Builds an interlocking. Every point named by a route starts Normal.
    pub fn new(routes: Vec<Route>) -> Self {
        let mut il = Interlocking::default();
        for route in routes {
            for (p, _) in &route.points {
                il.points.entry(p.clone()).or_insert(PointPosition::Normal);
            }
            il.routes.insert(route.id.clone(), route);
        }
        il
    }

    pub fn route(&self, id: &str) -> Option<&Route> {
        self.routes.get(id)
    }

    /// Every route of the layout, in order of id.
    pub fn routes(&self) -> impl Iterator<Item = &Route> {
        self.routes.values()
    }

    /// The route that currently locks `section`, if any.
    pub fn section_lock(&self, section: &str) -> Option<&String> {
        self.section_locks.get(section)
    }

    pub fn is_set(&self, id: &str) -> bool {
        self.set_routes.contains(id)
    }

    /// Ids of every route that is currently set, in order.
    pub fn set_route_ids(&self) -> impl Iterator<Item = &String> {
        self.set_routes.iter()
    }

    pub fn point(&self, id: &str) -> Option<PointPosition> {
        self.points.get(id).copied()
    }

    pub fn is_section_locked(&self, section: &str) -> bool {
        self.section_locks.contains_key(section)
    }

    /// Sets a route if it is safe to do so, moving and locking its points.
    pub fn set_route(&mut self, id: &str) -> Result<(), Refusal> {
        let route = self
            .routes
            .get(id)
            .ok_or_else(|| Refusal::UnknownRoute(id.to_string()))?;
        if self.set_routes.contains(id) {
            return Err(Refusal::AlreadySet(id.to_string()));
        }
        for s in route.all_sections() {
            if self.occupied.contains(s) {
                return Err(Refusal::SectionOccupied(s.clone()));
            }
            if let Some(by) = self.section_locks.get(s) {
                return Err(Refusal::SectionLocked {
                    section: s.clone(),
                    by: by.clone(),
                });
            }
        }
        for (p, wanted) in &route.points {
            if self.points[p] == *wanted {
                continue;
            }
            if let Some(by) = self.point_locks.get(p).and_then(|l| l.iter().next()) {
                return Err(Refusal::PointLocked {
                    point: p.clone(),
                    by: by.clone(),
                });
            }
        }

        let route = route.clone();
        for s in route.all_sections() {
            self.section_locks.insert(s.clone(), route.id.clone());
        }
        for (p, wanted) in &route.points {
            self.points.insert(p.clone(), *wanted);
            let locks = self.point_locks.entry(p.clone()).or_default();
            locks.insert(route.id.clone());
        }
        self.set_routes.insert(route.id);
        Ok(())
    }

    /// Cancels a set route and releases everything it still holds.
    pub fn cancel_route(&mut self, id: &str) -> Result<(), Refusal> {
        if !self.set_routes.contains(id) {
            return Err(Refusal::NotSet(id.to_string()));
        }
        self.release(id);
        Ok(())
    }

    fn release(&mut self, id: &str) {
        self.section_locks.retain(|_, by| by != id);
        for locks in self.point_locks.values_mut() {
            locks.remove(id);
        }
        self.point_locks.retain(|_, locks| !locks.is_empty());
        self.set_routes.remove(id);
    }

    /// Records a track section becoming occupied or clear.
    ///
    /// When a train clears a running section of a set route, that section is
    /// released. Once every running section is released, the overlap and the
    /// points are released too and the route is no longer set.
    pub fn set_occupied(&mut self, section: &str, occupied: bool) {
        if occupied {
            self.occupied.insert(section.to_string());
            return;
        }
        if !self.occupied.remove(section) {
            return;
        }
        let Some(route_id) = self.section_locks.get(section).cloned() else {
            return;
        };
        let route = &self.routes[&route_id];
        if !route.sections.iter().any(|s| s == section) {
            return;
        }
        self.section_locks.remove(section);
        let still_held = route
            .sections
            .iter()
            .any(|s| self.section_locks.get(s) == Some(&route_id));
        if !still_held {
            self.release(&route_id);
        }
    }

    /// Whether `signal` may show a proceed aspect: a route from it is set, and
    /// every section of that route and its overlap is clear and still locked
    /// to it. The signal goes back to red as soon as a train enters the route.
    pub fn signal_clear(&self, signal: &str) -> bool {
        self.set_routes
            .iter()
            .filter_map(|id| self.routes.get(id))
            .filter(|r| r.entry_signal == signal)
            .any(|r| {
                r.all_sections()
                    .all(|s| !self.occupied.contains(s) && self.section_locks.get(s) == Some(&r.id))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::PointPosition::{Normal, Reverse};
    use super::*;
    use crate::layouts::crossing_station;

    fn station() -> Interlocking {
        Interlocking::new(crossing_station())
    }

    fn locked(section: &str, by: &str) -> Refusal {
        Refusal::SectionLocked {
            section: section.to_string(),
            by: by.to_string(),
        }
    }

    #[test]
    fn two_trains_cross_one_on_main_one_on_loop() {
        let mut il = station();
        il.set_route("S1-LOOP").unwrap();
        il.set_route("S2-MAIN").unwrap();
        assert_eq!(il.point("101"), Some(Reverse));
        assert_eq!(il.point("102"), Some(Normal));
        assert!(il.signal_clear("S1") && il.signal_clear("S2"));
    }

    #[test]
    fn two_trains_cannot_be_received_on_the_same_line() {
        let mut il = station();
        il.set_route("S1-MAIN").unwrap();
        assert_eq!(il.set_route("S2-MAIN"), Err(locked("MAIN", "S1-MAIN")));
        assert!(!il.signal_clear("S2"));
    }

    #[test]
    fn occupied_line_refuses_the_route() {
        let mut il = station();
        il.set_occupied("LOOP", true);
        let refusal = Refusal::SectionOccupied("LOOP".to_string());
        assert_eq!(il.set_route("S1-LOOP"), Err(refusal));
        assert!(il.set_route("S1-MAIN").is_ok());
    }

    #[test]
    fn locked_points_cannot_be_moved() {
        // Three routes share points 7 but no track section.
        let mut il = Interlocking::new(vec![
            Route::new("A", "SA", &["X"], &[("7", Normal)]),
            Route::new("B", "SB", &["Y"], &[("7", Reverse)]),
            Route::new("C", "SC", &["Z"], &[("7", Normal)]),
        ]);
        il.set_route("A").unwrap();
        let refusal = Refusal::PointLocked {
            point: "7".to_string(),
            by: "A".to_string(),
        };
        assert_eq!(il.set_route("B"), Err(refusal));
        il.set_route("C").unwrap(); // same lie, so the lock is shared
        il.cancel_route("A").unwrap();
        assert!(il.set_route("B").is_err()); // C still holds the points
        il.cancel_route("C").unwrap();
        il.set_route("B").unwrap();
        assert_eq!(il.point("7"), Some(Reverse));
    }

    #[test]
    fn overlap_must_be_clear_and_is_locked() {
        let mut il = Interlocking::new(vec![
            Route::new("IN", "S1", &["APP"], &[]).with_overlap(&["OL"]),
            Route::new("SHUNT", "SH", &["OL"], &[]),
        ]);
        il.set_route("IN").unwrap();
        assert_eq!(il.set_route("SHUNT"), Err(locked("OL", "IN")));
    }

    #[test]
    fn signal_returns_to_red_and_route_releases_section_by_section() {
        let mut il = station();
        il.set_route("S1-MAIN").unwrap();
        assert!(il.signal_clear("S1"));

        il.set_occupied("P1", true);
        assert!(!il.signal_clear("S1"));

        il.set_occupied("MAIN", true);
        il.set_occupied("P1", false);
        assert!(!il.is_section_locked("P1"));
        assert!(il.is_set("S1-MAIN"));
        // Points 101 stay locked while the train is still on MAIN.
        assert!(il.set_route("S6-WEST").is_err());

        il.set_occupied("MAIN", false);
        assert!(!il.is_set("S1-MAIN"));
        il.set_route("S6-WEST").unwrap();
        assert_eq!(il.point("101"), Some(Reverse));
    }

    #[test]
    fn conflict_table_agrees_with_route_setting() {
        let routes = crossing_station();
        for a in &routes {
            for b in &routes {
                if a.id == b.id {
                    continue;
                }
                let mut il = Interlocking::new(routes.clone());
                il.set_route(&a.id).unwrap();
                let refused = il.set_route(&b.id).is_err();
                assert_eq!(refused, conflicts(a, b), "{} then {}", a.id, b.id);
            }
        }
    }

    #[test]
    fn refusals_read_well() {
        let msg = locked("MAIN", "S1-MAIN").to_string();
        assert_eq!(msg, "track section MAIN is locked by route S1-MAIN");
    }
}
