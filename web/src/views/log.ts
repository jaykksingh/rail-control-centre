import type { App } from "../app";
import type { EventKind, LogEvent } from "../types";
import { clock, escapeHtml, h } from "../util";
import type { View } from "./view";

type Filter = "all" | "set" | "refused" | "released" | "points" | "operator";

const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["set", "Route set"],
  ["refused", "Refused"],
  ["released", "Released"],
  ["points", "Points"],
  ["operator", "Operator"],
];

const LABEL: Record<EventKind, string> = {
  route_set: "SET",
  route_refused: "REFUSED",
  route_released: "RELEASED",
  points_moved: "POINTS",
  route_cancelled: "CANCELLED",
  train_held: "HOLD",
  train_released: "RELEASE",
};

function group(k: EventKind): Filter {
  switch (k) {
    case "route_set":
      return "set";
    case "route_refused":
      return "refused";
    case "route_released":
      return "released";
    case "points_moved":
      return "points";
    default:
      return "operator";
  }
}

/** The operator log console: timestamped, filterable, click an entry to go to that time. */
export class LogView implements View {
  readonly el: HTMLElement;
  private chips: HTMLElement;
  private list: HTMLElement;
  private empty: HTMLElement;
  private filter: Filter = "all";
  private query = "";
  private follow = true;
  private lastKey = "";
  private lastCurrent = -1;
  private visible: LogEvent[] = [];

  constructor(private app: App) {
    this.el = h("section", "view log-view");
    const head = h("header", "view-head", "", this.el);
    h("div", "", `<h1>Operator log</h1><p>Every route set, refusal, release and points movement at ${escapeHtml(app.data.station?.code ?? "the station")}. Click an entry to go to that moment.</p>`, head);
    const tools = h("div", "log-tools", "", head);
    const search = h("input", "search", "", tools);
    search.type = "search";
    search.placeholder = "Search the log";
    search.setAttribute("aria-label", "Search the log");
    search.addEventListener("input", () => {
      this.query = search.value.toLowerCase();
      this.lastKey = "";
    });
    const follow = h("label", "check", '<input type="checkbox" checked /><span>Follow</span>', tools);
    follow.querySelector("input")!.addEventListener("change", (e) => {
      this.follow = (e.target as HTMLInputElement).checked;
      this.lastCurrent = -1;
    });
    this.chips = h("div", "chips log-chips", "", this.el);
    const card = h("div", "panel console", "", this.el);
    h("div", "console-head", "<span>Time</span><span>Stn</span><span>Event</span><span>Message</span><span>Train</span>", card);
    this.list = h("div", "console-body", "", card);
    this.empty = h("div", "empty-state overlay", "<b>No route activity yet</b><span>Entries appear as trains reach the station.</span>", card);
    this.chips.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>("button[data-f]");
      if (b) {
        this.filter = b.dataset.f as Filter;
        this.lastKey = "";
      }
    });
    this.list.addEventListener("click", (e) => {
      const row = (e.target as Element).closest<HTMLElement>("[data-i]");
      if (!row) return;
      const ev = this.visible[Number(row.dataset.i)];
      if (ev) app.seek(ev.time_s);
    });
  }

  update(): void {
    const { app } = this;
    const d = app.data;
    const all = d.events;
    const t = app.sample.time_s;
    const key = `${all.length}|${this.filter}|${this.query}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      const counts = new Map<Filter, number>([["all", all.length]]);
      for (const e of all) counts.set(group(e.kind), (counts.get(group(e.kind)) ?? 0) + 1);
      this.chips.innerHTML = FILTERS.map(
        ([f, label]) => `<button data-f="${f}" class="chip-btn ${this.filter === f ? "on" : ""} ${f}">${label}<span>${counts.get(f) ?? 0}</span></button>`,
      ).join("");
      const station = d.station?.code ?? "";
      this.visible = all.filter((e) => (this.filter === "all" || group(e.kind) === this.filter) && (!this.query || `${e.detail} ${e.train ?? ""} ${e.subject}`.toLowerCase().includes(this.query)));
      this.list.innerHTML = this.visible
        .map(
          (e, i) => `<div class="row ${e.kind}" data-i="${i}" role="button" tabindex="0">
            <span class="mono t">${clock(e.time_s)}</span><span class="mono">${escapeHtml(station)}</span>
            <span class="tag ${e.kind}">${LABEL[e.kind]}</span><span class="msg">${escapeHtml(e.detail)}</span>
            <span class="mono">${e.train ?? ""}</span></div>`,
        )
        .join("");
      this.empty.style.display = this.visible.length ? "none" : "flex";
      this.lastCurrent = -1;
    }
    // Mark the entries that have happened; the newest is the current one.
    const rows = this.list.children;
    let current = -1;
    for (let i = 0; i < this.visible.length; i++) if (this.visible[i].time_s <= t) current = i;
    if (current !== this.lastCurrent) {
      for (let i = 0; i < rows.length; i++) {
        rows[i].classList.toggle("future", i > current);
        rows[i].classList.toggle("now", i === current);
      }
      this.lastCurrent = current;
      if (this.follow && current >= 0) {
        const el = rows[current] as HTMLElement;
        const box = this.list;
        const top = el.offsetTop - box.clientHeight + el.offsetHeight * 3;
        box.scrollTo({ top: Math.max(0, top) });
      }
    }
  }
}
