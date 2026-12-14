import "./style.css";

// ---- Types: the JSON written by `rcc demo` -------------------------------

type Aspect = "Red" | "Yellow" | "DoubleYellow" | "Green";
type TrainClass = "PremiumExpress" | "Suburban" | "MailExpress" | "Passenger" | "Freight";

interface Station {
  code: string;
  name: string;
  position_m: number;
}

interface TrainPosition {
  number: number;
  front_m: number;
  rear_m: number;
  speed_kmh: number;
}

interface StationGeometry {
  code: string;
  home_m: number;
  starter_m: number;
  exit_m: number;
  sections: { name: string; from_m: number; to_m: number }[];
}

interface StationFrame {
  routes: string[];
  points: { name: string; position: "Normal" | "Reverse" }[];
  signals: { name: string; clear: boolean }[];
  occupied: string[];
}

interface LogEvent {
  time_s: number;
  kind: "route_set" | "route_refused" | "route_released" | "points_moved";
  train: number | null;
  subject: string;
  detail: string;
}

interface Frame {
  time_s: number;
  trains: TrainPosition[];
  aspects: Aspect[];
  station: StationFrame | null;
}

interface TrainSummary {
  number: number;
  class: TrainClass;
  depart_s: number;
  entered_s: number | null;
  arrived_s: number | null;
}

interface RunReport {
  section: { length_m: number; block_length_m: number; stations: Station[]; station: StationGeometry | null };
  signals_m: number[];
  dt_s: number;
  end_time_s: number;
  trains: TrainSummary[];
  frames: Frame[];
  checksum: string;
  spads: number;
  max_block_occupancy: number;
  events: LogEvent[];
  route_conflicts: number;
  station_overlaps: number;
}

// ---- Presentation constants ----------------------------------------------

/** Fixed class-to-colour mapping: colour follows the class, never its rank. */
const CLASSES: Record<TrainClass, { label: string; slot: number }> = {
  PremiumExpress: { label: "Premium express", slot: 1 },
  Suburban: { label: "Suburban EMU", slot: 2 },
  MailExpress: { label: "Mail / Express", slot: 3 },
  Passenger: { label: "Passenger / MEMU", slot: 4 },
  Freight: { label: "Goods", slot: 5 },
};
const CLASS_ORDER = Object.keys(CLASSES) as TrainClass[];

const ASPECT_CODE: Record<Aspect, string> = {
  Red: "R",
  Yellow: "Y",
  DoubleYellow: "YY",
  Green: "G",
};
const ASPECT_LAMP: Record<Aspect, string> = {
  Red: "var(--lamp-red)",
  Yellow: "var(--lamp-yellow)",
  DoubleYellow: "var(--lamp-yellow)",
  Green: "var(--lamp-green)",
};

/** Simulation time 0 is shown as 06:00 on the 24-hour clock. */
const CLOCK_START_S = 6 * 3600;

const SVG_NS = "http://www.w3.org/2000/svg";

// ---- Helpers ----------------------------------------------------------------

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent?.appendChild(node);
  return node;
}

function svgText(parent: Element, text: string, attrs: Record<string, string | number>): void {
  svgEl("text", attrs, parent).textContent = text;
}

const pad = (n: number) => String(n).padStart(2, "0");

function clock(t: number, seconds = false): string {
  const s = Math.round(CLOCK_START_S + t);
  const hhmm = `${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor((s % 3600) / 60))}`;
  return seconds ? `${hhmm}:${pad(s % 60)}` : hhmm;
}

const classColour = (c: TrainClass) => `var(--series-${CLASSES[c].slot})`;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function nearestFrame(frames: Frame[], t: number): number {
  let best = 0;
  for (let i = 1; i < frames.length; i++) {
    if (Math.abs(frames[i].time_s - t) < Math.abs(frames[best].time_s - t)) best = i;
  }
  return best;
}

// ---- Control chart: time across, distance up, one line per train ----------

