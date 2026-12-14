import type { App } from "../app";
import { eventsBefore } from "../data";
import type { Aspect, LogEvent } from "../types";
import { ASPECT_CODE, clock, escapeHtml, h, svgEl, svgText } from "../util";
import { TrackGeom, WEST_APPROACH_M, drawHead, ensureDefs, setHead, wireInteraction, type Head } from "./panel";
import { TrainLayer } from "./trainlayer";
import type { View } from "./view";

const H = 336;
const MX = 48;
const Y_MAIN = 132;
const Y_LOOP = 252;
const DIAG = 40;

interface SigDef {
  name: string;
  /** Pixel x is `anchor(x1, x2, sx)`. */
  at: (g: TrackGeom) => number;
  onLoop: boolean;
  four: boolean;
  down: boolean;
  /** Index into the block aspects for the four-lamp signals. */
  aspect?: number;
}

const SIGNALS: SigDef[] = [
  { name: "S1", at: (g) => g.sx(g.g.home_m), onLoop: false, four: true, down: false, aspect: 8 },
  { name: "S3", at: (g) => g.x2 - g.dd - 16, onLoop: false, four: false, down: false },
  { name: "S4", at: (g) => g.x2 - g.dd - 16, onLoop: true, four: false, down: false },
  { name: "AS", at: (g) => g.sx(g.g.exit_m), onLoop: false, four: true, down: false, aspect: 10 },
  { name: "S5", at: (g) => g.x1 + 20, onLoop: false, four: false, down: true },
  { name: "S6", at: (g) => g.x1 + g.dd + 14, onLoop: true, four: false, down: true },
  { name: "S2", at: (g) => g.sx(g.g.exit_m) + 26, onLoop: false, four: false, down: true },
];

interface Seg {
  el: SVGElement;
  label?: SVGTextElement;
  cls: string;
}

/** The interlocking panel for the station: lines, points, signals, track circuits, routes. */
export class StationView implements View {
  readonly el: HTMLElement;
  private svg: SVGSVGElement;
  private W = 0;
  private builtVersion = -1;
  private geom: TrackGeom | null = null;
  private sections = new Map<string, Seg>();
  private heads = new Map<string, { head: Head; def: SigDef; label: SVGTextElement }>();
  private pointText = new Map<string, SVGTextElement>();
  private trains!: TrainLayer;
  private routes: HTMLElement;
  private points: HTMLElement;
  private log: HTMLElement;
  private lastKey = "";

