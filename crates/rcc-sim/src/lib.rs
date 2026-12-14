//! Fixed-step, deterministic simulation of one running line of a double-line
//! section worked by automatic block signalling with four-aspect colour-light
//! signals.
//!
//! Signal `k` stands at the start of block section `k`. A train may enter a
//! block only when it is clear, and every train stays on a braking curve that
//! stops it [`STOP_MARGIN_M`] short of the first red signal ahead. The section
//! beyond the far end is assumed clear.
//!
//! One station on the line (Kesarpur) is worked by the route-setting
//! interlocking in `rcc-interlocking`. Inside the station the automatic block
//! rule is replaced by routes: a train passes the home and starter signals only
//! while it holds a route, and a refused request holds it at the signal. See
//! [`station`].

pub mod live;
pub mod station;

use std::collections::{BTreeMap, BTreeSet};

use rcc_core::aspect::Aspect;
use rcc_core::braking::{max_safe_speed, stopping_distance};
use rcc_core::checksum::Fnv1a;
use rcc_core::rng::SplitMix64;
use rcc_core::train::TrainClass;
use rcc_core::units::{kmh_to_ms, ms_to_kmh};
use serde::Serialize;
use station::{Event, EventKind, StationControl, StationFrame, StationGeometry, TrainView};

/// Trains stop this far short of a red signal.
pub const STOP_MARGIN_M: f64 = 10.0;

