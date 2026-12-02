// The app chrome: top bar, left sidebar (tabbed), centre workspace, right sidebar (stacked), status bar.
import type { PanelSpec } from "../plugin-api.ts";
import type { AppInternal } from "./internal.ts";
import { h, clear, stripMd, nameOf } from "./dom.ts";
import { formatHotkey } from "./hotkeys.ts";

const ICONS: Record<string, string> = {
  left: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M7.5 3.5v13"/>',
  right: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M12.5 3.5v13"/>',
  back: '<path d="M12 4.5 6.5 10l5.5 5.5"/>',
  forward: '<path d="M8 4.5 13.5 10 8 15.5"/>',
  sun: '<circle cx="10" cy="10" r="3.2"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>',
  split: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M10 3.5v13"/>',
  edit: '<path d="M4 16l.8-3.4L13.6 3.8a1.5 1.5 0 0 1 2.1 0l.5.5a1.5 1.5 0 0 1 0 2.1L7.4 15.2z"/>',
  book: '<path d="M3.5 4.5c2.5-.8 4.8-.6 6.5.8 1.7-1.4 4-1.6 6.5-.8v10.8c-2.5-.8-4.8-.6-6.5.8-1.7-1.4-4-1.6-6.5-.8z"/><path d="M10 5.3v10.8"/>',
  cmd: '<path d="M6 6.5h8M6 10h8M6 13.5h5"/>',
};

export function icon(name: string): SVGElement {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 20 20");
  s.setAttribute("width", "16"); s.setAttribute("height", "16");
  s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", "1.4"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = ICONS[name] ?? "";
  return s;
}

const BUILTIN_RIGHT = new Set(["backlinks", "outline", "properties"]);

interface MountedPanel { spec: PanelSpec; el: HTMLElement; handle: { destroy?(): void; refresh?(path: string | null): void } }

export class Shell {
  readonly panesEl = h("div", { class: "panes" });
  private root: HTMLElement;
  private left = h("aside", { class: "sidebar left", "aria-label": "Left sidebar" });
  private right = h("aside", { class: "sidebar right", "aria-label": "Right sidebar" });
  private leftTabs = h("div", { class: "sb-tabs", role: "tablist" });
  private leftBody = h("div", { class: "sb-body" });
  private rightBody = h("div", { class: "sb-body" });
  private crumb = h("div", { class: "crumb" });
  private statusSave = h("span", { class: "st-save" });
  private statusRight = h("span", { class: "st-right" });
  private modeBtn!: HTMLButtonElement;
  private backBtn!: HTMLButtonElement;
  private fwdBtn!: HTMLButtonElement;
  private panels: MountedPanel[] = [];
  private activeLeft = "files";
  leftOpen = true;
  rightOpen = true;
  private words = 0;

  private app: AppInternal;

