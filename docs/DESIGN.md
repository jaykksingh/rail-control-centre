# Design

Rail Control Centre models railway operation the way it works on Indian
Railways: automatic block working, colour-light signalling and route-setting
interlocking at a station, shown on a time-distance control chart.

It is an independent simulation for learning and testing. It is not affiliated
with, endorsed by or derived from Indian Railways or any of its systems, and it
is not a rule book. Station names and codes are fictional. Where this document
describes Indian practice, it is a simplified model of it.

## 1. Network model

| Concept | In the model |
| --- | --- |
| Gauge | Broad gauge, 1676 mm (the only gauge generated). |
| Lines | Double line (one running line per direction) and single line (both directions on one track). |
| Stations | Main line plus one or more loop lines, joined by points; each station has a short code (e.g. `KSP`). |
| Chainage | Every position is a kilometre value along the line, as on kilometre posts. |
| Block section | Track between two stop signals in which only one train may be at a time. |
| Track circuits / axle counters | Each track section reports occupied or clear. |
| Train numbers | Five-digit numbers; ranges in the demo are illustrative. |

## 2. Block working

**Absolute Block System.** Between two stations only one train may be in the
block section at a time. The station in rear may send a train only after the
station in advance has given *Line Clear*. This is background only: the
simulator does not model Line Clear yet.

**Automatic Block Signalling.** On busy double-line routes, the line between
stations is cut into short automatic block sections, each guarded by an
automatic stop signal that clears by itself as trains move on. The demo
section uses this, with signals every 1.2 km. Inside the station the block
rule is replaced by routes (section 4).

## 3. Signals

Four-aspect multiple-aspect colour-light signalling (MACLS):

| Aspect | Code | Meaning |
| --- | --- | --- |
| Red | R | Stop. |
| Yellow | Y | Proceed, be prepared to stop at the next stop signal. |
| Double yellow | YY | Proceed, be prepared to pass the next signal at restricted speed. |
| Green | G | Proceed. |

An automatic signal shows Red when the block ahead is occupied, Yellow when
one block is clear, Double Yellow when two are clear, and Green otherwise.
This is `Aspect::from_clear_blocks` in `rcc-core`.

Station signals, in the order a train meets them:

| Signal | Role |
| --- | --- |
| Distant | Permissive warning signal ahead of the Home; never shows Red. |
| Inner distant | Extra warning signal where braking distance needs it. |
| Home | First stop signal of the station; admits trains to the main or a loop line. |
| Calling-on | Below the Home; lets a train that has stopped draw ahead onto an occupied line at slow speed. |
| Starter (main / loop) | Stop signal at the end of each line in the station. |
| Advanced starter | Last stop signal of the station; the block section begins beyond it. |
| Shunt signal | Position-light signal for shunting moves. |
| Route indicator | Junction-type lights above a stop signal showing a diverging route. |

## 4. Interlocking

The model follows an Electronic Interlocking (EI) worked from a control panel.
A route runs from an entry signal to the next stop signal. To set a route, the
interlocking must prove:

1. every track section on the route is clear;
2. the overlap beyond the exit signal is clear (a configurable distance;
   180 m is a common figure for colour-light territory);
3. no conflicting route is set (no shared section, no points needed in the
   other lie);
4. every set of points is either free to move or already lies correctly.

Setting the route moves and locks the points and locks every section. The
entry signal clears only while all of that still holds, and goes back to red as
soon as the train enters the route. Sections are released one by one as the
train clears them, then the overlap and points (sectional route release).

Built (`rcc-interlocking`): route setting, conflicting-route locking,
overlaps, point locking, signal replacement, sectional release, and a conflict
table that is checked against route setting. Points stay locked until the whole
route is released (a conservative simplification).
Not built: approach locking, flank protection, point detection, calling-on and
shunt routes, level-crossing gates.

### In the simulator

The demo station Kesarpur (KSP) is worked by this interlocking, using the
single-line crossing-station layout (`layouts::crossing_station`). Only the up
direction is run, so routes S1 (home), S3 and S4 (starters) are used and the
down-direction routes are not.

```
 home S1                                           starters S3 (main), S4 (loop)
   |                                                   |
 ==P1==(101)=============== MAIN  ====================(102)==P2==EA==>
          \                                           /
           \=============== LOOP  ===================/
```

- A train needs a receiving route (S1-MAIN or S1-LOOP) to pass the home
  signal and a despatching route (S3-EAST or S4-EAST) to pass the starter.
  Without one it brakes to a stop 10 m short of the signal.
- Only the train at the head of the queue within 3 km of the home signal may
  ask for a receiving route, so a train stuck behind another cannot lock the
  station. Requests are served in order of train priority.