#[derive(Debug, Clone, Serialize)]
pub struct Station {
    /// Short station code, as on a station board.
    pub code: String,
    pub name: String,
    pub position_m: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectionConfig {
    pub length_m: f64,
    pub block_length_m: f64,
    pub stations: Vec<Station>,
    /// The station worked by the interlocking, if the section has one.
    pub station: Option<StationGeometry>,
}

#[derive(Debug, Clone, Copy)]
pub struct RunConfig {
    /// Time step, seconds.
    pub dt_s: f64,
    /// Record a replay frame every this many steps.
    pub trace_every_steps: u64,
    /// Stop the run here even if trains are still out.
    pub max_time_s: f64,
}

impl Default for RunConfig {
    fn default() -> Self {
        RunConfig {
            dt_s: 0.5,
            trace_every_steps: 20,
            max_time_s: 24.0 * 3600.0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TrainSpec {
    pub number: u32,
    pub class: TrainClass,
    /// Booked departure from the start of the section, seconds after t = 0.
    pub depart_s: f64,
}

/// What a train is doing, for the train table and the mimic tags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TrainStatus {
    Running,
    WaitingAtSignal,
    HaltedInLoop,
    /// Held at its next signal by the operator.
    Held,
}

#[derive(Debug, Clone, Serialize)]
pub struct TrainPosition {
    pub number: u32,
    pub front_m: f64,
    pub rear_m: f64,
    pub speed_kmh: f64,
    pub status: TrainStatus,
    /// Time lost against a free run from the start of the section, seconds.
    pub delay_s: f64,
}

/// A signal held at red for a train by the operator.
#[derive(Debug, Clone, Serialize)]
pub struct HoldInfo {
    pub train: u32,
    pub signal: String,
    pub position_m: f64,
}

/// One replay frame: where every train is and what every signal shows.
#[derive(Debug, Clone, Serialize)]
pub struct Frame {
    pub time_s: f64,
    pub trains: Vec<TrainPosition>,
    pub aspects: Vec<Aspect>,
    pub station: Option<StationFrame>,
    /// Operator holds in force. Empty (and left out of the JSON) in a replay.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub holds: Vec<HoldInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TrainSummary {
    pub number: u32,
    pub class: TrainClass,
    pub depart_s: f64,
    pub entered_s: Option<f64>,
    pub arrived_s: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunReport {
    pub section: SectionConfig,
    pub signals_m: Vec<f64>,
    /// Every route of the station's interlocking.
    pub routes: Vec<station::RouteInfo>,
    pub dt_s: f64,
    pub end_time_s: f64,
    pub trains: Vec<TrainSummary>,
    pub frames: Vec<Frame>,
    /// FNV-1a over every train's position and speed at every step.
    pub checksum: String,
    /// Signals passed at danger. Must be zero.
    pub spads: u32,
    /// Most trains seen in one block section at once. Must be at most one.
    pub max_block_occupancy: u32,
    /// Operator log: routes set, refused and released, and points moved.
    pub events: Vec<Event>,
    /// Steps in which two conflicting routes were set together. Must be zero.
    pub route_conflicts: u32,
    /// Steps in which a station track section held two trains. Must be zero.
    pub station_overlaps: u32,
}

impl RunReport {
    /// The operator log as text lines, on the 24-hour clock (t = 0 is 06:00).
    pub fn operator_log(&self) -> Vec<String> {
        let code = self
            .section
            .station
            .as_ref()
            .map_or("", |g| g.code.as_str());
        station::operator_log(code, &self.events, CLOCK_START_S)
    }
}

/// Simulation time 0 is shown as 06:00 on the 24-hour clock.
pub const CLOCK_START_S: f64 = 6.0 * 3600.0;

#[derive(Debug, Clone)]
struct TrainState {
    spec: TrainSpec,
    front_m: f64,
    speed: f64,
    entered_s: Option<f64>,
    arrived_s: Option<f64>,
}

impl TrainState {
    fn is_active(&self) -> bool {
        self.entered_s.is_some() && self.arrived_s.is_none()
    }

    fn length(&self) -> f64 {
        self.spec.class.performance().length_m
    }
}

pub struct Simulation {
    section: SectionConfig,
    config: RunConfig,
    trains: Vec<TrainState>,
    n_blocks: usize,
    step: u64,
    next_frame_step: u64,
    hash: Fnv1a,
    frames: Vec<Frame>,
    spads: u32,
    max_block_occupancy: u32,
    station: Option<StationControl>,
    /// Block sections inside the station, where routes replace the block rule.
    interior: std::ops::Range<usize>,
    /// Trains held at a block signal by the operator: train number to signal index.
    block_holds: BTreeMap<u32, usize>,
}

impl Simulation {
    pub fn new(section: SectionConfig, config: RunConfig, mut timetable: Vec<TrainSpec>) -> Self {
        assert!(
            section.block_length_m > 0.0,
            "block length must be positive"
        );
        assert!(
            section.length_m >= section.block_length_m,
            "section too short"
        );
        assert!(config.dt_s > 0.0 && config.trace_every_steps > 0);
        timetable.sort_by(|a, b| {
            a.depart_s
                .total_cmp(&b.depart_s)
                .then(a.number.cmp(&b.number))
        });
        let n_blocks = (section.length_m / section.block_length_m).ceil() as usize;
        let mut interior = 0..0;
        if let Some(g) = &section.station {
            let b = section.block_length_m;
            assert!(
                (g.home_m / b).fract() == 0.0 && (g.exit_m / b).fract() == 0.0,
                "station signals must stand on block signals"
            );
            interior = (g.home_m / b) as usize..(g.exit_m / b) as usize;
        }
        let station = section
            .station
            .clone()
            .map(|g| StationControl::new(g, timetable.len()));
        let trains = timetable
            .into_iter()
            .map(|spec| TrainState {
                spec,
                front_m: 0.0,
                speed: 0.0,
                entered_s: None,
                arrived_s: None,
            })
            .collect();
        Simulation {
            section,
            config,
            trains,
            n_blocks,
            step: 0,
            next_frame_step: 0,
            hash: Fnv1a::new(),
            frames: Vec::new(),
            spads: 0,
            max_block_occupancy: 0,
            station,
            interior,
            block_holds: BTreeMap::new(),
        }
    }

    /// Simulated time, seconds. Derived from an integer step count so it never drifts.
    pub fn time_s(&self) -> f64 {
        self.step as f64 * self.config.dt_s
    }

    pub fn is_finished(&self) -> bool {
        self.trains.iter().all(|t| t.arrived_s.is_some())
    }

    fn block_of(&self, x: f64) -> usize {
        let b = (x / self.section.block_length_m).floor();
        if b <= 0.0 {
            0
        } else {
            (b as usize).min(self.n_blocks - 1)
        }
    }

    /// Number of trains in each block section.
    fn occupancy(&self) -> Vec<u32> {
        let mut counts = vec![0u32; self.n_blocks];
        for t in self.trains.iter().filter(|t| t.is_active()) {
            let rear = t.front_m - t.length();
            if rear >= self.section.length_m {
                continue;
            }
            let lo = self.block_of(rear.max(0.0));
            let hi = self.block_of(t.front_m.min(self.section.length_m));
            for c in &mut counts[lo..=hi] {
                *c += 1;
            }
        }
        // Inside the station, routes and track sections stand in for blocks.
        for c in &mut counts[self.interior.clone()] {
            *c = 0;
        }
        counts
    }

    /// Aspect of every signal for the given occupancy.
    fn aspects(&self, occ: &[u32]) -> Vec<Aspect> {
        (0..self.n_blocks)
            .map(|k| {
                let clear = occ[k..].iter().take_while(|&&c| c == 0).count();
                if k + clear == self.n_blocks {
                    Aspect::Green
                } else {
                    Aspect::from_clear_blocks(clear)
                }
            })
            .collect()
    }

    /// Where a train with its front at `front` must stop: just short of the
    /// signal protecting the first occupied block ahead, if there is one.
    fn limit_of_authority(&self, front: f64, occ: &[u32]) -> Option<f64> {
        let first_ahead = self.block_of(front) + 1;
        (first_ahead..self.n_blocks)
            .find(|&k| occ[k] > 0)
            .map(|k| k as f64 * self.section.block_length_m - STOP_MARGIN_M)
    }

    /// Advances the simulation by one time step.
    pub fn step(&mut self) {
        let dt = self.config.dt_s;
        let now = self.time_s();
        let mut occ = self.occupancy();
        self.apply_block_holds(&mut occ);

        // Admit the next waiting train once it is due and the first block is clear.
        if let Some(t) = self.trains.iter_mut().find(|t| t.entered_s.is_none()) {
            if t.spec.depart_s <= now && occ[0] == 0 {
                t.entered_s = Some(now);
                occ[0] += 1;
            }
        }

        if self.station.is_some() {
            let views = self.views();
            if let Some(st) = self.station.as_mut() {
                st.update(now, &views);
            }
        }

        // Authority comes from start-of-step occupancy. That is conservative:
        // trains only ever free blocks behind them.
        let limits: Vec<Option<f64>> = self
            .trains
            .iter()
            .enumerate()
            .map(|(i, t)| {
                if !t.is_active() {
                    return None;
                }
                let block = self.limit_of_authority(t.front_m, &occ);
                let station = self.station.as_ref().and_then(|s| s.limit(i, t.front_m));
                match (block, station) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                }
            })
            .collect();

        let length_m = self.section.length_m;
        for (t, limit) in self.trains.iter_mut().zip(limits) {
            if !t.is_active() {
                continue;
            }
            let p = t.spec.class.performance();
            let distance = limit.map_or(f64::INFINITY, |l| l - t.front_m);
            let wanted = (t.speed + p.accel * dt).min(kmh_to_ms(p.max_speed_kmh));
            let safe = max_safe_speed(distance, p.service_brake, dt);
            let hardest_braking = (t.speed - p.service_brake * dt).max(0.0);
            let mut speed = wanted.min(safe).max(hardest_braking);
            let mut front = t.front_m + speed * dt;
            if let Some(l) = limit {
                if front > l + 1e-6 {
                    self.spads += 1;
                    front = l;
                    speed = 0.0;
                }
            }
            t.front_m = front;
            t.speed = speed;
            if front - p.length_m >= length_m {
                t.arrived_s = Some(now + dt);
            }
        }

        self.step += 1;
        let occ = self.occupancy();
        let worst = occ.iter().copied().max().unwrap_or(0);
        self.max_block_occupancy = self.max_block_occupancy.max(worst);
        for t in &self.trains {
            self.hash.write_f64(t.front_m);
            self.hash.write_f64(t.speed);
        }
        if self.step >= self.next_frame_step {
            self.record_frame(&occ);
        }
    }

    fn record_frame(&mut self, occ: &[u32]) {
        let frame = self.build_frame(occ);
        self.frames.push(frame);
        self.next_frame_step = self.step + self.config.trace_every_steps;
    }

    /// Records the opening frame. [`Simulation::run`] does this itself; a
    /// caller that steps the simulation by hand does it once before stepping.
    pub fn record_initial_frame(&mut self) {
        let occ = self.occupancy();
        self.record_frame(&occ);
    }

    /// The simulation as it is right now, whatever the frame interval.
    pub fn current_frame(&self) -> Frame {
        self.build_frame(&self.occupancy())
    }

    /// Frames recorded so far, one every `trace_every_steps` steps.
    pub fn frames(&self) -> &[Frame] {
        &self.frames
    }

    fn build_frame(&self, occ: &[u32]) -> Frame {
        let now = self.time_s();
        let trains = self
            .trains
            .iter()
            .enumerate()
            .filter(|(_, t)| t.is_active())
            .map(|(i, t)| {
                let held = self.is_held(i);
                let status = if held {
                    TrainStatus::Held
                } else if t.speed < 0.1 && t.front_m > 1.0 {
                    if self
                        .station
                        .as_ref()
                        .is_some_and(|s| s.in_loop_halt(i, now))
                    {
                        TrainStatus::HaltedInLoop
                    } else {
                        TrainStatus::WaitingAtSignal
                    }
                } else {
                    TrainStatus::Running
                };
                let elapsed = now - t.entered_s.unwrap_or(now);
                let free = free_run_s(t.spec.class, t.front_m.max(0.0));
                TrainPosition {
                    number: t.spec.number,
                    front_m: round1(t.front_m),
                    rear_m: round1(t.front_m - t.length()),
                    speed_kmh: round1(ms_to_kmh(t.speed)),
                    status,
                    delay_s: round1((elapsed - free).max(0.0)),
                }
            })
            .collect();
        // The home signal shows red unless a route is set for it.
        let mut view = occ.to_vec();
        self.apply_block_holds(&mut view);
        if let Some(st) = &self.station {
            if !st.home_clear() {
                view[self.interior.start] = 1;
            }
        }
        let aspects = self.aspects(&view);
        let station = self.station.as_ref().map(|s| s.frame());
        Frame {
            time_s: now,
            trains,
            aspects,
            station,
            holds: self.holds(),
        }
    }

    fn views(&self) -> Vec<TrainView> {
        self.trains
            .iter()
            .map(|t| TrainView {
                number: t.spec.number,
                class: t.spec.class,
                front_m: t.front_m,
                rear_m: t.front_m - t.length(),
                speed: t.speed,
                active: t.is_active(),
            })
            .collect()
    }

    /// A signal held at red by the operator counts as an occupied block, so
    /// the train stops short of it and the signals behind it step down.
    fn apply_block_holds(&self, occ: &mut [u32]) {
        for &k in self.block_holds.values() {
            occ[k] += 1;
        }
    }

    /// Name of signal `k`: S1 is the home signal of the station, AS its
    /// advanced starter, the rest are automatic signals A0, A1, ...
    pub fn signal_name(&self, k: usize) -> String {
        if self.station.is_some() && k == self.interior.start {
            "S1".to_string()
        } else if self.station.is_some() && k == self.interior.end {
            "AS".to_string()
        } else {
            format!("A{k}")
        }
    }

    fn is_held(&self, i: usize) -> bool {
        self.block_holds.contains_key(&self.trains[i].spec.number)
            || self.station.as_ref().is_some_and(|s| s.is_held(i))
    }

    fn holds(&self) -> Vec<HoldInfo> {
        let b = self.section.block_length_m;
        let mut out = Vec::new();
        for (i, t) in self.trains.iter().enumerate() {
            if !t.is_active() || !self.is_held(i) {
                continue;
            }
            if let Some(&k) = self.block_holds.get(&t.spec.number) {
                out.push(HoldInfo {
                    train: t.spec.number,
                    signal: self.signal_name(k),
                    position_m: k as f64 * b,
                });
            } else if let Some((signal, position_m, _)) = self.next_signal(i) {
                out.push(HoldInfo {
                    train: t.spec.number,
                    signal,
                    position_m,
                });
            }
        }
        out
    }

    /// Every signal ahead of train `i`, nearest first: its name, its position
    /// and, for an automatic block signal, its index. At the station the home
    /// signal S1 and the starter (S3 or S4) are worked by routes, not blocks.
    fn signals_ahead(&self, i: usize) -> Vec<(String, f64, Option<usize>)> {
        let t = &self.trains[i];
        let b = self.section.block_length_m;
        let mut out = Vec::new();
        let station = self.section.station.as_ref().zip(self.station.as_ref());
        for k in self.block_of(t.front_m) + 1..self.n_blocks {
            let position_m = k as f64 * b;
            if let Some((g, st)) = station {
                if k == self.interior.start {
                    out.push(("S1".to_string(), g.home_m, None));
                    continue;
                }
                if self.interior.contains(&k) {
                    continue;
                }
                if k == self.interior.end && t.front_m < g.starter_m {
                    out.push((st.starter_name(i).to_string(), g.starter_m, None));
                }
            }
            out.push((self.signal_name(k), position_m, Some(k)));
        }
        out
    }

    /// The next signal ahead of train `i`.
    fn next_signal(&self, i: usize) -> Option<(String, f64, Option<usize>)> {
        self.signals_ahead(i).into_iter().next()
    }

    /// Whether train `i` can still stop short of a signal at `position_m`.
    fn can_stop_before(&self, i: usize, position_m: f64) -> bool {
        let t = &self.trains[i];
        let brake = t.spec.class.performance().service_brake;
        let room = position_m - STOP_MARGIN_M - t.front_m;
        let needed = stopping_distance(t.speed, brake) + 2.0 * t.speed * self.config.dt_s;
        room >= needed
    }

    fn active_train(&self, number: u32) -> Result<usize, String> {
        let i = self
            .trains
            .iter()
            .position(|t| t.spec.number == number)
            .ok_or_else(|| format!("no train {number} in the timetable"))?;
        if self.trains[i].is_active() {
            Ok(i)
        } else if self.trains[i].arrived_s.is_some() {
            Err(format!("train {number} has left the section"))
        } else {
            Err(format!("train {number} has not entered the section yet"))
        }
    }

    // ---- Operator commands -------------------------------------------------

    /// The operator asks the interlocking for a route. On success returns the
    /// points movements it caused; on refusal the reason. Both are logged.
    pub fn request_route(&mut self, id: &str) -> Result<Vec<String>, String> {
        let now = self.time_s();
        let st = self.station.as_mut().ok_or("the section has no station")?;
        st.operator_set(now, id)
    }

    /// The operator cancels a route that its train has not yet passed. The
    /// train it was set for is held at the signal.
    pub fn cancel_route(&mut self, id: &str) -> Result<(), String> {
        let now = self.time_s();
        let views = self.views();
        let st = self.station.as_ref().ok_or("the section has no station")?;
        if let Some(i) = st.holder_of(id) {
            let at = match st.route_in_out(i) {
                (Some(r), _) if r == id => st.geometry().home_m,
                _ => st.geometry().starter_m,
            };
            if views[i].front_m < at - 1.0 && !self.can_stop_before(i, at) {
                return Err(format!(
                    "route {id} cannot be cancelled: train {} could no longer stop short of the signal",
                    views[i].number
                ));
            }
        }
        let st = self.station.as_mut().ok_or("the section has no station")?;
        if let Some(i) = st.operator_cancel(now, id, &views)? {
            st.set_held(i, true);
        }
        Ok(())
    }

    /// Holds a train at its next signal: the signal stays at red for it.
    /// Returns the signal's name.
    pub fn hold_train(&mut self, number: u32) -> Result<String, String> {
        let i = self.active_train(number)?;
        if self.is_held(i) {
            return Err(format!("train {number} is already held"));
        }
        let (name, _, block) = self
            .signals_ahead(i)
            .into_iter()
            .find(|&(_, position_m, _)| self.can_stop_before(i, position_m))
            .ok_or_else(|| format!("train {number} cannot stop before any signal ahead"))?;
        let now = self.time_s();
        match block {
            Some(k) => {
                self.block_holds.insert(number, k);
            }
            None => {
                let views = self.views();
                if let Some(st) = self.station.as_mut() {
                    let (route_in, route_out) = st.route_in_out(i);
                    let route = if name == "S1" { route_in } else { route_out }.map(String::from);
                    if let Some(route) = route {
                        st.operator_cancel(now, &route, &views)?;
                    }
                    st.set_held(i, true);
                }
            }
        }
        if let Some(st) = self.station.as_mut() {
            st.log_operator(
                now,
                EventKind::TrainHeld,
                Some(number),
                &name,
                format!("train {number} held at signal {name} by operator"),
            );
        }
        Ok(name)
    }

    /// Lets a held train go on; its signal may clear again. Returns the
    /// signal's name.
    pub fn release_train(&mut self, number: u32) -> Result<String, String> {
        let i = self.active_train(number)?;
        if !self.is_held(i) {
            return Err(format!("train {number} is not held"));
        }
        let name = match self.block_holds.get(&number) {
            Some(&k) => self.signal_name(k),
            None => self
                .next_signal(i)
                .map_or_else(String::new, |(name, _, _)| name),
        };
        self.block_holds.remove(&number);
        let now = self.time_s();
        if let Some(st) = self.station.as_mut() {
            st.set_held(i, false);
            st.log_operator(
                now,
                EventKind::TrainReleased,
                Some(number),
                &name,
                format!("train {number} released at signal {name}"),
            );
        }
        Ok(name)
    }

    /// Summary of every train in the timetable so far.
    pub fn train_summaries(&self) -> Vec<TrainSummary> {
        self.trains
            .iter()
            .map(|t| TrainSummary {
                number: t.spec.number,
                class: t.spec.class,
                depart_s: t.spec.depart_s,
                entered_s: t.entered_s,
                arrived_s: t.arrived_s,
            })
            .collect()
    }

    pub fn section(&self) -> &SectionConfig {
        &self.section
    }

    pub fn station(&self) -> Option<&StationControl> {
        self.station.as_ref()
    }

    pub fn events(&self) -> &[Event] {
        self.station.as_ref().map_or(&[], |s| s.events())
    }

    /// FNV-1a over every train's position and speed so far.
    pub fn checksum(&self) -> String {
        self.hash.hex()
    }

    pub fn spads(&self) -> u32 {
        self.spads
    }

    pub fn max_block_occupancy(&self) -> u32 {
        self.max_block_occupancy
    }

    /// Steps in which two conflicting routes were set together, and steps in
    /// which a station track section held two trains. Both must be zero.
    pub fn station_violations(&self) -> (u32, u32) {
        self.station
            .as_ref()
            .map_or((0, 0), |s| (s.route_conflicts, s.section_overlaps))
    }

    /// Runs until every train has left the section or the time limit is hit.
    pub fn run(mut self) -> RunReport {
        let occ = self.occupancy();
        self.record_frame(&occ);
        while !self.is_finished() && self.time_s() < self.config.max_time_s {
            self.step();
        }
        self.into_report()
    }

    fn into_report(self) -> RunReport {
        let block = self.section.block_length_m;
        let signals_m = (0..self.n_blocks).map(|k| k as f64 * block).collect();
        let trains = self
            .trains
            .iter()
            .map(|t| TrainSummary {
                number: t.spec.number,
                class: t.spec.class,
                depart_s: t.spec.depart_s,
                entered_s: t.entered_s,
                arrived_s: t.arrived_s,
            })
            .collect();
        let (route_conflicts, station_overlaps) = self
            .station
            .as_ref()
            .map_or((0, 0), |s| (s.route_conflicts, s.section_overlaps));
        let events = self
            .station
            .as_ref()
            .map_or_else(Vec::new, |s| s.events().to_vec());
        let routes = self
            .station
            .as_ref()
            .map_or_else(Vec::new, |s| s.route_infos());
        RunReport {
            routes,
            end_time_s: self.time_s(),
            dt_s: self.config.dt_s,
            checksum: self.hash.hex(),
            section: self.section,
            signals_m,
            trains,
            frames: self.frames,
            spads: self.spads,
            max_block_occupancy: self.max_block_occupancy,
            events,
            route_conflicts,
            station_overlaps,
        }
    }
}

/// Seconds a train of `class` needs to run `distance_m` from a standing start
/// with nothing in its way.
fn free_run_s(class: TrainClass, distance_m: f64) -> f64 {
    let p = class.performance();
    let v = kmh_to_ms(p.max_speed_kmh);
    let ramp = v * v / (2.0 * p.accel);
    if distance_m <= ramp {
        (2.0 * distance_m / p.accel).sqrt()
    } else {
        v / p.accel + (distance_m - ramp) / v
    }
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

/// A fictional 30 km double-line section, automatic signals every 1.2 km.
pub fn demo_section() -> SectionConfig {
    let station = |code: &str, name: &str, km: f64| Station {
        code: code.to_string(),
        name: name.to_string(),
        position_m: km * 1000.0,
    };
    SectionConfig {
        length_m: 30_000.0,
        block_length_m: 1_200.0,
        stations: vec![
            station("NVG", "Navgaon", 0.0),
            station("KSP", "Kesarpur", 9.6),
            station("AMJ", "Amrapur Junction", 19.2),
            station("DHP", "Dhanpura", 30.0),
        ],
        station: Some(StationGeometry::kesarpur(9_600.0)),
    }
}

/// A seeded timetable: one train every 4 to 6 minutes, mixed classes,
/// unique five-digit numbers. Panics above 999 trains.
pub fn demo_timetable(seed: u64, count: usize) -> Vec<TrainSpec> {
    assert!(count <= 999, "at most 999 demo trains");
    let mut rng = SplitMix64::new(seed);
    let mut used = BTreeSet::new();
    let mut depart_s = 0.0;
    let mut specs = Vec::with_capacity(count);
    for _ in 0..count {
        let class = TrainClass::ALL[rng.below(TrainClass::ALL.len() as u64) as usize];
        let (lo, hi) = class.number_range();
        let mut number = lo + rng.below(u64::from(hi - lo + 1)) as u32;
        while !used.insert(number) {
            number = if number == hi { lo } else { number + 1 };
        }
        specs.push(TrainSpec {
            number,
            class,
            depart_s,
        });
        depart_s += 240.0 + rng.below(121) as f64;
    }
    specs
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_demo(seed: u64) -> RunReport {
        let timetable = demo_timetable(seed, 12);
        Simulation::new(demo_section(), RunConfig::default(), timetable).run()
    }

    #[test]
    fn same_seed_replays_to_the_same_checksum() {
        assert_eq!(run_demo(42).checksum, run_demo(42).checksum);
    }

    #[test]
    fn different_seeds_give_different_runs() {
        assert_ne!(run_demo(1).checksum, run_demo(2).checksum);
    }

    #[test]
    fn demo_runs_are_safe_and_every_train_arrives() {
        for seed in 0..20 {
            let r = run_demo(seed);
            assert_eq!(r.spads, 0, "seed {seed}");
            assert!(r.max_block_occupancy <= 1, "seed {seed}");
            assert!(
                r.trains.iter().all(|t| t.arrived_s.is_some()),
                "seed {seed}"
            );
        }
    }

    #[test]
    fn lone_train_matches_the_analytic_run_time() {
        let section = SectionConfig {
            station: None,
            ..demo_section()
        };
        for class in TrainClass::ALL {
            let spec = TrainSpec {
                number: 1,
                class,
                depart_s: 0.0,
            };
            let r = Simulation::new(section.clone(), RunConfig::default(), vec![spec]).run();
            let p = class.performance();
            let v = kmh_to_ms(p.max_speed_kmh);
            let accel_time = v / p.accel;
            let accel_distance = v * v / (2.0 * p.accel);
            let distance = section.length_m + p.length_m;
            let expected = accel_time + (distance - accel_distance) / v;
            let got = r.trains[0].arrived_s.unwrap();
            let error = (got - expected).abs() / expected;
            assert!(error < 0.01, "{class:?}: got {got}, expected {expected}");
        }
    }

    #[test]
    fn aspects_step_down_towards_an_occupied_block() {
        let section = demo_section();
        let block = section.block_length_m;
        let spec = TrainSpec {
            number: 90001,
            class: TrainClass::Suburban,
            depart_s: 0.0,
        };
        let mut sim = Simulation::new(section, RunConfig::default(), vec![spec]);
        sim.trains[0].entered_s = Some(0.0);
        sim.trains[0].front_m = 5.0 * block + 500.0; // wholly inside block 5
        let aspects = sim.aspects(&sim.occupancy());
        assert_eq!(aspects[5], Aspect::Red);
        assert_eq!(aspects[4], Aspect::Yellow);
        assert_eq!(aspects[3], Aspect::DoubleYellow);
        assert_eq!(aspects[2], Aspect::Green);
        assert_eq!(aspects[6], Aspect::Green);
    }

    fn run_busy(seed: u64, trains: usize) -> RunReport {
        let timetable = demo_timetable(seed, trains);
        Simulation::new(demo_section(), RunConfig::default(), timetable).run()
    }

    #[test]
    fn no_two_conflicting_routes_are_ever_set_together() {
        use rcc_interlocking::conflicts;
        use rcc_interlocking::layouts::crossing_station;
        use station::EventKind;

        let routes = crossing_station();
        let route = |id: &str| routes.iter().find(|r| r.id == id).unwrap();
        let mut refusals = 0;
        for seed in 0..12 {
            let r = run_busy(seed, if seed % 2 == 0 { 12 } else { 40 });
            assert_eq!(r.route_conflicts, 0, "seed {seed}");
            assert_eq!(r.station_overlaps, 0, "seed {seed}");
            assert_eq!(r.spads, 0, "seed {seed}");
            assert!(r.max_block_occupancy <= 1, "seed {seed}");
            assert!(r.trains.iter().all(|t| t.arrived_s.is_some()));

            // Replay the operator log: each route set must be compatible with
            // every route still set at that moment.
            let mut set: BTreeSet<String> = BTreeSet::new();
            for e in &r.events {
                match e.kind {
                    EventKind::RouteSet => {
                        for other in &set {
                            assert!(
                                !conflicts(route(&e.subject), route(other)),
                                "seed {seed}: {} set while {other} set",
                                e.subject
                            );
                        }
                        assert!(set.insert(e.subject.clone()));
                    }
                    EventKind::RouteReleased => assert!(set.remove(&e.subject)),
                    EventKind::RouteRefused => refusals += 1,
                    EventKind::PointsMoved
                    | EventKind::RouteCancelled
                    | EventKind::TrainHeld
                    | EventKind::TrainReleased => {}
                }
            }
            // The same holds in every recorded replay frame.
            for f in &r.frames {
                let st = f.station.as_ref().unwrap();
                for a in &st.routes {
                    for b in st.routes.iter().filter(|b| *b != a) {
                        assert!(!conflicts(route(a), route(b)), "seed {seed}: {a} with {b}");
                    }
                }
            }
        }
        assert!(refusals > 0, "the busy runs should force some refusals");
    }

    #[test]
    fn a_refused_route_holds_the_train_at_the_signal() {
        // Two goods trains close together: the second asks for the loop while
        // the first still holds it, and must wait at the home signal.
        let goods = |number, depart_s| TrainSpec {
            number,
            class: TrainClass::Freight,
            depart_s,
        };
        let r = Simulation::new(
            demo_section(),
            RunConfig::default(),
            vec![goods(80001, 0.0), goods(80002, 300.0)],
        )
        .run();
        assert_eq!(r.spads, 0);
        assert!(r.trains.iter().all(|t| t.arrived_s.is_some()));
        let first_set = |train| {
            r.events
                .iter()
                .find(|e| e.train == Some(train) && matches!(e.kind, station::EventKind::RouteSet))
                .map(|e| e.time_s)
        };
        let refused = r
            .events
            .iter()
            .any(|e| e.train == Some(80002) && matches!(e.kind, station::EventKind::RouteRefused));
        assert!(refused);
        assert!(first_set(80002).unwrap() > first_set(80001).unwrap());
        let log = r.operator_log();
        assert!(log
            .iter()
            .any(|l| l.contains("route S1-LOOP set and locked for train 80001")));
    }

    #[test]
    fn lone_trains_use_the_station_as_designed() {
        let run_one = |class| {
            let spec = TrainSpec {
                number: 1,
                class,
                depart_s: 0.0,
            };
            Simulation::new(demo_section(), RunConfig::default(), vec![spec]).run()
        };
        let plain = |class| {
            let spec = TrainSpec {
                number: 1,
                class,
                depart_s: 0.0,
            };
            let section = SectionConfig {
                station: None,
                ..demo_section()
            };
            Simulation::new(section, RunConfig::default(), vec![spec]).run()
        };
        // An express runs through on the main line with no delay.
        let r = run_one(TrainClass::PremiumExpress);
        assert_eq!(
            r.trains[0].arrived_s,
            plain(TrainClass::PremiumExpress).trains[0].arrived_s
        );
        assert!(r.events.iter().any(|e| e.subject == "S1-MAIN"));
        // A goods train takes the loop and halts at the starter for the booked time.
        let r = run_one(TrainClass::Freight);
        let delay = r.trains[0].arrived_s.unwrap()
            - plain(TrainClass::Freight).trains[0].arrived_s.unwrap();
        assert!(delay >= station::LOOP_HALT_S, "delay {delay}");
        assert!(r.events.iter().any(|e| e.subject == "S4-EAST"));
    }

    #[test]
    fn operator_log_lines_carry_clock_and_station() {
        let r = run_busy(42, 12);
        let log = r.operator_log();
        assert_eq!(log.len(), r.events.len());
        assert!(log[0].starts_with("06:") && log[0].contains("  KSP  route "));
    }

    #[test]
    fn timetable_numbers_are_unique() {
        let specs = demo_timetable(9, 200);
        let numbers: BTreeSet<u32> = specs.iter().map(|s| s.number).collect();
        assert_eq!(numbers.len(), 200);
    }
}
