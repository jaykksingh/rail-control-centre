import type { App } from "../app";
import { eventsBefore, stateOf } from "../data";
import { CLASS_INFO, STATUS_LABEL, clock, escapeHtml, h, km, mmss } from "../util";
import { Mimic, legendHtml } from "./mimic";
import { logLine } from "./station";
import type { View } from "./view";

interface Tile {
  label: string;
  value: HTMLElement;
  note: HTMLElement;
  box: HTMLElement;
}

/** KPIs, the section mimic, and the three things an operator watches: routes, trains, log. */
export class OverviewView implements View {
  readonly el: HTMLElement;
  private mimic: Mimic;
  private tiles: Record<string, Tile> = {};
  private routes: HTMLElement;
  private trains: HTMLElement;
  private log: HTMLElement;
  private last = 0;
  private keys = ["", "", ""];

  constructor(private app: App) {
    this.el = h("section", "view overview");
    const kpis = h("div", "kpis", "", this.el);
    const defs: [string, string][] = [
      ["through", "Trains through"],
      ["time", "Simulated time"],
      ["spads", "SPADs"],
      ["block", "Max trains per block"],
      ["routes", "Routes set / refused"],
      ["conflicts", "Route conflicts"],
    ];
    for (const [id, label] of defs) {
      const box = h("div", "kpi", "", kpis);
      h("div", "kpi-label", label, box);
      const value = h("div", "kpi-value mono", "", box);
      const note = h("div", "kpi-note", "", box);
      this.tiles[id] = { label, value, note, box };
    }

    const panel = h("div", "panel mimic-panel", "", this.el);
    h("div", "panel-bar", `<span class="panel-title">${escapeHtml(this.sectionTitle())}</span><div class="legend">${legendHtml()}</div>`, panel);
    this.mimic = new Mimic(app, false);
    panel.appendChild(this.mimic.el);

    const row = h("div", "overview-row", "", this.el);
    const c1 = h("div", "panel card", `<h2>Routes at ${escapeHtml(app.data.station?.code ?? "")}</h2>`, row);
    this.routes = h("div", "route-list", "", c1);
    const c2 = h("div", "panel card", "<h2>Trains in the section</h2>", row);
    this.trains = h("div", "mini-trains", "", c2);
    const c3 = h("div", "panel card", "<h2>Latest log</h2>", row);
    this.log = h("div", "mini-log", "", c3);
    this.trains.addEventListener("click", (e) => {
      const r = (e.target as Element).closest<HTMLElement>("[data-n]");
      if (r) app.select(Number(r.dataset.n));
    });
  }

  private sectionTitle(): string {
    const st = this.app.data.section.stations;
    const first = st[0];
    const last = st[st.length - 1];
    return `${first.name} to ${last.name}, ${(this.app.data.section.length_m / 1000).toFixed(0)} km up line`;
  }

  private setTile(id: string, value: string, note: string, tone: "" | "ok" | "bad" = ""): void {
    const t = this.tiles[id];
    if (t.value.textContent !== value) t.value.textContent = value;
    if (t.note.textContent !== note) t.note.textContent = note;
    t.box.className = `kpi ${tone}`;
  }