function drawControlChart(
  svg: SVGSVGElement,
  tooltip: HTMLDivElement,
  r: RunReport,
  onPick: (frame: number) => void,
): (frame: number) => void {
  const W = 960;
  const H = 400;
  const m = { top: 16, right: 24, bottom: 36, left: 56 };
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const tMax = r.frames[r.frames.length - 1].time_s;
  const L = r.section.length_m;
  const x = (t: number) => m.left + (t / tMax) * (W - m.left - m.right);
  const y = (pos: number) => H - m.bottom - (clamp(pos, 0, L) / L) * (H - m.top - m.bottom);

  // Stations as horizontal grid lines, labelled by code.
  for (const st of r.section.stations) {
    const sy = y(st.position_m);
    svgEl("line", { x1: m.left, x2: W - m.right, y1: sy, y2: sy, class: "grid" }, svg);
    svgText(svg, st.code, { x: m.left - 8, y: sy + 4, "text-anchor": "end", class: "axis-label" });
  }
  // Time axis, ticks every 10 minutes.
  svgEl("line", { x1: m.left, x2: W - m.right, y1: H - m.bottom, y2: H - m.bottom, class: "axis" }, svg);
  for (let t = 0; t <= tMax; t += 600) {
    const tx = x(t);
    svgEl("line", { x1: tx, x2: tx, y1: H - m.bottom, y2: H - m.bottom + 4, class: "axis" }, svg);
    svgText(svg, clock(t), { x: tx, y: H - m.bottom + 18, "text-anchor": "middle", class: "axis-label" });
  }

  // Train paths.
  const classOf = new Map(r.trains.map((t) => [t.number, t.class]));
  const paths = new Map<number, [number, number][]>();
  for (const f of r.frames) {
    for (const p of f.trains) {
      const pts = paths.get(p.number) ?? [];
      pts.push([x(f.time_s), y(p.front_m)]);
      paths.set(p.number, pts);
    }
  }
  for (const [num, pts] of paths) {
    const cls = classOf.get(num);
    if (!cls) continue;
    svgEl(
      "polyline",
      {
        points: pts.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" "),
        fill: "none",
        stroke: classColour(cls),
        "stroke-width": 2,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      },
      svg,
    );
    const [sx, sy] = pts[0];
    svgText(svg, String(num), { x: sx + 4, y: sy - 6, class: "train-label" });
  }

  // Selected-frame marker, hover crosshair, and the hit area on top.
  const marker = svgEl("line", { y1: m.top, y2: H - m.bottom, class: "marker" }, svg);
  const cross = svgEl("line", { y1: m.top, y2: H - m.bottom, class: "crosshair", visibility: "hidden" }, svg);
  const hit = svgEl(
    "rect",
    { x: m.left, y: m.top, width: W - m.left - m.right, height: H - m.top - m.bottom, fill: "transparent" },
    svg,
  );

  const frameAtPointer = (ev: MouseEvent) => {
    const box = svg.getBoundingClientRect();
    const vx = ((ev.clientX - box.left) / box.width) * W;
    const t = clamp((vx - m.left) / (W - m.left - m.right), 0, 1) * tMax;
    return nearestFrame(r.frames, t);
  };

  hit.addEventListener("mousemove", (ev) => {
    const i = frameAtPointer(ev);
    const f = r.frames[i];
    const fx = x(f.time_s);
    cross.setAttribute("x1", String(fx));
    cross.setAttribute("x2", String(fx));
    cross.setAttribute("visibility", "visible");

    const rows = f.trains
      .slice()
      .sort((a, b) => b.front_m - a.front_m)
      .map((p) => {
        const cls = classOf.get(p.number) ?? "Freight";
        const km = (clamp(p.front_m, 0, L) / 1000).toFixed(1);
        return `<div><i style="background:${classColour(cls)}"></i>${p.number} ${escapeHtml(
          CLASSES[cls].label,
        )} · km ${km} · ${Math.round(p.speed_kmh)} km/h</div>`;
      })
      .join("");
    tooltip.innerHTML = `<div class="time">${clock(f.time_s, true)}</div>${rows || "<div>No trains in section</div>"}`;
    tooltip.hidden = false;

    const card = tooltip.parentElement!.getBoundingClientRect();
    const left = ev.clientX - card.left + 14;
    const maxLeft = card.width - tooltip.offsetWidth - 8;
    tooltip.style.left = `${left > maxLeft ? ev.clientX - card.left - tooltip.offsetWidth - 14 : left}px`;
    tooltip.style.top = `${ev.clientY - card.top + 14}px`;
  });
  hit.addEventListener("mouseleave", () => {
    cross.setAttribute("visibility", "hidden");
    tooltip.hidden = true;
  });
  hit.addEventListener("click", (ev) => onPick(frameAtPointer(ev)));

  return (i: number) => {
    const fx = x(r.frames[i].time_s);
    marker.setAttribute("x1", String(fx));
    marker.setAttribute("x2", String(fx));
  };
}

