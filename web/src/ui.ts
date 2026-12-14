import { escapeHtml, h } from "./util";

// ---- Tooltip: one floating card shared by every view ---------------------------

let tipEl: HTMLDivElement | null = null;

export function showTip(html: string, clientX: number, clientY: number): void {
  if (!tipEl) {
    tipEl = h("div", "tip");
    tipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tipEl);
  }
  tipEl.innerHTML = html;
  tipEl.style.display = "block";
  const gap = 16;
  const w = tipEl.offsetWidth;
  const hgt = tipEl.offsetHeight;
  let x = clientX + gap;
  let y = clientY + gap;
  if (x + w > window.innerWidth - 8) x = clientX - w - gap;
  if (y + hgt > window.innerHeight - 8) y = clientY - hgt - gap;
  tipEl.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
}

export function hideTip(): void {
  if (tipEl) tipEl.style.display = "none";
}

// ---- Toasts --------------------------------------------------------------------

let toastHost: HTMLDivElement | null = null;

export function toast(title: string, body = "", kind: "ok" | "bad" | "info" = "info"): void {
  if (!toastHost) {
    toastHost = h("div", "toasts");
    toastHost.setAttribute("aria-live", "polite");
    document.body.appendChild(toastHost);
  }
  const t = h("div", `toast ${kind}`, `<b>${escapeHtml(title)}</b>${body ? `<span>${escapeHtml(body)}</span>` : ""}`);
  toastHost.appendChild(t);
  while (toastHost.children.length > 4) toastHost.firstElementChild?.remove();
  window.setTimeout(
    () => {
      t.classList.add("leaving");
      window.setTimeout(() => t.remove(), 250);
    },
    kind === "bad" ? 7000 : 4500,
  );
}

// ---- Context menu for operator actions ------------------------------------------

export interface MenuItem {
  label: string;
  hint?: string;
  disabled?: boolean;
  danger?: boolean;
  run: () => void;
}

let menuEl: HTMLDivElement | null = null;

export function closeMenu(): void {
  menuEl?.remove();
  menuEl = null;
}

export function isMenuOpen(): boolean {
  return menuEl !== null;
}

export function showMenu(clientX: number, clientY: number, title: string, subtitle: string, items: MenuItem[]): void {
  closeMenu();
  hideTip();
  const m = h("div", "menu");
  m.setAttribute("role", "menu");
  h("div", "menu-title", `<b>${escapeHtml(title)}</b><span>${escapeHtml(subtitle)}</span>`, m);
  for (const it of items) {
    const b = h(
      "button",
      `menu-item${it.danger ? " danger" : ""}`,
      `<span>${escapeHtml(it.label)}</span>${it.hint ? `<small>${escapeHtml(it.hint)}</small>` : ""}`,
      m,
    );
    b.setAttribute("role", "menuitem");
    b.disabled = it.disabled ?? false;
    b.addEventListener("click", () => {
      closeMenu();
      it.run();
    });
  }
  document.body.appendChild(m);
  const w = m.offsetWidth;
  const hgt = m.offsetHeight;
  const x = Math.min(clientX + 6, window.innerWidth - w - 8);
  const y = Math.min(clientY + 6, window.innerHeight - hgt - 8);
  m.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  menuEl = m;
  m.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
}

window.addEventListener("pointerdown", (e) => {
  if (menuEl && !menuEl.contains(e.target as Node)) closeMenu();
});
