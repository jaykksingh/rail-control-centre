import type { App } from "../app";
import { nextSignal, stateOf } from "../data";
import { showTip, hideTip } from "../ui";
import type { Aspect, StationGeometry } from "../types";
import { ASPECT_CODE, ASPECT_NAME, CLASS_INFO, STATUS_LABEL, escapeHtml, km, mmss, svgEl } from "../util";

// Drawing pieces shared by the section mimic and the station panel.

/** Hidden definitions every panel refers to: the lamp glow. */
export function ensureDefs(): void {
  if (document.getElementById("panel-defs")) return;
  const svg = svgEl("svg", { id: "panel-defs", width: 0, height: 0, "aria-hidden": "true" });
  svg.style.position = "absolute";
  const defs = svgEl("defs", {}, svg);
  const f = svgEl("filter", { id: "glow", x: "-100%", y: "-100%", width: "300%", height: "300%" }, defs);
  svgEl("feGaussianBlur", { stdDeviation: 2.2, result: "b" }, f);
  const m = svgEl("feMerge", {}, f);
  svgEl("feMergeNode", { in: "b" }, m);
  svgEl("feMergeNode", { in: "SourceGraphic" }, m);
  document.body.appendChild(svg);
}

// ---- Track geometry of the station ---------------------------------------------

export const WEST_APPROACH_M = 900;

/** Where the station's track sections run, in pixels, for a given scale. */
export class TrackGeom {
  readonly x1: number;
  readonly x2: number;
  readonly dd: number;

  constructor(
    readonly sx: (pos: number) => number,
    readonly g: StationGeometry,
    readonly yMain: number,
    readonly yLoop: number,
    diag: number,
  ) {
    const main = g.sections.find((s) => s.name === "MAIN")!;
    this.x1 = sx(main.from_m);
    this.x2 = sx(main.to_m);
    this.dd = Math.max(4, Math.min(diag, (this.x2 - this.x1) / 4));
  }

  /** Height of the loop line's centreline at pixel x. */
  yAtX(x: number): number {
    const { x1, x2, dd, yMain, yLoop } = this;
    if (x <= x1 || x >= x2) return yMain;
    if (x < x1 + dd) return yMain + ((x - x1) / dd) * (yLoop - yMain);
    if (x > x2 - dd) return yMain + ((x2 - x) / dd) * (yLoop - yMain);
    return yLoop;
  }

  path(section: string): string {
    const { sx, g, yMain, yLoop, x1, x2, dd } = this;
    const ext = g.sections.find((s) => s.name === section);
    if (section === "WA") return `M${sx(g.home_m - WEST_APPROACH_M)} ${yMain}H${sx(g.home_m)}`;
    if (!ext) return "";
    if (section === "LOOP") return `M${x1} ${yMain}L${x1 + dd} ${yLoop}H${x2 - dd}L${x2} ${yMain}`;
    return `M${sx(ext.from_m)} ${yMain}H${sx(ext.to_m)}`;
  }

  /** Points along a train body, so that a train on the loop bends with it. */
  body(rear: number, front: number, onLoop: boolean): [number, number][] {
    const xr = this.sx(rear);
    const xf = this.sx(front);
    const xs = [xr, xf];
    if (onLoop) {
      for (const x of [this.x1, this.x1 + this.dd, this.x2 - this.dd, this.x2]) if (x > xr && x < xf) xs.push(x);
    }
    xs.sort((a, b) => a - b);
    return xs.map((x) => [x, onLoop ? this.yAtX(x) : this.yMain]);
  }
}

// ---- Signal heads -----------------------------------------------------------------

export interface Head {
  g: SVGGElement;
  lamps: SVGCircleElement[];
  four: boolean;
  last: string;
}

const FOUR_SLOTS = ["y", "g", "y", "r"] as const;
const LAMPS_FOR: Record<Aspect, number[]> = { Red: [3], Yellow: [2], DoubleYellow: [0, 2], Green: [1] };

/**
 * A colour-light head standing on a post. (x, baseY) is the foot of the post
 * on the track; `side` is -1 above the track and 1 below it.
 */
export function drawHead(parent: Element, x: number, baseY: number, post: number, four: boolean, side: -1 | 1 = -1): Head {
  const g = svgEl("g", {}, parent);
  const w = four ? 16 : 14;
  const hgt = four ? 50 : 26;
  const yEnd = baseY + side * post;
  svgEl("line", { x1: x, x2: x, y1: baseY + side * 3, y2: yEnd, class: "post" }, g);
  const top = side === -1 ? yEnd - hgt : yEnd;
  svgEl("rect", { x: x - w / 2, y: top, width: w, height: hgt, rx: 4, class: "housing" }, g);
  const lamps: SVGCircleElement[] = [];
  const n = four ? 4 : 2;
  for (let i = 0; i < n; i++) {
    const cy = top + 8.5 + i * (four ? 11 : 10);
    const slot = four ? FOUR_SLOTS[i] : i === 0 ? "g" : "r";
    lamps.push(svgEl("circle", { cx: x, cy, r: 4, class: `lamp ${slot} off` }, g));
  }
  return { g, lamps, four, last: "" };
}

export function setHead(head: Head, aspect: Aspect): void {
  if (head.last === aspect) return;
  head.last = aspect;
  if (head.four) {
    const on = LAMPS_FOR[aspect];
    head.lamps.forEach((l, i) => l.setAttribute("class", `lamp ${FOUR_SLOTS[i]} ${on.includes(i) ? "on" : "off"}`));
  } else {
    // Two-lamp head: clear shows green, otherwise red.
    const clear = aspect !== "Red";
    head.lamps[0].setAttribute("class", `lamp g ${clear ? "on" : "off"}`);
    head.lamps[1].setAttribute("class", `lamp r ${clear ? "off" : "on"}`);
  }
}

