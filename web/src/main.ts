import "./style.css";
import { App } from "./app";
import type { ViewId } from "./types";
import { errorScreen, loadingScreen, mountShell } from "./shell";

const VIEWS: ViewId[] = ["overview", "mimic", "station", "chart", "trains", "log"];

/**
 * Deep links: `#trains` opens a view. For replay, `#station?t=2480&paused=1&train=51830`
 * also sets the time, pauses, and selects a train.
 */
function applyHash(app: App): void {
  const [name, query = ""] = location.hash.slice(1).split("?");
  if ((VIEWS as string[]).includes(name)) app.view = name as ViewId;
  const p = new URLSearchParams(query);
  if (!app.live) {
    const t = Number(p.get("t"));
    if (p.has("t") && Number.isFinite(t)) app.seek(t);
    if (p.get("paused") === "1") app.playing = false;
    if (p.has("speed")) app.speed = Number(p.get("speed")) || app.speed;
  }
  if (p.has("train")) app.selected = Number(p.get("train"));
  app.changed();
}

async function main(): Promise<void> {
  const root = document.querySelector<HTMLDivElement>("#app")!;
  loadingScreen(root);
  const app = new App();
  try {
    await app.load();
  } catch (e) {
    errorScreen(root, e instanceof Error ? e.message : String(e));
    return;
  }
  applyHash(app);
  mountShell(root, app);
  app.changed();
  app.onChange(() => {
    const want = `#${app.view}`;
    if (location.hash !== want && !location.hash.startsWith(`${want}?`)) history.replaceState(null, "", want);
  });
  window.addEventListener("hashchange", () => {
    applyHash(app);
  });
}

void main();
