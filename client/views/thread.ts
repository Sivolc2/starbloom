// Threads: read many notes as one continuous scroll. Notes mode, sections mode, tag/term threads,
// timeline rail, j/k navigation, ```thread embeds, sequence commands, merge.
import type { StarbloomApp, StarbloomPlugin, ViewHandle, Disposable } from "../plugin-api.ts";
import type { IndexedNote, DatedEntry } from "../../core/types.ts";
import { VaultIndex } from "../../core/vault-index.ts";
import { matchingPaths } from "./graph-filter.ts";
import {
  type DateInfo, dateOf, isoToMs, formatDateLong, monthLabel, weekKey, sortDated, sortThread, isUndated, UNDATED_LABEL, findSection, sectionCounts, sliceLines,
  paragraphsWithTag, paragraphsWithTerm, neighbours, parseKeyLines, stripFrontmatterText, stripFirstH1, slugTitle,
  bodyRange, titleNames, planMerge, groupDays, entryAt, adjacentEntry, adjacentDay, compareEntries, isFlatVault, isDateHeading,
} from "./thread-core.ts";
import { summariseButton } from "./ai-extra.ts";
import "./thread.css";

export interface ThreadState {
  query?: string; // undefined = the daily folder; "" = every note
  mode?: "notes" | "sections" | "entries"; // entries: every dated entry (day marker) of every note, grouped by day
  section?: string;
  order?: "asc" | "desc";
  tag?: string; // tag name, or a search term
  limit?: number;
}

interface Entry {
  key: string; path: string; title: string; date: DateInfo;
  kind: "note" | "section" | "paras" | "day";
  mtime: number;
  /** day mode: the dated entries (from any note) of this calendar day */
  parts?: DatedEntry[];
  /** changes when the entry's content ranges change, so live updates know to rebuild */
  sig: string;
}

interface MountOpts { embedded?: boolean; sourcePath?: string }

const scopeQuery = (s: ThreadState, app: StarbloomApp) => s.query ?? (s.mode === "entries" ? "" : app.config().dailyFolder ? `path:${app.config().dailyFolder}/` : "");

const partTitle = (app: StarbloomApp, path: string) => app.index.notes.get(path)?.title ?? path;

