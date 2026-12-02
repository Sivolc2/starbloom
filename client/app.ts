// The Starbloom app: implements StarbloomApp (plugin-api.ts), owns the index, config, commands and plugins.
import { api as realApi, type Api } from "./api.ts";
import { VaultIndex } from "../core/vault-index.ts";
import { DEFAULT_CONFIG, type StarbloomConfig, type ChangeEvent, type IndexedNote, type VaultSnapshot } from "../core/types.ts";
import type { StarbloomApp, StarbloomPlugin, CodeBlockRenderer, CommandSpec, Disposable, PanelSpec, ViewSpec } from "./plugin-api.ts";
import type { AppInternal } from "./ui/internal.ts";
import { errMsg } from "./ui/internal.ts";
import { Workspace, applyTemplate } from "./ui/workspace.ts";
import { Shell } from "./ui/shell.ts";
import { FileOps } from "./ui/fileops.ts";
import { filesPanel } from "./ui/filetree.ts";
import { searchPanel, tagsPanel, backlinksPanel, outlinePanel, propertiesPanel, searchApi } from "./ui/panels.ts";
import { openListModal, promptModal, toast, type ListItem } from "./ui/modal.ts";
import { parseHotkey, matchHotkey, formatHotkey, type Hotkey } from "./ui/hotkeys.ts";
import { fuzzyMatch } from "./ui/fuzzy.ts";
import { debounce, nameOf, stripMd, folderOf } from "./ui/dom.ts";
import { renderInto, readNoteText } from "./render/markdown.ts";
import { mountRangeEditor } from "./editor/mount.ts";
import { builtinPlugins } from "./plugins.ts";

export class StarbloomAppImpl implements AppInternal {
  api: Api = realApi;
  index = new VaultIndex();
  codeBlocks = new Map<string, CodeBlockRenderer>();
  views = new Map<string, ViewSpec>();
  folders = new Set<string>();
  vaultName: string;
  workspace!: Workspace;
  fileOps: FileOps;
  private _config: StarbloomConfig;
  private shell!: Shell;
  private commands = new Map<string, CommandSpec>();
  private hotkeys = new Map<string, Hotkey>();
  private changeCbs = new Set<(e: ChangeEvent) => void>();
  private indexCbs = new Set<() => void>();
  private queue: ChangeEvent[] = [];
  private queueTimer: ReturnType<typeof setTimeout> | undefined;
  private mru: string[] = [];
  private cleanups: (() => void)[] = [];

  constructor(snap: VaultSnapshot, _root: HTMLElement) {
    const root = _root;
    this._config = { ...DEFAULT_CONFIG, ...snap.config };
    this.vaultName = snap.name;
    this.index.load(snap.notes, snap.files);
    this.folders = new Set(snap.folders);
    this.fileOps = new FileOps(this);
    this.shell = new Shell(this, root);
    this.workspace = new Workspace(this, this.shell.panesEl);
  }

  // ---- StarbloomApp ----
  config(): StarbloomConfig { return this._config; }
  onChange(cb: (e: ChangeEvent) => void) { this.changeCbs.add(cb); return () => { this.changeCbs.delete(cb); }; }
  onIndexChange(cb: () => void) { this.indexCbs.add(cb); return () => { this.indexCbs.delete(cb); }; }
  onActiveChange(cb: (p: string | null) => void) { return this.workspace.onActive(cb); }

