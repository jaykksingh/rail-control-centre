import type { App } from "../app";
import { escapeHtml, h } from "../util";
import { Mimic, legendHtml } from "./mimic";
import type { View } from "./view";

/** The section mimic diagram, with a zoomed inset of the station. */
export class MimicView implements View {
  readonly el: HTMLElement;
  private main: Mimic;
  private inset: Mimic;

  constructor(app: App) {
    this.el = h("section", "view mimic-view");
    const head = h("header", "view-head", "", this.el);
    h("div", "", "<h1>Section mimic</h1><p>The whole section as a control-room panel. Scroll to zoom, drag to pan, double-click to fit. Click a train to highlight it.</p>", head);
    const a = h("div", "panel mimic-panel", "", this.el);
    const bar = h("div", "panel-bar", `<div class="legend">${legendHtml()}</div>`, a);
    this.main = new Mimic(app, true);
    if (this.main.tools) bar.appendChild(this.main.tools);
    a.appendChild(this.main.el);
    const code = escapeHtml(app.data.station?.code ?? "");
    const b = h("div", "panel mimic-panel", `<div class="panel-title">Inset: ${code} station, main and loop lines</div>`, this.el);
    this.inset = new Mimic(app, false, "station");
    b.appendChild(this.inset.el);
  }

  update(): void {
    this.main.update();
    this.inset.update();
  }
}
