// One open note: loads the file, hosts the live-preview editor or the reading view, autosaves, handles
// conflicts and external changes.
import { ConflictError } from "../api.ts";
import type { AppInternal } from "./internal.ts";
import { createEditor, type EditorHandle, type EditMode } from "../editor/editor.ts";
import { renderInto } from "../render/markdown.ts";
import type { Disposable } from "../plugin-api.ts";
import { h, clear, debounce } from "./dom.ts";
import { parseNote, headingKey } from "../../core/parse.ts";

export type NoteMode = "live" | "source" | "reading";
export type SaveState = "loading" | "saved" | "saving" | "unsaved" | "conflict" | "error";

export class NoteView {
  readonly el: HTMLElement;
  mode: NoteMode;
  mtime: number | undefined;
  dirty = false;
  state: SaveState = "loading";
  loaded = false;
  private text = "";
  private ed: EditorHandle | null = null;
  private editorHost = h("div", { class: "nv-editor" });
  private readingScroll = h("div", { class: "nv-reading" });
  private readingBody = h("div", { class: "reading nv-reading-body" });
  private banner = h("div", { class: "nv-banner", hidden: true });
  private readingDispose: Disposable | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving = false;
  private again = false;
  private savePromise: Promise<void> = Promise.resolve();
  private conflict: ConflictError | null = null;
  private deleted = false;
  private extMtime: number | null = null;
  private destroyed = false;
  private pendingReveal: { line?: number; heading?: string } | null = null;
  private rerenderReading = debounce(() => { if (this.mode === "reading") void this.renderReading(); }, 250);

  path: string;
  private app: AppInternal;
  private onState: () => void;
  private onDoc: () => void;

  constructor(app: AppInternal, container: HTMLElement, path: string, mode: NoteMode, onState: () => void, onDoc: () => void) {
    this.app = app; this.path = path; this.onState = onState; this.onDoc = onDoc;
    this.mode = mode;
    this.readingScroll.append(this.readingBody);
    this.el = h("div", { class: "note-view" }, this.banner, this.editorHost, this.readingScroll);
    this.readingScroll.hidden = true;
    container.append(this.el);
  }

  private setState(s: SaveState) { this.state = s; this.onState(); }

  async load(): Promise<void> {
    try {
      const { content, mtime } = await this.app.api.read(this.path);
      if (this.destroyed) return;
      this.text = content; this.mtime = mtime;
      this.loaded = true;
      this.applyMode();
      this.setState("saved");
      this.onDoc();
      if (this.pendingReveal) { const r = this.pendingReveal; this.pendingReveal = null; this.reveal(r); }
    } catch (e) {
      this.setState("error");
      this.showBanner(`Could not open ${this.path}: ${e instanceof Error ? e.message : e}`, []);
    }
  }

  getDoc(): string { return this.ed ? this.ed.getDoc() : this.text; }

  private ensureEditor() {
    if (this.ed) return;
    this.ed = createEditor({
      parent: this.editorHost, doc: this.text, app: this.app, path: this.path,
      mode: this.mode === "source" ? "source" : "live",
      onChange: () => this.onEdit(),
      onSelection: () => this.onDoc(),
    });
  }

  private applyMode() {
    if (!this.loaded) return;
    if (this.mode === "reading") {
      if (this.ed) this.text = this.ed.getDoc();
      this.editorHost.hidden = true;
      this.readingScroll.hidden = false;
      void this.renderReading();
    } else {
      this.readingScroll.hidden = true;
      this.editorHost.hidden = false;
      this.readingDispose?.destroy?.(); this.readingDispose = null;
      this.ensureEditor();
      this.ed!.setMode(this.mode as EditMode);
      this.ed!.view.requestMeasure();
    }
  }

  setMode(mode: NoteMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.applyMode();
  }

  private renderToken = 0;
  private async renderReading() {
    const token = ++this.renderToken;
    this.readingDispose?.destroy?.(); this.readingDispose = null;
    const top = this.readingScroll.scrollTop;
    const d = await renderInto(this.readingBody, this.getDoc(), { app: this.app, path: this.path, stripFrontmatter: true });
    if (token !== this.renderToken || this.destroyed || this.mode !== "reading") { d.destroy?.(); return; }
    this.readingDispose = d;
    this.readingScroll.scrollTop = top;
  }

  /** Called when the vault index changed: re-resolve link chips. */
  refresh() {
    if (!this.loaded) return;
    if (this.mode === "reading") this.rerenderReading(); else this.ed?.refresh();
  }

  show() {
    this.el.hidden = false;
    this.ed?.view.requestMeasure();
  }
  hide() { this.el.hidden = true; }

  focus() {
    if (this.mode === "reading") this.readingScroll.focus(); else this.ed?.focus();
  }

