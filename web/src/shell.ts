import { SPEEDS, type App } from "./app";
import { eventsBefore } from "./data";
import { closeMenu, isMenuOpen } from "./ui";
import type { ViewId } from "./types";
import { clock, escapeHtml, h } from "./util";
import { ChartView } from "./views/chart";
import { LogView } from "./views/log";
import { MimicView } from "./views/mimicview";
import { OverviewView } from "./views/overview";
import { StationView } from "./views/station";
import { TrainsView } from "./views/trains";
import type { View } from "./views/view";

const ICON = {
  overview: '<path d="M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z"/>',
  mimic: '<path d="M2 10h16M5 10V6M10 10V4M15 10V6"/><circle cx="5" cy="5" r="1.3"/><circle cx="10" cy="3.3" r="1.3"/><circle cx="15" cy="5" r="1.3"/><path d="M4 14h12"/>',
  station: '<path d="M2 7h16M2 13h4l3-3M18 13h-4l-3-3M6 13h8"/><circle cx="9.5" cy="7" r="1.2"/>',
  chart: '<path d="M3 3v14h14"/><path d="M5 15l4-6 3 3 4-8"/>',
  trains: '<rect x="4" y="3" width="12" height="11" rx="3"/><path d="M4 10h12M7 17l1.5-3M13 17l-1.5-3"/><circle cx="7.5" cy="12" r=".6"/><circle cx="12.5" cy="12" r=".6"/>',
  log: '<path d="M4 4h12M4 8h12M4 12h8M4 16h10"/>',
  play: '<path d="M6 4l10 6-10 6z" fill="currentColor"/>',
  pause: '<path d="M6 4h3v12H6zM11 4h3v12h-3z" fill="currentColor"/>',
  back: '<path d="M13 4l-7 6 7 6z" fill="currentColor"/><path d="M5 4v12"/>',
  fwd: '<path d="M7 4l7 6-7 6z" fill="currentColor"/><path d="M15 4v12"/>',
};

