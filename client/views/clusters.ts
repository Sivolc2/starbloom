// Clusters: "what themes run through my reflections?" Plus block labels, related passages and "Ask the vault".
import type { StarbloomApp, StarbloomPlugin, Disposable, ViewHandle } from "../plugin-api.ts";
import type { Block, Cluster } from "../../core/types.ts";
import { dateRange, noteName, sparkline } from "./clusters-core.ts";
import { blocksPanel, relatedPanel } from "./clusters-panels.ts";
import { blocksCodeBlock, askView } from "./clusters-blocks.ts";
import "./clusters.css";

const SVG = "http://www.w3.org/2000/svg";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e;
};
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function sparkSvg(c: Cluster, range: { min: string; max: string } | null): HTMLElement {
  const wrap = el("div");
  const { counts } = sparkline(c.segments.map((s) => s.date), range);
  const max = Math.max(1, ...counts);
  const W = 240, H = 30, gap = 2, bw = (W - gap * (counts.length - 1)) / counts.length;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "cl-spark"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", range ? `Timeline ${range.min} to ${range.max}` : "No dated blocks");
  counts.forEach((n, i) => {
    const h = n ? Math.max(3, (n / max) * (H - 2)) : 1.5;
    const r = document.createElementNS(SVG, "rect");
    r.setAttribute("x", String(i * (bw + gap))); r.setAttribute("y", String(H - h));
    r.setAttribute("width", String(bw)); r.setAttribute("height", String(h));
    if (!n) r.setAttribute("class", "cl-zero");
    const t = document.createElementNS(SVG, "title"); t.textContent = `${n} block${n === 1 ? "" : "s"}`; r.append(t);
    svg.append(r);
  });
  wrap.append(svg);
  if (range) { const ax = el("div", "cl-spark-axis"); ax.append(el("span", undefined, range.min), el("span", undefined, range.max)); wrap.append(ax); }
  return wrap;
}

