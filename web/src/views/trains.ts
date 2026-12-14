import type { App } from "../app";
import { nextSignal, stateOf, type TrainState } from "../data";
import { CLASS_INFO, STATUS_LABEL, clock, escapeHtml, h, km, mmss } from "../util";
import type { View } from "./view";

type Filter = "all" | "active" | "waiting" | "scheduled" | "cleared";
type SortKey = "state" | "number" | "class" | "position" | "speed" | "delay" | "booked";

const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["active", "Running"],
  ["waiting", "Stopped"],
  ["scheduled", "Scheduled"],
  ["cleared", "Cleared"],
];

const RANK: Record<TrainState, number> = {
  waiting_at_signal: 0,
  held: 0,
  halted_in_loop: 1,
  running: 2,
  scheduled: 3,
  cleared: 4,
};

interface Row {
  number: number;
  cls: keyof typeof CLASS_INFO;
  state: TrainState;
  front: number | null;
  speed: number | null;
  delay: number | null;
  booked: number;
  next: string;
}

/** Every train of the timetable with its status, position, speed, delay and next signal. */
export class TrainsView implements View {
  readonly el: HTMLElement;
  private chips: HTMLElement;
  private body: HTMLElement;
  private empty: HTMLElement;
  private filter: Filter = "all";
  private sort: SortKey = "state";
  private desc = false;
  private last = 0;
  private lastHtml = "";