// ---- Tooltips ---------------------------------------------------------------------------

export function trainTip(app: App, number: number): string {
  const d = app.data;
  const sum = d.trains.find((t) => t.number === number);
  const pos = app.sample.trains.find((t) => t.number === number);
  if (!sum) return `<b>Train ${number}</b>`;
  const cls = CLASS_INFO[sum.class];
  const state = stateOf(sum, app.sample.time_s, pos);
  let rows = `<div class="tip-row"><span>Status</span><b>${STATUS_LABEL[state]}</b></div>`;
  if (pos) {
    const next = nextSignal(d, pos.front_m);
    rows += `<div class="tip-row"><span>Position</span><b>km ${km(pos.front_m)}</b></div>
      <div class="tip-row"><span>Speed</span><b>${Math.round(pos.speed_kmh)} km/h</b></div>
      <div class="tip-row"><span>Delay</span><b>${mmss(pos.delay_s)}</b></div>
      <div class="tip-row"><span>Next signal</span><b>${next ? `${escapeHtml(next.name)} · ${km(next.position_m - pos.front_m)} km` : "none"}</b></div>`;
  }
  const hint = app.live && pos ? `<div class="tip-hint">Click for hold and release</div>` : `<div class="tip-hint">Click to highlight</div>`;
  return `<div class="tip-head"><i style="background:${cls.colour}"></i><b>${number}</b><span>${cls.label}</span></div>${rows}${hint}`;
}

export function signalTip(app: App, name: string): string {
  const d = app.data;
  const s = app.sample;
  const def = d.signals.find((x) => x.name === name);
  const st = s.station;
  let aspect: Aspect | null = null;
  let note = "";
  if (def) aspect = s.aspects[def.index] ?? null;
  if (name === "S1") note = "Home signal of KSP. It clears only while a receiving route is set.";
  if (name === "AS") note = "Advanced starter of KSP: the last signal of the station.";
  const sig = st?.signals.find((x) => x.name === name);
  if (sig) aspect = sig.clear ? "Green" : "Red";
  const hold = s.holds.find((h) => h.signal === name);
  const rts = app.routesFor(name);
  const lines: string[] = [];
  if (aspect) lines.push(`<div class="tip-row"><span>Aspect</span><b>${ASPECT_CODE[aspect]}</b></div><div class="tip-note">${ASPECT_NAME[aspect]}</div>`);
  if (def) lines.push(`<div class="tip-row"><span>Position</span><b>km ${km(def.position_m, 2)}</b></div>`);
  if (hold) lines.push(`<div class="tip-warn">Held at red for train ${hold.train} by the operator</div>`);
  if (rts.length) {
    const set = rts.filter((r) => st?.routes.includes(r.id)).map((r) => r.id);
    lines.push(`<div class="tip-row"><span>Routes</span><b>${rts.map((r) => r.id).join(", ")}</b></div>
      <div class="tip-row"><span>Set now</span><b>${set.length ? set.join(", ") : "none"}</b></div>`);
  }
  if (note) lines.push(`<div class="tip-note">${note}</div>`);
  if (app.live && rts.length) lines.push(`<div class="tip-hint">Click to set or cancel a route</div>`);
  return `<div class="tip-head"><b>Signal ${escapeHtml(name)}</b></div>${lines.join("")}`;
}

export function routeTip(app: App, route: string): string {
  const info = app.data.routes.find((r) => r.id === route);
  const holder = app.sample.station?.holders.find((h) => h.route === route);
  const via = info?.points.map((p) => `${p.name} ${p.position}`).join(", ") ?? "";
  return `<div class="tip-head"><b>Route ${escapeHtml(route)}</b></div>
    <div class="tip-row"><span>Set for</span><b>${holder?.train ? `train ${holder.train}` : "no train yet"}</b></div>
    ${info ? `<div class="tip-row"><span>Sections</span><b>${info.sections.join(" ")}</b></div>` : ""}
    ${via ? `<div class="tip-row"><span>Points</span><b>${escapeHtml(via)}</b></div>` : ""}
    ${app.live ? `<div class="tip-hint">Click to cancel</div>` : ""}`;
}

/** Wires hover tooltips and clicks on anything marked `data-k` and `data-id`. */
export function wireInteraction(svg: SVGSVGElement, app: App, onClickExtra?: (e: PointerEvent) => boolean): void {
  const find = (e: Event) => (e.target as Element).closest<SVGElement>("[data-k]");
  svg.addEventListener("pointermove", (e) => {
    const el = find(e);
    if (!el) return hideTip();
    const id = el.dataset.id ?? "";
    const html =
      el.dataset.k === "train" ? trainTip(app, Number(id)) : el.dataset.k === "route" ? routeTip(app, id) : signalTip(app, id);
    showTip(html, e.clientX, e.clientY);
  });
  svg.addEventListener("pointerleave", hideTip);
  svg.addEventListener("click", (e) => {
    if (onClickExtra?.(e as PointerEvent)) return;
    const el = find(e);
    if (!el) return;
    const id = el.dataset.id ?? "";
    if (el.dataset.k === "train") app.trainMenu(Number(id), e.clientX, e.clientY);
    else if (el.dataset.k === "route") app.routeMenu(id, e.clientX, e.clientY);
    else app.signalMenu(id, e.clientX, e.clientY);
  });
}

/** Which trains stand on the loop line, from the routes set for them. */
export function loopTrains(app: App): Set<number> {
  const out = new Set<number>();
  for (const h of app.sample.station?.holders ?? []) {
    if (h.train !== null && (h.route === "S1-LOOP" || h.route === "S4-EAST")) out.add(h.train);
  }
  return out;
}
