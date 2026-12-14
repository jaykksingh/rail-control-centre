//! A simulation that runs live: it is advanced by the caller's clock at an
//! adjustable speed, accepts operator commands, and reports its state as
//! JSON-ready structures.
//!
//! Nothing here reads a wall clock. The caller passes the real time that has
//! passed to [`LiveSim::advance`], so the same calls always give the same run.
//! The safety logic stays in [`crate::Simulation`] and the interlocking: this
//! module only turns operator requests into calls on them.

use rcc_core::train::TrainClass;
use serde::Serialize;

use crate::station::{Event, EventKind, RouteInfo};
use crate::{
    demo_section, demo_timetable, Frame, RunConfig, SectionConfig, Simulation, TrainSummary,
    CLOCK_START_S,
};

/// Slowest and fastest speed multiplier a client may ask for.
pub const MIN_SPEED: f64 = 0.1;
pub const MAX_SPEED: f64 = 600.0;
/// Most simulated seconds one `advance` call will catch up on.
const MAX_BUDGET_S: f64 = 300.0;
/// Most replay frames one state answer carries.
const MAX_FRAMES_PER_ANSWER: usize = 1500;

#[derive(Debug, Clone, Serialize)]
pub struct SignalInfo {
    pub name: String,
    pub position_m: f64,
    /// `home`, `starter`, `advanced_starter` or `automatic`.
    pub kind: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClassInfo {
    pub class: TrainClass,
    pub label: &'static str,
    pub priority: u8,
    pub max_speed_kmh: f64,
    pub length_m: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Layout {
    pub section: SectionConfig,
    pub signals_m: Vec<f64>,
    pub signals: Vec<SignalInfo>,
    pub routes: Vec<RouteInfo>,
    pub classes: Vec<ClassInfo>,
    pub trains: Vec<TrainSummary>,
    pub dt_s: f64,
    pub clock_start_s: f64,
    pub seed: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Stats {
    pub spads: u32,
    pub max_block_occupancy: u32,
    pub route_conflicts: u32,
    pub station_overlaps: u32,
    pub routes_set: usize,
    pub routes_refused: usize,
    pub checksum: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveState {
    pub mode: &'static str,
    pub time_s: f64,
    /// Simulated seconds per real second.
    pub speed: f64,
    pub paused: bool,
    pub finished: bool,
    /// The simulation right now.
    pub frame: Frame,
    /// Index of the first entry of `frames` in the full list of recorded frames.
    pub frames_from: usize,
    /// Recorded frames from `frames_from` on (one every 10 simulated seconds).
    pub frames: Vec<Frame>,
    pub frames_total: usize,
    /// Operator-log entries from the requested cursor on.
    pub events: Vec<Event>,
    /// Pass this back as the cursor of the next request.
    pub cursor: usize,
    pub trains: Vec<TrainSummary>,
    pub stats: Stats,
}

/// The answer to an operator command.
#[derive(Debug, Clone, Serialize)]
pub struct Outcome {
    pub ok: bool,
    /// `set`, `refused`, `cancelled`, `held`, `released`, ...
    pub decision: &'static str,
    /// The interlocking's reason when refused, or a one-line result.
    pub message: String,
    /// Points movements a set route caused.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub points_moved: Vec<String>,
}

impl Outcome {
    fn done(decision: &'static str, message: String) -> Self {
        Outcome {
            ok: true,
            decision,
            message,
            points_moved: Vec::new(),
        }
    }

    fn refused(message: String) -> Self {
        Outcome {
            ok: false,
            decision: "refused",
            message,
            points_moved: Vec::new(),
        }
    }
}

pub struct LiveSim {
    sim: Simulation,
    seed: u64,
    n_trains: usize,
    speed: f64,
    paused: bool,
    budget_s: f64,
}

impl LiveSim {
    pub fn new(seed: u64, trains: usize) -> Self {
        let timetable = demo_timetable(seed, trains);
        let mut sim = Simulation::new(demo_section(), RunConfig::default(), timetable);
        sim.record_initial_frame();
        LiveSim {
            sim,
            seed,
            n_trains: trains,
            speed: 1.0,
            paused: false,
            budget_s: 0.0,
        }
    }

    /// Starts the same scenario again from time zero, keeping speed and pause.
    pub fn restart(&mut self) {
        let fresh = LiveSim::new(self.seed, self.n_trains);
        self.sim = fresh.sim;
        self.budget_s = 0.0;
    }

    pub fn simulation(&self) -> &Simulation {
        &self.sim
    }

    pub fn speed(&self) -> f64 {
        self.speed
    }

    pub fn paused(&self) -> bool {
        self.paused
    }

    pub fn finished(&self) -> bool {
        self.sim.is_finished()
    }

    pub fn set_speed(&mut self, multiplier: f64) -> Result<f64, String> {
        if !multiplier.is_finite() || !(MIN_SPEED..=MAX_SPEED).contains(&multiplier) {
            return Err(format!(
                "speed must be between {MIN_SPEED} and {MAX_SPEED} times real time"
            ));
        }
        self.speed = multiplier;
        Ok(multiplier)
    }

    pub fn set_paused(&mut self, paused: bool) {
        self.paused = paused;
    }

    /// Lets `wall_s` seconds of real time pass: the simulation advances by
    /// that much times the speed, in whole steps. Returns the steps taken.
    pub fn advance(&mut self, wall_s: f64) -> u64 {
        if self.paused || self.sim.is_finished() {
            self.budget_s = 0.0;
            return 0;
        }
        let dt = RunConfig::default().dt_s;
        self.budget_s = (self.budget_s + wall_s.max(0.0) * self.speed).min(MAX_BUDGET_S);
        let mut steps = 0;
        while self.budget_s >= dt && !self.sim.is_finished() {
            self.sim.step();
            self.budget_s -= dt;
            steps += 1;
        }
        steps
    }

    pub fn layout(&self) -> Layout {
        let section = self.sim.section().clone();
        let station = section.station.clone();
        let n = (section.length_m / section.block_length_m).ceil() as usize;
        let mut list = Vec::with_capacity(n + 1);
        for k in 0..n {
            let position_m = k as f64 * section.block_length_m;
            let kind = match &station {
                Some(g) if position_m == g.home_m => "home",
                Some(g) if position_m == g.exit_m => "advanced_starter",
                Some(g) if position_m > g.home_m && position_m < g.exit_m => continue,
                _ => "automatic",
            };
            list.push(SignalInfo {
                name: self.sim.signal_name(k),
                position_m,
                kind,
            });
        }
        if let Some(g) = &station {
            list.push(SignalInfo {
                name: "S3 / S4".to_string(),
                position_m: g.starter_m,
                kind: "starter",
            });
            list.sort_by(|a, b| a.position_m.total_cmp(&b.position_m));
        }
        Layout {
            signals_m: (0..n).map(|k| k as f64 * section.block_length_m).collect(),
            signals: list,
            routes: self
                .sim
                .station()
                .map_or_else(Vec::new, |s| s.route_infos()),
            classes: TrainClass::ALL
                .iter()
                .map(|&class| {
                    let p = class.performance();
                    ClassInfo {
                        class,
                        label: class.label(),
                        priority: class.priority(),
                        max_speed_kmh: p.max_speed_kmh,
                        length_m: p.length_m,
                    }
                })
                .collect(),
            trains: self.sim.train_summaries(),
            dt_s: RunConfig::default().dt_s,
            clock_start_s: CLOCK_START_S,
            seed: self.seed,
            section,
        }
    }

    /// The state for a client that has already seen `event_cursor` log
    /// entries and `frames_seen` recorded frames.
    pub fn state(&self, event_cursor: usize, frames_seen: usize) -> LiveState {
        let all_events = self.sim.events();
        let cursor = event_cursor.min(all_events.len());
        let all_frames = self.sim.frames();
        let from = frames_seen.min(all_frames.len());
        let to = (from + MAX_FRAMES_PER_ANSWER).min(all_frames.len());
        let count = |kind: EventKind| all_events.iter().filter(|e| e.kind == kind).count();
        let (route_conflicts, station_overlaps) = self.sim.station_violations();
        LiveState {
            mode: "live",
            time_s: self.sim.time_s(),
            speed: self.speed,
            paused: self.paused,
            finished: self.sim.is_finished(),
            frame: self.sim.current_frame(),
            frames_from: from,
            frames: all_frames[from..to].to_vec(),
            frames_total: all_frames.len(),
            events: all_events[cursor..].to_vec(),
            cursor: all_events.len(),
            trains: self.sim.train_summaries(),
            stats: Stats {
                spads: self.sim.spads(),
                max_block_occupancy: self.sim.max_block_occupancy(),
                route_conflicts,
                station_overlaps,
                routes_set: count(EventKind::RouteSet),
                routes_refused: count(EventKind::RouteRefused),
                checksum: self.sim.checksum(),
            },
        }
    }

    // ---- Operator commands: the interlocking decides ---------------------

    pub fn request_route(&mut self, id: &str) -> Outcome {
        match self.sim.request_route(id) {
            Ok(points_moved) => Outcome {
                ok: true,
                decision: "set",
                message: format!("route {id} set and locked"),
                points_moved,
            },
            Err(reason) => Outcome::refused(reason),
        }
    }

    pub fn cancel_route(&mut self, id: &str) -> Outcome {
        match self.sim.cancel_route(id) {
            Ok(()) => Outcome::done("cancelled", format!("route {id} cancelled")),
            Err(reason) => Outcome::refused(reason),
        }
    }

    pub fn hold_train(&mut self, number: u32) -> Outcome {
        match self.sim.hold_train(number) {
            Ok(signal) => Outcome::done(
                "held",
                format!("train {number} will stop at signal {signal}"),
            ),
            Err(reason) => Outcome::refused(reason),
        }
    }

    pub fn release_train(&mut self, number: u32) -> Outcome {
        match self.sim.release_train(number) {
            Ok(signal) => Outcome::done(
                "released",
                format!("train {number} released at signal {signal}"),
            ),
            Err(reason) => Outcome::refused(reason),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::station::EventKind;
    use crate::{TrainSpec, TrainStatus};
    use rcc_core::aspect::Aspect;

    fn sim_with(trains: Vec<TrainSpec>) -> Simulation {
        let mut sim = Simulation::new(demo_section(), RunConfig::default(), trains);
        sim.record_initial_frame();
        sim
    }

    fn run_for(sim: &mut Simulation, seconds: f64) {
        let until = sim.time_s() + seconds;
        while sim.time_s() < until && !sim.is_finished() {
            sim.step();
        }
    }

    fn lone(class: TrainClass) -> Vec<TrainSpec> {
        vec![TrainSpec {
            number: 12001,
            class,
            depart_s: 0.0,
        }]
    }

    #[test]
    fn a_conflicting_manual_route_is_refused() {
        let mut sim = sim_with(lone(TrainClass::PremiumExpress));
        let moved = sim.request_route("S1-LOOP").unwrap();
        assert_eq!(moved.len(), 1);
        assert!(moved[0].contains("points 101 moved to reverse"));
        // S1-MAIN shares track section P1 with S1-LOOP.
        let reason = sim.request_route("S1-MAIN").unwrap_err();
        assert!(
            reason.contains("P1") && reason.contains("S1-LOOP"),
            "{reason}"
        );
        // S2-LOOP needs points 102 reverse and track section LOOP: it conflicts too.
        assert!(sim.request_route("S2-LOOP").is_err());
        // Setting the same route twice is refused as well.
        assert!(sim.request_route("S1-LOOP").is_err());
        assert!(sim.request_route("NO-SUCH").is_err());
        let refused = sim
            .events()
            .iter()
            .filter(|e| e.kind == EventKind::RouteRefused && e.train.is_none())
            .count();
        assert_eq!(refused, 4);
        let frame = sim.current_frame();
        let st = frame.station.unwrap();
        assert_eq!(st.routes, vec!["S1-LOOP".to_string()]);
        assert_eq!(st.holders[0].train, None);
        assert_eq!(st.points[0].position, "Reverse");
        assert_eq!(st.locked_sections.len(), 2);
        assert_eq!(sim.station_violations(), (0, 0));
    }

    #[test]
    fn a_route_can_be_cancelled_and_then_a_conflicting_one_set() {
        let mut sim = sim_with(lone(TrainClass::Freight));
        sim.request_route("S1-LOOP").unwrap();
        assert!(sim.request_route("S1-MAIN").is_err());
        sim.cancel_route("S1-LOOP").unwrap();
        assert!(sim.cancel_route("S1-LOOP").is_err());
        sim.request_route("S1-MAIN").unwrap();
        let kinds: Vec<EventKind> = sim.events().iter().map(|e| e.kind).collect();
        assert!(kinds.contains(&EventKind::RouteCancelled));
    }

    #[test]
    fn a_route_set_ahead_is_taken_up_by_the_next_train() {
        // A goods train would take the loop; the operator sends it on the main.
        let mut sim = sim_with(lone(TrainClass::Freight));
        sim.request_route("S1-MAIN").unwrap();
        while sim
            .current_frame()
            .trains
            .first()
            .map_or(true, |t| t.front_m < 9_700.0)
        {
            sim.step();
        }
        let f = sim.current_frame();
        let st = f.station.unwrap();
        assert_eq!(st.holders[0].train, Some(12001), "{:?}", st.holders);
        assert!(!sim.events().iter().any(|e| e.subject == "S1-LOOP"));
        assert_eq!(sim.spads(), 0);
    }

    #[test]
    fn a_route_cannot_be_cancelled_once_its_train_has_passed_the_signal() {
        let mut sim = sim_with(lone(TrainClass::PremiumExpress));
        while sim
            .current_frame()
            .trains
            .first()
            .map_or(true, |t| t.front_m < 9_800.0)
        {
            sim.step();
        }
        let st = sim.current_frame().station.unwrap();
        let route = st.routes[0].clone();
        let reason = sim.cancel_route(&route).unwrap_err();
        assert!(reason.contains("in use"), "{reason}");
    }

    #[test]
    fn holding_a_train_keeps_the_home_signal_at_red() {
        let mut sim = sim_with(lone(TrainClass::PremiumExpress));
        // Past A6 but short of A7: S1 is the first signal the express can stop at.
        while sim
            .current_frame()
            .trains
            .first()
            .map_or(true, |t| t.front_m < 7_700.0)
        {
            sim.step();
        }
        assert_eq!(sim.hold_train(12001).unwrap(), "S1");
        assert!(sim.hold_train(12001).is_err());
        // Long enough for the express to reach the station and wait.
        run_for(&mut sim, 900.0);
        let f = sim.current_frame();
        let t = &f.trains[0];
        assert_eq!(t.status, TrainStatus::Held);
        assert!(t.speed_kmh < 0.1);
        assert!(
            t.front_m < 9_600.0 - 5.0,
            "stopped short of the home signal"
        );
        let st = f.station.as_ref().unwrap();
        assert!(st.routes.is_empty(), "no route for a held train");
        assert!(st
            .signals
            .iter()
            .find(|s| s.name == "S1")
            .is_some_and(|s| !s.clear));
        assert_eq!(f.aspects[8], Aspect::Red);
        assert_eq!(f.holds.len(), 1);
        assert_eq!(sim.spads(), 0);

        // Released, the signal clears and the train goes through.
        sim.release_train(12001).unwrap();
        assert!(sim.release_train(12001).is_err());
        run_for(&mut sim, 3_600.0);
        assert!(sim.is_finished());
        assert_eq!(sim.spads(), 0);
    }

    #[test]
    fn holding_a_train_at_a_block_signal_shows_it_at_red() {
        let mut sim = sim_with(lone(TrainClass::Suburban));
        run_for(&mut sim, 60.0);
        let signal = sim.hold_train(12001).unwrap();
        assert!(signal.starts_with('A'));
        run_for(&mut sim, 600.0);
        let k: usize = signal[1..].parse().unwrap();
        let f = sim.current_frame();
        assert_eq!(f.aspects[k], Aspect::Red);
        assert_ne!(f.aspects[k - 1], Aspect::Green);
        let front = f.trains[0].front_m;
        assert!(front < k as f64 * 1200.0 - 5.0 && f.trains[0].speed_kmh < 0.1);
        assert_eq!(sim.max_block_occupancy(), 1);
        assert_eq!(sim.spads(), 0);
        sim.release_train(12001).unwrap();
        run_for(&mut sim, 3_600.0);
        assert!(sim.is_finished());
        assert_eq!(sim.spads(), 0);
    }

    #[test]
    fn a_train_too_close_to_its_next_signal_is_held_at_the_one_after() {
        let mut sim = sim_with(lone(TrainClass::PremiumExpress));
        // At speed, a few seconds before the next block signal.
        let nearest = loop {
            sim.step();
            let t = sim.current_frame().trains[0].clone();
            let to_signal = 1200.0 - t.front_m % 1200.0;
            if t.speed_kmh > 80.0 && to_signal < 150.0 {
                break (t.front_m / 1200.0).floor() as usize + 1;
            }
        };
        let signal = sim.hold_train(12001).unwrap();
        assert_ne!(signal, format!("A{nearest}"));
        run_for(&mut sim, 900.0);
        assert!(sim.current_frame().trains[0].speed_kmh < 0.1);
        assert_eq!(sim.spads(), 0);
        assert!(sim.hold_train(99999).is_err());
    }

    #[test]
    fn only_a_held_train_can_be_released() {
        let mut sim = sim_with(lone(TrainClass::PremiumExpress));
        run_for(&mut sim, 5.0);
        assert!(sim.release_train(12001).is_err());
        assert!(sim.release_train(99999).is_err());
    }

    #[test]
    fn cancelling_a_trains_route_holds_the_train_at_the_signal() {
        let mut sim = sim_with(lone(TrainClass::PremiumExpress));
        let mut routed = false;
        while !routed {
            sim.step();
            let f = sim.current_frame();
            routed = f.station.is_some_and(|s| !s.routes.is_empty());
        }
        let route = sim.current_frame().station.unwrap().routes[0].clone();
        sim.cancel_route(&route).unwrap();
        run_for(&mut sim, 600.0);
        let f = sim.current_frame();
        assert_eq!(f.trains[0].status, TrainStatus::Held);
        assert!(f.station.unwrap().routes.is_empty());
        assert_eq!(sim.spads(), 0);
        sim.release_train(12001).unwrap();
        run_for(&mut sim, 3_600.0);
        assert!(sim.is_finished());
    }

    #[test]
    fn an_idle_live_run_matches_the_batch_run() {
        let batch =
            Simulation::new(demo_section(), RunConfig::default(), demo_timetable(42, 12)).run();
        let mut live = LiveSim::new(42, 12);
        live.set_speed(600.0).unwrap();
        while !live.finished() {
            live.advance(0.5);
        }
        assert_eq!(live.simulation().checksum(), batch.checksum);
        assert_eq!(live.state(0, 0).events.len(), batch.events.len());
    }

    #[test]
    fn speed_and_pause_control_the_clock() {
        let mut live = LiveSim::new(42, 4);
        live.advance(10.0);
        assert!((live.simulation().time_s() - 10.0).abs() < 1e-9);
        live.set_speed(20.0).unwrap();
        live.advance(1.0);
        assert!((live.simulation().time_s() - 30.0).abs() < 1e-9);
        live.set_paused(true);
        live.advance(100.0);
        assert!((live.simulation().time_s() - 30.0).abs() < 1e-9);
        assert!(live.set_speed(0.0).is_err());
        assert!(live.set_speed(f64::NAN).is_err());
        assert!(live.set_speed(10_000.0).is_err());
        assert!((live.speed() - 20.0).abs() < 1e-12);
    }

    #[test]
    fn state_hands_out_only_new_events_and_frames() {
        let mut live = LiveSim::new(42, 12);
        live.set_speed(60.0).unwrap();
        for _ in 0..40 {
            live.advance(1.0);
        }
        let first = live.state(0, 0);
        assert!(!first.events.is_empty());
        assert_eq!(first.frames_from, 0);
        let again = live.state(first.cursor, first.frames_total);
        assert!(again.events.is_empty() && again.frames.is_empty());
        live.advance(30.0);
        let more = live.state(first.cursor, first.frames_total);
        assert_eq!(more.frames_from, first.frames_total);
        assert!(!more.frames.is_empty());
    }

    #[test]
    fn the_layout_lists_every_route_and_signal() {
        let layout = LiveSim::new(42, 6).layout();
        assert_eq!(layout.routes.len(), 8);
        assert_eq!(layout.trains.len(), 6);
        assert!(layout
            .signals
            .iter()
            .any(|s| s.name == "S1" && s.kind == "home"));
        assert!(layout.signals.iter().any(|s| s.kind == "starter"));
        assert!(layout
            .signals
            .windows(2)
            .all(|w| w[0].position_m <= w[1].position_m));
    }
}