function mountClusters(host: HTMLElement, state: Record<string, unknown>, app: StarbloomApp): ViewHandle {
  const cfg = app.config();
  const defaultScope = cfg.dailyFolder ? `path:${cfg.dailyFolder}/` : "";
  const root = el("div", "cl-view");
  host.append(root);

  const bar = el("div", "cl-bar");
  const scope = el("input"); scope.type = "text"; scope.value = typeof state.query === "string" ? state.query : defaultScope;
  scope.placeholder = "search query, empty = whole vault"; scope.setAttribute("aria-label", "Scope");
  const kSel = el("select"); kSel.setAttribute("aria-label", "Number of clusters");
  kSel.append(new Option("auto", "0")); for (let k = 2; k <= 12; k++) kSel.append(new Option(String(k), String(k)));
  if (typeof state.k === "number") kSel.value = String(state.k);
  const nameCb = el("input"); nameCb.type = "checkbox"; nameCb.disabled = true; nameCb.checked = state.name === true;
  const nameLabel = el("label"); nameLabel.append(nameCb, document.createTextNode("name with AI"));
  nameLabel.title = "Checking chat configuration…";
  const run = el("button", "cl-btn cl-primary", "Cluster");
  const sp = el("span", "cl-sp");
  const lab = (t: string, ...c: HTMLElement[]) => { const l = el("label"); l.append(document.createTextNode(t + " "), ...c); return l; };
  bar.append(lab("Scope", scope), lab("k", kSel), nameLabel, sp, run);
  const status = el("div", "cl-status");
  const body = el("div", "cl-body");
  root.append(bar, status, body);

  let destroyed = false;
  let token = 0;
  let clusters: Cluster[] = [];
  let query = scope.value;
  const disposables: Disposable[] = [];
  const clearDisposables = () => { for (const d of disposables.splice(0)) d.destroy?.(); };

  app.api.ai.status().then((s) => {
    if (destroyed) return;
    const on = /^openai/.test(s.chat);
    nameCb.disabled = !on; if (!on) nameCb.checked = false;
    nameLabel.title = on ? `Name clusters with ${s.chat.replace(/^openai-compatible:/, "")}: sends top terms and 3 short excerpts per cluster` : "Configure ai.chat in .starbloom/config.json to name clusters with your model";
  }, () => { nameLabel.title = "AI status unavailable"; });

  const openBlock = (path: string, line: number, e?: MouseEvent) => void app.workspace.openNote(path, { line, split: !!e && (e.metaKey || e.ctrlKey) });

  function card(c: Cluster, range: { min: string; max: string } | null): HTMLElement {
    const k = el("div", "cl-card");
    const head = el("div", "cl-card-head");
    head.append(el("div", "cl-card-title", c.label), el("div", "cl-count", `${c.segments.length} blocks`));
    const terms = el("div", "cl-terms"); for (const t of c.terms) terms.append(el("span", "cl-term", t));
    const list = el("ul", "cl-list");
    let expanded = false;
    const fill = () => {
      list.textContent = "";
      for (const s of expanded ? c.segments : c.segments.slice(0, 3)) {
        const li = el("li", "cl-item"); li.tabIndex = 0;
        li.append(document.createTextNode(short(s.preview, 150)));
        li.append(el("span", "cl-where", `${s.date ?? ""} ${s.date ? "· " : ""}${noteName(s.path)}`));
        li.addEventListener("click", (e) => openBlock(s.path, s.startLine, e));
        li.addEventListener("keydown", (e) => { if (e.key === "Enter") openBlock(s.path, s.startLine); });
        list.append(li);
      }
    };
    fill();
    const foot = el("div", "cl-card-foot");
    if (c.segments.length > 3) {
      const more = el("button", "cl-btn", `Show all ${c.segments.length}`);
      more.addEventListener("click", () => { expanded = !expanded; more.textContent = expanded ? "Show fewer" : `Show all ${c.segments.length}`; fill(); });
      foot.append(more);
    }
    const th = el("button", "cl-btn", "Open as thread");
    th.addEventListener("click", () => void showThread(c));
    foot.append(th);
    k.append(head, terms, sparkSvg(c, range), list, foot);
    return k;
  }

  function showClusters() {
    clearDisposables();
    body.textContent = "";
    if (!clusters.length) { body.append(el("div", "cl-empty", "No clusters. Widen the scope or add more notes.")); return; }
    const range = dateRange(clusters);
    const grid = el("div", "cl-grid");
    for (const c of clusters) grid.append(card(c, range));
    body.append(grid);
  }

  /** The cluster's blocks in date order, as one continuous thread rendered inside this view. */
  async function showThread(c: Cluster) {
    clearDisposables();
    body.textContent = "";
    const wrap = el("div", "cl-thread");
    const head = el("div", "cl-thread-head");
    const back = el("button", "cl-btn", "← Clusters"); back.addEventListener("click", showClusters);
    head.append(back, el("h2", undefined, c.label), el("span", "cl-count", `${c.segments.length} blocks`));
    wrap.append(head); body.append(wrap);
    const pending = el("div", "cl-empty", "Loading…"); wrap.append(pending);
    let full = new Map<string, Block>();
    try {
      const { blocks } = await app.api.ai.blocks(query);
      full = new Map(blocks.map((b) => [`${b.path}\0${b.id}`, b]));
    } catch { /* fall back to previews */ }
    if (destroyed || !wrap.isConnected) return;
    pending.remove();
    const segs = [...c.segments].sort((a, b) => (a.date && b.date ? (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) : a.date ? -1 : b.date ? 1 : 0) || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.startLine - b.startLine));
    for (const s of segs) {
      const entry = el("div", "cl-entry");
      const eh = el("div", "cl-entry-head");
      eh.append(el("span", "cl-date", s.date ?? "undated"));
      const note = el("button", "cl-note", noteName(s.path) + (s.heading ? " › " + s.heading : ""));
      note.addEventListener("click", (e) => openBlock(s.path, s.startLine, e));
      eh.append(note);
      const text = el("div", "cl-entry-body");
      entry.append(eh, text); wrap.append(entry);
      const b = full.get(`${s.path}\0${s.id}`);
      if (b) app.ui.renderMarkdown(b.text, text, b.path).then((d) => { if (destroyed) d.destroy?.(); else disposables.push(d); }, () => { text.textContent = b.text; });
      else text.textContent = s.preview;
    }
  }

  async function go() {
    const my = ++token;
    query = scope.value.trim();
    status.className = "cl-status"; status.textContent = nameCb.checked ? "Clustering and naming…" : "Clustering…";
    run.disabled = true;
    try {
      const r = await app.api.ai.cluster({ query, k: Number(kSel.value) || undefined, name: nameCb.checked });
      if (destroyed || my !== token) return;
      clusters = r.clusters;
      status.textContent = `${r.clusters.length} clusters · ${r.method}`;
      if (/failed|skipped/.test(r.method)) status.classList.add("cl-err");
      showClusters();
    } catch (e) {
      if (destroyed || my !== token) return;
      status.className = "cl-status cl-err"; status.textContent = (e as Error).message;
    } finally { if (!destroyed && my === token) run.disabled = false; }
  }
  run.addEventListener("click", () => void go());
  scope.addEventListener("keydown", (e) => { if (e.key === "Enter") void go(); });
  void go();

  return { destroy() { destroyed = true; token++; clearDisposables(); }, update(s) { if (typeof s.query === "string" && s.query !== scope.value) { scope.value = s.query; void go(); } } };
}

export const clustersPlugin: StarbloomPlugin = {
  id: "clusters",
  name: "Clusters & blocks",
  description: "Themes across your notes, block labels, related passages, and questions answered from your vault.",
  load(app) {
    app.registerView({ type: "clusters", title: () => "Clusters", icon: "◎", mount: mountClusters });
    app.registerView(askView());
    app.registerPanel(blocksPanel);
    app.registerPanel(relatedPanel);
    app.registerCodeBlock("blocks", blocksCodeBlock);
    app.registerCommand({ id: "clusters:open", name: "Find themes: cluster blocks…", run: (a) => a.workspace.openView("clusters", {}) });
    app.registerCommand({
      id: "clusters:ask",
      name: "Ask the vault…",
      run: async (a) => {
        const q = await a.ui.prompt({ title: "Ask the vault", placeholder: "e.g. what did I decide about mornings?" });
        if (q && q.trim()) a.workspace.openView("vault-answers", { query: q.trim() });
      },
    });
  },
};