- Passenger and goods trains want the loop and halt at the starter for 120 s;
  if the loop is refused they are offered the main line and run through.
  Other classes run through on the main line.
- Sections occupied by trains feed `set_occupied`; routes release as the tail
  clears each section. Every refusal, route set, release and points move is
  recorded as an event in the replay.
- The automatic block rule is switched off between the home and the advanced
  starter (two blocks at KSP); the routes and track sections stand in for it.
- Every step the simulator checks that no two set routes conflict and that no
  station track section holds two trains. Both counts must be zero.

## 5. Trains

| Class | Priority | Max speed | Accel | Service brake | Length |
| --- | --- | --- | --- | --- | --- |
| Premium express (Rajdhani, Shatabdi or Vande Bharat style) | 1 | 130 km/h | 0.40 m/s² | 0.60 m/s² | 550 m |
| Suburban EMU | 2 | 100 km/h | 0.80 m/s² | 0.80 m/s² | 250 m |
| Mail / Express | 3 | 110 km/h | 0.30 m/s² | 0.50 m/s² | 600 m |
| Passenger / MEMU | 4 | 100 km/h | 0.50 m/s² | 0.60 m/s² | 400 m |
| Goods | 5 | 75 km/h | 0.15 m/s² | 0.30 m/s² | 700 m |

These are illustrative values, not official figures. Braking is constant
deceleration: stopping distance is `v² / 2b`.

Every train stays on a braking curve that ends before the first red signal
(block or station) ahead, and the simulator counts any signal passed at danger
(SPAD). The count must be zero.

## 6. Architecture

```
crates/
  rcc-core          units, train classes, aspects, braking, seeded RNG, checksums
  rcc-interlocking  routes, locking, conflict table, sample layouts
  rcc-sim           fixed-step simulator, station control, operator commands, live stepping, demo section
  rcc-cli           `rcc` binary: writes replays as JSON, prints the operator log, serves the live app
web/                TypeScript control-room app: overview, section mimic, station panel, control chart, trains, log
docs/               this design, the roadmap and screenshots
```

### Determinism rules

- A fixed time step (0.5 s). Time is derived from an integer step count.
- One seeded generator (SplitMix64); no wall-clock time or thread timing
  affects results.
- Ordered maps (`BTreeMap`/`BTreeSet`) wherever iteration order matters.
- Every step's train positions and speeds feed an FNV-1a checksum. Same seed,
  same checksum.

### Live mode and the operator API

`rcc serve` wraps the same simulator in `rcc_sim::live::LiveSim`. It reads no
clock: the server thread passes the real time that has passed, and the
simulation advances by that much times the speed, in whole 0.5 s steps. A run
that nobody touches therefore ends on the same checksum as `rcc demo`.

The browser only displays and requests. Operator commands go through the same
interlocking as the trains' own requests:

| Call | Meaning |
| --- | --- |
| `GET /api/state?cursor=N&frames=M` | The current frame, replay frames after `M`, log entries after `N`, train summaries and the safety counters. |
| `GET /api/layout` | Section, signals, the eight routes with their sections and points, class table and timetable. |
| `POST /api/route {"route": id}` | Ask for a route. Set (points move and lock) or refused, with the interlocking's reason. A route set with no train is taken up by the next train that asks for that entry signal. |
| `POST /api/cancel {"route": id}` | Cancel a set route. Allowed only while its train has not passed the entry signal and can still stop; that train is then held at the signal. |
| `POST /api/hold {"train": n}` | Stop the train at the nearest signal it can still stop at. At a block signal the operator hold counts as an occupied block, so the signals behind step down; at a station signal no route is requested for the train. |
| `POST /api/release {"train": n}` | Let a held train go on. |
| `POST /api/speed {"multiplier": x}`, `POST /api/pause {"paused": b}`, `POST /api/restart` | Clock control (0.1 to 600 times real time). |

A refusal is a normal answer (`"ok": false`) and is written to the operator
log; malformed requests get 400. The server listens on 127.0.0.1, answers one
request per connection, and serves `web/dist` for everything else.

## Glossary

| Term | Meaning |
| --- | --- |
| Aspect | What a signal shows (R, Y, YY, G). |
| Block section | Track that may hold only one train at a time. |
| Line Clear | Permission from the station in advance to send a train into the block section. |
| Loop line | A line alongside the main line in a station, used for crossings and precedences. |
| MACLS | Multiple-aspect colour-light signalling. |
| Overlap | Distance beyond a stop signal kept clear in case a train overruns it. |
| Points | Movable rails that switch a train between lines; lie Normal or Reverse. |
| SPAD | Signal passed at danger. |
| WTT | Working timetable. |
