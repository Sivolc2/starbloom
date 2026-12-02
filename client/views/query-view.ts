// ```query blocks rendered as table / list / board / cards / tasks. Live: re-runs when the index changes.
import type { StarbloomApp, StarbloomPlugin, Disposable } from "../plugin-api.ts";
import { parseQuery, runQuery } from "../../core/query.ts";
import type { QueryResult, QueryRow } from "../../core/query.ts";
import { splitLinks, cellText, compareCells, excerpt, QUERY_TEMPLATES } from "./query-core.ts";
import "./query-view.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e;
};

export function mountQuery(host: HTMLElement, source: string, app: StarbloomApp, sourcePath: string): Disposable {
  const root = el("div", "cq");
  host.appendChild(root);
  const spec = parseQuery(source);
  let sort: { col: string; dir: "asc" | "desc" } | null = null;
  let dragging = false;
  let destroyed = false;
  const excerpts = new Map<string, string>();
  let io: IntersectionObserver | null = null;

  const open = (path: string, e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); void app.workspace.openNote(path, e.metaKey || e.ctrlKey ? { split: true } : undefined); };
  const noteLink = (row: QueryRow): HTMLAnchorElement => {
    const a = el("a", "cq-link", row.title) as HTMLAnchorElement; a.href = "#"; a.title = row.path;
    a.addEventListener("click", (e) => open(row.path, e));
    return a;
  };
  const wikiLink = (target: string, text: string): HTMLElement => {
    const a = el("a", "cq-link", text) as HTMLAnchorElement; a.href = "#";
    if (!app.index.resolve(target, sourcePath)) a.classList.add("cq-unresolved");
    a.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); void app.workspace.followLink(target, sourcePath, e.metaKey || e.ctrlKey ? { split: true } : undefined); });
    return a;
  };
  const inline = (parent: HTMLElement, s: string) => {
    for (const p of splitLinks(s)) parent.append(p.link ? wikiLink(p.link, p.text) : document.createTextNode(p.text));
  };
  function cell(td: HTMLElement, v: unknown) {
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) { td.append(el("span", "cq-null", "–")); return; }
    if (Array.isArray(v)) { for (const x of v) { const c = el("span", "cq-chip"); if (typeof x === "string") inline(c, x); else c.textContent = cellText(x); td.append(c); } return; }
    if (typeof v === "boolean") { td.textContent = v ? "✓" : "–"; return; }
    if (typeof v === "string") { inline(td, v); return; }
    td.textContent = cellText(v);
  }

  function sorted(rows: QueryRow[]): QueryRow[] {
    if (!sort) return rows;
    const { col, dir } = sort;
    return [...rows].sort((a, b) => col === "" ? compareCells(a.title, b.title, dir) : compareCells(a.cells[col], b.cells[col], dir));
  }

  // ---- views ----
  function table(res: QueryResult, body: HTMLElement) {
    const t = el("table"); const thead = el("thead"); const hr = el("tr");
    const cols = ["", ...res.columns];
    for (const c of cols) {
      const th = el("th", undefined, c === "" ? "Note" : c.replace(/^file\./, ""));
      if (sort?.col === c) th.setAttribute("aria-sort", sort.dir === "asc" ? "ascending" : "descending");
      th.addEventListener("click", () => { sort = sort?.col !== c ? { col: c, dir: "asc" } : sort.dir === "asc" ? { col: c, dir: "desc" } : null; render(); });
      hr.append(th);
    }
    thead.append(hr); t.append(thead);
    const tb = el("tbody");
    const addRows = (rows: QueryRow[]) => {
      for (const r of sorted(rows)) {
        const tr = el("tr"); const first = el("td"); first.append(noteLink(r)); tr.append(first);
        for (const c of res.columns) { const td = el("td"); cell(td, r.cells[c]); tr.append(td); }
        tb.append(tr);
      }
    };
    if (res.groups) for (const g of res.groups) {
      const tr = el("tr"); const td = el("td", "cq-group", `${g.key} · ${g.rows.length}`); td.colSpan = cols.length; tr.append(td); tb.append(tr); addRows(g.rows);
    } else addRows(res.rows);
    t.append(tb); body.append(t);
  }

  function rowSub(res: QueryResult, r: QueryRow, parent: HTMLElement) {
    const parts = res.columns.filter((c) => r.cells[c] != null && r.cells[c] !== "");
    if (!parts.length) return;
    const sub = el("span", "cq-sub");
    parts.forEach((c, i) => { if (i) sub.append(" · "); sub.append(`${c.replace(/^file\./, "")}: `); const s = el("span"); cell(s, r.cells[c]); sub.append(s); });
    parent.append(sub);
  }

  function list(res: QueryResult, body: HTMLElement) {
    const mk = (rows: QueryRow[]) => { const ul = el("ul", "cq-list"); for (const r of sorted(rows)) { const li = el("li"); li.append(noteLink(r)); rowSub(res, r, li); ul.append(li); } return ul; };
    if (res.groups) for (const g of res.groups) { body.append(el("div", "cq-grouphead", `${g.key} · ${g.rows.length}`), mk(g.rows)); }
    else body.append(mk(res.rows));
  }

  function props(res: QueryResult, r: QueryRow, parent: HTMLElement, skip?: string) {
    const cols = res.columns.filter((c) => c !== skip && r.cells[c] != null && r.cells[c] !== "" && !(Array.isArray(r.cells[c]) && !(r.cells[c] as unknown[]).length));
    if (!cols.length) return;
    const p = el("div", "cq-card-props");
    for (const c of cols) { const s = el("span"); s.append(el("b", undefined, c.replace(/^file\./, ""))); const v = el("span"); cell(v, r.cells[c]); s.append(v); p.append(s); }
    parent.append(p);
  }

  function card(res: QueryResult, r: QueryRow, withText: boolean, skip?: string): HTMLElement {
    const c = el("div", "cq-card");
    const title = el("div", "cq-card-title"); title.append(noteLink(r)); c.append(title);
    if (withText) {
      const t = el("div", "cq-card-text"); c.append(t);
      const cached = excerpts.get(r.path);
      if (cached !== undefined) t.textContent = cached;
      else {
        t.dataset.path = r.path;
        io?.observe(t);
      }
    }
    props(res, r, c, skip);
    return c;
  }

  function cards(res: QueryResult, body: HTMLElement) {
    const mk = (rows: QueryRow[]) => { const g = el("div", "cq-cards"); for (const r of sorted(rows)) g.append(card(res, r, true)); return g; };
    if (res.groups) for (const g of res.groups) body.append(el("div", "cq-grouphead", `${g.key} · ${g.rows.length}`), mk(g.rows));
    else body.append(mk(res.rows));
  }

  function board(res: QueryResult, body: HTMLElement) {
    const field = spec.group;
    if (!field) { body.append(error("Board needs a `group:` field, e.g. `group: status`.")); return; }
    const wrap = el("div", "cq-board");
    for (const g of res.groups ?? []) {
      const col = el("div", "cq-col");
      const head = el("div", "cq-col-head"); head.append(el("span", undefined, g.key), el("span", undefined, String(g.rows.length)));
      const cb = el("div", "cq-col-body");
      for (const r of sorted(g.rows)) {
        const c = card(res, r, false, field);
        c.draggable = true;
        c.addEventListener("dragstart", (e) => { dragging = true; c.classList.add("cq-dragging"); e.dataTransfer?.setData("text/x-starbloom-path", r.path); e.dataTransfer?.setData("text/plain", r.path); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; });
        c.addEventListener("dragend", () => { dragging = false; c.classList.remove("cq-dragging"); scheduleRun(0); });
        cb.append(c);
      }
      col.append(head, cb);
      col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("cq-over"); if (e.dataTransfer) e.dataTransfer.dropEffect = "move"; });
      col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget as Node)) col.classList.remove("cq-over"); });
      col.addEventListener("drop", async (e) => {
        e.preventDefault(); col.classList.remove("cq-over");
        const path = e.dataTransfer?.getData("text/x-starbloom-path");
        if (!path) return;
        const from = res.groups?.find((x) => x.rows.some((r) => r.path === path))?.key;
        if (from === g.key) return;
        // Use the note's existing frontmatter key spelling so we don't create a duplicate with different case.
        const fm = app.index.notes.get(path)?.frontmatter ?? {};
        const key = Object.keys(fm).find((k) => k.toLowerCase() === field.toLowerCase()) ?? field;
        try {
          if (g.key === "(none)") await app.api.setProps(path, {}, [key]);
          else await app.api.setProps(path, { [key]: g.key });
        } catch (err) { app.ui.notify(`Could not move card: ${(err as Error).message}`, "error"); }
        dragging = false; scheduleRun(0);
      });
      wrap.append(col);
    }
    body.append(wrap);
  }

  function tasks(res: QueryResult, body: HTMLElement) {
    const box = el("div", "cq-tasks");
    const groups = res.groups ?? groupByPath(res.rows);
    for (const g of groups) {
      const sec = el("div", "cq-task-group");
      const first = g.rows[0];
      const h = el("div", "cq-grouphead"); h.style.padding = "0 0 2px";
      if (res.groups) h.textContent = `${g.key} · ${g.rows.length}`; else { h.append(noteLink({ ...first, title: first.title })); }
      sec.append(h);
      for (const r of g.rows) {
        const t = r.task!;
        const row = el("div", "cq-task" + (t.done ? " cq-done" : ""));
        const cb = el("input") as HTMLInputElement; cb.type = "checkbox"; cb.checked = t.done;
        cb.addEventListener("change", async () => {
          row.classList.toggle("cq-done", cb.checked);
          try { await app.api.setTask(t.path, t.line, t.text, cb.checked); }
          catch (err) { cb.checked = !cb.checked; row.classList.toggle("cq-done", cb.checked); app.ui.notify(`Task not updated: ${(err as Error).message}`, "error"); scheduleRun(0); }
        });
        const txt = el("span", "cq-task-text"); inline(txt, t.text);
        row.append(cb, txt);
        if (res.groups) { const src = el("span", "cq-sub"); src.style.color = "var(--muted)"; src.append(noteLink(r)); row.append(src); }
        sec.append(row);
      }
      box.append(sec);
    }
    body.append(box);
  }

  function groupByPath(rows: QueryRow[]): { key: string; rows: QueryRow[] }[] {
    const m = new Map<string, QueryRow[]>();
    for (const r of rows) { const a = m.get(r.path); if (a) a.push(r); else m.set(r.path, [r]); }
    return [...m.entries()].map(([key, rs]) => ({ key, rows: rs }));
  }

  function error(msg: string): HTMLElement {
    const e = el("div", "cq-error"); e.append(el("b", undefined, "Query error"), document.createTextNode(msg)); return e;
  }

  // ---- run & render ----
  let result: QueryResult | null = null;
  function render() {
    if (destroyed) return;
    io?.disconnect();
    io = new IntersectionObserver((list) => {
      for (const it of list) {
        if (!it.isIntersecting) continue;
        const t = it.target as HTMLElement; io?.unobserve(t);
        const path = t.dataset.path!;
        void app.api.read(path).then(({ content }) => { const x = excerpt(content); excerpts.set(path, x); t.textContent = x; }).catch(() => { t.textContent = ""; });
      }
    }, { rootMargin: "200px" });
    root.textContent = "";
    const res = result ?? runQuery(spec, app.index);
    if (res.error) { root.append(error(res.error)); return; }
    const meta = el("div", "cq-meta");
    meta.append(el("span", undefined, res.view), el("span", undefined, res.total > res.rows.length ? `${res.rows.length} of ${res.total}` : `${res.total} result${res.total === 1 ? "" : "s"}`));
    meta.append(el("span", "cq-sp"));
    root.append(meta);
    const body = el("div", "cq-body"); root.append(body);
    if (!res.rows.length) { body.append(el("div", "cq-empty", "No results.")); return; }
    switch (res.view) {
      case "table": table(res, body); break;
      case "list": list(res, body); break;
      case "cards": cards(res, body); break;
      case "board": board(res, body); break;
      case "tasks": tasks(res, body); break;
    }
  }

  let timer = 0;
  function scheduleRun(ms = 200) {
    clearTimeout(timer);
    timer = window.setTimeout(() => { if (dragging || destroyed) return; result = runQuery(spec, app.index); render(); }, ms);
  }
  result = runQuery(spec, app.index);
  render();
  const off = app.onChange(() => scheduleRun());

  return { destroy() { destroyed = true; off(); clearTimeout(timer); io?.disconnect(); root.remove(); } };
}

export const queryPlugin: StarbloomPlugin = {
  id: "query-view",
  name: "Query views",
  description: "```query blocks as live tables, lists, boards, cards and task lists.",
  load(app) {
    app.registerCodeBlock("query", (source, el, ctx) => mountQuery(el, source, ctx.app, ctx.path));
    app.registerCommand({
      id: "query:insert", name: "Insert query block",
      async run(a) {
        const t = await a.ui.pick({ title: "Insert query block", items: QUERY_TEMPLATES, label: (x) => x.name, detail: (x) => x.detail });
        if (!t) return;
        try { await navigator.clipboard.writeText(t.text); a.ui.notify(`${t.name} query copied. Paste it into a note.`, "success"); }
        catch { a.ui.notify("Could not access the clipboard", "error"); }
      },
    });
  },
};