const svgIcon = (name: keyof typeof ICON, size = 18) =>
  `<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

const NAV: { id: ViewId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "mimic", label: "Section mimic" },
  { id: "station", label: "Station" },
  { id: "chart", label: "Control chart" },
  { id: "trains", label: "Trains" },
  { id: "log", label: "Log" },
];

export function mountShell(root: HTMLElement, app: App): void {
  const d = app.data;
  const stations = d.section.stations;
  const code = d.station?.code ?? "";
  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><rect x="9" y="2" width="14" height="28" rx="5" class="logo-body"/><circle cx="16" cy="9" r="3" class="logo-r"/><circle cx="16" cy="16" r="3" class="logo-y"/><circle cx="16" cy="23" r="3" class="logo-g"/></svg>
          <div><b>Rail Control Centre</b><span>${escapeHtml(stations[0].code)} to ${escapeHtml(stations[stations.length - 1].code)} section, up line</span></div>
        </div>
        <div class="clockbox">
          <div class="clock mono" id="clock">00:00:00</div>
          <button class="mode" id="mode" type="button"></button>
        </div>
        <div class="controls">
          <button class="icon-btn" id="back" title="Step back (Left arrow)" aria-label="Step back">${svgIcon("back")}</button>
          <button class="icon-btn primary" id="play" title="Play or pause (Space)" aria-label="Play or pause">${svgIcon("play", 20)}</button>
          <button class="icon-btn" id="fwd" title="Step forward (Right arrow)" aria-label="Step forward">${svgIcon("fwd")}</button>
          <div class="seg" id="speeds" role="group" aria-label="Speed">${SPEEDS.map((s) => `<button data-s="${s}">${s}&times;</button>`).join("")}</div>
        </div>
        <div class="scrub">
          <div class="scrub-ticks" id="ticks"></div>
          <input id="scrub" type="range" min="0" max="1" step="1" value="0" aria-label="Timeline" />
          <div class="scrub-labels mono"><span>${clock(0, false)}</span><span id="scrub-end"></span></div>
        </div>
      </header>
      <nav class="nav" aria-label="Views">
        ${NAV.map(
          (n, i) =>
            `<button class="nav-item" data-v="${n.id}">${svgIcon(n.id)}<span>${n.id === "station" ? `Station ${escapeHtml(code)}` : n.label}</span><kbd>${i + 1}</kbd><em id="badge-${n.id}"></em></button>`,
        ).join("")}
        <div class="nav-foot">
          <div class="nav-mode" id="nav-mode"></div>
          <div class="keys"><kbd>Space</kbd> play / pause<br /><kbd>&larr;</kbd><kbd>&rarr;</kbd> step (Shift: 1 min)<br /><kbd>1</kbd>&ndash;<kbd>6</kbd> views</div>
        </div>
      </nav>
      <main class="main" id="main"></main>
      <footer class="strip" id="strip"></footer>
    </div>`;

  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const main = q("#main");
  const views: Record<ViewId, View> = {
    overview: new OverviewView(app),
    mimic: new MimicView(app),
    station: new StationView(app),
    chart: new ChartView(app),
    trains: new TrainsView(app),
    log: new LogView(app),
  };
  for (const v of Object.values(views)) {
    v.el.hidden = true;
    main.appendChild(v.el);
  }

  // ---- Controls ---------------------------------------------------------------
  const play = q<HTMLButtonElement>("#play");
  q("#back").addEventListener("click", () => app.step(-1));
  q("#fwd").addEventListener("click", () => app.step(1));
  play.addEventListener("click", () => app.togglePlay());
  q("#speeds").addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button[data-s]");
    if (b) app.setSpeed(Number(b.dataset.s));
  });
  const scrub = q<HTMLInputElement>("#scrub");
  scrub.addEventListener("input", () => app.seek(Number(scrub.value)));
  q("#mode").addEventListener("click", () => app.goLive());
  q("#nav-mode").addEventListener("click", (e) => {
    if ((e.target as Element).closest("[data-restart]")) void app.post("/api/restart", {}, true);
  });
  root.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((b) =>
    b.addEventListener("click", () => app.setView(b.dataset.v as ViewId)),
  );

  // A mouse click should not leave a button focused, or Space would press it again.
  window.addEventListener("pointerup", (e) => {
    const b = (e.target as Element).closest?.("button");
    if (b && e.pointerType === "mouse" && !b.closest(".menu")) window.setTimeout(() => b.blur(), 0);
  });

  window.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (t.matches("input[type=search], input[type=text]") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") {
      if (isMenuOpen()) closeMenu();
      else if (app.selected !== null) app.select(null);
      return;
    }
    if (t.matches("button") && e.key === "Enter") return;
    switch (e.key) {
      case " ":
        e.preventDefault();
        app.togglePlay();
        break;
      case "ArrowLeft":
        e.preventDefault();
        app.step(-1, e.shiftKey);
        break;
      case "ArrowRight":
        e.preventDefault();
        app.step(1, e.shiftKey);
        break;
      case "l":
      case "L":
        app.goLive();
        break;
      default: {
        const n = Number(e.key);
        if (n >= 1 && n <= NAV.length) app.setView(NAV[n - 1].id);
      }
    }
  });

  // ---- Per-frame refresh --------------------------------------------------------
  const clockEl = q("#clock");
  const modeEl = q<HTMLButtonElement>("#mode");
  const navMode = q("#nav-mode");
  const strip = q("#strip");
  const scrubEnd = q("#scrub-end");
  const ticks = q("#ticks");
  let shownView: ViewId | null = null;
  let builtTicks = -1;
  let lastSlow = 0;
  let lastPlayIcon = "";

  const syncStatic = () => {
    if (shownView !== app.view) {
      shownView = app.view;
      for (const [id, v] of Object.entries(views)) v.el.hidden = id !== app.view;
      root.querySelectorAll(".nav-item").forEach((n) => {
        const on = (n as HTMLElement).dataset.v === app.view;
        n.classList.toggle("on", on);
        if (on) n.setAttribute("aria-current", "page");
        else n.removeAttribute("aria-current");
      });
    }
    const live = app.live;
    const review = live && !app.following;
    modeEl.className = `mode ${live ? (review ? "review" : "live") : "replay"}`;
    modeEl.innerHTML = live
      ? review
        ? '<i></i>Reviewing &middot; go live'
        : app.serverFinished
          ? "<i></i>Run complete"
          : app.serverPaused
            ? "<i></i>Live &middot; paused"
            : "<i></i>Live"
      : "<i></i>Replay";
    modeEl.disabled = !review;
    modeEl.title = review ? "Return to the live picture (L)" : "";
    root.querySelectorAll<HTMLButtonElement>("#speeds button").forEach((b) => b.classList.toggle("on", Number(b.dataset.s) === app.speed));
    const icon = app.running ? "pause" : "play";
    if (icon !== lastPlayIcon) {
      lastPlayIcon = icon;
      play.innerHTML = svgIcon(icon, 20);
    }
    navMode.innerHTML = live
      ? `<span class="dot ${app.connectionLost ? "bad" : "ok"}"></span>${app.connectionLost ? "Connection lost" : "Live server"}<small>Operator controls on${d.seed !== null ? ` &middot; seed ${d.seed}` : ""}</small><button class="mini wide" data-restart>Restart run</button>`
      : `<span class="dot"></span>Replay<small>sample-run.json, controls hidden</small>`;
  };
  app.onChange(syncStatic);
  syncStatic();

  app.onFrame(() => {
    const s = app.sample;
    const text = clock(s.time_s);
    if (clockEl.textContent !== text) clockEl.textContent = text;
    const max = Math.max(1, Math.ceil(app.maxTime));
    if (scrub.max !== String(max)) scrub.max = String(max);
    if (document.activeElement !== scrub || !scrub.matches(":active")) scrub.value = String(Math.round(s.time_s));
    scrub.style.setProperty("--p", `${(s.time_s / max) * 100}%`);
    scrubEnd.textContent = clock(max, false);
    if (builtTicks !== app.data.events.length) {
      builtTicks = app.data.events.length;
      ticks.innerHTML = app.data.events
        .filter((e) => e.kind === "route_refused")
        .map((e) => `<i style="left:${(e.time_s / max) * 100}%"></i>`)
        .join("");
    }
    views[app.view].update();
    const now = performance.now();
    if (now - lastSlow > 200) {
      lastSlow = now;
      syncStatic();
      updateStrip(app, strip);
      updateBadges(app, root);
    }
  });
}