  constructor(app: AppInternal, root: HTMLElement) {
    this.app = app;
    this.root = root;
    const narrow = window.matchMedia("(max-width: 900px)").matches;
    try {
      const l = localStorage.getItem("starbloom.left"), r = localStorage.getItem("starbloom.right");
      this.leftOpen = narrow ? false : l !== "0";
      this.rightOpen = narrow ? false : r !== "0";
      this.activeLeft = localStorage.getItem("starbloom.leftTab") ?? "files";
    } catch { /* ignore */ }

    const btn = (ic: string, title: string, run: () => void, extra = "") => {
      const b = h("button", { class: "icon-btn tb-btn " + extra, type: "button", title, "aria-label": title, onclick: run }, icon(ic));
      return b;
    };
    this.backBtn = btn("back", "Back (" + formatHotkey("Mod-Alt-Left") + ")", () => void app.workspace.navigate(-1));
    this.fwdBtn = btn("forward", "Forward (" + formatHotkey("Mod-Alt-Right") + ")", () => void app.workspace.navigate(1));
    this.modeBtn = h("button", { class: "icon-btn tb-btn", type: "button", title: "Toggle reading mode", "aria-label": "Toggle reading mode", onclick: () => app.workspace.toggleReading() }, icon("book"));
    const topbar = h("header", { class: "topbar" },
      btn("left", "Toggle left sidebar (" + formatHotkey("Mod-\\") + ")", () => this.toggleLeft()),
      this.backBtn, this.fwdBtn, this.crumb,
      h("button", { class: "icon-btn tb-btn tb-palette", type: "button", title: "Command palette (" + formatHotkey("Mod-P") + ")", onclick: () => void app.runCommand("app:palette") }, icon("cmd")),
      btn("split", "Toggle split pane", () => app.workspace.toggleSplit()),
      this.modeBtn,
      btn("sun", "Toggle light/dark theme", () => app.toggleTheme()),
      btn("right", "Toggle right sidebar (" + formatHotkey("Mod-Shift-\\") + ")", () => this.toggleRight()));

    this.left.append(this.leftTabs, this.leftBody);
    this.right.append(this.rightBody);
    const resizer = (side: "left" | "right") => {
      const r = h("div", { class: "resizer " + side, role: "separator", "aria-orientation": "vertical" });
      r.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const move = (ev: MouseEvent) => {
          const w = side === "left" ? ev.clientX : window.innerWidth - ev.clientX;
          const clamped = Math.max(180, Math.min(520, w));
          this.root.style.setProperty(side === "left" ? "--sb-left" : "--sb-right", clamped + "px");
          try { localStorage.setItem("starbloom.w." + side, String(clamped)); } catch { /* ignore */ }
        };
        const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); document.body.classList.remove("resizing"); };
        document.body.classList.add("resizing");
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
      });
      return r;
    };
    for (const side of ["left", "right"] as const) {
      try { const w = localStorage.getItem("starbloom.w." + side); if (w) root.style.setProperty(side === "left" ? "--sb-left" : "--sb-right", w + "px"); } catch { /* ignore */ }
    }
    const scrim = h("div", { class: "scrim", onclick: () => { this.setLeft(false); this.setRight(false); } });
    const center = h("main", { class: "center" }, this.panesEl);
    const status = h("footer", { class: "statusbar" }, this.statusSave, h("span", { class: "st-vault" }, app.vaultName), this.statusRight);
    root.append(topbar,
      h("div", { class: "shell" }, this.left, resizer("left"), center, resizer("right"), this.right, scrim),
      status);
    this.applyOpen();
  }

  // ---- panels ----
  addPanel(spec: PanelSpec) {
    const el = h("div", { class: "panel", "data-panel": spec.id });
    let handle: MountedPanel["handle"] = {};
    try { handle = spec.mount(el, this.app) ?? {}; }
    catch (e) { el.append(h("div", { class: "panel-empty" }, `${spec.title} failed: ${e instanceof Error ? e.message : e}`)); }
    const mp: MountedPanel = { spec, el, handle };
    this.panels.push(mp);
    if (spec.side === "left") {
      this.leftBody.append(el);
      this.renderLeftTabs();
      this.showLeft(this.activeLeft, false);
    } else {
      if (BUILTIN_RIGHT.has(spec.id)) this.rightBody.append(el);
      else {
        const w = h("div", { class: "sub" }, h("div", { class: "sub-head" }, h("span", { class: "label" }, spec.title)), h("div", { class: "sub-body" }, el));
        w.querySelector(".sub-head")!.addEventListener("click", () => w.classList.toggle("collapsed"));
        this.rightBody.append(w);
      }
    }
    try { handle.refresh?.(this.app.workspace.activePath()); } catch { /* ignore */ }
  }

  refreshPanels(path: string | null) {
    for (const p of this.panels) { try { p.handle.refresh?.(path); } catch { /* one panel must not break the rest */ } }
  }

  private renderLeftTabs() {
    clear(this.leftTabs);
    for (const p of this.panels.filter((x) => x.spec.side === "left")) {
      this.leftTabs.append(h("button", { class: "sb-tab" + (p.spec.id === this.activeLeft ? " active" : ""), type: "button", role: "tab", title: p.spec.title, onclick: () => this.showLeft(p.spec.id) },
        h("span", { class: "sb-tab-icon", "aria-hidden": "true" }, p.spec.icon ?? ""), h("span", null, p.spec.title)));
    }
  }

  showLeft(id: string, open = true) {
    const lefts = this.panels.filter((p) => p.spec.side === "left");
    if (!lefts.some((p) => p.spec.id === id)) id = lefts[0]?.spec.id ?? "files";
    this.activeLeft = id;
    try { localStorage.setItem("starbloom.leftTab", id); } catch { /* ignore */ }
    for (const p of lefts) p.el.hidden = p.spec.id !== id;
    this.renderLeftTabs();
    if (open) this.setLeft(true);
  }

  // ---- sidebars ----
  private isNarrow() { return window.matchMedia("(max-width: 900px)").matches; }
  private applyOpen() {
    this.root.classList.toggle("left-closed", !this.leftOpen);
    this.root.classList.toggle("right-closed", !this.rightOpen);
    try { localStorage.setItem("starbloom.left", this.leftOpen ? "1" : "0"); localStorage.setItem("starbloom.right", this.rightOpen ? "1" : "0"); } catch { /* ignore */ }
  }
  setLeft(open: boolean) { this.leftOpen = open; if (open && this.isNarrow()) this.rightOpen = false; this.applyOpen(); }
  setRight(open: boolean) { this.rightOpen = open; if (open && this.isNarrow()) this.leftOpen = false; this.applyOpen(); }
  toggleLeft() { this.setLeft(!this.leftOpen); }
  toggleRight() { this.setRight(!this.rightOpen); }
  closeOverlays() { if (this.isNarrow()) { this.leftOpen = false; this.rightOpen = false; this.applyOpen(); } }

  // ---- status ----
  updateStatus() {
    const ws = this.app.workspace;
    const path = ws.activePath();
    const note = ws.activeNote();
    this.crumb.textContent = "";
    if (path) {
      const parts = path.split("/");
      parts.forEach((seg, i) => {
        if (i) this.crumb.append(h("span", { class: "crumb-sep" }, "/"));
        this.crumb.append(h("span", { class: i === parts.length - 1 ? "crumb-leaf" : "crumb-dir" }, i === parts.length - 1 ? stripMd(seg) : seg));
      });
    } else {
      const t = ws.activeTab();
      this.crumb.append(h("span", { class: "crumb-leaf" }, t ? t.title : this.app.vaultName));
    }
    this.backBtn.disabled = !ws.canGo(-1);
    this.fwdBtn.disabled = !ws.canGo(1);
    const mode = ws.activeMode();
    this.modeBtn.disabled = !mode;
    this.modeBtn.classList.toggle("on", mode === "reading");
    const st = ws.activeSaveState();
    const text: Record<string, string> = { loading: "Loading…", saved: "Saved", saving: "Saving…", unsaved: "Unsaved", conflict: "Conflict", error: "Save failed" };
    this.statusSave.className = "st-save st-" + (st ?? "none");
    this.statusSave.textContent = st ? text[st] : "";
    clear(this.statusRight);
    if (path && note) {
      const bl = this.app.index.backlinks(path).length;
      this.statusRight.append(
        h("span", null, `${this.words.toLocaleString()} words`),
        h("span", null, `${bl} backlink${bl === 1 ? "" : "s"}`),
        h("span", { class: "st-mode" }, mode === "live" ? "live" : mode === "source" ? "source" : "reading"));
    }
  }

  setWords(n: number) { this.words = n; }
}