async function collect(state: ThreadState, app: StarbloomApp): Promise<Entry[]> {
  const fmt = app.config().dailyFormat;
  if (state.mode === "entries") {
    const { entries: found } = await app.api.ai.entries(scopeQuery(state, app));
    let days = groupDays(found, state.order ?? "asc").map((d): Entry => ({
      key: d.date, path: d.parts[0].path, title: d.date, date: { iso: d.date, ms: isoToMs(d.date), source: "filename" }, kind: "day", mtime: 0,
      parts: d.parts, sig: d.date + "|" + d.parts.map((p) => `${p.path}:${p.startLine}-${p.endLine}`).join(","),
    }));
    if (state.limit && state.limit > 0) days = days.slice(0, state.limit);
    return days;
  }
  const paths = matchingPaths(scopeQuery(state, app), app.index);
  let notes = [...paths].map((p) => app.index.notes.get(p)).filter((n): n is IndexedNote => !!n);
  const tag = state.tag?.trim().replace(/^#/, "") ?? "";
  let kind: Entry["kind"] = "note";
  if (tag) {
    kind = "paras";
    const known = [...app.index.tagCounts().keys()].some((t) => t.toLowerCase() === tag.toLowerCase());
    if (known) notes = notes.filter((n) => VaultIndex.hasTag(n, tag));
    else {
      const { results } = await app.api.search(tag, 500);
      const hit = new Set(results.map((r) => r.path));
      notes = notes.filter((n) => hit.has(n.path));
    }
  } else if (state.mode === "sections" && state.section) {
    kind = "section";
    notes = notes.filter((n) => !!findSection(n.headings, state.section!, Infinity));
  }
  let entries: Entry[] = notes.map((n) => ({ key: n.path, path: n.path, title: n.title, date: dateOf(n, fmt), kind, mtime: n.mtime, sig: n.path }));
  entries = sortThread(entries, state.order ?? "asc");
  if (state.limit && state.limit > 0) entries = entries.slice(0, state.limit);
  return entries;
}

const groupLabel = (d: DateInfo) => (isUndated(d) ? UNDATED_LABEL : monthLabel(d.iso));

/** The editable body of a whole-note entry: below frontmatter and a leading H1 that repeats the date/title. */
const noteBody = (e: { path: string; title: string; date: DateInfo }, content: string) =>
  bodyRange(content, titleNames(e.path, e.title, isUndated(e.date) ? "" : e.date.iso));

function describe(state: ThreadState, app: StarbloomApp): string {
  if (state.mode === "entries") return state.query ? `Journal entries: ${state.query}` : "Journal entries (all notes)";
  if (state.tag) return `#${state.tag.replace(/^#/, "")}`;
  if (state.mode === "sections" && state.section) return `Section: ${state.section}`;
  const q = scopeQuery(state, app);
  if (state.query === undefined) return app.config().dailyFolder ? "Daily notes" : "All notes";
  return q ? q : "All notes";
}

export function mountThread(host: HTMLElement, initial: ThreadState, app: StarbloomApp, opts: MountOpts = {}): ViewHandle & { current(): string | null } {
  let state: ThreadState = { order: "asc", ...initial };
  const root = document.createElement("div");
  root.className = "ct-thread" + (opts.embedded ? " ct-embed-thread" : "");
  root.tabIndex = 0;
  const bar = document.createElement("div"); bar.className = "ct-bar";
  const main = document.createElement("div"); main.className = "ct-main";
  const scroller = document.createElement("div"); scroller.className = "ct-scroll";
  const col = document.createElement("div"); col.className = "ct-col";
  scroller.appendChild(col);
  const rail = document.createElement("div"); rail.className = "ct-rail";
  const summary = document.createElement("div"); summary.className = "ai-summary ct-summary"; summary.hidden = true;
  let summaryBtn: HTMLElement | null = null;
  main.appendChild(scroller);
  if (!opts.embedded) { main.appendChild(rail); root.appendChild(bar); } else { root.appendChild(bar); }
  root.append(summary, main);
  host.appendChild(root);

  /** The search that selects this thread's passages (the whole notes of the scope, or the tag/term within it). */
  const summaryQuery = () => {
    const scope = scopeQuery(state, app).trim();
    const tag = state.tag?.trim().replace(/^#/, "");
    if (!tag) return scope;
    const known = [...app.index.tagCounts().keys()].some((t) => t.toLowerCase() === tag.toLowerCase());
    return [scope, known ? `tag:${tag}` : tag].filter(Boolean).join(" ");
  };
  let entries: Entry[] = [];
  let els: HTMLElement[] = [];
  const bodies: HTMLElement[] = [];
  const rendered = new Map<number, { mtime: number; disposables: Disposable[] }>();
  const editing = new Map<number, Disposable>();
  const cache = new Map<string, { mtime: number; content: string }>();
  let ticks: HTMLElement[] = [];
  let current = -1;
  let io: IntersectionObserver | null = null;
  let destroyed = false;
  let gen = 0;

  async function read(path: string): Promise<string> {
    const mt = app.index.notes.get(path)?.mtime ?? 0;
    const c = cache.get(path);
    if (c && c.mtime === mt) return c.content;
    const { content } = await app.api.read(path);
    cache.set(path, { mtime: mt, content });
    return content;
  }

  // ---- toolbar ----
  function buildBar() {
    bar.textContent = "";
    const title = document.createElement("span"); title.className = "ct-title"; title.textContent = describe(state, app);
    const count = document.createElement("span"); count.textContent = state.mode === "entries"
      ? `${entries.length} days · ${entries.reduce((n, e) => n + (e.parts?.length ?? 0), 0)} entries`
      : `${entries.length} ${state.tag ? "notes" : "entries"}`;
    bar.append(title, count);
    const sp = document.createElement("span"); sp.className = "ct-sp"; bar.appendChild(sp);
    if (opts.embedded) return;
    const q = document.createElement("input"); q.placeholder = state.mode === "entries" ? "narrow: a word, path:Journal tag:work" : "scope: path:Daily/ tag:work"; q.value = scopeQuery(state, app);
    let t = 0;
    q.addEventListener("input", () => { clearTimeout(t); t = window.setTimeout(() => { state = { ...state, query: q.value }; void rebuild(); }, 300); });
    q.addEventListener("keydown", (e) => e.stopPropagation());
    const ord = btn(state.order === "desc" ? "Newest first" : "Oldest first", () => { state = { ...state, order: state.order === "desc" ? "asc" : "desc" }; void rebuild(); });
    const clear = state.tag || state.section ? btn("Clear filter", () => { state = { ...state, tag: undefined, section: undefined, mode: "notes" }; void rebuild(); }) : null;
    const end = btn(state.order === "desc" ? "Oldest" : "Latest", () => goto(entries.length - 1));
    const top = btn("Top", () => goto(0));
    const merge = btn("Merge…", () => void mergeNotes(app, entries.map((e) => ({ path: e.path, title: e.title, date: e.date }))));
    merge.title = "Merge every note in this thread into one note (you get a preview first)";
    merge.disabled = state.mode === "sections" || state.mode === "entries" || !!state.tag || entries.length < 2;
    bar.append(q, ...(clear ? [clear] : []), ord, top, end, merge);
    if (!summaryBtn) summaryBtn = summariseButton(app, "ct-btn", async () => ({ query: summaryQuery() }), summary);
    bar.append(summaryBtn);
  }
  function btn(label: string, fn: () => void): HTMLButtonElement {
    const b = document.createElement("button"); b.className = "ct-btn"; b.textContent = label; b.addEventListener("click", fn); return b;
  }

  // ---- layout ----
  function teardownEntries() {
    io?.disconnect();
    for (const r of rendered.values()) r.disposables.forEach((d) => d.destroy?.());
    for (const d of editing.values()) d.destroy?.();
    rendered.clear(); editing.clear();
    col.textContent = ""; rail.textContent = ""; els = []; bodies.length = 0; ticks = [];
  }

  async function rebuild(keepKey?: string | null) {
    const my = ++gen;
    const anchor = keepKey ?? (current >= 0 ? entries[current]?.key : null);
    let next: Entry[];
    try { next = await collect(state, app); }
    catch (e) { col.textContent = ""; const d = document.createElement("div"); d.className = "ct-error"; d.textContent = "Could not build thread: " + (e as Error).message; col.appendChild(d); return; }
    if (my !== gen || destroyed) return;
    entries = next;
    teardownEntries();
    buildBar();
    if (!entries.length) {
      const d = document.createElement("div"); d.className = "ct-empty";
      d.textContent = state.mode === "entries" ? "No dated entries found. A heading or a line that is only a date (Nov 22, 2026-11-22, 11/22) starts an entry." : state.tag ? `Nothing found for ${state.tag}.` : state.section ? `No notes have a "${state.section}" section.` : "No notes match this thread.";
      col.appendChild(d); return;
    }
    io = new IntersectionObserver((list) => {
      for (const it of list) if (it.isIntersecting) { const i = Number((it.target as HTMLElement).dataset.i); void renderEntry(i); }
    }, { root: scroller, rootMargin: "700px 0px" });
    let lastMonth = "";
    entries.forEach((e, i) => {
      const undated = isUndated(e.date);
      const m = groupLabel(e.date);
      if (m !== lastMonth) {
        lastMonth = m;
        const ml = document.createElement("div"); ml.className = "ct-month" + (undated ? " ct-month-undated" : ""); ml.textContent = m;
        if (undated) { ml.title = "These notes have no date in their file name or properties"; ml.append(" · no date in file name or properties"); }
        col.appendChild(ml);
      }
      const el = document.createElement("section"); el.className = "ct-entry"; el.dataset.i = String(i);
      const head = document.createElement("div"); head.className = "ct-head";
      const date = document.createElement("span"); date.className = "ct-date";
      date.textContent = undated ? e.title : formatDateLong(e.date.iso);
      const note = document.createElement("button"); note.className = "ct-note";
      note.textContent = undated ? UNDATED_LABEL : e.title;
      note.title = "Open " + e.path;
      note.addEventListener("click", (ev) => void app.workspace.openNote(e.path, ev.metaKey || ev.ctrlKey ? { split: true } : undefined));
      if (e.kind === "day") {
        const n = e.parts!.length;
        note.textContent = `${n} ${n === 1 ? "entry" : "entries"}`; note.title = ""; note.disabled = true; note.style.cursor = "default";
      }
      const sp = document.createElement("span"); sp.className = "ct-sp";
      const done = btn("Done", () => void endEdit(i)); done.classList.add("ct-edit-done");
      head.append(date, note, sp, done);
      const body = document.createElement("div"); body.className = "ct-body ct-pending"; body.textContent = "…";
      body.addEventListener("click", (ev) => {
        const t = ev.target as HTMLElement;
        if (t.closest("a, button, input, textarea, .cm-editor, summary")) return;
        if (window.getSelection()?.toString()) return;
        void startEdit(i);
      });
      el.append(head, body);
      col.appendChild(el); els.push(el); bodies.push(body);
      io!.observe(el);
    });
    buildRail();
    const idx = anchor ? entries.findIndex((e) => e.key === anchor) : -1;
    if (idx >= 0) goto(idx, false);
    else onScroll();
  }

  function buildRail() {
    if (opts.embedded) return;
    const byMonth = new Map<string, Map<string, number[]>>();
    entries.forEach((e, i) => {
      const m = groupLabel(e.date);
      let weeks = byMonth.get(m); if (!weeks) byMonth.set(m, (weeks = new Map()));
      const w = isUndated(e.date) ? "undated" : weekKey(e.date.iso);
      const arr = weeks.get(w); if (arr) arr.push(i); else weeks.set(w, [i]);
    });
    ticks = new Array(entries.length);
    for (const [m, weeks] of byMonth) {
      const mb = document.createElement("div"); mb.className = "ct-rail-month";
      const lab = document.createElement("div"); lab.className = "ct-rail-label"; lab.textContent = m;
      const wk = document.createElement("div"); wk.className = "ct-rail-weeks";
      for (const idxs of weeks.values()) {
        const row = document.createElement("div"); row.className = "ct-rail-week";
        for (const i of idxs) {
          const t = document.createElement("button"); t.className = "ct-tick"; t.title = (isUndated(entries[i].date) ? UNDATED_LABEL : formatDateLong(entries[i].date.iso)) + " · " + entries[i].title;
          t.addEventListener("click", () => goto(i));
          row.appendChild(t); ticks[i] = t;
        }
        wk.appendChild(row);
      }
      mb.append(lab, wk); rail.appendChild(mb);
    }
  }

  // ---- entry rendering ----
  async function renderEntry(i: number, force = false) {
    const e = entries[i], body = bodies[i];
    if (!e || !body || editing.has(i)) return;
    const prev = rendered.get(i);
    const mtimeNow = () => (e.parts ? e.parts.reduce((n, p) => n + (app.index.notes.get(p.path)?.mtime ?? 0), 0) : app.index.notes.get(e.path)?.mtime ?? 0);
    if (prev && !force && prev.mtime === mtimeNow()) return;
    const myGen = gen;
    const mtime = mtimeNow();
    try {
      const content = await read(e.path);
      if (myGen !== gen || destroyed || editing.has(i)) return;
      prev?.disposables.forEach((d) => d.destroy?.());
      const disposables: Disposable[] = [];
      body.textContent = ""; body.classList.remove("ct-pending");
      const note = app.index.notes.get(e.path);
      if (e.kind === "note") {
        const { from, to } = noteBody(e, content);
        const text = content.split("\n").slice(from, to).join("\n");
        if (text.trim()) disposables.push(await app.ui.renderMarkdown(text, body, e.path));
        else { const em = document.createElement("div"); em.className = "ct-hint"; em.textContent = "(empty — click to write)"; body.appendChild(em); }
      } else if (e.kind === "day") {
        for (const p of e.parts!) {
          const text = (await read(p.path)).split("\n").slice(p.startLine + 1, p.endLine).join("\n");
          if (myGen !== gen || destroyed || editing.has(i)) return;
          const wrap = document.createElement("div"); wrap.className = "ct-para";
          const inner = document.createElement("div");
          const where = document.createElement("a"); where.className = "ct-where"; where.href = "#";
          where.textContent = partTitle(app, p.path);
          where.title = `Open ${p.path} at line ${p.startLine + 1}`;
          where.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); void app.workspace.openNote(p.path, { line: p.startLine, ...(ev.metaKey || ev.ctrlKey ? { split: true } : {}) }); });
          wrap.append(inner, where); body.appendChild(wrap);
          wrap.addEventListener("click", (ev) => {
            if ((ev.target as HTMLElement).closest("a, button, .cm-editor") || window.getSelection()?.toString()) return;
            ev.stopPropagation(); void startEdit(i, p.startLine + 1, p.endLine, wrap);
          });
          disposables.push(await app.ui.renderMarkdown(text, inner, p.path));
        }
      } else if (e.kind === "section") {
        const lines = content.split("\n");
        const sec = findSection(note?.headings ?? [], state.section ?? "", lines.length);
        if (!sec) { body.textContent = "Section not found."; }
        else disposables.push(await app.ui.renderMarkdown(sliceLines(content, sec.startLine, sec.endLine), body, e.path));
      } else {
        const tag = state.tag!.replace(/^#/, "");
        const known = [...app.index.tagCounts().keys()].some((t) => t.toLowerCase() === tag.toLowerCase());
        const paras = known ? paragraphsWithTag(content, tag) : paragraphsWithTerm(content, tag);
        if (!paras.length) {
          const hint = document.createElement("div"); hint.className = "ct-hint"; hint.textContent = "Tagged in properties — whole note shown.";
          body.appendChild(hint);
          const wrap = document.createElement("div"); body.appendChild(wrap);
          disposables.push(await app.ui.renderMarkdown(stripFirstH1(stripFrontmatterText(content)), wrap, e.path));
        }
        for (const p of paras) {
          const wrap = document.createElement("div"); wrap.className = "ct-para";
          const inner = document.createElement("div");
          const where = document.createElement("a"); where.className = "ct-where"; where.textContent = `${e.title} · line ${p.startLine + 1}`; where.href = "#";
          where.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); void app.workspace.openNote(e.path, { line: p.startLine, ...(ev.metaKey || ev.ctrlKey ? { split: true } : {}) }); });
          wrap.append(inner, where); body.appendChild(wrap);
          wrap.addEventListener("click", (ev) => {
            if ((ev.target as HTMLElement).closest("a, button, .cm-editor") || window.getSelection()?.toString()) return;
            ev.stopPropagation(); void startEdit(i, p.startLine, p.endLine, wrap);
          });
          disposables.push(await app.ui.renderMarkdown(p.text, inner, e.path));
        }
      }
      rendered.set(i, { mtime, disposables });
    } catch (err) {
      body.classList.remove("ct-pending");
      body.innerHTML = ""; const d = document.createElement("div"); d.className = "ct-error"; d.textContent = "Could not load " + e.path + ": " + (err as Error).message; body.appendChild(d);
    }
  }

  async function startEdit(i: number, fromLine?: number, toLine?: number, target?: HTMLElement) {
    const e = entries[i];
    if (editing.has(i) || !e) return;
    const content = await read(e.path).catch(() => "");
    let from = fromLine, to = toLine;
    if (e.kind === "section") {
      const sec = findSection(app.index.notes.get(e.path)?.headings ?? [], state.section ?? "", content.split("\n").length);
      if (!sec) return; from = sec.startLine; to = sec.endLine;
    } else if (e.kind === "note") {
      // Edit only the body: not the frontmatter, not a leading H1 that repeats the date/title.
      ({ from, to } = noteBody(e, content));
    }
    const host = target ?? bodies[i];
    rendered.get(i)?.disposables.forEach((d) => d.destroy?.()); rendered.delete(i);
    host.textContent = "";
    els[i].classList.add("ct-editing");
    const holder = document.createElement("div"); host.appendChild(holder);
    let d: Disposable;
    try { d = await app.ui.mountEditor(holder, { path: e.path, fromLine: from, toLine: to, minimal: e.kind !== "note" }); }
    catch (err) { app.ui.notify("Could not open editor: " + (err as Error).message, "error"); els[i].classList.remove("ct-editing"); void renderEntry(i, true); return; }
    editing.set(i, { destroy: () => { d.destroy?.(); holder.remove(); } });
    holder.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); void endEdit(i); } });
  }

  async function endEdit(i: number) {
    const d = editing.get(i);
    if (!d) return;
    editing.delete(i); d.destroy?.();
    els[i]?.classList.remove("ct-editing");
    const e = entries[i];
    if (e.parts) {
      // line ranges may have moved while typing: re-ask the server, keep this day in view
      for (const p of e.parts) cache.delete(p.path);
      void rebuild(e.key);
    } else {
      cache.delete(e.path);
      await renderEntry(i, true);
    }
    root.focus({ preventScroll: true });
  }

  // ---- navigation ----
  function goto(i: number, smooth = false) {
    if (i < 0 || i >= els.length) return;
    els[i].scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
    setCurrent(i);
  }
  function setCurrent(i: number) {
    if (i === current) return;
    ticks[current]?.classList.remove("ct-on"); els[current]?.classList.remove("ct-current");
    current = i;
    ticks[i]?.classList.add("ct-on"); els[i]?.classList.add("ct-current");
    ticks[i]?.scrollIntoView({ block: "nearest" });
  }
  let scrollRaf = 0;
  function onScroll() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!els.length) return;
      const top = scroller.getBoundingClientRect().top + 48;
      let lo = 0, hi = els.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (els[mid].getBoundingClientRect().top <= top) lo = mid; else hi = mid - 1; }
      setCurrent(lo);
    });
  }
  scroller.addEventListener("scroll", onScroll, { passive: true });
  root.addEventListener("keydown", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.closest("input, textarea, .cm-editor") || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === "j") { ev.preventDefault(); goto(Math.min(entries.length - 1, current + 1)); }
    else if (ev.key === "k") { ev.preventDefault(); goto(Math.max(0, current - 1)); }
  });

  // ---- live updates ----
  let timer = 0;
  const off = app.onChange((ev) => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (destroyed) return;
      if (ev.type === "upsert" || ev.type === "delete") cache.delete(ev.path);
      const next = await collect(state, app).catch(() => null);
      if (!next || destroyed) return;
      const sig = (a: Entry[]) => a.map((e) => e.sig).join("|");
      if (sig(next) !== sig(entries) || ev.type === "reload" || ev.type === "config") {
        if (state.mode === "entries" && editing.size) return; // never tear down a live editor; endEdit rebuilds
        void rebuild(entries[current]?.key); return;
      }
      entries.forEach((e, i) => { if (rendered.has(i)) void renderEntry(i); });
    }, 300);
  });

  void rebuild();

  return {
    current: () => entries[current]?.path ?? null,
    update(next) {
      if (next && Object.keys(next).length) { state = { order: "asc", ...(next as ThreadState) }; void rebuild(null); }
      else void rebuild();
    },
    destroy() { destroyed = true; off(); clearTimeout(timer); teardownEntries(); root.remove(); },
  };
}

