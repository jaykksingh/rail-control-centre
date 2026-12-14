import type { App } from "../app";
import { ASPECT_CODE, clamp, h, km, svgEl, svgText } from "../util";
import {
  TrackGeom,
  drawHead,
  ensureDefs,
  setHead,
  wireInteraction,
  type Head,
} from "./panel";
import { TrainLayer } from "./trainlayer";

const ML = 56;
const MR = 40;
const H = 300;
const Y_MAIN = 150;
const Y_LOOP = 184;

interface Seg {
  el: SVGElement;
  cls: string;
}

interface SigRef {
  head: Head;
  label: SVGTextElement;
  name: string;
  index: number;
  kind: "four" | "pair";
}

/** The whole section as a control-room panel: track, blocks, signals, trains. */
export class Mimic {
  readonly el: HTMLDivElement;
  /** Zoom and fit buttons, for the caller to place. Null when not interactive. */
  readonly tools: HTMLElement | null = null;
  private svg: SVGSVGElement;
  private W = 0;
  private v0 = 0;
  private v1 = 0;
  private geom: TrackGeom | null = null;
  private trains!: TrainLayer;
  private blocks: Seg[] = [];
  private sections = new Map<string, Seg>();
  private sigs: SigRef[] = [];
  private pointLabels = new Map<string, SVGTextElement>();
  private builtVersion = -1;
  private dragging = false;
  private moved = false;

  constructor(
    private app: App,
    interactive: boolean,
    private initial: "fit" | "station" = "fit",
  ) {
    ensureDefs();
    this.el = h("div", "mimic");
    this.svg = svgEl("svg", { class: "mimic-svg", role: "img", "aria-label": "Section mimic diagram" });
    this.el.appendChild(this.svg);
    if (interactive) this.tools = this.addControls();
    new ResizeObserver(() => this.resize()).observe(this.el);
    wireInteraction(this.svg, app, () => {
      const was = this.moved;
      this.moved = false;
      return was;
    });
    if (interactive) this.addPanZoom();
  }

  private get len(): number {
    return this.app.data.section.length_m;
  }

  fit(): void {
    this.v0 = -260;
    this.v1 = this.len + 260;
    this.build();
  }

  zoomToStation(): void {
    const g = this.app.data.station;
    if (!g) return;
    this.v0 = g.home_m - 1500;
    this.v1 = g.exit_m + 1500;
    this.build();
  }

  private resize(): void {
    const w = this.el.clientWidth;
    if (w < 100 || Math.abs(w - this.W) < 1) return;
    this.W = w;
    if (this.v1 > this.v0) this.build();
    else if (this.initial === "station" && this.app.data.station) this.zoomToStation();
    else this.fit();
  }

  private addControls(): HTMLElement {
    const bar = h("div", "mimic-tools");
    const mk = (label: string, title: string, fn: () => void) => {
      const b = h("button", "tool", label, bar);
      b.title = title;
      b.addEventListener("click", fn);
    };
    mk("Fit", "Show the whole section", () => this.fit());
    mk("KSP", "Zoom to Kesarpur", () => this.zoomToStation());
    mk("+", "Zoom in", () => this.zoomBy(0.6, this.W / 2));
    mk("&minus;", "Zoom out", () => this.zoomBy(1 / 0.6, this.W / 2));
    h("span", "tools-hint", "Scroll to zoom, drag to pan", bar);
    return bar;
  }

  private zoomBy(factor: number, px: number): void {
    const plot = this.W - ML - MR;
    const at = this.v0 + ((px - ML) / plot) * (this.v1 - this.v0);
    const span = clamp((this.v1 - this.v0) * factor, 1800, this.len + 520);
    const frac = (px - ML) / plot;
    this.v0 = clamp(at - frac * span, -260, this.len + 260 - span);
    this.v1 = this.v0 + span;
    this.build();
  }

