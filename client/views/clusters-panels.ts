// Right-hand panels: "Blocks" (labels of the active note) and "Related" (passages elsewhere).
import type { StarbloomApp, PanelSpec } from "../plugin-api.ts";
import type { Block, RelatedHit } from "../../core/types.ts";
import { plainText } from "../../core/blocks.ts";
import "./clusters.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e;
};
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const chatOn = (app: StarbloomApp) => app.config().ai.chat.provider === "openai-compatible";

/** Debounced re-run of fn when the vault changes. */
function onVaultChange(app: StarbloomApp, fn: () => void): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  const off = app.onChange(() => { clearTimeout(t); t = setTimeout(fn, 700); });
  return () => { clearTimeout(t); off(); };
}

export const blocksPanel: PanelSpec = {
  id: "blocks",
  title: "Blocks",
  side: "right",
  icon: "▦",
  mount(host, app) {
    const root = el("div", "cl-panel");
    host.append(root);
    let path: string | null = null;
    let token = 0;
    let note = "";
    let noteErr = false;
    let openForm: string | null = null;
    let field = Object.keys(app.config().ai.labels)[0] ?? "kind";

    const say = (msg: string, err = false) => { note = msg; noteErr = err; const n = root.querySelector(".cl-note-line"); if (n) { n.textContent = msg; n.classList.toggle("cl-err", err); } };

    async function act(b: Block, f: string, v: string, action: "accept" | "dismiss" | "remove") {
      try {
        await app.api.ai.label({ path: b.path, blockId: b.id, field: f, value: v, action });
        say(action === "accept" ? `Added [${f}:: ${v}]` : action === "remove" ? `Removed [${f}:: ${v}]` : "Dismissed");
      } catch (e) {
        say((e as Error).message, true);
      }
      openForm = null;
      await load();
    }

    async function suggest(useChat: boolean) {
      if (!path) return;
      say(useChat ? "Asking the chat model…" : "Classifying locally…");
      try {
        const r: { suggested: number; method: string; message?: string } = await app.api.ai.classify({ query: `path:"${path}"`, field, useChat });
        if (r.message) say(`${r.message}: label at least two blocks with two different ${field} values first.`, true);
        else say(`${r.suggested} suggested (${r.method})`);
      } catch (e) { say((e as Error).message, true); }
      await load();
    }

    function chips(b: Block): HTMLElement {
      const row = el("div", "cl-chips");
      for (const t of b.tags) row.append(el("span", "cl-chip cl-tag", "#" + t));
      for (const [k, v] of Object.entries(b.fields)) {
        const c = el("span", "cl-chip");
        c.append(document.createTextNode(`${k}: ${v}`));
        const x = el("button", undefined, "×"); x.title = "Remove this label from the text"; x.setAttribute("aria-label", `Remove ${k}: ${v}`);
        x.addEventListener("click", () => void act(b, k, v, "remove"));
        c.append(x); row.append(c);
      }
      for (const s of b.suggested ?? []) {
        const c = el("span", "cl-chip cl-sug");
        c.title = `Suggested by ${s.by} (${Math.round(s.score * 100)}%)`;
        c.append(document.createTextNode(`${s.field}: ${s.label}`));
        const ok = el("button", "cl-ok", "✓"); ok.title = "Accept: write it into the note"; ok.setAttribute("aria-label", `Accept ${s.field}: ${s.label}`);
        ok.addEventListener("click", () => void act(b, s.field, s.label, "accept"));
        const no = el("button", undefined, "✕"); no.title = "Dismiss: don't suggest this again"; no.setAttribute("aria-label", `Dismiss ${s.field}: ${s.label}`);
        no.addEventListener("click", () => void act(b, s.field, s.label, "dismiss"));
        c.append(ok, no); row.append(c);
      }
      if (b.type !== "code" && b.type !== "table") {
        const add = el("button", "cl-add", "+ label"); add.title = "Add a label from your vocabulary";
        add.addEventListener("click", () => { openForm = openForm === b.id ? null : b.id; void render(cache); });
        row.append(add);
      }
      return row;
    }

    function addForm(b: Block): HTMLElement {
      const labels = app.config().ai.labels;
      const form = el("div", "cl-addform");
      const fs = el("select"); for (const f of Object.keys(labels)) fs.append(new Option(f, f));
      const vs = el("select");
      const fill = () => { vs.textContent = ""; for (const v of labels[fs.value] ?? []) vs.append(new Option(v, v)); };
      fs.addEventListener("change", fill); fill();
      const go = el("button", "cl-btn", "Add");
      go.addEventListener("click", () => { if (vs.value) void act(b, fs.value, vs.value, "accept"); });
      form.append(fs, vs, go);
      if (!Object.keys(labels).length) { form.textContent = "No label vocabulary: set ai.labels in .starbloom/config.json."; }
      return form;
    }

    let cache: Block[] = [];
    let labelledOnly = false;
    function render(blocks: Block[]) {
      cache = blocks;
      root.textContent = "";
      const h = el("h4"); h.append(el("span", undefined, "Blocks"), el("span", undefined, String(blocks.filter((b) => b.type !== "heading").length)));
      root.append(h);
      if (!path) { root.append(el("div", "cl-note-line", "Open a note to see its blocks.")); return; }
      const actions = el("div", "cl-panel-actions");
      const fields = Object.keys(app.config().ai.labels);
      if (fields.length > 1) {
        const sel = el("select"); for (const f of fields) sel.append(new Option(f, f)); sel.value = field;
        sel.addEventListener("change", () => { field = sel.value; });
        actions.append(sel);
      }
      const local = el("button", "cl-btn", "Suggest labels"); local.title = "Nearest-centroid classifier trained on the labels you already wrote. Fully local.";
      local.addEventListener("click", () => void suggest(false));
      const chat = el("button", "cl-btn", "Ask chat"); chat.disabled = !chatOn(app);
      chat.title = chatOn(app) ? "Send these passages to your configured chat model for label suggestions" : "Configure ai.chat in .starbloom/config.json to enable";
      chat.addEventListener("click", () => void suggest(true));
      const only = el("label"); const cb = el("input"); cb.type = "checkbox"; cb.checked = labelledOnly;
      cb.addEventListener("change", () => { labelledOnly = cb.checked; render(cache); });
      only.append(cb, document.createTextNode(" labelled only")); only.style.font = "11px var(--font-mono)";
      actions.append(local, chat, only);
      root.append(actions, el("div", "cl-note-line" + (noteErr ? " cl-err" : ""), note));
      const shown = blocks.filter((b) => b.type !== "heading" && (!labelledOnly || b.tags.length || Object.keys(b.fields).length || b.suggested?.length));
      if (!shown.length) { root.append(el("div", "cl-note-line", labelledOnly ? "No labelled blocks." : "No blocks in this note.")); return; }
      let lastCrumb = "";
      for (const b of shown) {
        const crumb = b.headings.join(" › ");
        if (crumb !== lastCrumb) { root.append(el("div", "cl-crumb", crumb || "(top)")); lastCrumb = crumb; }
        const row = el("div", "cl-brow");
        const t = el("div", "cl-btext", short(plainText(b.text) || b.text, 110));
        t.title = "Open at this block";
        t.addEventListener("click", () => void app.workspace.openNote(b.path, { line: b.startLine }));
        row.append(t, chips(b));
        if (openForm === b.id) row.append(addForm(b));
        root.append(row);
      }
    }

    async function load() {
      const my = ++token;
      if (!path) { render([]); return; }
      try {
        const { blocks } = await app.api.ai.blocks(`path:"${path}"`);
        if (my !== token) return;
        render(blocks.filter((b) => b.path === path));
      } catch (e) {
        if (my !== token) return;
        render([]); say((e as Error).message, true);
      }
    }

    const offChange = onVaultChange(app, () => { if (path) void load(); });
    render([]);
    return {
      refresh(p) { path = p; note = ""; openForm = null; void load(); },
      destroy() { offChange(); },
    };
  },
};

