//! A station on the running line, worked by the route-setting interlocking.
//!
//! The station sits on the up line of the demo section. A train needs a
//! receiving route (home signal S1 into the main or the loop line) to pass the
//! home signal and a despatching route (starter S3 from the main, S4 from the
//! loop) to pass the starter. Both come from `rcc-interlocking`: the simulator
//! asks, and when the interlocking refuses, the train stops at the signal.
//!
//! Loop trains (passenger and goods) take the loop line and halt at the
//! starter for [`LOOP_HALT_S`]. Other trains run through on the main line.
//! A train that is refused the loop is offered the main line instead and does
//! not halt. Only the up direction is modelled, so the down-direction routes of
//! the crossing-station layout (S2, S5, S6) are never requested.

use std::collections::{BTreeMap, BTreeSet};

use rcc_core::train::TrainClass;
use rcc_interlocking::layouts::crossing_station;
use rcc_interlocking::{conflicts, Interlocking, PointPosition};
use serde::Serialize;

/// Trains stop this far short of a red station signal.
pub const STOP_MARGIN_M: f64 = 10.0;
/// A train asks for its receiving route when this close to the home signal.
pub const APPROACH_M: f64 = 3000.0;
/// Halt of a train on the loop line before it asks for its starter route.
pub const LOOP_HALT_S: f64 = 120.0;

#[derive(Debug, Clone, Serialize)]
pub struct SectionExtent {
    pub name: String,
    pub from_m: f64,
    pub to_m: f64,
}

/// Where the station's track sections and signals stand along the section.
#[derive(Debug, Clone, Serialize)]
pub struct StationGeometry {
    pub code: String,
    /// Home signal S1.
    pub home_m: f64,
    /// Starter signals S3 (main) and S4 (loop).
    pub starter_m: f64,
    /// Advanced starter: an ordinary automatic signal that ends the station.
    pub exit_m: f64,
    pub sections: Vec<SectionExtent>,
}

