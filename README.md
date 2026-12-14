# Rail Control Centre

A railway control centre in the style of Indian Railways operation:
colour-light signalling, a route-setting interlocking at a station, block
working and a section controller's time-distance control chart, simulated
deterministically and viewed in the browser.

It is an independent learning project, not affiliated with Indian Railways.
Station names and codes are fictional.

## What works today

One command runs a 30 km section with 12 trains of five classes. At Kesarpur
(KSP) every train must be given routes by the interlocking to pass the home
and starter signals. A request that conflicts with a route already set is
refused, logged, and holds the train at the signal.

- **Signalling:** four-aspect colour-light aspects (R, Y, YY, G) that follow
  block occupancy, with automatic signals every 1.2 km.
- **Interlocking drives the simulation:** routes are set, locked and released
  by `rcc-interlocking` on a single-line crossing-station layout (main line,
  loop line, two sets of points). Passenger and goods trains take the loop and
  halt there; the others run through on the main line.
- **Operator log:** every route set, refusal, release and points movement,
  printed by `rcc log` and carried in the replay JSON.
- **Safety checks in every run:** signals passed at danger (always 0), most
  trains in one block (at most 1), conflicting routes set together (always 0),
  and track sections holding two trains (always 0). Every train stays on a
  braking curve that ends before the next red signal.
- **Deterministic:** same seed, same checksum.
- **Web viewer:** control chart, step-through section view with live signal
  aspects, a station panel (routes, points, signals and the operator log at the
  selected moment) and a train table.

![The viewer](docs/screenshots/viewer.png)

Not built yet: approach locking, flank protection, point detection,
down-direction train movements through the station, a model checker and a
timetable solver. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Try it (about 5 minutes)

You need Rust (stable) and Node 22 or later.

```sh
# 1. Tests (34 pass in a few seconds)
cargo test --workspace

# 2. Run the section and write the replay for the viewer
cargo run -p rcc-cli -- demo --seed 42 --trains 12 --out web/public/sample-run.json
# seed 42: 12/12 trains through in 77.9 min, SPADs 0, max trains per block 1,
#   routes set 24, refused 12, conflicting routes set together 0,
#   checksum e1fe0df646b8f158

# 3. Print the station operator log
cargo run -p rcc-cli -- log --seed 42 --trains 12

# 4. Open the viewer at http://localhost:5173
cd web
npm install
npm run dev
```

`npm run build` makes a static build in `web/dist` (`npx vite preview` serves
it at http://localhost:4173). `web/public/sample-run.json` is already
committed, so the viewer works before step 2.

Start of the operator log for seed 42 (time is the 24-hour clock; the run
starts at 06:00):

```
06:04:26  KSP  route S1-LOOP set and locked for train 51182 (Passenger / MEMU)
06:04:26  KSP  points 101 moved to reverse for route S1-LOOP
06:09:50  KSP  route S4-EAST set and locked for train 51182 (Passenger / MEMU)
06:09:50  KSP  points 102 moved to reverse for route S4-EAST
06:10:30  KSP  route S1-LOOP released, train 51182 clear
06:10:54  KSP  route S4-EAST released, train 51182 clear
06:11:12  KSP  route S1-LOOP set and locked for train 80377 (Goods)
06:14:22  KSP  route S1-MAIN refused for train 12834 (Premium express): points 101 are locked by route S1-LOOP
06:17:48  KSP  route S4-EAST set and locked for train 80377 (Goods)
06:19:26  KSP  route S1-LOOP released, train 80377 clear
06:19:26  KSP  route S1-MAIN set and locked for train 12834 (Premium express)
```

The express is refused because the goods train's loop route still holds the
points. It waits at the home signal until the route releases. `rcc demo`
prints the summary line shown in step 2; `rcc help` lists the options. Other
seeds: `--seed 1` gives checksum `824d1211b7603257`, `--seed 7` gives
`0326add7e78d17dc`.

## Tests

34 tests: aspects, braking curves, RNG and checksums (16), interlocking route
setting and the conflict table (8), and the simulator (10). The simulator tests
run several seeds, including busy ones, and check that:

- no two conflicting routes are ever set together, both from the operator log
  and in every replay frame;
- no signal is passed at danger, no block holds two trains, no station track
  section holds two trains;
- a refused route holds a train at the signal;
- the same seed gives the same checksum, and a lone train matches its
  analytic run time.

## Layout

```
crates/rcc-core          units, train classes, aspects, braking, RNG, checksums
crates/rcc-interlocking  routes, locking, conflict table, sample layouts
crates/rcc-sim           fixed-step simulator, station control, demo scenario
crates/rcc-cli           the `rcc` command (demo, log)
web/                     TypeScript viewer (Vite)
docs/                    design and roadmap
```

See [docs/DESIGN.md](docs/DESIGN.md) for the railway model.

## License

MIT. See [LICENSE](LICENSE).