function updateBadges(app: App, root: HTMLElement): void {
  const set = (id: string, text: string) => {
    const el = root.querySelector(`#badge-${id}`);
    if (el && el.textContent !== text) el.textContent = text;
  };
  set("trains", String(app.sample.trains.length));
  set("log", String(eventsBefore(app.data.events, app.sample.time_s)));
}

function updateStrip(app: App, strip: HTMLElement): void {
  const d = app.data;
  const s = app.sample;
  const n = eventsBefore(d.events, s.time_s);
  const seen = d.events.slice(0, n);
  const set = seen.filter((e) => e.kind === "route_set").length;
  const refused = seen.filter((e) => e.kind === "route_refused").length;
  const st = d.stats;
  const running = s.trains.filter((t) => t.speed_kmh > 0.5).length;
  const cell = (label: string, value: string, tone = "") =>
    `<div class="cell ${tone}"><span>${label}</span><b class="mono">${value}</b></div>`;
  const html =
    cell("SPADs", String(st.spads), st.spads === 0 ? "ok" : "bad") +
    cell("Conflicts", String(st.route_conflicts), st.route_conflicts === 0 ? "ok" : "bad") +
    cell("Trains running", `${running} <small>of ${s.trains.length} in section</small>`) +
    cell("Routes set / refused", `${set} / <em class="${refused ? "warn" : ""}">${refused}</em>`) +
    cell("Checksum", st.checksum, "right") +
    (app.connectionLost ? '<div class="cell bad grow"><b>Connection to the server lost, retrying</b></div>' : "");
  if (strip.dataset.html !== html) {
    strip.dataset.html = html;
    strip.innerHTML = html;
  }
}

export function loadingScreen(root: HTMLElement, message = "Loading section data"): void {
  root.innerHTML = `<div class="splash"><div class="spinner" aria-hidden="true"></div><b>Rail Control Centre</b><span>${escapeHtml(message)}</span></div>`;
}

export function errorScreen(root: HTMLElement, error: string): void {
  root.innerHTML = `<div class="splash"><svg viewBox="0 0 32 32" width="40" height="40" aria-hidden="true"><rect x="9" y="2" width="14" height="28" rx="5" class="logo-body"/><circle cx="16" cy="9" r="3" class="logo-r"/><circle cx="16" cy="16" r="3" class="logo-off"/><circle cx="16" cy="23" r="3" class="logo-off"/></svg>
    <b>No run to show</b><span>${escapeHtml(error)}</span>
    <pre>cargo run -p rcc-cli -- demo --out web/public/sample-run.json</pre>
    <span>then reload, or start the live server with</span>
    <pre>cargo run -p rcc-cli -- serve</pre></div>`;
}

export { h };