  ui: StarbloomApp["ui"] = {
    notify: (m, k) => toast(m, k),
    prompt: (o) => promptModal(o),
    pick: <T,>(o: { title: string; items: T[]; label(item: T): string; detail?(item: T): string }) => new Promise<T | null>((resolve) => {
      let done = false;
      const fin = (v: T | null) => { if (!done) { done = true; resolve(v); } };
      openListModal<T>({
        title: o.title, placeholder: "Type to filter…",
        getItems: (q) => {
          const out: (ListItem<T> & { score: number })[] = [];
          for (const item of o.items) {
            const label = o.label(item);
            const m = fuzzyMatch(q, label);
            if (m) out.push({ label, detail: o.detail?.(item), positions: m.positions, data: item, score: m.score });
          }
          return q.trim() ? out.sort((a, b) => b.score - a.score) : out;
        },
        onChoose: (item) => fin(item ? item.data : null),
        onCancel: () => fin(null),
      });
    }),
    renderMarkdown: (src, el, sourcePath) => renderInto(el, src, { app: this, path: sourcePath }),
    mountEditor: (el, o) => mountRangeEditor(this, el, o),
  };

  registerView(spec: ViewSpec) { this.views.set(spec.type, spec); }
  registerCommand(spec: CommandSpec) {
    this.commands.set(spec.id, spec);
    if (spec.hotkey) this.hotkeys.set(spec.id, parseHotkey(spec.hotkey)); else this.hotkeys.delete(spec.id);
  }
  registerCodeBlock(lang: string, renderer: CodeBlockRenderer) { this.codeBlocks.set(lang.toLowerCase(), renderer); }
  registerPanel(spec: PanelSpec) { this.shell.addPanel(spec); }

  settings<T extends Record<string, unknown>>(pluginId: string, defaults: T): T {
    return { ...defaults, ...(this._config.plugins?.[pluginId] ?? {}) } as T;
  }
  async saveSettings(pluginId: string, value: Record<string, unknown>): Promise<void> {
    const plugins = { ...this._config.plugins, [pluginId]: value };
    this._config = await this.api.saveConfig({ plugins });
  }

  // ---- internal ----
  readCached(path: string) { return readNoteText(this, path); }
  openSearch(query?: string) {
    this.shell.showLeft("search");
    if (query != null) searchApi.setQuery(query);
    searchApi.focus();
  }

  applyWrite(path: string, res: { mtime: number; note?: IndexedNote }) {
    if (!res.note) return;
    const file = { path, kind: "note" as const, size: res.note.size, mtime: res.mtime };
    this.index.upsert(file, res.note);
    this.emit({ type: "upsert", path, note: res.note, file });
    this.afterIndexChange();
  }

  async reloadVault() {
    const snap = await this.api.vault();
    this._config = { ...DEFAULT_CONFIG, ...snap.config };
    this.index.load(snap.notes, snap.files);
    this.folders = new Set(snap.folders);
    this.emit({ type: "reload" });
    this.afterIndexChange();
  }

  private emit(e: ChangeEvent) {
    this.workspace.handleFileEvent(e);
    for (const cb of [...this.changeCbs]) { try { cb(e); } catch (err) { console.error("onChange listener failed", err); } }
  }
  private afterIndexChange() {
    for (const cb of [...this.indexCbs]) { try { cb(); } catch (err) { console.error(err); } }
    this.workspace.onIndexChanged();
    this.shell.updateStatus();
  }

  private onServerEvent(e: ChangeEvent) {
    this.queue.push(e);
    clearTimeout(this.queueTimer);
    this.queueTimer = setTimeout(() => void this.flushEvents(), 40);
  }

  private async flushEvents() {
    const evs = this.queue; this.queue = [];
    if (!evs.length) return;
    if (evs.length > 60 || evs.some((e) => e.type === "reload")) { await this.reloadVault().catch((e) => toast("Reload failed: " + errMsg(e), "error")); return; }
    for (const e of evs) {
      if (e.type === "upsert") {
        this.index.upsert(e.file, e.note);
        const dir = folderOf(e.path);
        if (dir) { const parts = dir.split("/"); for (let i = 1; i <= parts.length; i++) this.folders.add(parts.slice(0, i).join("/")); }
      } else if (e.type === "delete") this.index.remove(e.path);
      else if (e.type === "config") this._config = { ...DEFAULT_CONFIG, ...e.config };
      this.emit(e);
    }
    this.afterIndexChange();
  }

