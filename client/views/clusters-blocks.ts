// ```blocks code block, and the "Ask the vault" answers view.
import type { StarbloomApp, CodeBlockRenderer, ViewSpec } from "../plugin-api.ts";
import type { Block, RelatedHit } from "../../core/types.ts";
import { parseBlocksSource, sortBlocks, noteName } from "./clusters-core.ts";
import "./clusters.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e;
};
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** ```blocks  from: Daily/  kind: decision  limit: 30  sort: date desc */
export const blocksCodeBlock: CodeBlockRenderer = (source, host, ctx) => {
  const app = ctx.app;
  const spec = parseBlocksSource(source);
  const root = el("div", "cl-blocks");
  host.append(root);
  let destroyed = false;
  let token = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const disposables: { destroy?(): void }[] = [];

  async function run() {
    const my = ++token;
    let blocks: Block[];
    try { blocks = (await app.api.ai.blocks(spec.query, spec.fields)).blocks; } catch (e) {
      if (!destroyed && my === token) { root.textContent = ""; root.append(el("div", "cl-blocks-empty", "Blocks query failed: " + (e as Error).message)); }
      return;
    }
    if (destroyed || my !== token) return;
    for (const d of disposables.splice(0)) d.destroy?.();
    root.textContent = "";
    const sorted = sortBlocks(blocks.filter((b) => b.type !== "heading"), spec.sort);
    const shown = sorted.slice(0, spec.limit);
    const head = el("div", "cl-blocks-head");
    const desc = [spec.query, ...Object.entries(spec.fields).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join(" · ") || "all notes";
    head.append(el("span", undefined, "blocks · " + desc), el("span", undefined, sorted.length > shown.length ? `${shown.length} of ${sorted.length}` : String(sorted.length)));
    root.append(head);
    if (!shown.length) { root.append(el("div", "cl-blocks-empty", "No matching blocks.")); return; }
    for (const b of shown) {
      const row = el("div", "cl-blocks-row");
      const meta = el("div", "cl-blocks-meta");
      meta.append(document.createTextNode(b.date ?? "—"));
      const link = el("button", undefined, noteName(b.path)); link.title = b.path;
      link.addEventListener("click", (e) => void app.workspace.openNote(b.path, { line: b.startLine, split: e.metaKey || e.ctrlKey }));
      meta.append(link);
      const text = el("div", "cl-blocks-text");
      text.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest("a")) return; void app.workspace.openNote(b.path, { line: b.startLine }); });
      row.append(meta, text);
      root.append(row);
      app.ui.renderMarkdown(b.text, text, b.path).then((d) => { if (destroyed) d.destroy?.(); else disposables.push(d); }, () => { text.textContent = short(b.text, 300); });
    }
  }

  void run();
  const off = app.onChange(() => { clearTimeout(timer); timer = setTimeout(() => void run(), 800); });
  return { destroy() { destroyed = true; clearTimeout(timer); off(); for (const d of disposables) d.destroy?.(); } };
};

export function askView(): ViewSpec {
  return {
    type: "vault-answers",
    title: (s) => `Ask: ${short(String(s.query ?? ""), 28)}`,
    icon: "?",
    mount(host, state, app: StarbloomApp) {
      const root = el("div", "cl-view");
      host.append(root);
      let query = String(state.query ?? "");
      const bar = el("div", "cl-bar");
      const input = el("input"); input.type = "text"; input.value = query; input.placeholder = "Ask your notes…"; input.style.width = "360px";
      const go = el("button", "cl-btn cl-primary", "Ask");
      bar.append(input, go);
      const status = el("div", "cl-status");
      const body = el("div", "cl-body");
      root.append(bar, status, body);
      let token = 0;

      async function run() {
        const q = input.value.trim();
        if (!q) return;
        query = q;
        const my = ++token;
        status.className = "cl-status"; status.textContent = "Searching…"; body.textContent = "";
        try {
          const r: { hits: RelatedHit[]; method: string } = await app.api.ai.retrieve(q, 30);
          if (my !== token) return;
          status.textContent = `${r.hits.length} passage${r.hits.length === 1 ? "" : "s"} · ${r.method}`;
          if (/failed/.test(r.method)) status.classList.add("cl-err");
          const col = el("div", "cl-ask");
          if (!r.hits.length) col.append(el("div", "cl-empty", "Nothing in your notes matches that."));
          const list = el("ul", "cl-list");
          for (const h of r.hits) {
            const li = el("li", "cl-item"); li.tabIndex = 0;
            li.append(document.createTextNode(short(h.preview, 240)));
            li.append(el("span", "cl-where", `${noteName(h.path)}${h.heading ? " › " + h.heading : ""} · ${h.score.toFixed(2)}`));
            const open = () => void app.workspace.openNote(h.path, { line: h.startLine });
            li.addEventListener("click", open);
            li.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
            list.append(li);
          }
          col.append(list); body.append(col);
        } catch (e) {
          if (my !== token) return;
          status.className = "cl-status cl-err"; status.textContent = (e as Error).message;
        }
      }
      go.addEventListener("click", () => void run());
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") void run(); });
      if (query) void run(); else input.focus();
      return { update(s) { if (typeof s.query === "string" && s.query !== query) { input.value = s.query; void run(); } }, destroy() { token++; } };
    },
  };
}
