# Roadmap

## Done when

1. The model checker finds no unsafe state on 50 generated station layouts, and
   catches all 100 deliberately bugged interlockings.
2. 500 trains on a 200-station network (double and single line) run a
   simulated day with zero conflicts and zero SPADs, in under 5 minutes.
3. Braking distances match `v² / 2b` within 0.5% for every train class.
4. The same seed replays to an identical checksum.
5. On small instances, the timetable solver agrees with OR-Tools (from pip,
   used only as a checker) on whether a valid timetable exists.

## Sessions

### 0. Basic setup (done)

- Cargo workspace (`rcc-core`, `rcc-interlocking`, `rcc-sim`, `rcc-cli`) and CI
  (format, lint, tests, demo run, web build).
- Four-aspect MACLS aspects, constant-deceleration braking, seeded RNG,
  FNV-1a checksums.
- Route-setting interlocking for a single-line crossing station.
- Automatic-block simulator for one running line, with replay frames.
- Web viewer: control chart, step-through section view, train table.

### 1. Track model and layout generator

- Graph model: nodes, track sections, points, signals, stations, kilometre
  chainage.
- Generators for B-class stations, junctions, double and single line, and
  whole networks up to 200 stations.
- Browser track editor that loads and saves the same JSON.

### 2. Interlocking, complete

- Routes generated from the layout: Home, Starter, Advanced Starter,
  calling-on and shunt.
- Overlaps, approach locking with timed release, flank protection, point
  detection.
- Interlocked level-crossing gates.
- Absolute block working with Line Clear between stations.

### 3. Model checker

- Exhaustive state-space search over occupancy, route requests and releases
  on small layouts.
- Safety properties: no two trains given conflicting routes, no points moved
  under a train, no signal clear onto an occupied section.
- 100 mutated interlockings (dropped locks, wrong overlaps, missing flank
  protection), every one caught with a counterexample trace.

### 4. Physics and network simulator

- Station dwell times, speed restrictions and gradients.
- A full-network simulator with Kavach-style automatic train protection.
- Replays to file, with checksums at every station passage.

### 5. Timetable and dispatcher

- WTT solver: paths, headways, crossings and precedences on single line.
- Live dispatcher: re-plans after a delay using train priority, and tracks how
  far the delay spreads.
- Python cross-check with OR-Tools on small instances.

### 6. Control board and benchmarks

- WebSocket server; live control board with route setting from the panel.
- Control chart showing booked against actual paths.
- Benchmark dashboard: run time, trains per hour, delay minutes.