  // ---- theme ----
  toggleTheme() {
    const dark = document.documentElement.dataset.theme === "dark" ||
      (!document.documentElement.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("starbloom.theme", next); } catch { /* ignore */ }
  }

  // ---- commands ----
  async runCommand(id: string) {
    const c = this.commands.get(id);
    if (!c) return;
    try { await c.run(this); } catch (e) { toast(`${c.name} failed: ${errMsg(e)}`, "error"); }
  }

  private registerBuiltinCommands() {
    const ws = this.workspace;
    const cmds: CommandSpec[] = [
      { id: "app:palette", name: "Open command palette", hotkey: "Mod-P", run: () => this.openPalette() },
      { id: "app:switcher", name: "Quick switcher: open note", hotkey: "Mod-O", run: () => this.openSwitcher() },
      { id: "app:search", name: "Search in vault", hotkey: "Mod-Shift-F", run: () => { this.shell.showLeft("search"); searchApi.focus(); } },
      { id: "app:new-note", name: "New note", hotkey: "Mod-Alt-n", run: () => this.fileOps.newNote() },
      { id: "app:new-folder", name: "New folder", run: () => this.fileOps.newFolder() },
      { id: "app:daily", name: "Open daily note", hotkey: "Mod-Shift-D", run: () => ws.openDaily() },
      { id: "app:toggle-source", name: "Toggle source mode", hotkey: "Mod-E", run: () => ws.toggleSource() },
      { id: "app:toggle-reading", name: "Toggle reading mode", hotkey: "Mod-Shift-E", run: () => ws.toggleReading() },
      { id: "app:theme", name: "Toggle light/dark theme", run: () => this.toggleTheme() },
      { id: "app:font", name: "Toggle serif note font", run: () => {
        const on = document.documentElement.dataset.font === "serif";
        if (on) delete document.documentElement.dataset.font; else document.documentElement.dataset.font = "serif";
        try { localStorage.setItem("starbloom.font", on ? "sans" : "serif"); } catch { /* ignore */ }
      } },
      { id: "app:toggle-left", name: "Toggle left sidebar", hotkey: "Mod-\\", run: () => this.shell.toggleLeft() },
      { id: "app:toggle-right", name: "Toggle right sidebar", hotkey: "Mod-Shift-\\", run: () => this.shell.toggleRight() },
      { id: "app:split", name: "Toggle split pane", run: () => ws.toggleSplit() },
      { id: "app:close-tab", name: "Close current tab", hotkey: "Alt-w", run: () => ws.closeActive() },
      { id: "app:rename", name: "Rename current note", hotkey: "F2", run: async () => { const p = ws.activePath(); if (p) await this.fileOps.rename(p); } },
      { id: "app:move", name: "Move current note to folder…", run: async () => { const p = ws.activePath(); if (p) await this.fileOps.moveTo(p); } },
      { id: "app:delete", name: "Delete current note", run: async () => { const p = ws.activePath(); if (p) await this.fileOps.remove(p); } },
      { id: "app:reveal", name: "Reveal current file in file tree", run: () => {
        const p = ws.activePath(); if (!p) return;
        this.shell.showLeft("files"); document.dispatchEvent(new CustomEvent("starbloom:reveal", { detail: p }));
      } },
      { id: "app:insert-template", name: "Insert template", run: () => this.insertTemplate() },
      { id: "app:back", name: "Navigate back", hotkey: "Mod-Alt-Left", run: () => ws.navigate(-1) },
      { id: "app:forward", name: "Navigate forward", hotkey: "Mod-Alt-Right", run: () => ws.navigate(1) },
      { id: "app:reload", name: "Reload vault from disk", run: () => this.reloadVault() },
    ];
    for (const c of cmds) this.registerCommand(c);
  }

