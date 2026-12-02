// Small DOM + app helpers shared by the GTD views. Vanilla DOM only.
import type { StarbloomApp } from "../../client/plugin-api.ts";
import { buildModel, GTD_DEFAULTS, type GtdModel, type GtdSettings, type GtdTask } from "./model.ts";

type Kid = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, unknown> = {}, ...kids: Kid[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else if (k === "value") (el as unknown as HTMLInputElement).value = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

export const settingsOf = (app: StarbloomApp): GtdSettings => app.settings("gtd", GTD_DEFAULTS) as GtdSettings;

export function modelOf(app: StarbloomApp): GtdModel {
  return buildModel(app.index, settingsOf(app), { exclude: [app.config().templatesFolder] });
}

/** Run `cb` (debounced) whenever the vault changes. Returns an unsubscribe function. */
export function onVaultChange(app: StarbloomApp, cb: () => void, ms = 120): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = app.onChange(() => { clearTimeout(timer); timer = setTimeout(cb, ms); });
  return () => { clearTimeout(timer); off(); };
}

/** Report a failed write. Server 409s (file changed underneath us) are explained; callers refresh afterwards. */
export function reportError(app: StarbloomApp, e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  if (/409|changed|mismatch|conflict|stale/i.test(msg)) app.ui.notify("That line changed on disk, so the list was refreshed. Try again.", "error");
  else app.ui.notify(`GTD: ${msg}`, "error");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDate = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1] ?? "?"} ${Number(iso.slice(8, 10))}`;

export function chip(text: string, cls = ""): HTMLElement {
  return h("span", { class: `gtd-chip ${cls}`.trim(), text });
}

export interface RowOptions {
  today: string;
  /** Show the project chip (default true). */
  project?: boolean;
  /** Show which note the task lives in (default false). */
  note?: boolean;
  /** Called after a successful completion (the index will also update through onChange). */
  onDone?: () => void;
}

/** One task row: checkbox (completes via api.setTask), clickable text (opens the note at the line), metadata chips. */
export function taskRow(app: StarbloomApp, t: GtdTask, o: RowOptions): HTMLElement {
  const row = h("div", { class: "gtd-row" });
  const box = h("input", { type: "checkbox", class: "gtd-check", "aria-label": `Complete: ${t.title}` });
  box.addEventListener("change", async () => {
    box.disabled = true;
    row.classList.add("gtd-row-done");
    try {
      await app.api.setTask(t.path, t.line, t.text, true);
      o.onDone?.();
    } catch (e) {
      reportError(app, e);
      box.checked = false; box.disabled = false;
      row.classList.remove("gtd-row-done");
    }
  });
  const text = h("button", { class: "gtd-text", type: "button", text: t.title, title: `${t.path}:${t.line + 1}` });
  text.addEventListener("click", () => { void app.workspace.openNote(t.path, { line: t.line }); });
  const meta = h("span", { class: "gtd-meta" });
  for (const c of t.contexts) meta.append(chip(c, "gtd-chip-ctx"));
  if (t.waitingFor) meta.append(chip(`from ${t.waitingFor}`, "gtd-chip-who"));
  if (t.ageDays !== undefined && t.tags.includes("waiting")) meta.append(chip(t.ageDays <= 0 ? "today" : `${t.ageDays}d`, t.ageDays >= 14 ? "gtd-chip-late" : ""));
  if (t.due) meta.append(chip(shortDate(t.due), t.due < o.today ? "gtd-chip-late" : t.due === o.today ? "gtd-chip-today" : ""));
  if (o.project !== false && t.projectTitle) {
    const p = h("button", { class: "gtd-chip gtd-chip-project", type: "button", text: t.projectTitle });
    p.addEventListener("click", () => { if (t.project) void app.workspace.openNote(t.project); });
    meta.append(p);
  } else if (o.note) meta.append(chip(t.noteTitle));
  row.append(box, text, meta);
  return row;
}

/** Re-run `render` only when `signature()` changes, so typed input inside the region survives unrelated vault events. */
export function liveRegion(host: HTMLElement, signature: () => string, render: (host: HTMLElement) => void): () => void {
  let last: string | null = null;
  return () => {
    const sig = signature();
    if (sig === last) return;
    last = sig;
    host.textContent = "";
    render(host);
  };
}

export const taskSig = (ts: GtdTask[]) => ts.map((t) => `${t.id}|${t.text}`).join("\n");