// ---- dated entries of the whole vault (for the panel and Alt-[ / Alt-]) ----
const entryCache = new Map<StarbloomApp, Promise<DatedEntry[]>>();
function entries(app: StarbloomApp): Promise<DatedEntry[]> {
  let p = entryCache.get(app);
  if (!p) {
    p = app.api.ai.entries("").then((r) => r.entries).catch(() => { entryCache.delete(app); return [] as DatedEntry[]; });
    entryCache.set(app, p);
  }
  return p;
}
const formatDateShort = (iso: string) => `${monthLabel(iso).slice(0, 3)} ${+iso.slice(8)}, ${iso.slice(0, 4)}`;

// ---- sequence helpers for commands and the panel ----
function sequenceFor(app: StarbloomApp, path: string): IndexedNote[] {
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const fmt = app.config().dailyFormat;
  const notes = [...app.index.notes.values()].filter((n) => (n.path.includes("/") ? n.path.slice(0, n.path.lastIndexOf("/")) : "") === folder);
  const dated = notes.map((n) => ({ n, path: n.path, title: n.title, date: dateOf(n, fmt) }));
  return sortDated(dated, "asc").map((d) => d.n);
}

interface MergeItem { path: string; title: string; date: DateInfo }

async function mergeFlow(app: StarbloomApp) {
  const fmt = app.config().dailyFormat;
  const all = sortDated([...app.index.notes.values()].map((n) => ({ n, path: n.path, title: n.title, date: dateOf(n, fmt) })), "desc");
  const chosen: typeof all = [];
  type Item = { done?: true; it?: (typeof all)[number] };
  for (;;) {
    const items: Item[] = [{ done: true }, ...all.filter((a) => !chosen.includes(a)).map((it) => ({ it }))];
    const pick = await app.ui.pick<Item>({
      title: chosen.length ? `Merge: ${chosen.length} selected. Pick another, or choose Done` : "Merge: pick the first note",
      items,
      label: (x) => (x.done ? `Done (${chosen.length} selected)` : x.it!.title),
      detail: (x) => (x.done ? "Preview, then create the merged note" : x.it!.date.iso + " · " + x.it!.path),
    });
    if (!pick) return;
    if (pick.done) { if (!chosen.length) continue; break; }
    chosen.push(pick.it!);
  }
  await mergeNotes(app, chosen);
}

