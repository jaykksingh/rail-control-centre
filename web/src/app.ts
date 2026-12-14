import { applyState, blend, fromLayout, fromReport, sampleAt, toSample, type Dataset } from "./data";
import { showMenu, toast, type MenuItem } from "./ui";
import type { Frame, LiveLayout, LiveState, Outcome, RunReport, Sample, ViewId } from "./types";
import { clamp } from "./util";

export const SPEEDS = [1, 5, 20, 60] as const;
const POLL_MS = 250;
/** The live picture is drawn this far behind the newest answer so it can glide. */
const LIVE_LAG_MS = 300;
/** Spacing of recorded frames, in simulated seconds. */
export const FRAME_STEP_S = 10;

interface Snap {
  wall: number;
  frame: Frame;
}

export type Listener = () => void;

/** State shared by every view: the data, the playhead, the selection. */
export class App {
  data!: Dataset;
  view: ViewId = "overview";
  /** The time on show, simulated seconds. */
  time = 0;
  /** Replay: playing. Live: reviewing history and playing it back. */
  playing = true;
  speed = 20;
  /** Live only: showing the newest state rather than reviewing history. */
  following = true;
  /** Live only: the server's simulation is paused. */
  serverPaused = false;
  serverFinished = false;
  connectionLost = false;
  selected: number | null = null;
  sample: Sample = { time_s: 0, trains: [], aspects: [], station: null, holds: [] };
  /** Bumps whenever data arrives, so views know to redraw. */
  dataVersion = 0;

  private snaps: Snap[] = [];
  private cursor = 0;
  private failures = 0;
  private lastTick = performance.now();
  private listeners = new Set<Listener>();
  private frameListeners = new Set<Listener>();

  get live(): boolean {
    return this.data.mode === "live";
  }

  /** Called when something other than the clock changes: view, selection, mode. */
  onChange(fn: Listener): void {
    this.listeners.add(fn);
  }

  /** Called on every animation frame after the sample is updated. */
  onFrame(fn: Listener): void {
    this.frameListeners.add(fn);
  }

  changed(): void {
    for (const fn of this.listeners) fn();
  }

  // ---- Start-up ------------------------------------------------------------------

  /** Tries the live server; falls back to the replay file. */
  async load(): Promise<void> {
    const live = await this.tryLive();
    if (!live) {
      const res = await fetch(`${import.meta.env.BASE_URL}sample-run.json`);
      if (!res.ok) throw new Error(`sample-run.json: HTTP ${res.status}`);
      const report = (await res.json()) as RunReport;
      this.data = fromReport(report);
      this.speed = 20;
      this.playing = true;
      this.time = busiestTime(report.frames);
      this.sample = sampleAt(this.data.frames, this.time);
    }
    this.dataVersion++;
    requestAnimationFrame((t) => this.tick(t));
  }

  private async tryLive(): Promise<boolean> {
    try {
      const probe = await fetchJson<LiveState>("/api/state");
      if (probe?.mode !== "live") return false;
      const layout = await fetchJson<LiveLayout>("/api/layout");
      if (!layout) return false;
      this.data = fromLayout(layout, probe);
      this.cursor = probe.cursor;
      this.serverPaused = probe.paused;
      this.serverFinished = probe.finished;
      this.speed = probe.speed;
      this.following = true;
      this.playing = false;
      this.snaps = [{ wall: performance.now(), frame: probe.frame }];
      this.time = probe.time_s;
      this.sample = toSample(probe.frame);
      window.setTimeout(() => void this.poll(), POLL_MS);
      return true;
    } catch {
      return false;
    }
  }