  private openPalette() {
    openListModal<CommandSpec>({
      placeholder: "Run a command…",
      getItems: (q) => {
        const out: (ListItem<CommandSpec> & { score: number })[] = [];
        for (const c of this.commands.values()) {
          const m = fuzzyMatch(q, c.name);
          if (m) out.push({ label: c.name, hint: c.hotkey ? formatHotkey(c.hotkey) : undefined, positions: m.positions, data: c, score: m.score });
        }
        return q.trim() ? out.sort((a, b) => b.score - a.score) : out.sort((a, b) => a.label.localeCompare(b.label));
      },
      onChoose: (item) => { if (item) void this.runCommand(item.data.id); },
    });
  }

  private openSwitcher() {
    const create = (name: string) => { void this.workspace.createNamed(name.trim()); };
    openListModal<{ path?: string; create?: string }>({
      placeholder: "Open a note…  (Enter on no match creates it; Shift-Enter always creates)",
      getItems: (q) => {
        const items: (ListItem<{ path?: string; create?: string }> & { score: number })[] = [];
        const query = q.trim();
        if (!query) {
          const seen = new Set<string>();
          const add = (p: string) => {
            const n = this.index.notes.get(p);
            if (!n || seen.has(p)) return;
            seen.add(p);
            items.push({ label: n.title, detail: stripMd(p) !== n.title ? stripMd(p) : undefined, data: { path: p }, score: 0 });
          };
          for (const p of this.mru) add(p);
          [...this.index.notes.values()].sort((a, b) => b.mtime - a.mtime).slice(0, 40).forEach((n) => add(n.path));
          return items;
        }
        let exact = false;
        for (const n of this.index.notes.values()) {
          const pathNoExt = stripMd(n.path);
          const mt = fuzzyMatch(query, n.title);
          const mp = fuzzyMatch(query, pathNoExt);
          let best: { label: string; detail?: string; positions: number[]; score: number } | null = null;
          if (mt) best = { label: n.title, detail: pathNoExt !== n.title ? pathNoExt : undefined, positions: mt.positions, score: mt.score + 10 };
          for (const a of n.aliases) {
            const ma = fuzzyMatch(query, a);
            if (ma && (!best || ma.score + 5 > best.score)) best = { label: a, detail: `alias of ${n.title}  ·  ${pathNoExt}`, positions: ma.positions, score: ma.score + 5 };
          }
          if (mp && (!best || mp.score - 5 > best.score)) best = { label: pathNoExt, positions: mp.positions, score: mp.score - 5 };
          if (!best) continue;
          if (n.title.toLowerCase() === query.toLowerCase()) exact = true;
          items.push({ label: best.label, detail: best.detail, positions: best.positions, data: { path: n.path }, score: best.score + (this.mru.indexOf(n.path) >= 0 ? 3 : 0) });
        }
        items.sort((a, b) => b.score - a.score);
        const out = items.slice(0, 60);
        if (!exact) out.push({ label: `Create note "${query}"`, hint: "↵", className: "create", data: { create: query }, score: -1 });
        return out;
      },
      onChoose: (item, q, e) => {
        const typed = q.trim();
        if (e instanceof KeyboardEvent && e.shiftKey && typed) { create(typed); return; }
        if (!item) { if (typed) create(typed); return; }
        if (item.data.create) create(item.data.create);
        else if (item.data.path) void this.workspace.openNote(item.data.path, { newTab: (e as KeyboardEvent).metaKey || (e as KeyboardEvent).ctrlKey });
      },
    });
  }

  private async insertTemplate() {
    const view = this.workspace.activeNote();
    if (!view || view.mode === "reading") { toast("Open a note in edit mode first", "info"); return; }
    const folder = this._config.templatesFolder.replace(/\/+$/, "");
    const templates = [...this.index.notes.values()].filter((n) => !folder || n.path.startsWith(folder + "/"));
    if (!templates.length) { toast(`No templates found in "${folder || "/"}"`, "info"); return; }
    const t = await this.ui.pick({ title: "Insert template", items: templates, label: (n) => n.title, detail: (n) => n.path });
    if (!t) return;
    try {
      const { content } = await this.api.read(t.path);
      const title = this.index.notes.get(view.path)?.title ?? stripMd(nameOf(view.path));
      view.insertAtCursor(applyTemplate(content, title));
    } catch (e) { toast("Could not insert template: " + errMsg(e), "error"); }
  }

