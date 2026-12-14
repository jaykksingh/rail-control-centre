// The JSON written by `rcc demo` and served by `rcc serve`.

export type Aspect = "Red" | "Yellow" | "DoubleYellow" | "Green";
export type TrainClass = "PremiumExpress" | "Suburban" | "MailExpress" | "Passenger" | "Freight";
export type TrainStatus = "running" | "waiting_at_signal" | "halted_in_loop" | "held";

export interface Station {
  code: string;
  name: string;
  position_m: number;
}

export interface TrainPosition {
  number: number;
  front_m: number;
  rear_m: number;
  speed_kmh: number;
  status: TrainStatus;
  delay_s: number;
}

export interface SectionExtent {
  name: string;
  from_m: number;
  to_m: number;
}

export interface StationGeometry {
  code: string;
  home_m: number;
  starter_m: number;
  exit_m: number;
  sections: SectionExtent[];
}

export interface PointState {
  name: string;
  position: "Normal" | "Reverse";
}

export interface StationFrame {
  routes: string[];
  holders: { route: string; train: number | null }[];
  locked_sections: { section: string; route: string }[];
  points: PointState[];
  signals: { name: string; clear: boolean }[];
  occupied: string[];
}

export interface HoldInfo {
  train: number;
  signal: string;
  position_m: number;
}

export type EventKind =
  | "route_set"
  | "route_refused"
  | "route_released"
  | "points_moved"
  | "route_cancelled"
  | "train_held"
  | "train_released";

export interface LogEvent {
  time_s: number;
  kind: EventKind;
  train: number | null;
  subject: string;
  detail: string;
}

export interface Frame {
  time_s: number;
  trains: TrainPosition[];
  aspects: Aspect[];
  station: StationFrame | null;
  holds?: HoldInfo[];
}

export interface TrainSummary {
  number: number;
  class: TrainClass;
  depart_s: number;
  entered_s: number | null;
  arrived_s: number | null;
}

export interface RouteInfo {
  id: string;
  signal: string;
  sections: string[];
  overlap: string[];
  points: PointState[];
}

export interface SectionConfig {
  length_m: number;
  block_length_m: number;
  stations: Station[];
  station: StationGeometry | null;
}

export interface RunReport {
  section: SectionConfig;
  signals_m: number[];
  routes: RouteInfo[];
  dt_s: number;
  end_time_s: number;
  trains: TrainSummary[];
  frames: Frame[];
  checksum: string;
  spads: number;
  max_block_occupancy: number;
  events: LogEvent[];
  route_conflicts: number;
  station_overlaps: number;
}

export interface Stats {
  spads: number;
  max_block_occupancy: number;
  route_conflicts: number;
  station_overlaps: number;
  checksum: string;
}

export interface LiveLayout {
  section: SectionConfig;
  signals_m: number[];
  routes: RouteInfo[];
  trains: TrainSummary[];
  dt_s: number;
  clock_start_s: number;
  seed: number;
}

export interface LiveState {
  mode: "live";
  time_s: number;
  speed: number;
  paused: boolean;
  finished: boolean;
  frame: Frame;
  frames_from: number;
  frames: Frame[];
  frames_total: number;
  events: LogEvent[];
  cursor: number;
  trains: TrainSummary[];
  stats: Stats & { routes_set: number; routes_refused: number };
}

export interface Outcome {
  ok: boolean;
  decision: string;
  message: string;
  points_moved?: string[];
}

/** One instant of the section, ready to draw: positions are interpolated. */
export interface Sample {
  time_s: number;
  trains: TrainPosition[];
  aspects: Aspect[];
  station: StationFrame | null;
  holds: HoldInfo[];
}

export type ViewId = "overview" | "mimic" | "station" | "chart" | "trains" | "log";
