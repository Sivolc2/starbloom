// Built-in sidebar panels: Search, Tags (left); Backlinks, Outline, Properties (right).
import type { PanelSpec } from "../plugin-api.ts";
import type { AppInternal } from "./internal.ts";
import { errMsg } from "./internal.ts";
import type { Mention } from "../../core/types.ts";
import { parseNote } from "../../core/parse.ts";
import { h, clear, debounce, stripMd, nameOf, lower } from "./dom.ts";

export const searchApi = { setQuery(_q: string): void {}, focus(): void {} };

function snippet(text: string, ranges: [number, number][], max = 180): Node {
  const frag = document.createDocumentFragment();
  let start = 0;
  if (ranges.length && ranges[0][0] > 60) start = ranges[0][0] - 40;
  const end = Math.min(text.length, start + max);
  let pos = start;
  if (start > 0) frag.append("…");
  for (const [a, b] of ranges) {
    if (a >= end || b <= pos) continue;
    const s = Math.max(a, pos), e = Math.min(b, end);
    if (s > pos) frag.append(text.slice(pos, s));
    frag.append(h("mark", null, text.slice(s, e)));
    pos = e;
  }
  frag.append(text.slice(pos, end));
  if (end < text.length) frag.append("…");
  return frag;
}

export function searchPanel(app: AppInternal): PanelSpec {
  return {
    id: "search", title: "Search", side: "left", icon: "⌕",
    mount(el) {
      const input = h("input", { class: "panel-input", type: "search", placeholder: "Search…  tag:x  path:Folder/  [status:done]  -term", spellcheck: "false", "aria-label": "Search notes" });
      const info = h("div", { class: "panel-info label" }, "Type to search");
      const results = h("div", { class: "search-results" });
      el.append(h("div", { class: "panel-toolbar" }, input), info, results);
      let token = 0;

      const run = async () => {
        const q = input.value.trim();
        const my = ++token;
        if (!q) { clear(results); info.textContent = "Type to search"; return; }
        info.textContent = "Searching…";
        try {
          const { results: rs } = await app.api.search(q, 100);
          if (my !== token) return;
          clear(results);
          info.textContent = `${rs.length} note${rs.length === 1 ? "" : "s"}${rs.length >= 100 ? " (first 100)" : ""}`;
          if (!rs.length) results.append(h("div", { class: "panel-empty" }, "No results."));
          for (const r of rs) {
            const group = h("div", { class: "search-group" });
            const head = h("div", { class: "search-title", title: r.path, onclick: (e: MouseEvent) => void app.workspace.openNote(r.path, { newTab: e.metaKey || e.ctrlKey }) },
              h("span", null, r.title), h("span", { class: "search-path" }, stripMd(r.path)));
            group.append(head);
            for (const m of r.matches.slice(0, 6)) {
              group.append(h("div", { class: "search-match", onclick: (e: MouseEvent) => void app.workspace.openNote(r.path, { line: m.line, newTab: e.metaKey || e.ctrlKey }) },
                h("span", { class: "search-line" }, String(m.line + 1)), h("span", { class: "search-text" }, snippet(m.text, m.ranges))));
            }
            if (r.matches.length > 6) group.append(h("div", { class: "search-more" }, `+${r.matches.length - 6} more`));
            results.append(group);
          }
        } catch (e) {
          if (my !== token) return;
          info.textContent = "Search failed";
          clear(results);
          results.append(h("div", { class: "panel-empty" }, errMsg(e)));
        }
      };
      const runSoon = debounce(run, 200);
      input.addEventListener("input", runSoon);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { runSoon.cancel(); void run(); } });
      searchApi.setQuery = (q) => { input.value = q; runSoon.cancel(); void run(); };
      searchApi.focus = () => { input.focus(); input.select(); };
      const off = app.onChange((e) => { if (input.value.trim() && e.type !== "config") runSoon(); });
      return { destroy: off };
    },
  };
}