// ---- Section diagram: track, block occupancy, signal aspects, trains ------

function drawSection(svg: SVGSVGElement, r: RunReport): (frame: number) => void {
  const W = 960;
  const H = 170;
  const m = { left: 24, right: 24 };
  const L = r.section.length_m;
  const B = r.section.block_length_m;
  const sx = (pos: number) => m.left + (clamp(pos, 0, L) / L) * (W - m.left - m.right);
  const trackY = 100;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  svgEl("line", { x1: sx(0), x2: sx(L), y1: trackY, y2: trackY, class: "track" }, svg);
  for (const st of r.section.stations) {
    const px = sx(st.position_m);
    svgEl("line", { x1: px, x2: px, y1: trackY + 26, y2: trackY + 34, class: "axis" }, svg);
    const anchor = st.position_m <= 0 ? "start" : st.position_m >= L ? "end" : "middle";
    svgText(svg, `${st.code} · km ${(st.position_m / 1000).toFixed(1)}`, {
      x: px,
      y: trackY + 50,
      "text-anchor": anchor,
      class: "axis-label",
    });
  }

  const layer = svgEl("g", {}, svg);
  const classOf = new Map(r.trains.map((t) => [t.number, t.class]));

  return (i: number) => {
    layer.replaceChildren();
    const f = r.frames[i];

    // Occupied block sections.
    const nBlocks = r.signals_m.length;
    const occupied = new Set<number>();
    for (const p of f.trains) {
      const lo = Math.floor(clamp(p.rear_m, 0, L) / B);
      const hi = Math.floor(clamp(p.front_m, 0, L - 1e-6) / B);
      for (let k = Math.max(0, lo); k <= Math.min(nBlocks - 1, hi); k++) occupied.add(k);
    }
    for (const k of occupied) {
      const x0 = sx(k * B);
      const x1 = sx(Math.min((k + 1) * B, L));
      svgEl("rect", { x: x0, y: trackY - 9, width: x1 - x0, height: 18, rx: 2, class: "occupied" }, layer);
    }

    // Signals: post, lamp(s), and the aspect code so colour is never the only cue.
    const g = r.section.station;
    r.signals_m.forEach((pos, k) => {
      // Inside the station, routes replace the automatic signals (see the station panel).
      if (g && pos > g.home_m && pos < g.exit_m) return;
      const aspect = f.aspects[k];
      const px = sx(pos);
      svgEl("line", { x1: px, x2: px, y1: trackY - 4, y2: trackY - 40, class: "post" }, layer);
      const lamps = aspect === "DoubleYellow" ? [trackY - 46, trackY - 58] : [trackY - 46];
      for (const ly of lamps) {
        svgEl("circle", { cx: px, cy: ly, r: 5, fill: ASPECT_LAMP[aspect], class: "lamp" }, layer);
      }
      svgText(layer, ASPECT_CODE[aspect], { x: px, y: trackY - 70, "text-anchor": "middle", class: "aspect-code" });
    });

    // Trains.
    for (const p of f.trains) {
      const cls = classOf.get(p.number) ?? "Freight";
      const x0 = sx(p.rear_m);
      const x1 = sx(p.front_m);
      if (x1 - x0 <= 0) continue;
      svgEl("rect", { x: x0, y: trackY - 5, width: x1 - x0, height: 10, rx: 2, fill: classColour(cls) }, layer);
      svgText(layer, String(p.number), {
        x: (x0 + x1) / 2,
        y: trackY + 20,
        "text-anchor": "middle",
        class: "number",
      });
    }
  };
}

// ---- Station panel: routes, points and signals of the interlocked station ---

