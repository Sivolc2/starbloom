// The workspace: one or two panes of tabs, each tab a note or a plugin view. Implements StarbloomApp["workspace"].
import type { StarbloomApp, OpenOptions, ViewHandle } from "../plugin-api.ts";
import type { AppInternal } from "./internal.ts";
import { NoteView, type NoteMode, type SaveState } from "./note-view.ts";
import { h, clear, stripMd, nameOf, joinP, formatDate, debounce } from "./dom.ts";
import { showMenu, confirmModal } from "./modal.ts";
import { splitWikiInner } from "../../core/parse.ts";
import type { ChangeEvent, FileEntry } from "../../core/types.ts";

interface Tab {
  id: number;
  kind: "note" | "view";
  path?: string;
  viewType?: string;
  state: Record<string, unknown>;
  el: HTMLElement;
  header: HTMLElement;
  note?: NoteView;
  handle?: ViewHandle;
  mode: NoteMode;
  prevEdit: NoteMode;
  title: string;
}

interface Pane { el: HTMLElement; tabbar: HTMLElement; tabsEl: HTMLElement; body: HTMLElement; empty: HTMLElement; tabs: Tab[]; active: Tab | null }

export function applyTemplate(text: string, title: string, date = new Date()): string {
  return text
    .replace(/\{\{\s*date(?::([^}]+))?\s*\}\}/g, (_m, f) => formatDate(date, (f ?? "YYYY-MM-DD").trim()))
    .replace(/\{\{\s*time(?::([^}]+))?\s*\}\}/g, (_m, f) => formatDate(date, (f ?? "HH:mm").trim()))
    .replace(/\{\{\s*title\s*\}\}/g, title);
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

type WorkspaceApi = StarbloomApp["workspace"];

export class Workspace implements WorkspaceApi {
  panes: Pane[] = [];
  activePane!: Pane;
  private nextId = 1;
  private hist: string[] = [];
  private hpos = -1;
  private navigating = false;
  private activeCbs = new Set<(p: string | null) => void>();
  private stateCbs = new Set<() => void>();
  private docCbs = new Set<(path: string) => void>();
  private lastActive: string | null | undefined;
  private defaultMode: NoteMode = "live";

  private app: AppInternal;
  private root: HTMLElement;

