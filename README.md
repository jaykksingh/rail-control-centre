# Rail Control Centre

A railway control centre in the style of Indian Railways operation:
colour-light signalling, route-setting interlocking, block working and a
section controller's time-distance control chart, simulated deterministically
and viewed in the browser.

It is an independent learning project, not affiliated with Indian Railways.
Station names and codes are fictional.

## What works today

- **Signalling:** four-aspect colour-light aspects (R, Y, YY, G) that follow
  block occupancy.
- **Interlocking:** route setting with conflicting-route locking, overlaps,
  point locking, signal replacement and sectional release, tested on a
  single-line crossing station.
- **Simulator:** trains of five classes (premium express, suburban EMU,
  mail/express, passenger, goods) run through a 30 km automatic-block section.
  Every train stays on a braking curve that ends before the next red signal.
  Same seed, same checksum.
- **Web viewer:** control chart, step-through section view with live signal
  aspects, and a train table.

See [docs/DESIGN.md](docs/DESIGN.md) for the railway model and
[docs/ROADMAP.md](docs/ROADMAP.md) for the plan and the "done when" targets.

## Quick start

You need Rust (stable) and Node 22 or later.

```sh
# Tests: aspects, braking, interlocking and simulator safety
cargo test --workspace

# Run the demo section and write the replay for the viewer
cargo run -p rcc-cli -- demo --seed 42 --trains 12 --out web/public/sample-run.json

# Open the viewer at http://localhost:5173
cd web
npm install
npm run dev
```

`rcc demo` prints a summary line: trains through, minutes simulated, signals
passed at danger (always 0), the most trains seen in one block section
(always at most 1) and the run checksum.

## Layout

```
crates/rcc-core          units, train classes, aspects, braking, RNG, checksums
crates/rcc-interlocking  routes, locking, conflict table, sample layouts
crates/rcc-sim           fixed-step simulator and demo scenario
crates/rcc-cli           the `rcc` command
web/                     TypeScript viewer (Vite)
docs/                    design and roadmap
```

## License

MIT. See [LICENSE](LICENSE).
