# Design

Rail Control Centre models railway operation the way it works on Indian
Railways: absolute and automatic block working, colour-light signalling,
route-setting interlocking, crossings and precedences on single lines, and a
section controller managing it all on a time-distance control chart.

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

Organisationally, a section belongs to a division; one section controller works
a stretch of line. The model has one controller per generated section.

## 2. Block working

**Absolute Block System.** Between two stations only one train may be in the
block section at a time. The station in rear may send a train only after the
station in advance has given *Line Clear*. On single line, Line Clear is given
for one direction at a time, which is what makes crossings necessary.

**Automatic Block Signalling.** On busy double-line routes, the line between
stations is cut into short automatic block sections, each guarded by an
automatic stop signal that clears by itself as trains move on. The demo
section uses this, with signals every 1.2 km.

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

Built now (`rcc-interlocking`): route setting, conflicting-route locking,
overlaps, point locking, signal replacement, sectional release, and a conflict
table that is checked against route setting.

Planned (session 2): approach locking with a timed cancellation, flank
protection, point detection, calling-on and shunt routes, and interlocked
level-crossing gates (the gate must be closed and locked before the protecting
signal can clear).

## 5. Station classes

The general rules group stations into classes (A, B, C and others) that decide
when Line Clear may be given. Class B, the most common, is the first one
modelled. Others are added as configuration of the same interlocking.

## 6. Trains

| Class | Priority | Max speed | Accel | Service brake | Length |
| --- | --- | --- | --- | --- | --- |
| Premium express (Rajdhani, Shatabdi or Vande Bharat style) | 1 | 130 km/h | 0.40 m/s² | 0.60 m/s² | 550 m |
| Suburban EMU | 2 | 100 km/h | 0.80 m/s² | 0.80 m/s² | 250 m |
| Mail / Express | 3 | 110 km/h | 0.30 m/s² | 0.50 m/s² | 600 m |
| Passenger / MEMU | 4 | 100 km/h | 0.50 m/s² | 0.60 m/s² | 400 m |
| Goods | 5 | 75 km/h | 0.15 m/s² | 0.30 m/s² | 700 m |

These are illustrative values, not official figures. Braking is constant
deceleration: stopping distance is `v² / 2b`.

## 7. Dispatching

The section controller's tools, and what each becomes in the model:

- **Working timetable (WTT):** the booked path of every train, including goods
  paths. This is the input to the timetable solver.
- **Control chart:** time across, distance up, one line per train. The main
  screen of the web UI.
- **Crossing:** on single line, one train waits in a loop while the opposing
  train passes on the main line.
- **Precedence:** a faster train overtakes a slower one that is held in a loop.
- **Punctuality:** delay in minutes against the WTT at each station, and how
  far a delay spreads to other trains.

## 8. Train protection

A later session adds an onboard automatic train protection layer modelled on
Kavach-style systems: each train knows its movement authority and braking
curve, and the system brakes automatically before a red signal or an
over-speed. The simulator already keeps every train on a braking curve that
ends before the first red signal, and counts any signal passed at danger
(SPAD). The required count is zero.

## 9. Architecture

```
crates/
  rcc-core          units, train classes, aspects, braking, seeded RNG, checksums
  rcc-interlocking  routes, locking, conflict table, sample layouts
  rcc-sim           fixed-step simulator, replay frames, demo section and timetable
  rcc-cli           `rcc` binary: runs scenarios, writes replays as JSON
web/                TypeScript viewer: control chart, section view, train table
docs/               this design and the roadmap
```

Planned additions: `rcc-checker` (exhaustive model checker), `rcc-timetable`
(solver and dispatcher), `rcc-server` (WebSocket server for the live board),
and `tools/` (Python cross-checks with OR-Tools).

### Determinism rules

- A fixed time step (0.5 s). Time is derived from an integer step count.
- One seeded generator (SplitMix64); no wall-clock time or thread timing
  affects results.
- Ordered maps (`BTreeMap`/`BTreeSet`) wherever iteration order matters.
- Every step's train positions and speeds feed an FNV-1a checksum. Same seed,
  same checksum.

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