  private async poll(): Promise<void> {
    try {
      const s = await fetchJson<LiveState>(`/api/state?cursor=${this.cursor}&frames=${this.data.frames.length}`);
      if (!s) throw new Error("no answer");
      if (s.time_s < (this.snaps[this.snaps.length - 1]?.frame.time_s ?? 0) - 1e-6 || s.cursor < this.cursor) {
        // The server restarted its run: start again from its beginning.
        this.data.frames = [];
        this.data.events = [];
        this.cursor = 0;
        this.snaps = [];
        this.following = true;
        return void window.setTimeout(() => void this.poll(), 0);
      }
      this.cursor = s.cursor;
      applyState(this.data, s);
      this.serverPaused = s.paused;
      this.serverFinished = s.finished;
      this.speed = s.speed;
      this.snaps.push({ wall: performance.now(), frame: s.frame });
      if (this.snaps.length > 8) this.snaps.shift();
      this.dataVersion++;
      if (this.connectionLost) {
        this.connectionLost = false;
        this.changed();
      }
      this.failures = 0;
    } catch {
      this.failures++;
      if (this.failures >= 3 && !this.connectionLost) {
        this.connectionLost = true;
        this.changed();
      }
    }
    window.setTimeout(() => void this.poll(), document.hidden ? 1000 : POLL_MS);
  }

  // ---- The clock -----------------------------------------------------------------

  private tick(now: number): void {
    const dt = Math.min(0.25, (now - this.lastTick) / 1000);
    this.lastTick = now;
    const d = this.data;
    if (!this.live) {
      if (this.playing) {
        this.time = Math.min(d.end_s, this.time + dt * this.speed);
        if (this.time >= d.end_s) {
          this.playing = false;
          this.changed();
        }
      }
      this.sample = sampleAt(d.frames, this.time);
    } else if (this.following) {
      this.sample = this.liveSample(now);
      this.time = this.sample.time_s;
    } else {
      if (this.playing) {
        this.time += dt * this.speed;
        const newest = this.snaps[this.snaps.length - 1]?.frame.time_s ?? d.end_s;
        if (this.time >= newest - FRAME_STEP_S) this.goLive();
      }
      this.sample = sampleAt(d.frames, this.time);
    }
    for (const fn of this.frameListeners) fn();
    requestAnimationFrame((t) => this.tick(t));
  }

  private liveSample(now: number): Sample {
    const s = this.snaps;
    const last = s[s.length - 1];
    if (s.length < 2) return toSample(last.frame);
    const at = now - LIVE_LAG_MS;
    let i = s.length - 2;
    while (i > 0 && s[i].wall > at) i--;
    const a = s[i];
    const b = s[i + 1];
    const alpha = clamp((at - a.wall) / Math.max(1, b.wall - a.wall), 0, 1);
    return blend(a.frame, b.frame, alpha);
  }

  /** Latest time that can be scrubbed to. */
  get maxTime(): number {
    return this.data.end_s;
  }

  // ---- Playback controls -------------------------------------------------------------

  seek(t: number): void {
    const to = clamp(t, 0, this.maxTime);
    this.time = to;
    if (this.live) {
      this.following = false;
      this.playing = false;
    }
    this.sample = sampleAt(this.data.frames, this.time);
    this.changed();
  }

  step(direction: 1 | -1, big = false): void {
    const by = FRAME_STEP_S * (big ? 6 : 1);
    if (!this.live) this.playing = false;
    const snapped = Math.round(this.time / FRAME_STEP_S) * FRAME_STEP_S;
    this.seek(snapped + direction * by);
  }

  goLive(): void {
    if (!this.live) return;
    this.following = true;
    this.playing = false;
    this.changed();
  }

  togglePlay(): void {
    if (!this.live) {
      if (!this.playing && this.time >= this.data.end_s - 0.5) this.time = 0;
      this.playing = !this.playing;
      this.changed();
    } else if (this.following) {
      void this.post("/api/pause", { paused: !this.serverPaused }, true);
    } else {
      this.playing = !this.playing;
      this.changed();
    }
  }

  /** Whether the clock is running right now. */
  get running(): boolean {
    if (!this.live) return this.playing;
    return this.following ? !this.serverPaused && !this.serverFinished : this.playing;
  }

