import type {
  Aspect,
  Frame,
  LiveLayout,
  LiveState,
  LogEvent,
  RouteInfo,
  RunReport,
  Sample,
  SectionConfig,
  Stats,
  StationGeometry,
  TrainSummary,
} from "./types";

/** A signal as drawn on the mimic. `index` is its block signal, if it is one. */
export interface SignalDef {
  name: string;
  position_m: number;
  kind: "automatic" | "home" | "advanced_starter";
  index: number;
}

/** Everything the views read, whether it came from a replay or from a live server. */
export interface Dataset {
  mode: "live" | "replay";
  section: SectionConfig;
  station: StationGeometry | null;
  signals: SignalDef[];
  routes: RouteInfo[];
  dt_s: number;
  trains: TrainSummary[];
  frames: Frame[];
  events: LogEvent[];
  /** Replay: end of the run. Live: the time of the newest frame. */
  end_s: number;
  stats: Stats;
  seed: number | null;
}

export function buildSignals(section: SectionConfig, signalsM: number[]): SignalDef[] {
  const g = section.station;
  const out: SignalDef[] = [];
  signalsM.forEach((position_m, index) => {
    if (g && position_m > g.home_m && position_m < g.exit_m) return;
    const kind = g && position_m === g.home_m ? "home" : g && position_m === g.exit_m ? "advanced_starter" : "automatic";
    const name = kind === "home" ? "S1" : kind === "advanced_starter" ? "AS" : `A${index}`;
    out.push({ name, position_m, kind, index });
  });
  return out;
}

export function fromReport(r: RunReport): Dataset {
  return {
    mode: "replay",
    section: r.section,
    station: r.section.station,
    signals: buildSignals(r.section, r.signals_m),
    routes: r.routes ?? [],
    dt_s: r.dt_s,
    trains: r.trains,
    frames: r.frames,
    events: r.events,
    end_s: r.end_time_s,
    stats: {
      spads: r.spads,
      max_block_occupancy: r.max_block_occupancy,
      route_conflicts: r.route_conflicts,
      station_overlaps: r.station_overlaps,
      checksum: r.checksum,
    },
    seed: null,
  };
}

export function fromLayout(l: LiveLayout, first: LiveState): Dataset {
  const d: Dataset = {
    mode: "live",
    section: l.section,
    station: l.section.station,
    signals: buildSignals(l.section, l.signals_m),
    routes: l.routes,
    dt_s: l.dt_s,
    trains: l.trains,
    frames: [],
    events: [],
    end_s: 0,
    stats: first.stats,
    seed: l.seed,
  };
  applyState(d, first);
  return d;
}

/** Merges a live answer into the dataset. */
export function applyState(d: Dataset, s: LiveState): void {
  s.frames.forEach((f, i) => {
    d.frames[s.frames_from + i] = f;
  });
  // Drop any gap so the array stays dense.
  d.frames.length = Math.min(d.frames.length, s.frames_from + s.frames.length);
  d.events.push(...s.events);
  d.trains = s.trains;
  d.stats = s.stats;
  d.end_s = s.time_s;
}

// ---- Sampling --------------------------------------------------------------

export function toSample(f: Frame): Sample {
  return { time_s: f.time_s, trains: f.trains, aspects: f.aspects, station: f.station, holds: f.holds ?? [] };
}

/** Blends two frames: trains move smoothly, everything else is from `a`. */
export function blend(a: Frame, b: Frame, alpha: number): Sample {
  const next = new Map(b.trains.map((t) => [t.number, t]));
  const span = b.time_s - a.time_s;
  const trains = a.trains.map((p) => {
    const q = next.get(p.number);
    if (!q) {
      // Left the section: carry on at its last speed.
      const d = (p.speed_kmh / 3.6) * span * alpha;
      return { ...p, front_m: p.front_m + d, rear_m: p.rear_m + d };
    }
    const mix = (x: number, y: number) => x + (y - x) * alpha;
    return {
      ...p,
      front_m: mix(p.front_m, q.front_m),
      rear_m: mix(p.rear_m, q.rear_m),
      speed_kmh: mix(p.speed_kmh, q.speed_kmh),
      delay_s: mix(p.delay_s, q.delay_s),
    };
  });
  return {
    time_s: a.time_s + span * alpha,
    trains,
    aspects: a.aspects,
    station: a.station,
    holds: a.holds ?? [],
  };
}

/** Index of the last frame at or before time `t`. */
export function frameIndexAt(frames: Frame[], t: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].time_s <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function sampleAt(frames: Frame[], t: number): Sample {
  if (frames.length === 0) return { time_s: 0, trains: [], aspects: [], station: null, holds: [] };
  const i = frameIndexAt(frames, t);
  const a = frames[i];
  const b = frames[i + 1];
  if (!b || t <= a.time_s) return toSample(a);
  return blend(a, b, (t - a.time_s) / (b.time_s - a.time_s));
}

// ---- Derived facts ------------------------------------------------------------

export type TrainState = "scheduled" | "running" | "waiting_at_signal" | "halted_in_loop" | "held" | "cleared";

export function stateOf(sum: TrainSummary, time_s: number, pos: { status: string } | undefined): TrainState {
  if (sum.arrived_s !== null && sum.arrived_s <= time_s) return "cleared";
  if (!pos) return "scheduled";
  return pos.status as TrainState;
}

/** The next signal ahead of a train and how far away it is. */
export function nextSignal(d: Dataset, front_m: number): { name: string; position_m: number } | null {
  const g = d.station;
  let best: { name: string; position_m: number } | null = null;
  const consider = (name: string, position_m: number) => {
    if (position_m > front_m && (!best || position_m < best.position_m)) best = { name, position_m };
  };
  for (const s of d.signals) consider(s.name, s.position_m);
  if (g) consider("S3/S4", g.starter_m);
  return best;
}

export function aspectAt(sample: Sample, index: number): Aspect {
  return sample.aspects[index] ?? "Green";
}

export function eventsBefore(events: LogEvent[], t: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].time_s <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