  update(): void {
    this.mimic.update();
    const now = performance.now();
    if (now - this.last < 200) return;
    this.last = now;
    const { app } = this;
    const d = app.data;
    const s = app.sample;
    const n = eventsBefore(d.events, s.time_s);
    const seen = d.events.slice(0, n);
    const through = d.trains.filter((t) => t.arrived_s !== null && t.arrived_s <= s.time_s).length;
    const set = seen.filter((e) => e.kind === "route_set").length;
    const refused = seen.filter((e) => e.kind === "route_refused").length;
    const st = d.stats;
    this.setTile("through", `${through} / ${d.trains.length}`, `${s.trains.length} in the section now`);
    this.setTile("time", clock(s.time_s, false), d.mode === "live" ? "live clock" : `of ${Math.round(d.end_s / 60)} min run`);
    this.setTile("spads", String(st.spads), st.spads === 0 ? "no signal passed at danger" : "signal passed at danger", st.spads === 0 ? "ok" : "bad");
    this.setTile("block", String(st.max_block_occupancy), st.max_block_occupancy <= 1 ? "one train per block at most" : "block rule broken", st.max_block_occupancy <= 1 ? "ok" : "bad");
    this.setTile("routes", `${set} / ${refused}`, refused ? `${refused} held at a signal` : "no refusals yet");
    this.setTile("conflicts", String(st.route_conflicts), st.route_conflicts === 0 ? "none set together" : "interlocking fault", st.route_conflicts === 0 ? "ok" : "bad");

    // Routes at the station.
    const sf = s.station;
    const rk = JSON.stringify([sf?.routes, sf?.holders, sf?.points, sf?.signals.map((x) => x.clear)]);
    if (rk !== this.keys[0]) {
      this.keys[0] = rk;
      const holder = new Map((sf?.holders ?? []).map((x) => [x.route, x.train]));
      const on = new Set(sf?.routes ?? []);
      const up = d.routes.filter((r) => ["S1", "S3", "S4"].includes(r.signal));
      this.routes.innerHTML =
        up
          .map((r) => {
            const t = holder.get(r.id);
            return `<div class="route ${on.has(r.id) ? "on" : ""}"><b class="mono">${escapeHtml(r.id)}</b>
              <span class="chip ${on.has(r.id) ? "set" : "free"}">${on.has(r.id) ? "Set" : "Free"}</span>
              <span class="mono muted">${t ? `train ${t}` : on.has(r.id) ? "operator" : ""}</span></div>`;
          })
          .join("") +
        `<div class="route-points">${(sf?.points ?? [])
          .map((p) => `<span>Points <b class="mono">${p.name}</b> <i class="chip ${p.position === "Normal" ? "free" : "set"}">${p.position}</i></span>`)
          .join("")}</div>` +
        `<div class="route-points">${(sf?.signals ?? [])
          .filter((x) => ["S1", "S3", "S4"].includes(x.name))
          .map((x) => `<span class="mono">${x.name} <i class="lampdot ${x.clear ? "g" : "r"}"></i></span>`)
          .join("")}</div>`;
    }

    // Trains in the section, nearest the head of the section first.
    const pos = s.trains.slice().sort((a, b) => b.front_m - a.front_m);
    const tk = JSON.stringify([pos.map((p) => [p.number, p.status, Math.round(p.front_m / 100), Math.round(p.speed_kmh)]), app.selected]);
    if (tk !== this.keys[1]) {
      this.keys[1] = tk;
      const cls = new Map(d.trains.map((t) => [t.number, t]));
      this.trains.innerHTML = pos.length
        ? pos
            .slice(0, 8)
            .map((p) => {
              const sum = cls.get(p.number)!;
              const state = stateOf(sum, s.time_s, p);
              return `<div class="mt ${app.selected === p.number ? "sel" : ""}" data-n="${p.number}">
                <i class="sw" style="background:${CLASS_INFO[sum.class].colour}"></i><b class="mono">${p.number}</b>
                <span class="status ${state}"><i></i>${STATUS_LABEL[state]}</span>
                <span class="mono muted r">km ${km(p.front_m)}</span><span class="mono r">${Math.round(p.speed_kmh)} km/h</span>
                <span class="mono muted r">+${mmss(p.delay_s)}</span></div>`;
            })
            .join("")
        : `<div class="empty-note">No trains in the section at this moment.</div>`;
    }

    const lk = `${n}`;
    if (lk !== this.keys[2]) {
      this.keys[2] = lk;
      const shown = seen.slice(-8).reverse();
      this.log.innerHTML = shown.length ? shown.map(logLine).join("") : `<div class="empty-note">No route activity yet.</div>`;
    }
  }
}