/** Track sections each up-direction route locks. Mirrors `crossing_station()` in rcc-interlocking. */
const ROUTE_SECTIONS: Record<string, string[]> = {
  "S1-MAIN": ["P1", "MAIN"],
  "S1-LOOP": ["P1", "LOOP"],
  "S3-EAST": ["P2", "EA"],
  "S4-EAST": ["P2", "EA"],
};

function drawStation(svg: SVGSVGElement, list: HTMLElement, r: RunReport): (frame: number) => void {
  const g = r.section.station!;
  const W = 960;
  const H = 200;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const left = 40;
  const right = W - 40;
  const end = g.sections.reduce((m, s) => Math.max(m, s.to_m), 0);
  const x = (pos: number) => left + ((pos - g.home_m) / (end - g.home_m)) * (right - left);
  const yMain = 80;
  const yLoop = 140;
  const ext = (name: string) => g.sections.find((s) => s.name === name)!;

  const secLine = (name: string, x0: number, x1: number, y0: number, y1: number) => {
    const line = svgEl("line", { x1: x0, x2: x1, y1: y0, y2: y1, class: "sec" }, svg);
    return { name, line };
  };
  const p1 = ext("P1");
  const ln = ext("MAIN");
  const p2 = ext("P2");
  const ea = ext("EA");
  const pieces = [
    secLine("P1", x(p1.from_m), x(p1.to_m), yMain, yMain),
    secLine("MAIN", x(ln.from_m), x(ln.to_m), yMain, yMain),
    secLine("LOOP", x(ln.from_m) + 30, x(ln.to_m) - 30, yLoop, yLoop),
    secLine("LOOP", x(p1.to_m), x(ln.from_m) + 30, yMain, yLoop),
    secLine("LOOP", x(ln.to_m) - 30, x(p2.from_m), yLoop, yMain),
    secLine("P2", x(p2.from_m), x(p2.to_m), yMain, yMain),
    secLine("EA", x(ea.from_m), x(ea.to_m), yMain, yMain),
  ];
  for (const sec of g.sections) {
    const px = x((sec.from_m + sec.to_m) / 2);
    const py = sec.name === "LOOP" ? yLoop + 22 : sec.name === "MAIN" ? yMain - 16 : yMain + 22;
    if (sec.name === "MAIN") {
      svgText(svg, "MAIN line", { x: px, y: py, "text-anchor": "middle", class: "axis-label" });
    } else if (sec.name === "LOOP") {
      svgText(svg, "LOOP line", { x: px, y: py, "text-anchor": "middle", class: "axis-label" });
    } else {
      svgText(svg, sec.name, { x: px, y: py, "text-anchor": "middle", class: "axis-label" });
    }
  }

  const pointLabels = new Map<string, SVGTextElement>();
  const pointAt: [string, number][] = [
    ["101", x(p1.to_m)],
    ["102", x(p2.from_m)],
  ];
  for (const [name, px] of pointAt) {
    svgEl("circle", { cx: px, cy: yMain, r: 4, class: "point" }, svg);
    const label = svgEl("text", { x: px, y: yMain - 52, "text-anchor": "middle", class: "aspect-code" }, svg);
    pointLabels.set(name, label);
  }

  const lamps = new Map<string, { lamp: SVGCircleElement; code: SVGTextElement }>();
  const signalAt: [string, number, number][] = [
    ["S1", x(g.home_m), yMain],
    ["S3", x(g.starter_m), yMain],
    ["S4", x(g.starter_m), yLoop],
  ];
  for (const [name, px, py] of signalAt) {
    svgEl("line", { x1: px, x2: px, y1: py - 4, y2: py - 22, class: "post" }, svg);
    const lamp = svgEl("circle", { cx: px, cy: py - 28, r: 5, class: "lamp" }, svg);
    const code = svgEl("text", { x: px - 10, y: py - 24, "text-anchor": "end", class: "aspect-code" }, svg);
    code.textContent = name;
    lamps.set(name, { lamp, code });
  }

  return (i: number) => {
    const f = r.frames[i];
    const st = f.station;
    if (!st) return;
    const locked = new Set(st.routes.flatMap((id) => ROUTE_SECTIONS[id] ?? []));
    const busy = new Set(st.occupied);
    for (const { name, line } of pieces) {
      line.setAttribute("class", `sec${locked.has(name) ? " locked" : ""}${busy.has(name) ? " busy" : ""}`);
    }
    for (const p of st.points) {
      const label = pointLabels.get(p.name);
      if (label) label.textContent = `${p.name} ${p.position === "Normal" ? "N" : "R"}`;
    }
    for (const s of st.signals) {
      const l = lamps.get(s.name);
      if (!l) continue;
      l.lamp.setAttribute("fill", s.clear ? "var(--lamp-green)" : "var(--lamp-red)");
      l.code.textContent = `${s.name} ${s.clear ? "G" : "R"}`;
    }

    const shown = r.events.filter((e) => e.time_s <= f.time_s).slice(-8);
    list.innerHTML =
      `<div class="routes">Routes set: ${st.routes.length ? st.routes.map(escapeHtml).join(", ") : "none"}</div>` +
      (shown.length
        ? shown
            .map(
              (e) =>
                `<div class="${e.kind === "route_refused" ? "refused" : ""}"><span class="mono">${clock(e.time_s, true)}</span> ${escapeHtml(e.detail)}</div>`,
            )
            .join("")
        : "<div>No route activity yet</div>");
  };
}