/** Merge notes (any order; merged oldest first, undated last): name, preview, then write. */
async function mergeNotes(app: StarbloomApp, items: MergeItem[]) {
  if (items.length < 2) { app.ui.notify("Pick at least two notes to merge", "error"); return; }
  const chosen = sortThread(items, "asc");
  const name = await app.ui.prompt({ title: "Name for the merged note", value: `${chosen[0].title} to ${chosen[chosen.length - 1].title}` });
  if (!name || !name.trim()) return;
  const clean = slugTitle(name);
  const folder = app.config().newNoteFolder;
  const path = (folder ? folder.replace(/\/+$/, "") + "/" : "") + clean + ".md";
  if (app.index.files.has(path)) { app.ui.notify(`${path} already exists`, "error"); return; }
  try {
    const read = await Promise.all(chosen.map(async (c) => { const r = await app.api.read(c.path); return { path: c.path, title: c.title, content: r.content, mtime: r.mtime }; }));
    const plan = planMerge(clean, read);
    // Preview: one row per section, and an explicit go/cancel. Picking a section row just shows the list again.
    type Row = { go?: true; cancel?: true; sec?: (typeof plan.originals)[number] };
    const rows: Row[] = [{ go: true }, ...plan.originals.map((sec) => ({ sec })), { cancel: true }];
    for (;;) {
      const r = await app.ui.pick<Row>({
        title: `Preview: ${path}`,
        items: rows,
        label: (x) => (x.go ? `Create "${clean}" from ${plan.originals.length} notes` : x.cancel ? "Cancel" : "## " + x.sec!.title),
        detail: (x) => (x.go ? `${plan.merged.split("\n").length} lines; ${plan.tasks} open task${plan.tasks === 1 ? "" : "s"} move into it, and the originals get a link instead`
          : x.cancel ? "" : `${x.sec!.tasks} open task${x.sec!.tasks === 1 ? "" : "s"} · ${x.sec!.path}`),
      });
      if (!r || r.cancel) return;
      if (r.go) break;
    }
    await app.api.create(path, plan.merged);
    let kept = 0;
    for (const o of plan.originals) {
      const src = read.find((x) => x.path === o.path)!;
      try { await app.api.write(o.path, o.content, src.mtime); }
      catch (e) { kept++; app.ui.notify(`${o.path} changed while merging; its tasks were not replaced by a link: ${(e as Error).message}`, "error"); }
    }
    app.ui.notify(`Merged ${chosen.length} notes into ${clean}${kept ? ` (${kept} originals left as they were)` : ""}`, kept ? "info" : "success");
    await app.workspace.openNote(path);
  } catch (e) { app.ui.notify("Merge failed: " + (e as Error).message, "error"); }
}