  constructor(private app: App) {
    this.el = h("section", "view trains-view");
    const head = h("header", "view-head", "", this.el);
    h("div", "", "<h1>Trains</h1><p>Click a train to highlight it in the mimic, chart and station panel. Double-click to show it in the mimic.</p>", head);
    this.chips = h("div", "chips", "", head);
    const card = h("div", "panel table-card", "", this.el);
    const table = h("table", "data trains-table", "", card);
    table.innerHTML = `<thead><tr>
      ${this.th("number", "Train")}${this.th("class", "Class")}${this.th("state", "Status")}${this.th("position", "Position", "num")}
      ${this.th("speed", "Speed", "num")}${this.th("delay", "Delay", "num")}<th>Next signal</th>${this.th("booked", "Booked", "num")}
      ${app.live ? '<th class="act"></th>' : ""}</tr></thead><tbody></tbody>`;
    this.body = table.querySelector("tbody")!;
    this.empty = h("div", "empty-state", "<b>No trains match</b><span>Try another filter.</span>", card);
    this.empty.style.display = "none";

    this.chips.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>("button[data-f]");
      if (b) {
        this.filter = b.dataset.f as Filter;
        this.last = 0;
      }
    });
    table.querySelector("thead")!.addEventListener("click", (e) => {
      const th = (e.target as Element).closest<HTMLElement>("th[data-s]");
      if (!th) return;
      const key = th.dataset.s as SortKey;
      if (this.sort === key) this.desc = !this.desc;
      else {
        this.sort = key;
        this.desc = false;
      }
      this.last = 0;
    });
    this.body.addEventListener("click", (e) => {
      const act = (e.target as Element).closest<HTMLButtonElement>("button[data-act]");
      if (act) {
        void app.post(act.dataset.act === "hold" ? "/api/hold" : "/api/release", { train: Number(act.dataset.n) });
        return;
      }
      const tr = (e.target as Element).closest<HTMLElement>("tr[data-n]");
      if (tr) app.select(Number(tr.dataset.n));
    });
    this.body.addEventListener("dblclick", (e) => {
      const tr = (e.target as Element).closest<HTMLElement>("tr[data-n]");
      if (!tr) return;
      app.selected = Number(tr.dataset.n);
      app.setView("mimic");
    });
  }

  private th(key: SortKey, label: string, cls = ""): string {
    return `<th data-s="${key}" class="sortable ${cls}"><span>${label}</span><i></i></th>`;
  }

  private rows(): Row[] {
    const { app } = this;
    const s = app.sample;
    const pos = new Map(s.trains.map((t) => [t.number, t]));
    return app.data.trains.map((sum) => {
      const p = pos.get(sum.number);
      const state = stateOf(sum, s.time_s, p);
      const ns = p ? nextSignal(app.data, p.front_m) : null;
      let next = "&ndash;";
      if (p && ns) {
        const gap = ns.position_m - p.front_m;
        next = `<b class="mono">${escapeHtml(ns.name)}</b> <span class="muted">${gap < 25 ? "at signal" : `${km(gap)} km`}</span>`;
      } else if (p) next = '<span class="muted">end of section</span>';
      return {
        number: sum.number,
        cls: sum.class,
        state,
        front: p ? p.front_m : null,
        speed: p ? p.speed_kmh : null,
        delay: p ? p.delay_s : null,
        booked: sum.depart_s,
        next,
      };
    });
  }

  update(): void {
    const now = performance.now();
    if (now - this.last < 180) return;
    this.last = now;
    const { app } = this;
    let rows = this.rows();
    const count = (f: Filter) => rows.filter((r) => matches(f, r.state)).length;
    this.chips.innerHTML = FILTERS.map(
      ([f, label]) => `<button data-f="${f}" class="chip-btn ${this.filter === f ? "on" : ""}">${label}<span>${count(f)}</span></button>`,
    ).join("");
    rows = rows.filter((r) => matches(this.filter, r.state));
    const dir = this.desc ? -1 : 1;
    const value = (r: Row): number | string => {
      switch (this.sort) {
        case "number":
          return r.number;
        case "class":
          return Object.keys(CLASS_INFO).indexOf(r.cls);
        case "position":
          return r.front ?? -1;
        case "speed":
          return r.speed ?? -1;
        case "delay":
          return r.delay ?? -1;
        case "booked":
          return r.booked;
        default:
          return RANK[r.state] * 1e9 - (r.front ?? 0);
      }
    };
    rows.sort((a, b) => {
      const x = value(a);
      const y = value(b);
      return (x < y ? -1 : x > y ? 1 : a.number - b.number) * dir;
    });
    this.el.querySelectorAll("th.sortable").forEach((th) => {
      const on = (th as HTMLElement).dataset.s === this.sort;
      th.classList.toggle("sorted", on);
      th.classList.toggle("desc", on && this.desc);
    });

    const html = rows
      .map((r) => {
        const info = CLASS_INFO[r.cls];
        const sel = app.selected === r.number ? " sel" : "";
        const late = r.delay === null ? "" : r.delay > 300 ? " bad" : r.delay > 90 ? " warn" : "";
        const hold =
          r.state === "held"
            ? `<button class="mini" data-act="release" data-n="${r.number}">Release</button>`
            : r.state === "cleared" || r.state === "scheduled"
              ? ""
              : `<button class="mini" data-act="hold" data-n="${r.number}">Hold</button>`;
        return `<tr data-n="${r.number}" class="${sel}${r.state === "cleared" ? " done" : ""}">
          <td class="mono strong"><i class="sw" style="background:${info.colour}"></i>${r.number}</td>
          <td>${info.label}</td>
          <td><span class="status ${r.state}"><i></i>${STATUS_LABEL[r.state]}</span></td>
          <td class="num mono">${r.front === null ? "&ndash;" : `km ${km(Math.max(0, r.front), 2)}`}</td>
          <td class="num mono">${r.speed === null ? "&ndash;" : `${Math.round(r.speed)} km/h`}</td>
          <td class="num mono${late}">${r.delay === null ? "&ndash;" : `+${mmss(r.delay)}`}</td>
          <td>${r.next}</td>
          <td class="num mono">${clock(r.booked, false)}</td>
          ${app.live ? `<td class="act">${hold}</td>` : ""}</tr>`;
      })
      .join("");
    if (html !== this.lastHtml) {
      this.lastHtml = html;
      this.body.innerHTML = html;
    }
    this.empty.style.display = rows.length ? "none" : "flex";
  }
}

function matches(f: Filter, s: TrainState): boolean {
  switch (f) {
    case "all":
      return true;
    case "active":
      return s === "running";
    case "waiting":
      return s === "waiting_at_signal" || s === "halted_in_loop" || s === "held";
    case "scheduled":
      return s === "scheduled";
    default:
      return s === "cleared";
  }
}
