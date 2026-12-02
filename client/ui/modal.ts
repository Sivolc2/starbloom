// Modal list (palette, switcher, pick), text prompt, confirm, context menu and toasts.
import { h, clear, highlighted } from "./dom.ts";

export interface ListItem<T = unknown> {
  label: string;
  detail?: string;
  hint?: string;
  positions?: number[];
  data: T;
  className?: string;
}

export interface ListModalOptions<T> {
  title?: string;
  placeholder?: string;
  initial?: string;
  getItems(query: string): ListItem<T>[];
  onChoose(item: ListItem<T> | null, query: string, e: KeyboardEvent | MouseEvent): void;
  /** Called when the modal closes without a choice. */
  onCancel?(): void;
  emptyText?: string;
}

let current: { close(): void } | null = null;

function restoreFocusTo(el: Element | null) {
  if (el instanceof HTMLElement && document.contains(el)) el.focus({ preventScroll: true });
}

export function closeModal() { current?.close(); }

export function openListModal<T>(opts: ListModalOptions<T>): { close(): void } {
  current?.close();
  const prevFocus = document.activeElement;
  const input = h("input", { class: "modal-input", type: "text", placeholder: opts.placeholder ?? "", spellcheck: "false", autocomplete: "off" });
  input.value = opts.initial ?? "";
  const list = h("div", { class: "modal-list", role: "listbox" });
  const box = h("div", { class: "modal", role: "dialog", "aria-modal": "true" },
    opts.title ? h("div", { class: "label modal-title" }, opts.title) : null, input, list);
  const overlay = h("div", { class: "modal-overlay" }, box);
  let items: ListItem<T>[] = [];
  let sel = 0;
  let closed = false;
  let chosen = false;

  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
    if (current === handle) current = null;
    if (!chosen) opts.onCancel?.();
    restoreFocusTo(prevFocus);
  };
  const handle = { close };

  function render() {
    clear(list);
    if (!items.length) {
      list.append(h("div", { class: "modal-empty" }, opts.emptyText ?? "No matches"));
      return;
    }
    items.forEach((it, i) => {
      const row = h("div", { class: "modal-item" + (i === sel ? " selected" : "") + (it.className ? " " + it.className : ""), role: "option" },
        h("span", { class: "modal-item-label" }, highlighted(it.label, it.positions)),
        it.detail ? h("span", { class: "modal-item-detail" }, it.detail) : null,
        it.hint ? h("span", { class: "modal-item-hint" }, it.hint) : null);
      row.addEventListener("mousemove", () => { if (sel !== i) { sel = i; updateSel(false); } });
      row.addEventListener("mousedown", (e) => { e.preventDefault(); choose(items[i], e); });
      list.append(row);
    });
  }
  function updateSel(scroll = true) {
    [...list.children].forEach((c, i) => c.classList.toggle("selected", i === sel));
    if (scroll) (list.children[sel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }
  function refresh() {
    items = opts.getItems(input.value).slice(0, 80);
    sel = Math.min(sel, Math.max(0, items.length - 1));
    if (sel < 0) sel = 0;
    render();
  }
  function choose(item: ListItem<T> | null, e: KeyboardEvent | MouseEvent) {
    chosen = true;
    const q = input.value;
    close();
    opts.onChoose(item, q, e);
  }

  input.addEventListener("input", () => { sel = 0; refresh(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) { e.preventDefault(); if (items.length) { sel = (sel + 1) % items.length; updateSel(); } }
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) { e.preventDefault(); if (items.length) { sel = (sel - 1 + items.length) % items.length; updateSel(); } }
    else if (e.key === "Enter") { e.preventDefault(); choose(items[sel] ?? null, e); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") e.preventDefault();
  });
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) close(); });
  document.body.append(overlay);
  refresh();
  input.focus();
  input.select();
  current = handle;
  return handle;
}

export function promptModal(opts: { title: string; placeholder?: string; value?: string }): Promise<string | null> {
  return new Promise((resolve) => {
    current?.close();
    const prevFocus = document.activeElement;
    const input = h("input", { class: "modal-input", type: "text", placeholder: opts.placeholder ?? "", spellcheck: "false", autocomplete: "off" });
    input.value = opts.value ?? "";
    const box = h("div", { class: "modal modal-small", role: "dialog", "aria-modal": "true" },
      h("div", { class: "label modal-title" }, opts.title), input,
      h("div", { class: "modal-foot" }, "Enter to confirm · Esc to cancel"));
    const overlay = h("div", { class: "modal-overlay" }, box);
    let done = false;
    const handle = { close: () => finish(null) };
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      overlay.remove();
      if (current === handle) current = null;
      restoreFocusTo(prevFocus);
      resolve(v);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(input.value); }
      else if (e.key === "Escape") { e.preventDefault(); finish(null); }
    });
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) finish(null); });
    document.body.append(overlay);
    input.focus();
    input.select();
    current = handle;
  });
}

export function confirmModal(opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    current?.close();
    const prevFocus = document.activeElement;
    const ok = h("button", { class: "btn" + (opts.danger ? " btn-danger" : " btn-primary"), type: "button" }, opts.confirmLabel ?? "OK");
    const cancel = h("button", { class: "btn", type: "button" }, "Cancel");
    const box = h("div", { class: "modal modal-small", role: "alertdialog", "aria-modal": "true" },
      h("div", { class: "label modal-title" }, opts.title),
      h("div", { class: "modal-message" }, opts.message),
      h("div", { class: "modal-actions" }, cancel, ok));
    const overlay = h("div", { class: "modal-overlay" }, box);
    let done = false;
    const handle = { close: () => finish(false) };
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      if (current === handle) current = null;
      restoreFocusTo(prevFocus);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
      else if (e.key === "Enter" && document.activeElement !== cancel) { e.preventDefault(); e.stopPropagation(); finish(true); }
    };
    document.addEventListener("keydown", onKey, true);
    ok.addEventListener("click", () => finish(true));
    cancel.addEventListener("click", () => finish(false));
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) finish(false); });
    document.body.append(overlay);
    (opts.danger ? cancel : ok).focus();
    current = handle;
  });
}

// ---- context menu ----
export interface MenuItem { label?: string; run?(): void; danger?: boolean; sep?: boolean; hint?: string; disabled?: boolean }

let openMenu: (() => void) | null = null;

export function showMenu(x: number, y: number, items: MenuItem[]) {
  openMenu?.();
  const menu = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (it.sep) { menu.append(h("div", { class: "menu-sep" })); continue; }
    const row = h("div", { class: "menu-item" + (it.danger ? " danger" : "") + (it.disabled ? " disabled" : ""), role: "menuitem" },
      h("span", null, it.label ?? ""), it.hint ? h("span", { class: "menu-hint" }, it.hint) : null);
    row.addEventListener("click", () => { if (it.disabled) return; close(); it.run?.(); });
    menu.append(row);
  }
  const close = () => {
    menu.remove();
    document.removeEventListener("mousedown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", close);
    if (openMenu === close) openMenu = null;
  };
  const onDown = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + "px";
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + "px";
  document.addEventListener("mousedown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", close);
  openMenu = close;
}

// ---- toasts ----
export function toast(message: string, kind: "info" | "error" | "success" = "info") {
  const host = document.getElementById("toasts");
  if (!host) return;
  const el = h("div", { class: "toast toast-" + kind, role: kind === "error" ? "alert" : "status" }, message);
  host.append(el);
  const ttl = kind === "error" ? 7000 : 3500;
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 200); }, ttl);
  el.addEventListener("click", () => el.remove());
  while (host.children.length > 5) host.firstElementChild?.remove();
}