// ---- Page ---------------------------------------------------------------------

function render(app: HTMLElement, r: RunReport): void {
  const arrived = r.trains.filter((t) => t.arrived_s !== null).length;
  const minutes = Math.round(r.end_time_s / 60);
  const present = new Set(r.trains.map((t) => t.class));
  const legend = CLASS_ORDER.filter((c) => present.has(c))
    .map((c) => `<span><i style="background:${classColour(c)}"></i>${CLASSES[c].label}</span>`)
    .join("");
  const stationNames = r.section.stations.map((s) => `${s.name} (${s.code})`).join(", ");

  const rows = r.trains
    .map((t) => {
      const run = t.entered_s !== null && t.arrived_s !== null ? ((t.arrived_s - t.entered_s) / 60).toFixed(1) : "–";
      return `<tr><td>${t.number}</td><td>${CLASSES[t.class].label}</td><td>${clock(t.depart_s, true)}</td>
        <td>${t.entered_s !== null ? clock(t.entered_s, true) : "–"}</td>
        <td>${t.arrived_s !== null ? clock(t.arrived_s, true) : "–"}</td><td>${run}</td></tr>`;
    })
    .join("");

  app.innerHTML = `
    <main>
      <h1>Rail Control Centre</h1>
      <p class="subtitle">Demo section, one running line, automatic block signalling with four-aspect colour-light
        signals every ${(r.section.block_length_m / 1000).toFixed(1)} km. Stations: ${escapeHtml(stationNames)}.</p>

      <div class="tiles">
        <div class="tile"><div class="label">Trains through the section</div>
          <div class="value">${arrived} / ${r.trains.length}</div></div>
        <div class="tile"><div class="label">Time simulated</div><div class="value">${minutes} min</div></div>
        <div class="tile"><div class="label">Signals passed at danger</div>
          <div class="value">${r.spads}${r.spads === 0 ? '<span class="ok">✓ none</span>' : ""}</div></div>
        <div class="tile"><div class="label">Most trains in one block</div>
          <div class="value">${r.max_block_occupancy}${r.max_block_occupancy <= 1 ? '<span class="ok">✓ safe</span>' : ""}</div></div>
        ${
          r.section.station
            ? `<div class="tile"><div class="label">Routes set / refused</div>
          <div class="value">${r.events.filter((e) => e.kind === "route_set").length} / ${
            r.events.filter((e) => e.kind === "route_refused").length
          }</div></div>
        <div class="tile"><div class="label">Conflicting routes set together</div>
          <div class="value">${r.route_conflicts}${r.route_conflicts === 0 ? '<span class="ok">✓ none</span>' : ""}</div></div>`
            : ""
        }
        <div class="tile"><div class="label">Run checksum</div><div class="value mono">${r.checksum}</div></div>
      </div>

      <section class="card">
        <h2>Control chart: train paths through the section</h2>
        <p class="note">Time on the 24-hour clock across, distance up. Hover for train details; click to jump the
          section view to that moment.</p>
        <div class="legend">${legend}</div>
        <svg id="chart" role="img" aria-label="Time-distance control chart"></svg>
        <div class="tooltip" id="tooltip" hidden></div>
      </section>

      <section class="card">
        <h2>Section view</h2>
        <p class="note">Shaded block sections are occupied. Each signal shows its aspect: R red, Y yellow,
          YY double yellow, G green.</p>
        <svg id="section" role="img" aria-label="Section diagram at the selected time"></svg>
        <div class="controls">
          <button id="back" title="Step back">◀</button>
          <button id="play" title="Play or pause">Play</button>
          <button id="fwd" title="Step forward">▶</button>
          <input id="slider" type="range" min="0" max="${r.frames.length - 1}" step="1" aria-label="Replay time" />
          <output id="readout"></output>
        </div>
      </section>

      ${
        r.section.station
          ? `<section class="card">
        <h2>Station ${escapeHtml(r.section.station.code)}: routes, points and signals</h2>
        <p class="note">Worked by the route-setting interlocking. Locked sections are dashed, occupied sections are
          heavy. Points show N (normal) or R (reverse); signals show G (clear) or R (at danger). A refused route
          holds the train at the signal.</p>
        <svg id="station" role="img" aria-label="Station routes, points and signals at the selected time"></svg>
        <div class="oplog" id="oplog"></div>
      </section>`
          : ""
      }

      <section class="card">
        <details>
          <summary>Train table</summary>
          <table>
            <thead><tr><th>Train</th><th>Class</th><th>Booked</th><th>Entered</th><th>Cleared section</th>
              <th>Run time (min)</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </details>
      </section>
    </main>`;

  const slider = app.querySelector<HTMLInputElement>("#slider")!;
  const readout = app.querySelector<HTMLOutputElement>("#readout")!;
  const playButton = app.querySelector<HTMLButtonElement>("#play")!;

  let current = 0;
  let timer: number | undefined;

  const updateSection = drawSection(app.querySelector<SVGSVGElement>("#section")!, r);
  const updateMarker = drawControlChart(
    app.querySelector<SVGSVGElement>("#chart")!,
    app.querySelector<HTMLDivElement>("#tooltip")!,
    r,
    (i) => setFrame(i),
  );

  const updateStation = r.section.station
    ? drawStation(app.querySelector<SVGSVGElement>("#station")!, app.querySelector<HTMLElement>("#oplog")!, r)
    : () => {};

  function setFrame(i: number): void {
    current = clamp(i, 0, r.frames.length - 1);
    slider.value = String(current);
    readout.textContent = clock(r.frames[current].time_s, true);
    updateSection(current);
    updateStation(current);
    updateMarker(current);
  }

  function stop(): void {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
    playButton.textContent = "Play";
  }

  slider.addEventListener("input", () => setFrame(Number(slider.value)));
  app.querySelector("#back")!.addEventListener("click", () => setFrame(current - 1));
  app.querySelector("#fwd")!.addEventListener("click", () => setFrame(current + 1));
  playButton.addEventListener("click", () => {
    if (timer !== undefined) return stop();
    playButton.textContent = "Pause";
    timer = window.setInterval(() => {
      if (current >= r.frames.length - 1) stop();
      else setFrame(current + 1);
    }, 200);
  });

  // Open on the busiest moment of the run.
  let busiest = 0;
  r.frames.forEach((f, i) => {
    if (f.trains.length > r.frames[busiest].trains.length) busiest = i;
  });
  setFrame(busiest);
}

async function main(): Promise<void> {
  const app = document.querySelector<HTMLDivElement>("#app")!;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}sample-run.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    render(app, (await res.json()) as RunReport);
  } catch {
    app.innerHTML = `
      <main>
        <h1>Rail Control Centre</h1>
        <p class="subtitle">No run loaded. From the repository root, generate one with:</p>
        <pre><code>cargo run -p rcc-cli -- demo --out web/public/sample-run.json</code></pre>
        <p class="subtitle">then reload this page.</p>
      </main>`;
  }
}

void main();