impl StationGeometry {
    /// Kesarpur: P1 200 m, main and loop 1800 m each, P2 400 m, EA 200 m.
    pub fn kesarpur(home_m: f64) -> Self {
        let ext = |name: &str, from: f64, to: f64| SectionExtent {
            name: name.to_string(),
            from_m: home_m + from,
            to_m: home_m + to,
        };
        StationGeometry {
            code: "KSP".to_string(),
            home_m,
            starter_m: home_m + 2000.0,
            exit_m: home_m + 2400.0,
            sections: vec![
                ext("P1", 0.0, 200.0),
                ext("MAIN", 200.0, 2000.0),
                ext("LOOP", 200.0, 2000.0),
                ext("P2", 2000.0, 2400.0),
                ext("EA", 2400.0, 2600.0),
            ],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    RouteSet,
    RouteRefused,
    RouteReleased,
    PointsMoved,
    /// The operator cancelled a route before its train passed the signal.
    RouteCancelled,
    /// The operator holds a train at its next signal.
    TrainHeld,
    /// The operator let a held train go on.
    TrainReleased,
}

/// One entry in the operator log.
#[derive(Debug, Clone, Serialize)]
pub struct Event {
    pub time_s: f64,
    pub kind: EventKind,
    pub train: Option<u32>,
    /// The route or the points the event is about.
    pub subject: String,
    /// A full sentence, as printed in the operator log.
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PointState {
    pub name: String,
    pub position: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SignalState {
    pub name: String,
    pub clear: bool,
}

/// A route that is set, and the train it was set for (none for a route the
/// operator set that no train has taken up yet).
#[derive(Debug, Clone, Serialize)]
pub struct RouteHolder {
    pub route: String,
    pub train: Option<u32>,
}

/// A track section locked by a set route.
#[derive(Debug, Clone, Serialize)]
pub struct SectionLock {
    pub section: String,
    pub route: String,
}

/// One route of the layout, for the operator panel.
#[derive(Debug, Clone, Serialize)]
pub struct RouteInfo {
    pub id: String,
    pub signal: String,
    pub sections: Vec<String>,
    pub overlap: Vec<String>,
    pub points: Vec<PointState>,
}

/// Station state at one replay frame.
#[derive(Debug, Clone, Serialize)]
pub struct StationFrame {
    pub routes: Vec<String>,
    pub holders: Vec<RouteHolder>,
    pub locked_sections: Vec<SectionLock>,
    pub points: Vec<PointState>,
    pub signals: Vec<SignalState>,
    pub occupied: Vec<String>,
}

/// What the station needs to know about a train at the start of a step.
#[derive(Debug, Clone, Copy)]
pub struct TrainView {
    pub number: u32,
    pub class: TrainClass,
    pub front_m: f64,
    pub rear_m: f64,
    pub speed: f64,
    pub active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Line {
    Main,
    Loop,
}

#[derive(Debug, Clone, Default)]
struct TrainState {
    /// Held at its next signal by the operator: no route is requested for it.
    held: bool,
    line: Option<Line>,
    route_in: Option<String>,
    route_out: Option<String>,
    halted_at_s: Option<f64>,
    last_refusal: Option<String>,
}

pub struct StationControl {
    geometry: StationGeometry,
    il: Interlocking,
    occupied: BTreeSet<String>,
    trains: Vec<TrainState>,
    /// Train numbers by index, as last seen in `update`.
    numbers: Vec<u32>,
    events: Vec<Event>,
    /// Steps in which two conflicting routes were set together. Must be zero.
    pub route_conflicts: u32,
    /// Steps in which one track section held two trains. Must be zero.
    pub section_overlaps: u32,
}

#[derive(Clone, Copy)]
enum Stage {
    In,
    Out,
}

impl StationControl {
    pub fn new(geometry: StationGeometry, n_trains: usize) -> Self {
        StationControl {
            geometry,
            il: Interlocking::new(crossing_station()),
            occupied: BTreeSet::new(),
            trains: vec![TrainState::default(); n_trains],
            numbers: vec![0; n_trains],
            events: Vec::new(),
            route_conflicts: 0,
            section_overlaps: 0,
        }
    }

    pub fn geometry(&self) -> &StationGeometry {
        &self.geometry
    }

    pub fn events(&self) -> &[Event] {
        &self.events
    }

    /// Whether the home signal shows a proceed aspect.
    pub fn home_clear(&self) -> bool {
        self.il.signal_clear("S1")
    }

    /// Where train `idx` must stop for the station, if anywhere.
    pub fn limit(&self, idx: usize, front_m: f64) -> Option<f64> {
        let t = &self.trains[idx];
        let clear = |route: &Option<String>| {
            route
                .as_deref()
                .and_then(|id| self.il.route(id))
                .is_some_and(|r| self.il.signal_clear(&r.entry_signal))
        };
        if front_m < self.geometry.home_m && !clear(&t.route_in) {
            return Some(self.geometry.home_m - STOP_MARGIN_M);
        }
        if front_m < self.geometry.starter_m && !clear(&t.route_out) {
            return Some(self.geometry.starter_m - STOP_MARGIN_M);
        }
        None
    }

    pub fn frame(&self) -> StationFrame {
        let points = ["101", "102"]
            .iter()
            .filter_map(|p| {
                self.il.point(p).map(|pos| PointState {
                    name: (*p).to_string(),
                    position: format!("{pos:?}"),
                })
            })
            .collect();
        let signals = ["S1", "S2", "S3", "S4", "S5", "S6"]
            .iter()
            .map(|s| SignalState {
                name: (*s).to_string(),
                clear: self.il.signal_clear(s),
            })
            .collect();
        let holders = self
            .il
            .set_route_ids()
            .map(|id| RouteHolder {
                route: id.clone(),
                train: self
                    .holder_of(id)
                    .and_then(|i| self.numbers.get(i).copied()),
            })
            .collect();
        let locked_sections = self
            .il
            .routes()
            .flat_map(|r| r.all_sections())
            .filter_map(|s| self.il.section_lock(s).map(|by| (s.clone(), by.clone())))
            .collect::<BTreeMap<_, _>>()
            .into_iter()
            .map(|(section, route)| SectionLock { section, route })
            .collect();
        StationFrame {
            routes: self.il.set_route_ids().cloned().collect(),
            holders,
            locked_sections,
            points,
            signals,
            occupied: self.occupied.iter().cloned().collect(),
        }
    }

    /// Updates occupancy (releasing routes as trains clear), asks for routes
    /// that are due, and checks the safety invariants.
    pub fn update(&mut self, now: f64, views: &[TrainView]) {
        for (n, v) in self.numbers.iter_mut().zip(views) {
            *n = v.number;
        }
        self.update_occupancy(now, views);
        self.note_halts(now, views);
        self.make_requests(now, views);
        self.check_invariants();
    }

    fn update_occupancy(&mut self, now: f64, views: &[TrainView]) {
        let before: BTreeSet<String> = self.il.set_route_ids().cloned().collect();
        let mut counts: BTreeMap<&str, u32> = BTreeMap::new();
        for (v, t) in views.iter().zip(&self.trains).filter(|(v, _)| v.active) {
            for ext in &self.geometry.sections {
                let on_line = match ext.name.as_str() {
                    "MAIN" => t.line == Some(Line::Main),
                    "LOOP" => t.line == Some(Line::Loop),
                    _ => true,
                };
                if on_line && v.front_m > ext.from_m && v.rear_m < ext.to_m {
                    *counts.entry(ext.name.as_str()).or_default() += 1;
                }
            }
        }
        self.section_overlaps += counts.values().filter(|&&c| c > 1).count() as u32;
        let names: Vec<String> = self
            .geometry
            .sections
            .iter()
            .map(|e| e.name.clone())
            .collect();
        for name in names {
            let now_occ = counts.contains_key(name.as_str());
            if now_occ != self.occupied.contains(&name) {
                if now_occ {
                    self.occupied.insert(name.clone());
                } else {
                    self.occupied.remove(&name);
                }
                self.il.set_occupied(&name, now_occ);
            }
        }
        let after: BTreeSet<String> = self.il.set_route_ids().cloned().collect();
        for id in before.difference(&after) {
            let mut holder = None;
            for (i, t) in self.trains.iter_mut().enumerate() {
                if t.route_in.as_deref() == Some(id) {
                    t.route_in = None;
                    holder = Some(i);
                }
                if t.route_out.as_deref() == Some(id) {
                    t.route_out = None;
                    holder = Some(i);
                }
            }
            let train = holder.map(|i| views[i].number);
            self.events.push(Event {
                time_s: now,
                kind: EventKind::RouteReleased,
                train,
                subject: id.clone(),
                detail: match train {
                    Some(n) => format!("route {id} released, train {n} clear"),
                    None => format!("route {id} released"),
                },
            });
        }
    }

    fn note_halts(&mut self, now: f64, views: &[TrainView]) {
        for (v, t) in views.iter().zip(self.trains.iter_mut()) {
            if v.active
                && t.line == Some(Line::Loop)
                && t.route_out.is_none()
                && t.halted_at_s.is_none()
                && v.speed < 0.05
                && v.front_m >= self.geometry.starter_m - 30.0
            {
                t.halted_at_s = Some(now);
            }
        }
    }

    fn make_requests(&mut self, now: f64, views: &[TrainView]) {
        let home = self.geometry.home_m;
        // Only the train at the head of the queue may ask for a receiving
        // route, so a train stuck behind another never locks the station.
        let head = views
            .iter()
            .enumerate()
            .zip(&self.trains)
            .filter(|((_, v), t)| {
                v.active
                    && t.route_in.is_none()
                    && v.front_m < home
                    && v.front_m >= home - APPROACH_M
            })
            .max_by(|a, b| a.0 .1.front_m.total_cmp(&b.0 .1.front_m))
            .map(|((i, _), _)| i);

        let mut pending: Vec<(u8, usize, Stage)> = Vec::new();
        for (i, (v, t)) in views.iter().zip(&self.trains).enumerate() {
            if !v.active {
                continue;
            }
            let prio = v.class.priority();
            if t.held {
                continue;
            }
            if head == Some(i) {
                pending.push((prio, i, Stage::In));
            } else if t.route_in.is_some() && t.route_out.is_none() && v.front_m >= home {
                let halted = t.line == Some(Line::Main)
                    || t.halted_at_s.is_some_and(|h| now >= h + LOOP_HALT_S);
                if halted {
                    pending.push((prio, i, Stage::Out));
                }
            }
        }
        pending.sort_by_key(|&(p, i, _)| (p, i));
        for (_, i, stage) in pending {
            match stage {
                Stage::In => self.request_in(now, i, views[i]),
                Stage::Out => self.request_out(now, i, views[i]),
            }
        }
    }

    fn request_in(&mut self, now: f64, i: usize, v: TrainView) {
        let wants_loop = matches!(v.class, TrainClass::Freight | TrainClass::Passenger);
        let attempts: &[(&str, Line)] = if wants_loop {
            &[("S1-LOOP", Line::Loop), ("S1-MAIN", Line::Main)]
        } else {
            &[("S1-MAIN", Line::Main)]
        };
        // A route the operator set ahead of the train is taken up first.
        for (id, line) in [("S1-LOOP", Line::Loop), ("S1-MAIN", Line::Main)] {
            if self.il.is_set(id) && self.holder_of(id).is_none() {
                let t = &mut self.trains[i];
                t.line = Some(line);
                t.route_in = Some(id.to_string());
                t.last_refusal = None;
                return;
            }
        }
        let mut refusals = Vec::new();
        for &(id, line) in attempts {
            match self.try_set(now, Some(v), id) {
                Ok(()) => {
                    self.log_refusals(now, i, v, &refusals);
                    let t = &mut self.trains[i];
                    t.line = Some(line);
                    t.route_in = Some(id.to_string());
                    t.last_refusal = None;
                    return;
                }
                Err(reason) => refusals.push((id, reason)),
            }
        }
        self.log_refusals(now, i, v, &refusals);
    }

    fn request_out(&mut self, now: f64, i: usize, v: TrainView) {
        let id = match self.trains[i].line {
            Some(Line::Loop) => "S4-EAST",
            _ => "S3-EAST",
        };
        if self.il.is_set(id) && self.holder_of(id).is_none() {
            let t = &mut self.trains[i];
            t.route_out = Some(id.to_string());
            t.last_refusal = None;
            return;
        }
        match self.try_set(now, Some(v), id) {
            Ok(()) => {
                let t = &mut self.trains[i];
                t.route_out = Some(id.to_string());
                t.last_refusal = None;
            }
            Err(reason) => self.log_refusals(now, i, v, &[(id, reason)]),
        }
    }

    /// Logs a refusal unless it repeats the one already logged for this train.
    fn log_refusals(&mut self, now: f64, i: usize, v: TrainView, refusals: &[(&str, String)]) {
        let key: String = refusals
            .iter()
            .map(|(id, r)| format!("{id}: {r}"))
            .collect::<Vec<_>>()
            .join("; ");
        if self.trains[i].last_refusal.as_deref() == Some(key.as_str()) {
            return;
        }
        for (id, reason) in refusals {
            self.events.push(Event {
                time_s: now,
                kind: EventKind::RouteRefused,
                train: Some(v.number),
                subject: (*id).to_string(),
                detail: format!(
                    "route {id} refused for train {} ({}): {reason}",
                    v.number,
                    v.class.label()
                ),
            });
        }
        self.trains[i].last_refusal = Some(key);
    }

    /// Sets a route for a train, or for the operator when `v` is `None`.
    fn try_set(&mut self, now: f64, v: Option<TrainView>, id: &str) -> Result<(), String> {
        let lies: Vec<(String, Option<PointPosition>)> = self
            .il
            .route(id)
            .map(|r| {
                r.points
                    .iter()
                    .map(|(p, _)| (p.clone(), self.il.point(p)))
                    .collect()
            })
            .unwrap_or_default();
        self.il.set_route(id).map_err(|e| e.to_string())?;
        self.events.push(Event {
            time_s: now,
            kind: EventKind::RouteSet,
            train: v.map(|v| v.number),
            subject: id.to_string(),
            detail: match v {
                Some(v) => format!(
                    "route {id} set and locked for train {} ({})",
                    v.number,
                    v.class.label()
                ),
                None => format!("route {id} set and locked by operator request"),
            },
        });
        for (p, old) in lies {
            let new = self.il.point(&p);
            if new != old {
                self.events.push(Event {
                    time_s: now,
                    kind: EventKind::PointsMoved,
                    train: v.map(|v| v.number),
                    subject: p.clone(),
                    detail: format!(
                        "points {p} moved to {} for route {id}",
                        new.map_or_else(String::new, |n| format!("{n:?}").to_lowercase())
                    ),
                });
            }
        }
        Ok(())
    }

    /// Index of the train a set route belongs to, if any.
    pub fn holder_of(&self, id: &str) -> Option<usize> {
        self.trains
            .iter()
            .position(|t| t.route_in.as_deref() == Some(id) || t.route_out.as_deref() == Some(id))
    }

    /// Every route of the layout with the sections and points it needs.
    pub fn route_infos(&self) -> Vec<RouteInfo> {
        self.il
            .routes()
            .map(|r| RouteInfo {
                id: r.id.clone(),
                signal: r.entry_signal.clone(),
                sections: r.sections.clone(),
                overlap: r.overlap.clone(),
                points: r
                    .points
                    .iter()
                    .map(|(name, lie)| PointState {
                        name: name.clone(),
                        position: format!("{lie:?}"),
                    })
                    .collect(),
            })
            .collect()
    }

    /// Whether train `idx` is in its booked halt on the loop line.
    pub fn in_loop_halt(&self, idx: usize, now: f64) -> bool {
        let t = &self.trains[idx];
        t.line == Some(Line::Loop)
            && t.route_out.is_none()
            && t.halted_at_s.is_some_and(|h| now < h + LOOP_HALT_S)
    }

    /// The receiving and despatching routes train `idx` holds.
    pub fn route_in_out(&self, idx: usize) -> (Option<&str>, Option<&str>) {
        let t = &self.trains[idx];
        (t.route_in.as_deref(), t.route_out.as_deref())
    }

    /// Whether the operator holds train `idx`.
    pub fn is_held(&self, idx: usize) -> bool {
        self.trains[idx].held
    }

    /// The starter a train on its line will be stopped at: S3 on the main
    /// line, S4 on the loop. Before the home signal it is not yet known.
    pub fn starter_name(&self, idx: usize) -> &'static str {
        match self.trains[idx].line {
            Some(Line::Loop) => "S4",
            _ => "S3",
        }
    }

    /// Records an operator action in the log.
    pub fn log_operator(
        &mut self,
        now: f64,
        kind: EventKind,
        train: Option<u32>,
        subject: &str,
        detail: String,
    ) {
        self.events.push(Event {
            time_s: now,
            kind,
            train,
            subject: subject.to_string(),
            detail,
        });
    }

    /// The operator asks for a route. The interlocking decides; either way the
    /// decision is logged. Returns the points that moved.
    pub fn operator_set(&mut self, now: f64, id: &str) -> Result<Vec<String>, String> {
        let before = self.events.len();
        match self.try_set(now, None, id) {
            Ok(()) => Ok(self.events[before..]
                .iter()
                .filter(|e| e.kind == EventKind::PointsMoved)
                .map(|e| e.detail.clone())
                .collect()),
            Err(reason) => {
                self.log_operator(
                    now,
                    EventKind::RouteRefused,
                    None,
                    id,
                    format!("route {id} refused (operator request): {reason}"),
                );
                Err(reason)
            }
        }
    }

    /// Cancels a set route. It may only be cancelled before its train has
    /// passed the entry signal. Returns the train it was set for, if any; the
    /// caller must hold that train so it is not given the route again at once.
    pub fn operator_cancel(
        &mut self,
        now: f64,
        id: &str,
        views: &[TrainView],
    ) -> Result<Option<usize>, String> {
        if !self.il.is_set(id) {
            return Err(format!("route {id} is not set"));
        }
        let holder = self.holder_of(id);
        if let Some(i) = holder {
            let signal_m = match self.il.route(id).map(|r| r.entry_signal.as_str()) {
                Some("S1") => self.geometry.home_m,
                _ => self.geometry.starter_m,
            };
            if views[i].front_m >= signal_m - 1.0 {
                return Err(format!(
                    "route {id} is in use: train {} has passed signal {}",
                    views[i].number,
                    self.il.route(id).map_or("", |r| r.entry_signal.as_str())
                ));
            }
        }
        self.il.cancel_route(id).map_err(|e| e.to_string())?;
        for t in &mut self.trains {
            if t.route_in.as_deref() == Some(id) {
                t.route_in = None;
            }
            if t.route_out.as_deref() == Some(id) {
                t.route_out = None;
            }
        }
        let train = holder.map(|i| views[i].number);
        self.log_operator(
            now,
            EventKind::RouteCancelled,
            train,
            id,
            match train {
                Some(n) => {
                    format!("route {id} cancelled by operator, train {n} held at the signal")
                }
                None => format!("route {id} cancelled by operator"),
            },
        );
        Ok(holder)
    }

    /// Sets or clears the operator hold on train `idx`.
    pub fn set_held(&mut self, idx: usize, held: bool) {
        self.trains[idx].held = held;
    }

    fn check_invariants(&mut self) {
        let ids: Vec<&String> = self.il.set_route_ids().collect();
        for (n, a) in ids.iter().enumerate() {
            for b in &ids[n + 1..] {
                if let (Some(ra), Some(rb)) = (self.il.route(a), self.il.route(b)) {
                    if conflicts(ra, rb) {
                        self.route_conflicts += 1;
                    }
                }
            }
        }
    }
}

/// Formats the events as an operator log, one line per event.
pub fn operator_log(code: &str, events: &[Event], clock_start_s: f64) -> Vec<String> {
    events
        .iter()
        .map(|e| {
            let s = (clock_start_s + e.time_s).round() as u64;
            format!(
                "{:02}:{:02}:{:02}  {code}  {}",
                (s / 3600) % 24,
                (s % 3600) / 60,
                s % 60,
                e.detail
            )
        })
        .collect()
}
