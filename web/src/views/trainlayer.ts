import type { App } from "../app";
import { CLASS_INFO, svgEl } from "../util";
import { loopTrains, type TrackGeom } from "./panel";

interface Glyph {
  g: SVGGElement;
  body: SVGPolylineElement;
  outline: SVGPolylineElement;
  hit: SVGPolylineElement;
  leader: SVGLineElement;
  pill: SVGGElement;
  pillBg: SVGRectElement;
  dot: SVGCircleElement;
  text: SVGTextElement;
  seen: boolean;
  label: string;
}

export interface TrainLayerOptions {
  /** Pixel rows where tags may stand, for a train on the main line or on the loop. */
  rows: (onLoop: boolean) => number[];
  /** Leader runs down (+1) or up (-1) from the track to the tag. */
  side: (onLoop: boolean) => 1 | -1;
  thickness: number;
}

/** Draws every train in the sample as a coloured body with a number tag. */
export class TrainLayer {
  readonly g: SVGGElement;
  private pool = new Map<number, Glyph>();

  constructor(
    parent: Element,
    private app: App,
    private opts: TrainLayerOptions,
  ) {
    this.g = svgEl("g", { class: "trains" }, parent);
  }

  clear(): void {
    this.g.replaceChildren();
    this.pool.clear();
  }

  update(geom: TrackGeom, minX: number, maxX: number): void {
    const { app } = this;
    const sample = app.sample;
    const onLoop = loopTrains(app);
    const classOf = new Map(app.data.trains.map((t) => [t.number, t.class]));
    for (const gl of this.pool.values()) gl.seen = false;

    const tags: { gl: Glyph; x0: number; x1: number; loop: boolean; yTrack: number; width: number }[] = [];
    for (const t of sample.trains) {
      const cls = classOf.get(t.number);
      if (!cls) continue;
      // A train holding a loop route is on the loop only once it is past the points.
      const loop = onLoop.has(t.number) && t.front_m > geom.g.home_m + 200;
      const pts = geom.body(Math.max(0, t.rear_m), Math.max(0, t.front_m), loop);
      const xr = pts[0][0];
      const xf = pts[pts.length - 1][0];
      if (xf < minX - 80 || xr > maxX + 80) continue;
      let gl = this.pool.get(t.number);
      if (!gl) {
        gl = this.create(t.number);
        this.pool.set(t.number, gl);
      }
      gl.seen = true;
      const colour = CLASS_INFO[cls].colour;
      // A body is at least a few pixels long so a short train stays visible.
      const list = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`);
      if (xf - xr < 6) list[0] = `${(xf - 6).toFixed(1)},${pts[0][1].toFixed(1)}`;
      const ptsAttr = list.join(" ");
      gl.body.setAttribute("points", ptsAttr);
      gl.outline.setAttribute("points", ptsAttr);
      gl.hit.setAttribute("points", ptsAttr);
      gl.body.style.stroke = colour;
      const selected = app.selected === t.number;
      gl.g.classList.toggle("sel", selected);
      gl.g.classList.toggle("dim", app.selected !== null && !selected);
      const status = t.status;
      gl.dot.setAttribute("class", `dot ${status}`);
      const label = `${t.number}`;
      const short = CLASS_INFO[cls].short;
      const text = status === "held" ? `${label} ${short} HELD` : `${label} ${short}`;
      if (gl.label !== text) {
        gl.label = text;
        gl.text.textContent = text;
        gl.pillBg.setAttribute("fill", colour);
      }
      const width = text.length * 6.4 + 24;
      tags.push({ gl, x0: xr, x1: xf, loop, yTrack: pts[pts.length - 1][1], width });
    }
    for (const [n, gl] of this.pool) {
      if (!gl.seen) {
        gl.g.remove();
        this.pool.delete(n);
      }
    }

    // Place tags: left to right, each in the first row where it does not touch the last one.
    tags.sort((a, b) => a.x1 - b.x1);
    const edge = new Map<string, number>();
    for (const tg of tags) {
      const rows = this.opts.rows(tg.loop);
      const side = this.opts.side(tg.loop);
      const centre = Math.min(maxX - tg.width / 2, Math.max(minX + tg.width / 2, (tg.x0 + tg.x1) / 2));
      const left = centre - tg.width / 2;
      let row = 0;
      for (let r = 0; r < rows.length; r++) {
        const last = edge.get(String(rows[r])) ?? -1e9;
        if (last + 6 <= left) {
          row = r;
          break;
        }
        row = rows.length - 1;
      }
      edge.set(String(rows[row]), left + tg.width);
      const y = rows[row];
      const { gl } = tg;
      gl.pillBg.setAttribute("x", String(left));
      gl.pillBg.setAttribute("y", String(y));
      gl.pillBg.setAttribute("width", String(tg.width));
      gl.dot.setAttribute("cx", String(left + 10));
      gl.dot.setAttribute("cy", String(y + 9));
      gl.text.setAttribute("x", String(left + 19));
      gl.text.setAttribute("y", String(y + 13));
      const lx = Math.min(tg.x1, Math.max(tg.x0, centre));
      gl.leader.setAttribute("x1", String(lx));
      gl.leader.setAttribute("x2", String(lx));
      gl.leader.setAttribute("y1", String(tg.yTrack + side * (this.opts.thickness / 2 + 1)));
      gl.leader.setAttribute("y2", String(side === 1 ? y : y + 18));
      gl.leader.style.stroke = gl.body.style.stroke;
    }
  }

  private create(number: number): Glyph {
    const g = svgEl("g", { class: "train", "data-k": "train", "data-id": number }, this.g);
    const leader = svgEl("line", { class: "leader" }, g);
    const outline = svgEl("polyline", { class: "train-outline", fill: "none", "stroke-width": this.opts.thickness + 4 }, g);
    const body = svgEl("polyline", { class: "train-body", fill: "none", "stroke-width": this.opts.thickness }, g);
    const hit = svgEl("polyline", { class: "train-hit", fill: "none", "stroke-width": this.opts.thickness + 14 }, g);
    const pill = svgEl("g", { class: "pill" }, g);
    const pillBg = svgEl("rect", { height: 18, rx: 4 }, pill);
    const dot = svgEl("circle", { r: 3.5, class: "dot" }, pill);
    const text = svgEl("text", { class: "pill-text" }, pill);
    return { g, body, outline, hit, leader, pill, pillBg, dot, text, seen: true, label: "" };
  }
}