  // ---- editing and saving ----
  private onEdit() {
    this.dirty = true;
    if (this.state !== "conflict") this.setState("unsaved");
    this.onDoc();
    if (this.conflict) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), 400);
  }

  save(): Promise<void> {
    if (this.saving) { this.again = true; return this.savePromise; }
    if (!this.dirty || this.conflict || !this.loaded) return Promise.resolve();
    this.savePromise = this.doSave();
    return this.savePromise;
  }

  private async doSave() {
    this.saving = true;
    this.setState("saving");
    const content = this.getDoc();
    try {
      const r = await this.app.api.write(this.path, content, this.deleted ? undefined : this.mtime);
      this.mtime = r.mtime; this.deleted = false;
      this.app.applyWrite(this.path, r);
      if (this.extMtime === r.mtime) this.extMtime = null;
      if (this.getDoc() === content) { this.dirty = false; this.setState("saved"); } else this.again = true;
    } catch (e) {
      if (e instanceof ConflictError) this.showConflict(e);
      else { this.setState("error"); this.app.ui.notify(`Could not save ${this.path}: ${e instanceof Error ? e.message : e}`, "error"); }
    } finally {
      this.saving = false;
      if (this.again && !this.conflict && !this.destroyed) { this.again = false; void this.save(); }
      else if (this.extMtime != null && !this.dirty) void this.reloadFromDisk();
    }
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    while (this.saving) await this.savePromise;
    if (this.dirty && !this.conflict) await this.save();
    while (this.saving) await this.savePromise;
  }

  private showBanner(msg: string, actions: { label: string; run(): void }[]) {
    clear(this.banner);
    this.banner.hidden = false;
    this.banner.append(h("span", { class: "nv-banner-msg" }, msg),
      ...actions.map((a) => h("button", { class: "btn", type: "button", onclick: a.run }, a.label)));
  }
  private hideBanner() { this.banner.hidden = true; clear(this.banner); }

  private showConflict(err: ConflictError) {
    this.conflict = err;
    this.setState("conflict");
    this.showBanner("This note changed on disk while you were editing.", [
      { label: "Keep mine", run: () => { this.mtime = err.mtime; this.conflict = null; this.hideBanner(); this.setState("unsaved"); void this.save(); } },
      { label: "Load disk version", run: () => { this.mtime = err.mtime; this.conflict = null; this.hideBanner(); this.dirty = false; this.setText(err.content); this.setState("saved"); } },
    ]);
  }

  private setText(text: string) {
    this.text = text;
    if (this.ed) this.ed.setExternal(text);
    if (this.mode === "reading") void this.renderReading();
    this.onDoc();
  }

  // ---- external changes ----
  async onFileEvent(mtime: number) {
    if (mtime === this.mtime || !this.loaded) return;
    if (this.deleted) this.deleted = false;
    if (this.dirty || this.saving) { this.extMtime = mtime; return; }
    this.extMtime = mtime;
    await this.reloadFromDisk();
  }

  private async reloadFromDisk() {
    try {
      const { content, mtime } = await this.app.api.read(this.path);
      if (this.destroyed || this.dirty || this.saving) return;
      this.extMtime = null;
      if (mtime === this.mtime && content === this.getDoc()) return;
      this.mtime = mtime;
      this.setText(content);
      this.hideBanner();
    } catch { /* file may be mid-rename; the delete event will follow */ }
  }

  onFileDeleted() {
    if (this.destroyed) return;
    this.deleted = true;
    this.showBanner("This file was deleted or moved on disk. Keep editing to recreate it.", []);
  }

  retarget(newPath: string) { this.path = newPath; }

  // ---- navigation helpers ----
  reveal(opts: { line?: number; heading?: string }) {
    if (!this.loaded) { this.pendingReveal = opts; return; }
    let line = opts.line;
    const sub = opts.heading;
    if (line == null && sub) {
      const doc = this.getDoc();
      if (sub.startsWith("^")) {
        const idx = doc.split("\n").findIndex((l) => l.trimEnd().endsWith(sub));
        if (idx >= 0) line = idx;
      } else {
        const want = headingKey(sub.split("#").pop() ?? sub);
        line = parseNote(this.path, doc).headings.find((x) => headingKey(x.text) === want)?.line;
      }
    }
    if (line == null) return;
    if (this.mode === "reading") {
      let best: HTMLElement | null = null;
      this.readingBody.querySelectorAll<HTMLElement>("[data-line]").forEach((e) => {
        if (Number(e.dataset.line) <= line!) best = e;
      });
      (best as HTMLElement | null)?.scrollIntoView({ block: "start" });
    } else {
      this.ed?.revealLine(line);
    }
  }

  insertAtCursor(text: string): boolean {
    if (this.mode === "reading" || !this.ed) return false;
    this.ed.insert(text);
    return true;
  }

  cursorLine(): number {
    if (!this.ed) return 0;
    return this.ed.view.state.doc.lineAt(this.ed.view.state.selection.main.head).number - 1;
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.timer);
    this.readingDispose?.destroy?.();
    this.ed?.destroy();
    this.el.remove();
  }
}
