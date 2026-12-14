import type { App } from "../app";
import { sampleAt } from "../data";
import { showTip, hideTip } from "../ui";
import { CLASS_INFO, CLASS_ORDER, clamp, clock, h, km, mmss, svgEl, svgText } from "../util";
import type { View } from "./view";

const M = { top: 28, right: 28, bottom: 40, left: 76 };

/** Time-distance control chart: one line per train, stations as horizontal lines. */
export class ChartView implements View {
  readonly el: HTMLElement;
  private svg: SVGSVGElement;
  private box: HTMLElement;
  private W = 0;
  private Hh = 0;
  private tMax = 1;
  private builtFrames = -1;
  private builtSel: number | null | undefined = undefined;
  private lastBuild = 0;
  private playhead!: SVGLineElement;
  private playLabel!: SVGTextElement;
  private dots = new Map<number, SVGCircleElement>();
  private cross!: SVGLineElement;
  private empty: HTMLElement;

  constructor(private app: App) {
    this.el = h("section", "view chart-view");
    const head = h("header", "view-head", "", this.el);
    h("div", "", "<h1>Control chart</h1><p>Time across, distance up, one line per train. Click to move the playhead; hover for train details.</p>", head);
    const legend = h("div", "legend", "", head);
    const present = new Set(app.data.trains.map((t) => t.class));
    legend.innerHTML =
      CLASS_ORDER.filter((c) => present.has(c))
        .map((c) => `<span class="key"><i class="sw" style="background:${CLASS_INFO[c].colour}"></i>${CLASS_INFO[c].label}</span>`)
        .join("") + `<span class="key"><i class="x-key"></i>Route refused</span>`;
    this.box = h("div", "panel chart-box", "", this.el);
    this.svg = svgEl("svg", { class: "chart-svg", role: "img", "aria-label": "Time-distance control chart" });
    this.box.appendChild(this.svg);
    this.empty = h("div", "empty-state overlay", "<b>Waiting for the first trains</b><span>The chart fills in as the run goes on.</span>", this.box);
    new ResizeObserver(() => this.resize()).observe(this.box);
    this.svg.addEventListener("pointermove", (e) => this.hover(e));
    this.svg.addEventListener("pointerleave", () => {
      hideTip();
      this.cross?.setAttribute("visibility", "hidden");
    });
    this.svg.addEventListener("click", (e) => {
      const t = this.timeAt(e);
      if (t !== null) this.app.seek(t);
    });
  }

  private resize(): void {
    const w = this.box.clientWidth;
    const hh = this.box.clientHeight;
    if (w < 100 || hh < 100) return;
    if (Math.abs(w - this.W) < 1 && Math.abs(hh - this.Hh) < 1) return;
    this.W = w;
    this.Hh = hh;
    this.builtFrames = -1;
  }

  private x = (t: number) => M.left + (t / this.tMax) * (this.W - M.left - M.right);
  private y = (pos: number) => {
    const L = this.app.data.section.length_m;
    return this.Hh - M.bottom - (clamp(pos, 0, L) / L) * (this.Hh - M.top - M.bottom);
  };

  private timeAt(e: MouseEvent): number | null {
    const box = this.svg.getBoundingClientRect();
    const px = e.clientX - box.left;
    if (px < M.left || px > this.W - M.right) return null;
    return clamp(((px - M.left) / (this.W - M.left - M.right)) * this.tMax, 0, this.app.maxTime);
  }

  private hover(e: PointerEvent): void {
    const t = this.timeAt(e);
    if (t === null || this.builtFrames < 0) return hideTip();
    const { app } = this;
    const s = sampleAt(app.data.frames, t);
    const classOf = new Map(app.data.trains.map((x) => [x.number, x.class]));
    this.cross.setAttribute("x1", String(this.x(t)));
    this.cross.setAttribute("x2", String(this.x(t)));
    this.cross.setAttribute("visibility", "visible");
    const rows = s.trains
      .slice()
      .sort((a, b) => b.front_m - a.front_m)
      .map((p) => {
        const cls = classOf.get(p.number);
        if (!cls) return "";
        return `<div class="tip-line"><i style="background:${CLASS_INFO[cls].colour}"></i><b>${p.number}</b><span>${CLASS_INFO[cls].short}</span>
          <span class="r">km ${km(p.front_m)}</span><span class="r">${Math.round(p.speed_kmh)} km/h</span><span class="r">+${mmss(p.delay_s)}</span></div>`;
      })
      .join("");
    showTip(`<div class="tip-head"><b>${clock(t)}</b><span>${s.trains.length} in the section</span></div>${rows || '<div class="tip-note">No trains in the section</div>'}`, e.clientX, e.clientY);
  }