  // ---- plugins ----
  private loadPlugin(p: StarbloomPlugin) {
    try {
      const cleanup = p.load(this);
      if (typeof cleanup === "function") this.cleanups.push(cleanup);
    } catch (e) {
      console.error(`Plugin ${p.id} failed to load`, e);
      toast(`Plugin "${p.name || p.id}" failed to load: ${errMsg(e)}`, "error");
    }
  }

  private async loadVaultPlugins(skip: Set<string>) {
    // There is no directory-listing endpoint: candidate ids come from config.plugins keys.
    const ids = Object.keys(this._config.plugins ?? {}).filter((id) => !skip.has(id) && /^[\w.-]+$/.test(id));
    for (const id of ids) {
      const url = `/api/raw/.starbloom/plugins/${encodeURIComponent(id)}/main.js`;
      try {
        const head = await fetch(url, { method: "HEAD" });
        if (!head.ok) continue;
        const mod = await import(/* @vite-ignore */ url);
        const plugin: StarbloomPlugin | undefined = mod.default ?? mod.plugin;
        if (plugin && typeof plugin.load === "function") this.loadPlugin(plugin);
      } catch (e) {
        console.warn(`Vault plugin ${id} not loaded`, e);
      }
    }
  }

  // ---- start ----
  async start() {
    const ws = this.workspace;
    const shell = this.shell;
    // built-in panels
    for (const mk of [filesPanel, searchPanel, tagsPanel, backlinksPanel, outlinePanel, propertiesPanel]) shell.addPanel(mk(this));
    this.registerBuiltinCommands();

    // chrome wiring
    ws.onActive((path) => {
      shell.refreshPanels(path);
      if (path) {
        this.mru = [path, ...this.mru.filter((p) => p !== path)].slice(0, 30);
        try { localStorage.setItem("starbloom.last", path); } catch { /* ignore */ }
        shell.closeOverlays();
      }
    });
    const wordsSoon = debounce(() => {
      const v = ws.activeNote();
      shell.setWords(v ? (v.getDoc().match(/[\p{L}\p{N}']+/gu) ?? []).length : 0);
      shell.updateStatus();
    }, 300);
    ws.onDoc((p) => { if (p === ws.activePath()) wordsSoon(); });
    ws.onState(() => { shell.updateStatus(); wordsSoon(); });
    document.addEventListener("starbloom:reveal", () => shell.showLeft("files"));
    window.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      for (const [id, hk] of this.hotkeys) {
        if (matchHotkey(e, hk)) { e.preventDefault(); e.stopPropagation(); void this.runCommand(id); return; }
      }
    }, true);

    // plugins
    const disabled = new Set(this._config.disabledPlugins);
    for (const p of builtinPlugins) if (!disabled.has(p.id)) this.loadPlugin(p);
    if (this._config.allowVaultPlugins) await this.loadVaultPlugins(new Set(builtinPlugins.map((p) => p.id)));

    // live updates
    this.cleanups.push(this.api.events((e) => this.onServerEvent(e)));

    // initial note
    let opened = await ws.restoreFromHash();
    if (!opened) {
      let last: string | null = null;
      try { last = localStorage.getItem("starbloom.last"); } catch { /* ignore */ }
      if (last && this.index.notes.has(last)) { await ws.openNote(last); opened = true; }
      else {
        const welcome = this.index.notes.has("Welcome.md") ? "Welcome.md" : null;
        if (welcome) await ws.openNote(welcome);
      }
    }
    shell.updateStatus();
  }
}