  private addPanZoom(): void {
    const svg = this.svg;
    svg.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const box = svg.getBoundingClientRect();
        this.zoomBy(Math.exp(e.deltaY * 0.0016), e.clientX - box.left);
      },
      { passive: false },
    );
    let startX = 0;
    let startV0 = 0;
    svg.addEventListener("pointerdown", (e) => {
      if ((e.target as Element).closest("[data-k]")) return;
      this.dragging = true;
      this.moved = false;
      startX = e.clientX;
      startV0 = this.v0;
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 3) this.moved = true;
      const span = this.v1 - this.v0;
      const per = span / (this.W - ML - MR);
      const v0 = clamp(startV0 - dx * per, -260, this.len + 260 - span);
      if (v0 !== this.v0) {
        this.v0 = v0;
        this.v1 = v0 + span;
        this.build();
      }
    });
    const end = () => {
      this.dragging = false;
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener("dblclick", () => this.fit());
  }

  /** Redraws everything that depends on the scale. */
  private build(): void {
    const { app, svg } = this;
    const d = app.data;
    const g = d.station;
    const L = d.section.length_m;
    const B = d.section.block_length_m;
    const W = this.W;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.replaceChildren();
    this.blocks = [];
    this.sections.clear();
    this.sigs = [];
    this.pointLabels.clear();
    this.builtVersion = app.dataVersion;
    if (this.v1 <= this.v0) {
      this.v0 = -260;
      this.v1 = L + 260;
    }
    const plot = W - ML - MR;
    const sx = (p: number) => ML + ((p - this.v0) / (this.v1 - this.v0)) * plot;
    const pxPerM = plot / (this.v1 - this.v0);
    const inView = (x: number, slack = 30) => x > ML - slack && x < W - MR + slack;

    // Ruler.
    const ruler = svgEl("g", { class: "ruler" }, svg);
    svgEl("line", { x1: ML, x2: W - MR, y1: 30, y2: 30, class: "ruler-line" }, ruler);
    const stepKm = [0.5, 1, 2, 5, 10].find((s) => s * 1000 * pxPerM >= 64) ?? 10;
    for (let m = Math.ceil(this.v0 / (stepKm * 1000)) * stepKm * 1000; m <= this.v1; m += stepKm * 1000) {
      if (m < 0 || m > L) continue;
      const x = sx(m);
      if (!inView(x, 0)) continue;
      svgEl("line", { x1: x, x2: x, y1: 26, y2: 34, class: "ruler-line" }, ruler);
      svgText(ruler, `${m / 1000}`, { x, y: 20, class: "ruler-text", "text-anchor": "middle" });
    }
    svgText(ruler, "km", { x: ML - 10, y: 20, class: "ruler-text", "text-anchor": "end" });

    // Station limits of the interlocked station.
    if (g) {
      const x0 = sx(g.home_m);
      const x1 = sx(g.exit_m + 200);
      svgEl("rect", { x: x0 - 6, y: 48, width: x1 - x0 + 12, height: H - 60, rx: 6, class: "zone" }, svg);
    }

    // Platforms and station boards.
    const boards = svgEl("g", { class: "boards" }, svg);
    for (const st of d.section.stations) {
      const isKsp = g !== null && st.code === g.code;
      let p0 = st.position_m - 300;
      let p1 = st.position_m + 300;
      if (st.position_m <= 0) [p0, p1] = [0, 600];
      if (st.position_m >= L) [p0, p1] = [L - 600, L];
      if (isKsp && g) [p0, p1] = [g.home_m + 200, g.starter_m];
      const x0 = sx(p0);
      const x1 = sx(p1);
      if (x1 < ML - 200 || x0 > W - MR + 200) continue;
      if (isKsp) {
        svgEl("rect", { x: x0, y: Y_MAIN + 9, width: x1 - x0, height: Y_LOOP - Y_MAIN - 18, rx: 2, class: "platform" }, svg);
      } else {
        svgEl("rect", { x: x0, y: Y_MAIN + 8, width: x1 - x0, height: 9, rx: 2, class: "platform" }, svg);
      }
      const cx = clamp((x0 + x1) / 2, ML + 70, W - MR - 70);
      const bx = isKsp ? cx : st.position_m <= 0 ? Math.max(cx, ML + 70) : cx;
      const board = svgEl("g", { class: "board", transform: `translate(${bx - 64},${Y_MAIN + 100})` }, boards);
      svgEl("rect", { width: 128, height: 40, rx: 6 }, board);
      svgText(board, st.code, { x: 12, y: 17, class: "board-code" });
      svgText(board, `km ${km(st.position_m)}`, { x: 116, y: 17, class: "board-km", "text-anchor": "end" });
      svgText(board, st.name, { x: 12, y: 32, class: "board-name" });
      svgEl("line", { x1: bx, x2: bx, y1: Y_MAIN + 100, y2: isKsp ? Y_LOOP + 10 : Y_MAIN + 18, class: "board-stem" }, svg);
    }

    // Track: one segment per block, so each can light up when occupied.
    const track = svgEl("g", { class: "track" }, svg);
    const n = d.signals.length ? Math.ceil(L / B) : 0;
    const home = g?.home_m ?? Infinity;
    const exit = g?.exit_m ?? -Infinity;
    for (let k = 0; k < n; k++) {
      const p0 = k * B;
      if (p0 >= home && p0 < exit) {
        this.blocks.push({ el: svgEl("path", {}, track), cls: "" });
        this.blocks[k].el.setAttribute("display", "none");
        continue;
      }
      const x0 = sx(p0) + 0.75;
      const x1 = sx(Math.min(L, p0 + B)) - 0.75;
      const el = svgEl("path", { d: `M${x0} ${Y_MAIN}H${Math.max(x0, x1)}`, class: "trk" }, track);
      this.blocks.push({ el, cls: "trk" });
    }

    // Station sections: main, loop, points.
    if (g) {
      this.geom = new TrackGeom(sx, g, Y_MAIN, Y_LOOP, 12);
      for (const name of ["P1", "MAIN", "LOOP", "P2"]) {
        const el = svgEl("path", { d: this.geom.path(name), class: "trk" }, track);
        this.sections.set(name, { el, cls: "trk" });
      }
      for (const [name, pos] of [["101", g.home_m + 200], ["102", g.starter_m]] as const) {
        const x = sx(pos);
        svgEl("circle", { cx: x, cy: Y_MAIN, r: 2.5, class: "point-dot" }, svg);
        if (pxPerM * 2000 > 130) {
          this.pointLabels.set(name, svgText(svg, name, { x, y: Y_MAIN - 9, class: "point-text", "text-anchor": "middle" }));
        }
      }
    } else {
      this.geom = null;
    }

    // Signals.
    const sigs = svgEl("g", { class: "signals" }, svg);
    for (const s of d.signals) {
      const x = sx(s.position_m);
      if (!inView(x)) continue;
      const head = drawHead(sigs, x, Y_MAIN, s.kind === "advanced_starter" ? 38 : 30, true);
      const label = svgText(sigs, s.name, { x, y: Y_MAIN - (s.kind === "advanced_starter" ? 38 : 30) - 56, class: "sig-text", "text-anchor": "middle" });
      this.sigs.push({ head: head, label, name: s.name, index: s.index, kind: "four" });
      const hit = svgEl("rect", { x: x - 12, y: Y_MAIN - 100, width: 24, height: 96, class: "hit", "data-k": "signal", "data-id": s.name }, sigs);
      hit.style.cursor = "pointer";
    }
    if (g) {
      const x = sx(g.starter_m) - 4;
      if (inView(x)) {
        const head = drawHead(sigs, x, Y_MAIN, 24, false);
        const label = svgText(sigs, "S3/S4", { x, y: Y_MAIN - 24 - 32, class: "sig-text", "text-anchor": "middle" });
        if (sx(g.exit_m) - sx(g.starter_m) < 36) label.setAttribute("display", "none");
        this.sigs.push({ head, label, name: "S3/S4", index: -1, kind: "pair" });
        svgEl("rect", { x: x - 8, y: Y_MAIN - 60, width: 16, height: 56, class: "hit", "data-k": "signal", "data-id": "S3" }, sigs).style.cursor = "pointer";
      }
    }
    svgText(svg, "UP LINE  →", { x: ML, y: 48, class: "line-label" });

    this.trains = new TrainLayer(svg, app, {
      rows: () => [Y_MAIN + 50, Y_MAIN + 72],
      side: () => 1,
      thickness: 9,
    });
    this.updateStatic();
  }

  /** Per-frame refresh of lit track, lamps and trains. */
  update(): void {
    if (this.builtVersion < 0 || this.W < 100) {
      this.resize();
      if (this.builtVersion < 0) return;
    }
    this.updateStatic();
    const geom = this.geom;
    if (geom) this.trains.update(geom, ML, this.W - MR);
  }

  private set(seg: Seg, cls: string): void {
    if (seg.cls === cls) return;
    seg.cls = cls;
    seg.el.setAttribute("class", cls);
  }

  private updateStatic(): void {
    const { app } = this;
    const d = app.data;
    const s = app.sample;
    const L = d.section.length_m;
    const B = d.section.block_length_m;
    const g = d.station;

    const occ = new Set<number>();
    for (const t of s.trains) {
      const lo = Math.floor(Math.max(0, t.rear_m) / B);
      const hi = Math.floor(Math.min(L - 1e-6, t.front_m) / B);
      for (let k = lo; k <= hi; k++) occ.add(k);
    }
    this.blocks.forEach((b, k) => {
      if (b.el.getAttribute("display") === "none") return;
      this.set(b, occ.has(k) ? "trk occ" : "trk");
    });

    const st = s.station;
    if (g) {
      const lock = new Map((st?.locked_sections ?? []).map((l) => [l.section, l.route]));
      const busy = new Set(st?.occupied ?? []);
      for (const [name, seg] of this.sections) {
        const route = lock.get(name);
        this.set(seg, `trk${route ? " lock" : ""}${busy.has(name) ? " occ" : ""}`);
        if (route) {
          seg.el.setAttribute("data-k", "route");
          seg.el.setAttribute("data-id", route);
        } else {
          seg.el.removeAttribute("data-k");
          seg.el.removeAttribute("data-id");
        }
      }
      for (const p of st?.points ?? []) {
        const label = this.pointLabels.get(p.name);
        if (label) label.textContent = `${p.name} ${p.position === "Normal" ? "N" : "R"}`;
      }
    }

    const hold = new Set(s.holds.map((x) => x.signal));
    for (const sig of this.sigs) {
      if (sig.kind === "pair") {
        const clear = (st?.signals ?? []).some((x) => (x.name === "S3" || x.name === "S4") && x.clear);
        setHead(sig.head, clear ? "Green" : "Red");
        continue;
      }
      const aspect = s.aspects[sig.index] ?? "Green";
      setHead(sig.head, aspect);
      const text = `${sig.name} ${ASPECT_CODE[aspect]}${hold.has(sig.name) ? " HOLD" : ""}`;
      if (sig.label.textContent !== text) sig.label.textContent = text;
      sig.label.classList.toggle("held", hold.has(sig.name));
    }
  }
}

export function legendHtml(): string {
  return `<span class="key"><i class="lamp-key r"></i>Red</span><span class="key"><i class="lamp-key y"></i>Yellow</span>
    <span class="key"><i class="lamp-key yy"></i>Double yellow</span><span class="key"><i class="lamp-key g"></i>Green</span>
    <span class="key"><i class="trk-key occ"></i>Occupied</span><span class="key"><i class="trk-key lock"></i>Route set</span>`;
}
