# Roadmap

## What exists now

- Cargo workspace (`rcc-core`, `rcc-interlocking`, `rcc-sim`, `rcc-cli`), CI
  (format, lint, tests, demo run, web build) and 56 tests.
- Four-aspect colour-light aspects, constant-deceleration braking, seeded RNG,
  FNV-1a checksums.
- Route-setting interlocking: conflicting-route locking, overlaps, point
  locking, signal replacement and sectional release, on a hand-written
  single-line crossing-station layout.
- Automatic-block simulator for one running line (30 km, five train classes)
  with replay frames, driven at the station KSP by the interlocking: routes are
  set, locked, refused and released, and every event is logged.
- Operator commands in the simulator: request a route, cancel a route, hold a
  train at its next signal, release it. The interlocking decides; refusals are
  logged with the reason.
- `rcc demo` and `rcc log` commands; the operator log is also in the replay.
- `rcc serve`: the simulation running live at an adjustable speed behind a
  small standard-library HTTP server, with a JSON API (state, layout, route,
  cancel, hold, release, speed, pause) and the built web app.
- Web app: a single-screen control-room application with an overview, a section
  mimic (SVG panel with pan and zoom), a station panel for KSP, a control chart,
  a train table and an operator log. It replays `sample-run.json`, or, when the
  server is running, shows the live run and offers the operator controls.

Known limits: only the up direction runs through the station, points stay
locked until a whole route releases, there is no approach locking or flank
protection, and the station layout is written by hand. The live server is for
one local operator (it listens on 127.0.0.1, keeps its state in memory and has
no log-in).

## Next phase: track graph, control tables and a first checker

Scope:

- A track graph format (nodes, track sections, points, signals, chainage) and
  three reference layouts: the crossing station, a double-line station with
  loops, and a simple junction.
- A control-table generator that derives routes, overlaps and conflicts from
  the graph, checked against hand-written tables for the three layouts.
- An explicit-state breadth-first checker over occupancy, route requests and
  releases, with counterexample traces, proving the crossing station safe for
  a stated number of trains.
- A first set of mutation operators on the control table, with a first batch
  of 20 mutants.

Done when:

1. The generated control table equals the hand-written table on all three
   reference layouts.
2. The checker finds no unsafe state on the crossing station and reports the
   train bound it proved.
3. All 20 mutants are caught, each with a counterexample trace.
4. The existing checks still hold: same seed gives the same checksum, zero
   signals passed at danger, zero conflicting routes.