  private build(): void {
    const { app, svg } = this;
    const d = app.data;
    const L = d.section.length_m;
    this.tMax = d.mode === "live" ? Math.max(5400, Math.ceil((d.end_s * 1.1) / 600) * 600) : Math.max(600, d.end_s);
    svg.setAttribute("viewBox", `0 0 ${this.W} ${this.Hh}`);
    svg.setAttribute("width", String(this.W));
    svg.setAttribute("height", String(this.Hh));
    svg.replaceChildren();
    this.dots.clear();
    this.builtFrames = d.frames.length;
    this.builtSel = app.selected;
    this.lastBuild = performance.now();
    this.empty.style.display = d.frames.some((f) => f.trains.length) ? "none" : "flex";

    const { W, Hh } = this;
    const plotW = W - M.left - M.right;
    // Grid: every 10 minutes, and each 5 km.
    const tickEvery = this.tMax > 7200 ? 1200 : 600;
    for (let t = 0; t <= this.tMax; t += tickEvery) {
      const x = this.x(t);
      svgEl("line", { x1: x, x2: x, y1: M.top, y2: Hh - M.bottom, class: "grid v" }, svg);
      svgText(svg, clock(t, false), { x, y: Hh - M.bottom + 20, class: "axis-text", "text-anchor": "middle" });
    }
    for (let m = 0; m <= L; m += 5000) {
      svgEl("line", { x1: M.left, x2: W - M.right, y1: this.y(m), y2: this.y(m), class: "grid" }, svg);
    }
    for (const st of d.section.stations) {
      const y = this.y(st.position_m);
      svgEl("line", { x1: M.left, x2: W - M.right, y1: y, y2: y, class: "grid station" }, svg);
      svgText(svg, st.code, { x: M.left - 12, y: y - 1, class: "axis-code", "text-anchor": "end" });
      svgText(svg, `km ${km(st.position_m)}`, { x: M.left - 12, y: y + 12, class: "axis-text", "text-anchor": "end" });
    }
    svgEl("line", { x1: M.left, x2: W - M.right, y1: Hh - M.bottom, y2: Hh - M.bottom, class: "axis" }, svg);
    svgEl("line", { x1: M.left, x2: M.left, y1: M.top, y2: Hh - M.bottom, class: "axis" }, svg);

    // Train paths.
    const classOf = new Map(d.trains.map((t) => [t.number, t.class]));
    const paths = new Map<number, string[]>();
    for (const f of d.frames) {
      for (const p of f.trains) {
        const arr = paths.get(p.number) ?? [];
        arr.push(`${this.x(f.time_s).toFixed(1)},${this.y(p.front_m).toFixed(1)}`);
        paths.set(p.number, arr);
      }
    }
    const lines = svgEl("g", { class: "paths" }, svg);
    const order = [...paths.keys()].sort((a, b) => Number(a === app.selected) - Number(b === app.selected));
    for (const num of order) {
      const cls = classOf.get(num);
      const pts = paths.get(num)!;
      if (!cls) continue;
      const sel = app.selected === num;
      const dim = app.selected !== null && !sel;
      svgEl(
        "polyline",
        {
          points: pts.join(" "),
          class: `path${sel ? " sel" : ""}${dim ? " dim" : ""}`,
          stroke: CLASS_INFO[cls].colour,
          fill: "none",
        },
        lines,
      );
      const [sx, sy] = pts[0].split(",");
      svgText(lines, String(num), { x: Number(sx) + 4, y: Number(sy) - 6, class: `path-label${dim ? " dim" : ""}` });
    }

    // Refused requests at the home signal of the station.
    const g = d.station;
    if (g) {
      for (const e of d.events) {
        if (e.kind !== "route_refused" || e.subject.startsWith("S2")) continue;
        const x = this.x(e.time_s);
        const y = this.y(g.home_m);
        svgEl("path", { d: `M${x - 4} ${y - 4}l8 8m0 -8l-8 8`, class: "refuse" }, svg);
      }
    }

    // Playhead, positions, crosshair and the hit area.
    this.playhead = svgEl("line", { y1: M.top - 6, y2: Hh - M.bottom, class: "playhead" }, svg);
    this.playLabel = svgText(svg, "", { y: M.top - 12, class: "playhead-text", "text-anchor": "middle" });
    this.cross = svgEl("line", { y1: M.top, y2: Hh - M.bottom, class: "crosshair", visibility: "hidden" }, svg);
    svgEl("rect", { x: M.left, y: M.top, width: plotW, height: Hh - M.top - M.bottom, fill: "transparent", class: "hit-area" }, svg);
  }

  update(): void {
    const { app } = this;
    if (this.W < 100) return this.resize();
    const d = app.data;
    const stale = performance.now() - this.lastBuild > 700;
    const framesChanged = this.builtFrames !== d.frames.length;
    if ((framesChanged && (stale || this.builtFrames < 0)) || this.builtSel !== app.selected) this.build();
    const s = app.sample;
    const x = this.x(s.time_s);
    this.playhead.setAttribute("x1", String(x));
    this.playhead.setAttribute("x2", String(x));
    this.playLabel.setAttribute("x", String(clamp(x, M.left + 34, this.W - M.right - 34)));
    this.playLabel.textContent = clock(s.time_s);
    const classOf = new Map(d.trains.map((t) => [t.number, t.class]));
    const present = new Set<number>();
    for (const p of s.trains) {
      const cls = classOf.get(p.number);
      if (!cls) continue;
      present.add(p.number);
      let dot = this.dots.get(p.number);
      if (!dot) {
        dot = svgEl("circle", { r: 4, class: "now-dot" }, this.svg);
        dot.style.fill = CLASS_INFO[cls].colour;
        this.dots.set(p.number, dot);
      }
      dot.setAttribute("cx", String(x));
      dot.setAttribute("cy", String(this.y(p.front_m)));
    }
    for (const [n, dot] of this.dots) {
      if (!present.has(n)) {
        dot.remove();
        this.dots.delete(n);
      }
    }
  }
}