export function tagsPanel(app: AppInternal): PanelSpec {
  return {
    id: "tags", title: "Tags", side: "left", icon: "#",
    mount(el) {
      const list = h("div", { class: "tag-list" });
      el.append(list);
      const render = () => {
        clear(list);
        const counts = [...app.index.tagCounts().entries()].sort((a, b) => a[0].localeCompare(b[0]));
        if (!counts.length) { list.append(h("div", { class: "panel-empty" }, "No tags yet. Write #tag in a note.")); return; }
        for (const [tag, n] of counts) {
          const depth = tag.split("/").length - 1;
          list.append(h("div", { class: "tag-row", style: { paddingLeft: 10 + depth * 14 + "px" }, onclick: () => app.openSearch("tag:" + tag) },
            h("span", { class: "tag-name" }, "#" + (depth ? tag.split("/").pop()! : tag)), h("span", { class: "tag-count" }, String(n))));
        }
      };
      const renderSoon = debounce(render, 300);
      const off = app.onChange((e) => { if (e.type !== "config") renderSoon(); });
      render();
      return { destroy: off, refresh: () => undefined };
    },
  };
}

// ---- right side ----
function section(title: string, count?: () => string) {
  const label = h("span", { class: "label" }, title);
  const cnt = h("span", { class: "label sub-count" }, count?.() ?? "");
  const head = h("div", { class: "sub-head", role: "button", tabindex: "0" }, label, cnt);
  const body = h("div", { class: "sub-body" });
  const wrap = h("div", { class: "sub" }, head, body);
  head.addEventListener("click", () => wrap.classList.toggle("collapsed"));
  head.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); wrap.classList.toggle("collapsed"); } });
  return { wrap, body, setCount: (s: string) => { cnt.textContent = s; } };
}

function lineStartOffset(lines: string[], n: number): number {
  let o = 0;
  for (let i = 0; i < n && i < lines.length; i++) o += lines[i].length + 1;
  return o;
}