  setSpeed(x: number): void {
    this.speed = x;
    if (this.live) void this.post("/api/speed", { multiplier: x }, true);
    this.changed();
  }

  select(n: number | null): void {
    this.selected = this.selected === n ? null : n;
    this.changed();
  }

  setView(v: ViewId): void {
    this.view = v;
    this.changed();
  }

  // ---- Operator commands (live mode) ---------------------------------------------------

  async post(path: string, body: unknown, quiet = false): Promise<Outcome | null> {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const out = (await res.json()) as Outcome & { error?: string };
      if (!quiet) {
        if (out.error) toast("Request failed", out.error, "bad");
        else toast(titleFor(path, out), out.message, out.ok ? "ok" : "bad");
      }
      return out;
    } catch {
      toast("No answer from the server", "The request did not get through.", "bad");
      return null;
    }
  }

  routesFor(signal: string) {
    return this.data.routes.filter((r) => r.signal === signal);
  }

  /** Clicking a signal at the station offers its routes. */
  signalMenu(signal: string, x: number, y: number): void {
    if (!this.live) return;
    const routes = this.routesFor(signal);
    if (routes.length === 0) return;
    const set = new Set(this.sample.station?.routes ?? []);
    const holders = new Map((this.sample.station?.holders ?? []).map((h) => [h.route, h.train]));
    const items: MenuItem[] = routes.map((r) => {
      const isSet = set.has(r.id);
      const train = holders.get(r.id);
      const via = r.points.map((p) => `${p.name} ${p.position === "Normal" ? "N" : "R"}`).join(", ");
      return isSet
        ? {
            label: `Cancel route ${r.id}`,
            hint: train ? `train ${train}` : "no train",
            danger: true,
            run: () => void this.post("/api/cancel", { route: r.id }),
          }
        : {
            label: `Set route ${r.id}`,
            hint: via ? `points ${via}` : "",
            run: () => void this.post("/api/route", { route: r.id }),
          };
    });
    showMenu(x, y, `Signal ${signal}`, "Operator request: the interlocking decides", items);
  }

  routeMenu(route: string, x: number, y: number): void {
    if (!this.live) return;
    const train = this.sample.station?.holders.find((h) => h.route === route)?.train;
    showMenu(x, y, `Route ${route}`, train ? `Set for train ${train}` : "Set by the operator", [
      { label: `Cancel route ${route}`, danger: true, run: () => void this.post("/api/cancel", { route }) },
    ]);
  }

  /** Clicking a train selects it; in live mode it also offers hold and release. */
  trainMenu(number: number, x: number, y: number): void {
    this.selected = number;
    this.changed();
    if (!this.live) return;
    const pos = this.sample.trains.find((t) => t.number === number);
    if (!pos) return;
    const held = pos.status === "held";
    const items: MenuItem[] = [
      held
        ? { label: "Release train", hint: "signal may clear", run: () => void this.post("/api/release", { train: number }) }
        : { label: "Hold at next signal", hint: "keeps it at red", run: () => void this.post("/api/hold", { train: number }) },
    ];
    showMenu(x, y, `Train ${number}`, held ? "Held by the operator" : "Operator request", items);
  }
}

function titleFor(path: string, out: Outcome): string {
  const what: Record<string, string> = {
    "/api/route": out.ok ? "Route set" : "Route refused",
    "/api/cancel": out.ok ? "Route cancelled" : "Cancel refused",
    "/api/hold": out.ok ? "Train held" : "Hold refused",
    "/api/release": out.ok ? "Train released" : "Release refused",
  };
  return what[path] ?? (out.ok ? "Done" : "Refused");
}

async function fetchJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("json")) return null;
  return (await res.json()) as T;
}

/** The frame with the most trains in the section: a good first picture. */
function busiestTime(frames: Frame[]): number {
  let best = 0;
  frames.forEach((f, i) => {
    if (f.trains.length > frames[best].trains.length) best = i;
  });
  return frames[best]?.time_s ?? 0;
}
