import type { TrainClass } from "./types";

export const SVG_NS = "http://www.w3.org/2000/svg";

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent?.appendChild(node);
  return node;
}

export function svgText(
  parent: Element,
  text: string,
  attrs: Record<string, string | number>,
): SVGTextElement {
  const t = svgEl("text", attrs, parent);
  t.textContent = text;
  return t;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  html = "",
  parent?: Element,
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html) n.innerHTML = html;
  parent?.appendChild(n);
  return n;
}

export const pad = (n: number): string => String(n).padStart(2, "0");
export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** Simulation time 0 is shown as 06:00 on the 24-hour clock. */
export const CLOCK_START_S = 6 * 3600;

export function clock(t: number, seconds = true): string {
  const s = Math.round(CLOCK_START_S + t);
  const hhmm = `${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor((s % 3600) / 60))}`;
  return seconds ? `${hhmm}:${pad(s % 60)}` : hhmm;
}

/** Minutes and seconds, for delays and durations. */
export function mmss(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export const km = (m: number, digits = 1): string => (m / 1000).toFixed(digits);

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export const CLASS_INFO: Record<TrainClass, { label: string; short: string; colour: string; length_m: number }> = {
  PremiumExpress: { label: "Premium express", short: "EXP", colour: "var(--c-premium)", length_m: 550 },
  Suburban: { label: "Suburban EMU", short: "EMU", colour: "var(--c-suburban)", length_m: 250 },
  MailExpress: { label: "Mail / Express", short: "MAIL", colour: "var(--c-mail)", length_m: 600 },
  Passenger: { label: "Passenger / MEMU", short: "PASS", colour: "var(--c-passenger)", length_m: 400 },
  Freight: { label: "Goods", short: "GDS", colour: "var(--c-goods)", length_m: 700 },
};
export const CLASS_ORDER = Object.keys(CLASS_INFO) as TrainClass[];

export const STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled",
  running: "Running",
  waiting_at_signal: "Waiting at signal",
  halted_in_loop: "Halted in loop",
  held: "Held by operator",
  cleared: "Cleared",
};

export const ASPECT_CODE = { Red: "R", Yellow: "Y", DoubleYellow: "YY", Green: "G" } as const;
export const ASPECT_NAME = {
  Red: "Red: stop",
  Yellow: "Yellow: be prepared to stop at the next signal",
  DoubleYellow: "Double yellow: be prepared to pass the next signal at restricted speed",
  Green: "Green: proceed",
} as const;