export function backlinksPanel(app: AppInternal): PanelSpec {
  return {
    id: "backlinks", title: "Backlinks", side: "right", icon: "↩",
    mount(el) {
      const linked = section("Linked mentions");
      const unlinked = section("Unlinked mentions");
      el.append(linked.wrap, unlinked.wrap);
      let path: string | null = null;
      let token = 0;

      async function renderLinked(my: number) {
        clear(linked.body);
        if (!path) { linked.setCount(""); linked.body.append(h("div", { class: "panel-empty" }, "Open a note to see what links to it.")); return; }
        const bl = app.index.backlinks(path);
        linked.setCount(String(bl.length));
        if (!bl.length) { linked.body.append(h("div", { class: "panel-empty" }, "No notes link here yet.")); return; }
        const bySource = new Map<string, typeof bl>();
        for (const b of bl) { const a = bySource.get(b.source); if (a) a.push(b); else bySource.set(b.source, [b]); }
        const sources = [...bySource.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        let shown = 0;
        for (const [source, links] of sources) {
          if (shown++ >= 40) { linked.body.append(h("div", { class: "search-more" }, `+${sources.length - 40} more notes`)); break; }
          const note = app.index.notes.get(source);
          const group = h("div", { class: "bl-group" },
            h("div", { class: "bl-title", title: source, onclick: (e: MouseEvent) => void app.workspace.openNote(source, { newTab: e.metaKey || e.ctrlKey }) }, note?.title ?? stripMd(nameOf(source))));
          const rows = links.map((b) => {
            const row = h("div", { class: "bl-ctx", title: "Open at this line", onclick: (e: MouseEvent) => void app.workspace.openNote(source, { line: b.link.line, newTab: e.metaKey || e.ctrlKey }) },
              b.link.kind === "prop" ? `property: ${b.link.relation}` : "…");
            group.append(row);
            return { b, row };
          });
          linked.body.append(group);
          void app.readCached(source).then((text) => {
            if (my !== token) return;
            const lines = text.split("\n");
            for (const { b, row } of rows) {
              if (b.link.kind === "prop") continue;
              const line = lines[b.link.line] ?? "";
              const rel = b.link.from - lineStartOffset(lines, b.link.line);
              const len = b.link.to - b.link.from;
              clear(row);
              const t = line.trim();
              const lead = line.length - line.trimStart().length;
              if (rel >= 0 && rel + len <= line.length) {
                const a = Math.max(0, rel - lead), e = a + len;
                const pre = t.slice(Math.max(0, a - 60), a);
                row.append((a > 60 ? "…" : "") + pre, h("mark", null, t.slice(a, e)), t.slice(e, e + 80) + (t.length > e + 80 ? "…" : ""));
              } else row.append(t.slice(0, 160));
            }
          }).catch(() => undefined);
        }
      }

      async function renderUnlinked(my: number) {
        clear(unlinked.body);
        if (!path) { unlinked.setCount(""); return; }
        unlinked.setCount("…");
        let mentions: Mention[] = [];
        try { mentions = (await app.api.mentions(path)).mentions; } catch { if (my === token) { unlinked.setCount("?"); unlinked.body.append(h("div", { class: "panel-empty" }, "Could not load mentions.")); } return; }
        if (my !== token) return;
        unlinked.setCount(String(mentions.length));
        if (!mentions.length) { unlinked.body.append(h("div", { class: "panel-empty" }, "No unlinked mentions.")); return; }
        const by = new Map<string, Mention[]>();
        for (const m of mentions) { const a = by.get(m.path); if (a) a.push(m); else by.set(m.path, [m]); }
        let shown = 0;
        for (const [source, ms] of [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          if (shown++ >= 40) break;
          const group = h("div", { class: "bl-group" },
            h("div", { class: "bl-title", title: source, onclick: () => void app.workspace.openNote(source) }, app.index.notes.get(source)?.title ?? stripMd(nameOf(source))));
          for (const m of ms.slice(0, 8)) {
            const text = m.text.trim();
            const lead = m.text.length - m.text.trimStart().length;
            const a = Math.max(0, m.from - lead), b = Math.max(a, m.to - lead);
            const ok = b <= text.length && b > a;
            const btn = h("button", { class: "btn btn-tiny", type: "button", title: "Turn this mention into a [[link]]", onclick: (e: Event) => { e.stopPropagation(); void linkMention(m, btn); } }, "link");
            group.append(h("div", { class: "bl-ctx", onclick: () => void app.workspace.openNote(source, { line: m.line }) },
              h("span", { class: "bl-ctx-text" }, ...(ok ? [text.slice(0, a), h("mark", null, text.slice(a, b)), text.slice(b)] : [text])), btn));
          }
          unlinked.body.append(group);
        }
      }

      async function linkMention(m: Mention, btn: HTMLButtonElement) {
        if (!path) return;
        btn.disabled = true;
        try {
          await app.workspace.flushAll();
          const { content, mtime } = await app.api.read(m.path);
          const lines = content.split("\n");
          const line = lines[m.line];
          if (line == null) throw new Error("line no longer exists");
          const note = app.index.notes.get(path);
          const names = [note?.title, stripMd(nameOf(path)), ...(note?.aliases ?? [])].filter((x): x is string => !!x);
          let from = -1, to = -1;
          const tryRange = (a: number, b: number) => {
            if (a < 0 || b <= a || b > line.length) return false;
            const s = lower(line.slice(a, b));
            return names.some((n) => lower(n) === s);
          };
          if (tryRange(m.from, m.to)) { from = m.from; to = m.to; }
          else {
            const ls = lineStartOffset(lines, m.line);
            if (tryRange(m.from - ls, m.to - ls)) { from = m.from - ls; to = m.to - ls; }
            else {
              for (const n of names.sort((a, b) => b.length - a.length)) {
                const i = lower(line).indexOf(lower(n));
                if (i >= 0 && !line.slice(Math.max(0, i - 2), i).includes("[[")) { from = i; to = i + n.length; break; }
              }
            }
          }
          if (from < 0) throw new Error("could not locate the mention in the line");
          const matched = line.slice(from, to);
          const target = app.index.linkTextFor(path);
          const repl = lower(matched) === lower(target) ? `[[${matched}]]` : `[[${target}|${matched}]]`;
          lines[m.line] = line.slice(0, from) + repl + line.slice(to);
          await app.api.write(m.path, lines.join("\n"), mtime);
          app.ui.notify("Linked", "success");
          void renderUnlinked(++token);
          void renderLinked(token);
        } catch (e) {
          btn.disabled = false;
          app.ui.notify("Could not link: " + errMsg(e), "error");
        }
      }

      const renderAll = () => { const my = ++token; void renderLinked(my); void renderUnlinked(my); };
      const renderSoon = debounce(renderAll, 400);
      const off = app.onChange((e) => { if (e.type === "upsert" || e.type === "delete" || e.type === "reload") renderSoon(); });
      return {
        destroy: off,
        refresh(p) { path = p; renderAll(); },
      };
    },
  };
}

export function outlinePanel(app: AppInternal): PanelSpec {
  return {
    id: "outline", title: "Outline", side: "right", icon: "☰",
    mount(el) {
      const sec = section("Outline");
      el.append(sec.wrap);
      let path: string | null = null;
      const render = () => {
        clear(sec.body);
        const view = app.workspace.activeNote();
        if (!path || !view) { sec.setCount(""); sec.body.append(h("div", { class: "panel-empty" }, "No note open.")); return; }
        const heads = parseNote(path, view.getDoc()).headings;
        sec.setCount(String(heads.length));
        if (!heads.length) { sec.body.append(h("div", { class: "panel-empty" }, "No headings in this note.")); return; }
        const min = Math.min(...heads.map((x) => x.level));
        for (const hd of heads) {
          sec.body.append(h("div", { class: "outline-row", style: { paddingLeft: 8 + (hd.level - min) * 12 + "px" }, title: hd.text, onclick: () => view.reveal({ line: hd.line }) },
            h("span", { class: "outline-level label" }, "H" + hd.level), h("span", null, hd.text)));
        }
      };
      const renderSoon = debounce(render, 300);
      const off = app.workspace.onDoc((p) => { if (p === path) renderSoon(); });
      return { destroy: off, refresh(p) { path = p; render(); } };
    },
  };
}

type PropVal = unknown;

function propInput(app: AppInternal, path: string, key: string, value: PropVal, save: (v: unknown) => void): HTMLElement {
  if (typeof value === "boolean") {
    const c = h("input", { type: "checkbox", class: "prop-check" });
    c.checked = value;
    c.addEventListener("change", () => save(c.checked));
    return c;
  }
  if (Array.isArray(value)) {
    const wrap = h("div", { class: "prop-list" });
    const inp = h("input", { class: "prop-input", type: "text", value: value.map(String).join(", "), placeholder: "a, b, c" });
    inp.addEventListener("change", () => save(inp.value.split(",").map((s) => s.trim()).filter(Boolean)));
    wrap.append(inp);
    return wrap;
  }
  if (value !== null && typeof value === "object") {
    return h("input", { class: "prop-input", type: "text", value: JSON.stringify(value), readonly: true, title: "Nested values: edit in the note" });
  }
  const isDate = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const isNum = typeof value === "number";
  const inp = h("input", { class: "prop-input", type: isNum ? "number" : isDate ? "date" : "text", value: value == null ? "" : String(value) });
  inp.addEventListener("change", () => {
    if (isNum) save(inp.value === "" ? null : Number(inp.value));
    else save(inp.value);
  });
  return inp;
}

export function propertiesPanel(app: AppInternal): PanelSpec {
  return {
    id: "properties", title: "Properties", side: "right", icon: "≣",
    mount(el) {
      const sec = section("Properties");
      el.append(sec.wrap);
      let path: string | null = null;
      let lastKey = "";

      async function write(set: Record<string, unknown>, unset: string[] = []) {
        if (!path) return;
        try {
          await app.workspace.flushAll();
          await app.api.setProps(path, set, unset);
        } catch (e) { app.ui.notify("Could not update properties: " + errMsg(e), "error"); render(true); }
      }

      function render(force = false) {
        const note = path ? app.index.notes.get(path) : undefined;
        const fm = note?.frontmatter ?? {};
        const key = path + "|" + JSON.stringify(fm);
        if (!force && key === lastKey) return;
        if (!force && sec.body.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
        lastKey = key;
        clear(sec.body);
        if (!path || !note) { sec.setCount(""); sec.body.append(h("div", { class: "panel-empty" }, path ? "Not a Markdown note." : "No note open.")); return; }
        const entries = Object.entries(fm);
        sec.setCount(String(entries.length));
        for (const [k, v] of entries) {
          const row = h("div", { class: "prop-row" },
            h("span", { class: "prop-key", title: k }, k),
            propInput(app, path, k, v, (nv) => void write({ [k]: nv })),
            h("button", { class: "icon-btn prop-del", type: "button", title: "Remove property", "aria-label": `Remove ${k}`, onclick: () => void write({}, [k]) }, "×"));
          sec.body.append(row);
        }
        if (!entries.length) sec.body.append(h("div", { class: "panel-empty" }, "No properties."));
        sec.body.append(h("button", { class: "btn btn-tiny prop-add", type: "button", onclick: async () => {
          const name = await app.ui.prompt({ title: "New property name", placeholder: "status" });
          if (name?.trim()) void write({ [name.trim()]: "" });
        } }, "+ property"));
      }
      const renderSoon = debounce(() => render(), 250);
      const off = app.onChange((e) => { if (e.type === "upsert" && e.path === path) renderSoon(); });
      return { destroy: off, refresh(p) { path = p; lastKey = ""; render(true); } };
    },
  };
}