export const threadPlugin: StarbloomPlugin = {
  id: "thread",
  name: "Threads",
  description: "Read many notes as one continuous thread: daily notes, a section across days, or a tag across the vault.",
  load(app) {
    app.registerView({
      type: "thread",
      title: (s) => "Thread: " + describe(s as ThreadState, app),
      icon: "≡",
      mount(el, state) { el.style.height = "100%"; return mountThread(el, state as ThreadState, app); },
    });

    const open = (s: ThreadState) => app.workspace.openView("thread", { ...s });
    app.registerCommand({ id: "thread:daily", name: "Open thread: daily notes", run: () => open({ mode: "notes", order: "desc" }) });
    app.registerCommand({
      id: "thread:folder", name: "Open thread for this folder",
      run: (a) => {
        const p = a.workspace.activePath();
        if (!p) { a.ui.notify("Open a note first", "error"); return; }
        const folder = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
        open({ mode: "notes", query: folder ? `path:${folder}/` : "", order: "asc" });
      },
    });
    app.registerCommand({
      id: "thread:tag", name: "Open thread for tag…",
      async run(a) {
        const tags = [...a.index.tagCounts().entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
        if (!tags.length) { a.ui.notify("No tags in this vault"); return; }
        const t = await a.ui.pick({ title: "Thread for tag", items: tags, label: ([n]) => "#" + n, detail: ([, c]) => `${c} notes` });
        if (t) open({ mode: "notes", query: "", tag: t[0], order: "desc" });
      },
    });
    app.registerCommand({
      id: "thread:section", name: "Open thread: section…",
      async run(a) {
        const counts = sectionCounts([...a.index.notes.values()]).filter((c) => c.count > 1);
        if (!counts.length) { a.ui.notify("No heading occurs in more than one note"); return; }
        const s = await a.ui.pick({ title: "Pull this section from every note", items: counts, label: (c) => c.name, detail: (c) => `${c.count} notes` });
        if (s) open({ mode: "sections", section: s.name, order: "asc", query: "" });
      },
    });
    app.onChange(() => { entryCache.delete(app); });
    app.registerCommand({ id: "thread:entries", name: "Open thread: journal entries (all notes)", run: () => open({ mode: "entries", query: "", order: "desc" }) });
    const step = (dir: 1 | -1) => async (a: StarbloomApp) => {
      const p = a.workspace.activePath();
      if (!p) return;
      // Cursor inside a dated entry: walk entries by date across notes.
      const line = a.workspace.cursorLine();
      if (line != null) {
        const all = await entries(a);
        const cur = entryAt(all.filter((e) => e.path === p), p, line);
        if (cur) {
          const to = adjacentEntry(all, cur, dir);
          if (to) await a.workspace.openNote(to.path, { line: to.startLine });
          else a.ui.notify(dir === 1 ? "This is the last dated entry" : "This is the first dated entry");
          return;
        }
      }
      const n = neighbours(sequenceFor(a, p), (x) => x.path === p);
      const to = dir === 1 ? n.next : n.prev;
      if (to) await a.workspace.openNote(to.path); else a.ui.notify(dir === 1 ? "This is the last note in the sequence" : "This is the first note in the sequence");
    };
    app.registerCommand({ id: "thread:next", name: "Next in thread", hotkey: "Alt-]", run: step(1) });
    app.registerCommand({ id: "thread:prev", name: "Previous in thread", hotkey: "Alt-[", run: step(-1) });
    app.registerCommand({ id: "thread:merge", name: "Merge notes into one…", run: (a) => mergeFlow(a) });

    app.registerPanel({
      id: "thread", title: "Thread", side: "right", icon: "≡",
      mount(el, a) {
        const wrap = document.createElement("div"); wrap.className = "ct-panel"; el.appendChild(wrap);
        let path: string | null = a.workspace.activePath();
        let gen = 0;
        const el$ = (tag: string, cls: string, text = "") => { const x = document.createElement(tag); x.className = cls; x.textContent = text; return x; };
        const render = async () => {
          const my = ++gen;
          const h = document.createElement("h4"); h.textContent = "Thread";
          const out: HTMLElement[] = [h];
          const finish = () => { if (my === gen) wrap.replaceChildren(...out); };
          if (!path || !a.index.notes.has(path)) { out.push(el$("div", "ct-dim", "No note open")); finish(); return; }
          const here = path;
          const all = await entries(a);
          if (my !== gen) return;
          const mine = all.filter((e) => e.path === here).sort(compareEntries);
          const seq = sequenceFor(a, here);
          const folder = here.includes("/") ? here.slice(0, here.lastIndexOf("/")) : "";
          const flat = isFlatVault(folder, seq.length);

          if (mine.length) {
            out.push(el$("div", "ct-pos", `${mine.length} dated ${mine.length === 1 ? "entry" : "entries"} in this note`));
            const nav = el$("div", "ct-nav");
            const day = (dir: 1 | -1) => {
              const line = a.workspace.cursorLine();
              const cur = (line != null ? entryAt(mine, here, line) ?? [...mine].reverse().find((e) => e.startLine <= line) : null) ?? mine[0];
              const d = adjacentDay(all, cur.date, dir);
              const to = d ? all.filter((e) => e.date === d).sort(compareEntries)[0] : null;
              if (to) void a.workspace.openNote(to.path, { line: to.startLine });
              else a.ui.notify(dir === 1 ? "No later day with an entry" : "No earlier day with an entry");
            };
            const prev = el$("button", "ct-btn", "← prev day"), next = el$("button", "ct-btn", "next day →");
            prev.addEventListener("click", () => day(-1)); next.addEventListener("click", () => day(1));
            nav.append(prev, next); out.push(nav);
            const list = el$("div", "ct-entries");
            for (const e of mine) {
              const x = el$("a", "", formatDateShort(e.date) + (isDateHeading(e.heading) ? "" : " · " + e.heading));
              x.title = `Line ${e.startLine + 1}`;
              x.addEventListener("click", () => void a.workspace.openNote(here, { line: e.startLine }));
              list.appendChild(x);
            }
            out.push(list);
          }

          if (!flat) {
            const n = neighbours(seq, (x) => x.path === here);
            out.push(el$("div", "ct-pos", `${n.index + 1} of ${n.count} in ${folder || "(vault root)"}`));
            const link = (label: string, note: IndexedNote | null) => {
              const x = document.createElement("a");
              if (!note) { x.className = "ct-dim"; x.style.cursor = "default"; x.textContent = label + " —"; out.push(x); return; }
              x.textContent = `${label} ${note.title}`; x.addEventListener("click", () => void a.workspace.openNote(note.path)); out.push(x);
            };
            link("←", n.prev); link("→", n.next);
            const b = el$("button", "ct-btn", "Read folder as thread");
            b.addEventListener("click", () => open({ mode: "notes", query: folder ? `path:${folder}/` : "", order: "asc" }));
            out.push(b);
          }
          if (mine.length || flat) {
            const b = el$("button", "ct-btn", "Read journal entries day by day");
            b.title = "Every dated entry of every note, grouped by day";
            b.addEventListener("click", () => open({ mode: "entries", query: "", order: "desc" }));
            out.push(b);
          }
          finish();
        };
        void render();
        const off = a.onChange(() => void render());
        return { refresh(p) { path = p; void render(); }, destroy() { gen++; off(); } };
      },
    });

    app.registerCodeBlock("thread", (source, el, ctx): Disposable => {
      const k = parseKeyLines(source);
      const f = (n: string) => k[n]?.[0];
      const state: ThreadState = { mode: "notes", order: f("order") === "desc" ? "desc" : "asc" };
      if (f("from") !== undefined) state.query = f("from");
      if (f("section")) { state.mode = "sections"; state.section = f("section"); }
      if (f("tag")) state.tag = f("tag");
      const lim = Number(f("limit")); if (Number.isFinite(lim) && lim > 0) state.limit = Math.floor(lim);
      const h = mountThread(el, state, ctx.app, { embedded: true, sourcePath: ctx.path });
      return { destroy: () => h.destroy?.() };
    });
  },
};
