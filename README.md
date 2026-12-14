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
- **Control-room app:** a full-window single-screen web app in a dark theme
  with Indian Railways colour-light aspects. A top bar with the simulated clock,
  play/pause, step, 1x/5x/20x/60x speed and a timeline scrubber; views for the
  overview, the section mimic, the station panel, the control chart, the trains
  and the operator log; a status strip with signals passed at danger, conflicts,
  trains running, routes set and refused, and the checksum. Space plays and
  pauses, the arrow keys step, 1 to 6 switch views.
- **Section mimic:** the whole 30 km section as an SVG panel: track in block
  sections that light red when occupied, platforms, four-lamp block signals
  showing their aspect, routes and points at KSP, and train tags that glide
  between frames. Scroll to zoom, drag to pan, with a zoomed inset of KSP.
- **Station panel:** main and loop lines, points 101 and 102, signals S1 to S6,
  six track circuits and the eight routes, with the train that holds each route.
- **Live mode:** `rcc serve` runs the simulator against the clock behind a small
  HTTP server (standard library only). The browser asks and the interlocking
  decides: click a signal at KSP to set a route (a conflicting request is
  refused with the reason), click a set route to cancel it, click a train to
  hold it at its next signal, which keeps that signal at red, or release it.
  Without the server the same app replays `sample-run.json` and the operator
  controls are hidden.

![The overview](docs/screenshots/overview.png)

![The section mimic during playback](docs/screenshots/section-mimic.png)

![Station KSP with a route set](docs/screenshots/station-ksp.png)

More screenshots: [control chart](docs/screenshots/control-chart.png),
[trains](docs/screenshots/trains.png), [operator log](docs/screenshots/log.png),
[live operator menu](docs/screenshots/operator-menu.png).

Not built yet: approach locking, flank protection, point detection,
down-direction train movements through the station, a model checker and a
timetable solver. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Try it (about 5 minutes)

You need Rust (stable) and Node 22 or later.

```sh
# 1. Tests (56 pass in a few seconds)
cargo test --workspace

# 2. Run the section and write the replay for the viewer
cargo run -p rcc-cli -- demo --seed 42 --trains 12 --out web/public/sample-run.json
# seed 42: 12/12 trains through in 77.9 min, SPADs 0, max trains per block 1,
#   routes set 24, refused 12, conflicting routes set together 0,
#   checksum e1fe0df646b8f158

# 3. Print the station operator log
cargo run -p rcc-cli -- log --seed 42 --trains 12

# 4. Build the app and run it live at http://localhost:8080
(cd web && npm install && npm run build)
cargo run -p rcc-cli -- serve --port 8080 --seed 42 --trains 12 --speed 10
```

`rcc serve` binds to 127.0.0.1 only. `--speed` is simulated seconds per real
second at the start; the top bar changes it while the run goes on. If you
start it from another directory, pass `--web PATH/TO/web/dist`.

**Replay only (no server).** `cd web && npm run dev` serves the app at
http://localhost:5173, and `npm run build` then `npx vite preview` at
http://localhost:4173. With no live server behind them the app replays
`web/public/sample-run.json` and hides the operator controls. If `rcc serve`
is running on port 8080, the dev server forwards `/api` to it and the same
page switches to live mode. Links such as `#station` or `#trains` open a view.

**The API,** for example with curl against the running server:

```sh
curl -s localhost:8080/api/state | head -c 300        # frame, new events, stats
curl -s localhost:8080/api/layout | head -c 300       # section, signals, routes, timetable
curl -s -X POST localhost:8080/api/route  -d '{"route":"S1-LOOP"}'
# {"ok":true,"decision":"set","message":"route S1-LOOP set and locked",
#  "points_moved":["points 101 moved to reverse for route S1-LOOP"]}
curl -s -X POST localhost:8080/api/route  -d '{"route":"S1-MAIN"}'
# {"ok":false,"decision":"refused","message":"track section P1 is locked by route S1-LOOP"}
curl -s -X POST localhost:8080/api/cancel -d '{"route":"S1-LOOP"}'
curl -s -X POST localhost:8080/api/hold    -d '{"train":12834}'   # hold at its next signal
curl -s -X POST localhost:8080/api/release -d '{"train":12834}'
curl -s -X POST localhost:8080/api/speed   -d '{"multiplier":20}'
curl -s -X POST localhost:8080/api/pause   -d '{"paused":true}'
```

`/api/state?cursor=N&frames=M` returns only the log entries and replay frames
after those counts. A request that the interlocking refuses is a normal answer
(`"ok": false`, with the reason), and it is written to the operator log. A route
can be cancelled only before its train passes the entry signal, and a train can
be held only at a signal it can still stop at.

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

56 tests: aspects, braking curves, RNG and checksums (16), interlocking route
setting and the conflict table (8), the simulator and its operator commands
(23) and the server (9). The simulator tests run several seeds, including busy
ones, and check that:

- no two conflicting routes are ever set together, both from the operator log
  and in every replay frame;
- no signal is passed at danger, no block holds two trains, no station track
  section holds two trains;
- a refused route holds a train at the signal;
- the same seed gives the same checksum, and a lone train matches its
  analytic run time;
- a live run that nobody touches reaches the same checksum as the batch run;
- a manual request that conflicts with a route already set is refused with a
  reason, cancelling frees it, and a cancelled route cannot be taken back once
  its train has passed the signal;
- a held train stops short of its signal, which stays at red, and runs on when
  released, at a station signal and at a block signal.

The server tests cover request parsing (query strings, bodies, malformed and
oversized requests, paths that try to leave the web directory) and the JSON
API, including a refused conflicting route.

## Layout

```
crates/rcc-core          units, train classes, aspects, braking, RNG, checksums
crates/rcc-interlocking  routes, locking, conflict table, sample layouts
crates/rcc-sim           fixed-step simulator, station control, operator commands,
                         live stepping, demo scenario
crates/rcc-cli           the `rcc` command (demo, log, serve) and its HTTP server
web/                     TypeScript control-room app (Vite, no framework)
docs/                    design, roadmap and screenshots
```

See [docs/DESIGN.md](docs/DESIGN.md) for the railway model.

## License

MIT. See [LICENSE](LICENSE).