export const relatedPanel: PanelSpec = {
  id: "related",
  title: "Related",
  side: "right",
  icon: "↔",
  mount(host, app) {
    const root = el("div", "cl-panel");
    host.append(root);
    let path: string | null = null;
    let token = 0;

    function render(hits: RelatedHit[], msg = "") {
      root.textContent = "";
      const h = el("h4"); h.append(el("span", undefined, "Related passages"), el("span", undefined, hits.length ? String(hits.length) : ""));
      root.append(h);
      if (msg) root.append(el("div", "cl-note-line" + (/fail|error|HTTP/i.test(msg) ? " cl-err" : ""), msg));
      for (const hit of hits) {
        const b = el("button", "cl-hit");
        b.append(document.createTextNode(short(hit.preview, 160)));
        const where = el("span", "cl-where");
        where.append(el("span", undefined, `${hit.path.replace(/\.md$/i, "").split("/").pop()}${hit.heading ? " › " + hit.heading : ""}`), el("span", undefined, hit.score.toFixed(2)));
        b.append(where);
        b.title = hit.path;
        b.addEventListener("click", () => void app.workspace.openNote(hit.path, { line: hit.startLine }));
        root.append(b);
      }
    }

    async function load() {
      const my = ++token;
      if (!path) { render([], "Open a note to see related passages."); return; }
      try {
        const { hits } = await app.api.ai.related(path, 8);
        if (my !== token) return;
        render(hits, hits.length ? "" : "No related passages yet.");
      } catch (e) { if (my === token) render([], (e as Error).message); }
    }

    const offChange = onVaultChange(app, () => { if (path) void load(); });
    render([], "Open a note to see related passages.");
    return { refresh(p) { path = p; void load(); }, destroy() { offChange(); } };
  },
};