  constructor(private app: App) {
    ensureDefs();
    this.el = h("section", "view station-view");
    const head = h("header", "view-head", "", this.el);
    h("div", "", `<h1>Station ${escapeHtml(app.data.station?.code ?? "")}</h1><p>Interlocking panel: lines, points, signals, track circuits and the routes set.</p>`, head);
    const key = h("div", "legend", "", head);
    key.innerHTML = `<span class="key"><i class="trk-key occ"></i>Track circuit occupied</span>
      <span class="key"><i class="trk-key lock"></i>Locked by a route</span>
      <span class="key"><i class="trk-key"></i>Clear and free</span>`;

    const panel = h("div", "panel station-panel", "", this.el);
    this.svg = svgEl("svg", { class: "station-svg", role: "img", "aria-label": "Station interlocking panel" });
    panel.appendChild(this.svg);
    new ResizeObserver(() => this.resize(panel)).observe(panel);
    wireInteraction(this.svg, app);

    const grid = h("div", "station-grid", "", this.el);
    const c1 = h("div", "panel card", "<h2>Routes</h2>", grid);
    this.routes = h("div", "routes", "", c1);
    const c2 = h("div", "panel card", "<h2>Points and track circuits</h2>", grid);
    this.points = h("div", "points", "", c2);
    const c3 = h("div", "panel card", "<h2>Station log</h2>", grid);
    this.log = h("div", "mini-log", "", c3);
    this.routes.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>("button[data-act]");
      if (!b) return;
      const route = b.dataset.route ?? "";
      void app.post(b.dataset.act === "cancel" ? "/api/cancel" : "/api/route", { route });
    });
  }

  private resize(panel: HTMLElement): void {
    const w = panel.clientWidth;
    if (w < 100 || Math.abs(w - this.W) < 1) return;
    this.W = w;
    this.build();
  }

  private build(): void {
    const { app, svg } = this;
    const g = app.data.station;
    if (!g) return;
    const W = this.W;
    this.builtVersion = app.dataVersion;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("height", String(H));
    svg.replaceChildren();
    this.sections.clear();
    this.heads.clear();
    this.pointText.clear();
    const ea = g.sections.find((s) => s.name === "EA")!;
    const p0 = g.home_m - WEST_APPROACH_M;
    const p1 = ea.to_m + 220;
    const sx = (p: number) => MX + ((p - p0) / (p1 - p0)) * (W - 2 * MX);
    const geom = new TrackGeom(sx, g, Y_MAIN, Y_LOOP, DIAG);
    this.geom = geom;

    // Island platform between the main and loop lines.
    const px0 = geom.x1 + geom.dd + 34;
    const px1 = geom.x2 - geom.dd - 34;
    svgEl("rect", { x: px0, y: Y_MAIN + 70, width: px1 - px0, height: 26, rx: 3, class: "platform" }, svg);
    svgText(svg, "PLATFORM", { x: (px0 + px1) / 2, y: Y_MAIN + 87, class: "platform-text", "text-anchor": "middle" });

    // Station limits and the home / exit marks.
    svgText(svg, "TO NVG", { x: MX, y: 28, class: "edge-text" });
    svgText(svg, "TO AMJ", { x: W - MX, y: 28, class: "edge-text", "text-anchor": "end" });
    svgEl("line", { x1: sx(g.home_m), x2: sx(g.home_m), y1: 40, y2: H - 22, class: "limit" }, svg);
    svgEl("line", { x1: sx(g.exit_m), x2: sx(g.exit_m), y1: 40, y2: H - 22, class: "limit" }, svg);
    svgText(svg, "HOME", { x: sx(g.home_m) + 6, y: H - 10, class: "edge-text" });
    svgText(svg, "EXIT", { x: sx(g.exit_m) - 6, y: H - 10, class: "edge-text", "text-anchor": "end" });

    // Track sections (track circuits).
    const names: [string, number, number, boolean][] = [
      ["WA", p0, g.home_m, false],
      ["P1", g.home_m, g.home_m + 200, false],
      ["MAIN", g.home_m + 200, g.starter_m, false],
      ["LOOP", g.home_m + 200, g.starter_m, true],
      ["P2", g.starter_m, g.exit_m, false],
      ["EA", g.exit_m, ea.to_m, false],
    ];
    const track = svgEl("g", { class: "track big" }, svg);
    for (const [name, a, b, loop] of names) {
      const el = svgEl("path", { d: name === "EA" ? `M${sx(a)} ${Y_MAIN}H${sx(b)}` : geom.path(name), class: "trk" }, track);
      const cx = (sx(a) + sx(b)) / 2;
      const label = svgText(svg, name === "WA" ? "WA" : name, {
        x: cx,
        y: (loop ? Y_LOOP : Y_MAIN) + 18,
        class: "sec-text",
        "text-anchor": "middle",
      });
      this.sections.set(name, { el, label, cls: "trk" });
    }

    // Points.
    for (const [name, x] of [["101", geom.x1], ["102", geom.x2]] as const) {
      svgEl("circle", { cx: x, cy: Y_MAIN, r: 5, class: "point-dot" }, svg);
      this.pointText.set(name, svgText(svg, name, { x, y: Y_MAIN - 14, class: "point-text big", "text-anchor": x === geom.x1 ? "end" : "start" }));
    }

    // Signals: every head stands on the left of its direction of travel, drawn above its line.
    const sigs = svgEl("g", { class: "signals" }, svg);
    for (const def of SIGNALS) {
      const x = def.at(geom);
      const y = def.onLoop ? Y_LOOP : Y_MAIN;
      const post = def.four ? 30 : 26;
      const head = drawHead(sigs, x, y, post, def.four);
      const top = y - post - (def.four ? 50 : 26);
      const label = svgText(sigs, def.down ? `◄ ${def.name}` : def.name, {
        x,
        y: top - 7,
        class: "sig-text big",
        "text-anchor": "middle",
      });
      svgEl("rect", { x: x - 14, y: top - 2, width: 28, height: y - top, class: "hit", "data-k": "signal", "data-id": def.name }, sigs).style.cursor = "pointer";
      this.heads.set(def.name, { head, def, label });
    }

    this.trains = new TrainLayer(svg, app, {
      rows: (loop) => (loop ? [Y_LOOP + 32, Y_LOOP + 54] : [Y_MAIN + 32, Y_MAIN + 54]),
      side: () => 1,
      thickness: 11,
    });
    this.lastKey = "";
  }

  update(): void {
    const { app } = this;
    if (this.builtVersion < 0 || !this.geom) return;
    const s = app.sample;
    const st = s.station;
    if (!st) return;
    const lock = new Map(st.locked_sections.map((l) => [l.section, l.route]));
    const busy = new Set(st.occupied);
    for (const [name, seg] of this.sections) {
      const route = lock.get(name);
      const cls = `trk${route ? " lock" : ""}${busy.has(name) ? " occ" : ""}`;
      if (seg.cls !== cls) {
        seg.cls = cls;
        seg.el.setAttribute("class", cls);
        seg.label?.setAttribute("class", `sec-text${route ? " lock" : ""}${busy.has(name) ? " occ" : ""}`);
      }
      if (route) {
        seg.el.setAttribute("data-k", "route");
        seg.el.setAttribute("data-id", route);
      } else {
        seg.el.removeAttribute("data-k");
        seg.el.removeAttribute("data-id");
      }
    }
    for (const p of st.points) {
      const t = this.pointText.get(p.name);
      if (t) t.textContent = `${p.name} ${p.position === "Normal" ? "N" : "R"}`;
    }
    const hold = new Set(s.holds.map((x) => x.signal));
    for (const [name, { head, def, label }] of this.heads) {
      let aspect: Aspect;
      if (def.aspect !== undefined) aspect = s.aspects[def.aspect] ?? "Green";
      else aspect = st.signals.find((x) => x.name === name)?.clear ? "Green" : "Red";
      setHead(head, aspect);
      label.classList.toggle("held", hold.has(name));
      const code = def.four ? ` ${ASPECT_CODE[aspect]}` : "";
      const text = `${def.down ? "◄ " : ""}${name}${code}${hold.has(name) ? " HOLD" : ""}`;
      if (label.textContent !== text) label.textContent = text;
    }
    this.trains.update(this.geom, MX, this.W - MX);

    // The tables change only when the station changes.
    const key = JSON.stringify([st, app.live, app.selected, eventsBefore(app.data.events, s.time_s)]);
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.fillTables();
    }
  }

  private fillTables(): void {
    const { app } = this;
    const st = app.sample.station!;
    const set = new Set(st.routes);
    const holder = new Map(st.holders.map((x) => [x.route, x.train]));
    const sigOf = (n: string) => st.signals.find((x) => x.name === n)?.clear;
    this.routes.innerHTML = `<table class="data">
      <thead><tr><th>Route</th><th>Runs over</th><th>State</th><th>Held by</th>${app.live ? "<th></th>" : ""}</tr></thead>
      <tbody>${app.data.routes
        .map((r) => {
          const on = set.has(r.id);
          const train = holder.get(r.id);
          const clear = sigOf(r.signal);
          const state = on ? (clear ? "Set, signal clear" : "Set, signal at red") : "Free";
          return `<tr class="${on ? "on" : ""}">
            <td class="mono strong">${escapeHtml(r.id)}</td>
            <td class="mono muted">${r.sections.join(" ")}${r.overlap.length ? ` +${r.overlap.join(" ")}` : ""}</td>
            <td><span class="chip ${on ? "set" : "free"}">${state}</span></td>
            <td class="mono">${train ? `<button class="link" data-train="${train}">${train}</button>` : on ? "operator" : "&ndash;"}</td>
            ${
              app.live
                ? `<td class="act"><button class="mini ${on ? "danger" : ""}" data-act="${on ? "cancel" : "set"}" data-route="${r.id}">${on ? "Cancel" : "Set"}</button></td>`
                : ""
            }</tr>`;
        })
        .join("")}</tbody></table>`;
    this.routes.querySelectorAll<HTMLButtonElement>("button[data-train]").forEach((b) =>
      b.addEventListener("click", () => app.select(Number(b.dataset.train))),
    );

    const lock = new Map(st.locked_sections.map((l) => [l.section, l.route]));
    const busy = new Set(st.occupied);
    const lockedPoints = new Map<string, string>();
    for (const r of app.data.routes) {
      if (set.has(r.id)) for (const p of r.points) lockedPoints.set(p.name, r.id);
    }
    const pts = st.points
      .map(
        (p) => `<div class="kv"><span class="mono strong">Points ${p.name}</span>
        <span class="chip ${p.position === "Normal" ? "free" : "set"}">${p.position}</span>
        <span class="muted">${lockedPoints.has(p.name) ? `locked by ${lockedPoints.get(p.name)}` : "free to move"}</span></div>`,
      )
      .join("");
    const secs = ["WA", "P1", "MAIN", "LOOP", "P2", "EA"]
      .map((n) => {
        const state = busy.has(n) ? "occ" : lock.has(n) ? "lock" : "";
        const text = busy.has(n) ? "Occupied" : lock.has(n) ? `Locked ${lock.get(n)}` : "Clear";
        return `<div class="circuit ${state}"><b>${n}</b><span>${text}</span></div>`;
      })
      .join("");
    this.points.innerHTML = `${pts}<div class="circuits">${secs}</div>`;

    const shown = app.data.events.slice(0, eventsBefore(app.data.events, app.sample.time_s)).slice(-7).reverse();
    this.log.innerHTML = shown.length
      ? shown.map((e) => logLine(e)).join("")
      : `<div class="empty-note">No route activity yet.</div>`;
  }
}

export function logLine(e: LogEvent): string {
  const cls = e.kind === "route_refused" ? "bad" : e.kind === "route_set" ? "ok" : "";
  return `<div class="ml ${cls}" title="${escapeHtml(e.detail)}"><span class="mono t">${clock(e.time_s)}</span><span>${escapeHtml(e.detail)}</span></div>`;
}