  constructor(app: AppInternal, root: HTMLElement) {
    this.app = app; this.root = root;
    try { const m = localStorage.getItem("starbloom.mode"); if (m === "source") this.defaultMode = m; } catch { /* ignore */ }
    this.activePane = this.newPane();
    window.addEventListener("beforeunload", (e) => {
      if (this.anyDirty()) { e.preventDefault(); e.returnValue = ""; }
      void this.flushAll();
    });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void this.flushAll(); });
    window.addEventListener("hashchange", () => void this.restoreFromHash());
  }

  // ---- listeners ----
  onActive(cb: (p: string | null) => void) { this.activeCbs.add(cb); return () => this.activeCbs.delete(cb); }
  onState(cb: () => void) { this.stateCbs.add(cb); return () => this.stateCbs.delete(cb); }
  onDoc(cb: (path: string) => void) { this.docCbs.add(cb); return () => this.docCbs.delete(cb); }

  // ---- panes ----
  private newPane(): Pane {
    const tabsEl = h("div", { class: "tabs", role: "tablist" });
    const plus = h("button", { class: "tab-new", type: "button", title: "New note", "aria-label": "New note", onclick: () => void this.app.fileOps.newNote() }, "+");
    const tabbar = h("div", { class: "tabbar" }, tabsEl, plus);
    const empty = h("div", { class: "empty-state" },
      h("div", { class: "empty-mark", "aria-hidden": "true" }, h("i"), h("i"), h("i")),
      h("div", { class: "empty-title" }, "No note open"),
      h("ul", { class: "empty-keys" },
        h("li", null, h("kbd", null, "Mod-O"), " open a note"),
        h("li", null, h("kbd", null, "Mod-P"), " commands"),
        h("li", null, h("kbd", null, "Mod-Shift-D"), " today's daily note"),
        h("li", null, h("kbd", null, "Mod-Shift-F"), " search")));
    const body = h("div", { class: "pane-body" }, empty);
    const el = h("div", { class: "pane" }, tabbar, body);
    const pane: Pane = { el, tabbar, tabsEl, body, empty, tabs: [], active: null };
    el.addEventListener("mousedown", () => { if (this.activePane !== pane) this.setActivePane(pane); }, true);
    if (this.panes.length) this.root.append(h("div", { class: "pane-divider" }));
    this.root.append(el);
    this.panes.push(pane);
    this.updatePaneClasses();
    return pane;
  }

  private removePane(pane: Pane) {
    const i = this.panes.indexOf(pane);
    if (i < 0 || this.panes.length < 2) return;
    this.panes.splice(i, 1);
    pane.el.remove();
    this.root.querySelectorAll(".pane-divider").forEach((d) => d.remove());
    if (this.activePane === pane) this.activePane = this.panes[0];
    this.updatePaneClasses();
    this.afterActiveChange();
  }

  private updatePaneClasses() {
    this.root.classList.toggle("split", this.panes.length > 1);
    for (const p of this.panes) p.el.classList.toggle("active-pane", p === this.activePane && this.panes.length > 1);
  }

  private setActivePane(pane: Pane) {
    this.activePane = pane;
    this.updatePaneClasses();
    this.afterActiveChange();
  }

  private otherPane(): Pane {
    return this.panes.find((p) => p !== this.activePane) ?? this.newPane();
  }

  toggleSplit() {
    if (this.panes.length > 1) {
      const gone = this.panes.find((p) => p !== this.activePane)!;
      // Move the other pane's tabs into this one.
      for (const t of [...gone.tabs]) { gone.tabs.splice(gone.tabs.indexOf(t), 1); this.activePane.tabs.push(t); this.activePane.body.append(t.el); t.el.hidden = true; }
      this.removePane(gone);
      this.renderTabbar(this.activePane);
      if (this.activePane.active) this.activate(this.activePane, this.activePane.active);
    } else {
      this.newPane();
      this.updatePaneClasses();
    }
  }

  // ---- tabs ----
  private noteTitle(path: string): string {
    return this.app.index.notes.get(path)?.title ?? stripMd(nameOf(path));
  }

  private tabTitle(tab: Tab): string {
    if (tab.kind === "note") return this.noteTitle(tab.path!);
    const spec = this.app.views.get(tab.viewType!);
    try { return spec?.title(tab.state) ?? tab.viewType!; } catch { return tab.viewType!; }
  }

  private findTab(pred: (t: Tab) => boolean): { pane: Pane; tab: Tab } | null {
    for (const pane of this.panes) for (const tab of pane.tabs) if (pred(tab)) return { pane, tab };
    return null;
  }

  private makeTab(pane: Pane, init: Pick<Tab, "kind" | "path" | "viewType" | "state">): Tab {
    const el = h("div", { class: "tab-content" });
    el.hidden = true;
    const tab: Tab = { id: this.nextId++, ...init, el, header: h("div"), mode: this.defaultMode, prevEdit: "live", title: "" };
    pane.body.append(el);
    pane.tabs.push(tab);
    pane.empty.hidden = true;
    return tab;
  }

  private mountTab(tab: Tab) {
    if (tab.kind === "note") {
      tab.note = new NoteView(this.app, tab.el, tab.path!, tab.mode, () => this.noteStateChanged(), () => this.docChanged(tab));
      void tab.note.load();
    } else {
      const spec = this.app.views.get(tab.viewType!);
      if (!spec) { tab.el.append(h("div", { class: "empty-state" }, `Unknown view: ${tab.viewType}`)); return; }
      try { tab.handle = spec.mount(tab.el, tab.state, this.app); }
      catch (e) { tab.el.append(h("div", { class: "empty-state render-error" }, `${tab.viewType} failed: ${e instanceof Error ? e.message : e}`)); }
    }
  }

  private noteStateChanged() { this.renderTabbars(); for (const cb of this.stateCbs) cb(); }
  private docChanged(tab: Tab) { if (tab.path) for (const cb of this.docCbs) cb(tab.path); }

  private activate(pane: Pane, tab: Tab, focus = true) {
    pane.active = tab;
    for (const t of pane.tabs) { t.el.hidden = t !== tab; if (t !== tab) t.note?.hide(); }
    tab.note?.show();
    this.activePane = pane;
    this.updatePaneClasses();
    this.renderTabbar(pane);
    if (focus) tab.note?.focus();
    this.afterActiveChange();
  }

  private afterActiveChange() {
    const path = this.activePath();
    this.updateHash();
    if (path === this.lastActive) { for (const cb of this.stateCbs) cb(); return; }
    this.lastActive = path;
    for (const cb of this.activeCbs) cb(path);
    for (const cb of this.stateCbs) cb();
  }

  private updateHash() {
    const t = this.activePane.active;
    let hash = "";
    if (t?.kind === "note") hash = "#/note/" + encodePath(t.path!);
    else if (t?.kind === "view") hash = "#/view/" + encodeURIComponent(t.viewType!);
    try { history.replaceState(null, "", location.pathname + location.search + hash); } catch { /* ignore */ }
  }

  private renderTabbars() { for (const p of this.panes) this.renderTabbar(p); }

  private renderTabbar(pane: Pane) {
    clear(pane.tabsEl);
    for (const tab of pane.tabs) {
      tab.title = this.tabTitle(tab);
      const dirty = tab.note && (tab.note.dirty || tab.note.state === "conflict");
      const header = h("div", { class: "tab" + (tab === pane.active ? " active" : "") + (dirty ? " dirty" : ""), role: "tab", title: tab.path ?? tab.title },
        tab.kind === "view" ? h("span", { class: "tab-icon" }, this.app.views.get(tab.viewType!)?.icon ?? "◇") : null,
        h("span", { class: "tab-title" }, tab.title),
        h("span", { class: "tab-dirty", "aria-label": "Unsaved changes" }),
        h("button", { class: "tab-close", type: "button", "aria-label": "Close tab", onclick: (e: Event) => { e.stopPropagation(); void this.closeTab(tab); } }, "×"));
      header.addEventListener("mousedown", (e) => {
        if (e.button === 1) { e.preventDefault(); void this.closeTab(tab); }
        else if (e.button === 0) this.activate(pane, tab);
      });
      header.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          { label: "Close", run: () => void this.closeTab(tab) },
          { label: "Close others", run: () => { for (const t of [...pane.tabs]) if (t !== tab) void this.closeTab(t); } },
          { sep: true },
          { label: this.panes.length > 1 ? "Move to other pane" : "Open in split", run: () => void this.moveTab(pane, tab) },
          tab.path ? { label: "Reveal in file tree", run: () => document.dispatchEvent(new CustomEvent("starbloom:reveal", { detail: tab.path })) } : { sep: true },
        ]);
      });
      tab.header = header;
      pane.tabsEl.append(header);
    }
    pane.empty.hidden = pane.tabs.length > 0;
    pane.tabsEl.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private async moveTab(from: Pane, tab: Tab) {
    const to = this.panes.length > 1 ? this.panes.find((p) => p !== from)! : this.newPane();
    from.tabs.splice(from.tabs.indexOf(tab), 1);
    to.tabs.push(tab);
    to.body.append(tab.el);
    if (from.active === tab) from.active = from.tabs[from.tabs.length - 1] ?? null;
    if (from.active) this.activate(from, from.active, false); else this.renderTabbar(from);
    this.activate(to, tab);
    if (!from.tabs.length && this.panes.length > 1) this.removePane(from);
  }

  async closeTab(tab: Tab) {
    const found = this.findTab((t) => t === tab);
    if (!found) return;
    const { pane } = found;
    if (tab.note) {
      await tab.note.flush().catch(() => undefined);
      if ((tab.note.dirty || tab.note.state === "conflict" || tab.note.state === "error") && !(await confirmModal({ title: "Discard changes?", message: `${tab.title} has unsaved changes that could not be saved (conflict with the file on disk, or a failed save).`, confirmLabel: "Discard", danger: true }))) return;
      tab.note.destroy();
    }
    try { tab.handle?.destroy?.(); } catch { /* ignore */ }
    tab.el.remove();
    const i = pane.tabs.indexOf(tab);
    pane.tabs.splice(i, 1);
    if (pane.active === tab) {
      pane.active = pane.tabs[Math.min(i, pane.tabs.length - 1)] ?? null;
      if (pane.active) this.activate(pane, pane.active, pane === this.activePane);
    }
    if (!pane.tabs.length && this.panes.length > 1) { this.removePane(pane); }
    this.renderTabbar(pane);
    this.afterActiveChange();
  }

  closeActive() { const t = this.activePane.active; if (t) void this.closeTab(t); }

  // ---- StarbloomApp["workspace"] ----
  activePath(): string | null {
    const t = this.activePane.active;
    return t && t.kind === "note" ? t.path ?? null : null;
  }

  cursorLine(): number | null {
    const t = this.activePane.active;
    return t && t.kind === "note" && t.note ? t.note.cursorLine() : null;
  }

  activeNote(): NoteView | null { return this.activePane.active?.note ?? null; }
  activeTab(): Tab | null { return this.activePane.active; }

  async openNote(path: string, opts: OpenOptions = {}): Promise<void> {
    const reveal = opts.line != null || opts.heading ? { line: opts.line, heading: opts.heading } : null;
    const found = this.findTab((t) => t.kind === "note" && t.path === path);
    if (found) {
      this.activate(found.pane, found.tab);
      if (reveal) found.tab.note?.reveal(reveal);
      this.pushHist(path);
      return;
    }
    let pane = this.activePane;
    if (opts.split) pane = this.otherPane();
    const cur = pane.active;
    let tab: Tab;
    if (!opts.newTab && !opts.split && cur && cur.kind === "note") await cur.note?.flush().catch(() => undefined);
    if (!opts.newTab && !opts.split && cur && cur.kind === "note" && cur.note && (cur.note.dirty || cur.note.state === "conflict" || cur.note.state === "error")) {
      // Unsaved text that could not be written (conflict, failed save): keep that tab, open the link beside it.
      this.app.ui.notify(`${cur.title || cur.path} has unsaved changes that could not be saved, so it stays open in its tab.`, "error");
      tab = this.makeTab(pane, { kind: "note", path, state: {} });
    } else if (!opts.newTab && !opts.split && cur && cur.kind === "note") {
      // Replace the current note in place (like following a link in a browser).
      cur.note?.destroy();
      cur.path = path; cur.el.hidden = false;
      tab = cur;
    } else {
      tab = this.makeTab(pane, { kind: "note", path, state: {} });
    }
    this.mountTab(tab);
    this.activate(pane, tab, !reveal);
    if (reveal) tab.note?.reveal(reveal);
    this.pushHist(path);
  }

  openView(type: string, state: Record<string, unknown> = {}, opts: OpenOptions = {}): void {
    const key = JSON.stringify(state);
    const found = this.findTab((t) => t.kind === "view" && t.viewType === type && JSON.stringify(t.state) === key);
    if (found) { this.activate(found.pane, found.tab); return; }
    const pane = opts.split ? this.otherPane() : this.activePane;
    const tab = this.makeTab(pane, { kind: "view", viewType: type, state });
    this.mountTab(tab);
    this.activate(pane, tab);
  }

  async followLink(target: string, fromPath: string, opts: OpenOptions = {}): Promise<void> {
    const { target: t, subpath } = splitWikiInner(target);
    if (!t) { if (subpath) await this.openNote(fromPath, { ...opts, heading: subpath }); return; }
    const r = this.app.index.resolve(t, fromPath);
    if (r) {
      if (this.app.index.notes.has(r)) await this.openNote(r, { ...opts, heading: subpath || opts.heading });
      else window.open(this.app.api.rawUrl(r), "_blank", "noopener");
      return;
    }
    await this.createNamed(t, opts);
  }

  /** Create a note called `name` (in config.newNoteFolder unless it contains a "/") and open it. */
  async createNamed(name: string, opts: OpenOptions = {}): Promise<void> {
    const clean = name.replace(/[\\:*?"<>|]/g, "-").replace(/^\/+|\/+$/g, "").trim();
    if (!clean) return;
    const file = /\.md$/i.test(clean) ? clean : clean + ".md";
    const path = clean.includes("/") ? file : joinP(this.app.config().newNoteFolder, file);
    try {
      await this.app.api.create(path, "");
      this.app.ui.notify(`Created ${stripMd(path)}`, "success");
    } catch (e) {
      try { await this.app.api.read(path); } catch { this.app.ui.notify(`Could not create ${path}: ${e instanceof Error ? e.message : e}`, "error"); return; }
    }
    await this.openNote(path, opts);
  }

  async openDaily(date: Date = new Date()): Promise<void> {
    const cfg = this.app.config();
    const name = formatDate(date, cfg.dailyFormat);
    const path = joinP(cfg.dailyFolder, name + ".md");
    if (!this.app.index.files.has(path)) {
      let content = "";
      if (cfg.dailyTemplate) {
        const tp = this.app.index.resolve(cfg.dailyTemplate, path);
        if (tp) { try { content = applyTemplate((await this.app.api.read(tp)).content, name, date); } catch { /* no template */ } }
      }
      try { await this.app.api.create(path, content); }
      catch (e) {
        try { await this.app.api.read(path); } catch { this.app.ui.notify(`Could not create daily note: ${e instanceof Error ? e.message : e}`, "error"); return; }
      }
    }
    await this.openNote(path);
  }

  // ---- history ----
  private pushHist(path: string) {
    if (this.navigating) return;
    if (this.hist[this.hpos] === path) return;
    this.hist = this.hist.slice(0, this.hpos + 1);
    this.hist.push(path);
    if (this.hist.length > 200) this.hist.shift();
    this.hpos = this.hist.length - 1;
  }

  async navigate(delta: number) {
    let i = this.hpos + delta;
    while (i >= 0 && i < this.hist.length && !this.app.index.files.has(this.hist[i])) i += delta;
    if (i < 0 || i >= this.hist.length) return;
    this.hpos = i;
    this.navigating = true;
    try { await this.openNote(this.hist[i]); } finally { this.navigating = false; }
  }
  canGo(delta: number) { const i = this.hpos + delta; return i >= 0 && i < this.hist.length; }

  // ---- modes ----
  setMode(mode: NoteMode) {
    const t = this.activePane.active;
    if (!t?.note) return;
    if (t.mode !== "reading") t.prevEdit = t.mode;
    t.mode = mode;
    t.note.setMode(mode);
    if (mode !== "reading") {
      try { localStorage.setItem("starbloom.mode", mode); } catch { /* ignore */ }
      this.defaultMode = mode;
    }
    this.noteStateChanged();
    if (mode !== "reading") t.note.focus();
  }
  toggleSource() {
    const t = this.activePane.active;
    if (!t?.note) return;
    this.setMode(t.mode === "source" ? "live" : "source");
  }
  toggleReading() {
    const t = this.activePane.active;
    if (!t?.note) return;
    this.setMode(t.mode === "reading" ? (t.prevEdit === "reading" ? "live" : t.prevEdit) : "reading");
  }
  activeMode(): NoteMode | null { return this.activePane.active?.note ? this.activePane.active.mode : null; }

  // ---- vault events ----
  handleFileEvent(e: ChangeEvent) {
    if (e.type === "upsert") this.noteEvent(e.path, e.file);
    else if (e.type === "delete") {
      for (const p of this.panes) for (const t of p.tabs) if (t.path === e.path) t.note?.onFileDeleted();
    }
  }
  private noteEvent(path: string, file: FileEntry) {
    for (const p of this.panes) for (const t of p.tabs) if (t.kind === "note" && t.path === path) void t.note?.onFileEvent(file.mtime);
  }

  private refreshSoon = debounce(() => {
    for (const p of this.panes) for (const t of p.tabs) {
      if (t.note && (t === p.active)) t.note.refresh();
      if (t.handle?.update && t === p.active) { try { t.handle.update(t.state); } catch { /* ignore */ } }
    }
    this.renderTabbars();
  }, 200);
  onIndexChanged() { this.refreshSoon(); }

  /** Paths changed by a rename/move: retarget open tabs. */
  handleMoved(moved: { from: string; to: string }[], rootFrom?: string, rootTo?: string) {
    for (const p of this.panes) for (const t of p.tabs) {
      if (!t.path) continue;
      let next = moved.find((m) => m.from === t.path)?.to;
      if (!next && rootFrom && rootTo && t.path.startsWith(rootFrom + "/")) next = rootTo + t.path.slice(rootFrom.length);
      if (next) { t.path = next; t.note?.retarget(next); }
    }
    this.renderTabbars();
    this.updateHash();
    this.hist = this.hist.map((h2) => {
      const m = moved.find((x) => x.from === h2)?.to;
      return m ?? (rootFrom && rootTo && h2.startsWith(rootFrom + "/") ? rootTo + h2.slice(rootFrom.length) : h2);
    });
    this.lastActive = undefined;
    this.afterActiveChange();
  }

  /** Close tabs showing `path` (or inside folder `path`). */
  async handleRemoved(path: string) {
    const doomed: Tab[] = [];
    for (const p of this.panes) for (const t of p.tabs) if (t.path && (t.path === path || t.path.startsWith(path + "/"))) doomed.push(t);
    for (const t of doomed) { if (t.note) t.note.dirty = false; await this.closeTab(t); }
  }

  // ---- saving ----
  anyDirty(): boolean { return this.panes.some((p) => p.tabs.some((t) => t.note && (t.note.dirty || t.note.state === "saving"))); }
  async flushAll() { await Promise.all(this.panes.flatMap((p) => p.tabs.map((t) => t.note?.flush().catch(() => undefined)))); }

  activeSaveState(): SaveState | null { return this.activePane.active?.note?.state ?? null; }

  async restoreFromHash(): Promise<boolean> {
    const m = /^#\/note\/(.+)$/.exec(location.hash);
    if (m) {
      let path = m[1].split("/").map((s) => { try { return decodeURIComponent(s); } catch { return s; } }).join("/");
      if (!this.app.index.files.has(path)) path = this.app.index.resolve(path, "") ?? path; // other case, or without .md
      if (path === this.activePath()) return true;
      if (!this.app.index.files.has(path)) return false;
      await this.openNote(path);
      return true;
    }
    const v = /^#\/view\/(.+)$/.exec(location.hash);
    if (v) {
      const type = decodeURIComponent(v[1]);
      if (this.app.views.has(type)) { this.openView(type); return true; }
    }
    return false;
  }
}
