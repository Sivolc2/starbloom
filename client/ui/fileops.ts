// File operations shared by the tree, palette and tabs: create, rename, move, delete.
import type { AppInternal, FileOpsLike } from "./internal.ts";
import { errMsg } from "./internal.ts";
import { confirmModal } from "./modal.ts";
import { folderOf, joinP, nameOf, stripMd } from "./dom.ts";

export class FileOps implements FileOpsLike {
  private app: AppInternal;
  constructor(app: AppInternal) { this.app = app; }

  private uniqueNotePath(folder: string, base: string): string {
    let n = 0;
    for (;;) {
      const p = joinP(folder, (n ? `${base} ${n}` : base) + ".md");
      if (!this.app.index.files.has(p)) return p;
      n++;
    }
  }

  async newNote(folder?: string): Promise<void> {
    const dir = folder ?? this.app.config().newNoteFolder;
    const name = await this.app.ui.prompt({ title: dir ? `New note in ${dir}` : "New note", placeholder: "Note name", value: "Untitled" });
    if (name == null) return;
    const clean = name.trim().replace(/[\\:*?"<>|]/g, "-").replace(/^\/+|\/+$/g, "");
    if (!clean) return;
    const base = clean.replace(/\.md$/i, "");
    const path = clean.includes("/") ? base + ".md" : this.uniqueNotePath(dir, base);
    try {
      await this.app.api.create(path, "");
      await this.app.workspace.openNote(path);
    } catch (e) { this.app.ui.notify(`Could not create note: ${errMsg(e)}`, "error"); }
  }

  async newFolder(folder = ""): Promise<void> {
    const name = await this.app.ui.prompt({ title: folder ? `New folder in ${folder}` : "New folder", placeholder: "Folder name" });
    if (!name?.trim()) return;
    const path = joinP(folder, name.trim().replace(/^\/+|\/+$/g, ""));
    try { await this.app.api.mkdir(path); await this.app.reloadVault(); this.app.folders.add(path); document.dispatchEvent(new CustomEvent("starbloom:tree")); }
    catch (e) { this.app.ui.notify(`Could not create folder: ${errMsg(e)}`, "error"); }
  }

  async rename(path: string): Promise<void> {
    const isFolder = !this.app.index.files.has(path);
    const isMd = /\.md$/i.test(path);
    const current = isFolder ? nameOf(path) : isMd ? stripMd(nameOf(path)) : nameOf(path);
    const v = await this.app.ui.prompt({ title: `Rename ${isFolder ? "folder" : "file"}`, value: current });
    if (v == null) return;
    let name = v.trim().replace(/[\\:*?"<>|]/g, "-");
    if (!name || name === current) return;
    let to: string;
    if (name.includes("/")) to = name.replace(/^\/+/, "");
    else to = joinP(folderOf(path), name);
    if (isMd && !/\.md$/i.test(to)) to += ".md";
    await this.doMove(path, to, isFolder);
  }

  async move(path: string, toFolder: string): Promise<void> {
    const isFolder = !this.app.index.files.has(path);
    const to = joinP(toFolder, nameOf(path));
    if (to === path) return;
    if (isFolder && (toFolder === path || toFolder.startsWith(path + "/"))) { this.app.ui.notify("Can't move a folder into itself", "error"); return; }
    await this.doMove(path, to, isFolder);
  }

  async moveTo(path: string): Promise<void> {
    const folders = new Set<string>([""]);
    for (const p of this.app.index.files.keys()) { const f = folderOf(p); if (f) { const parts = f.split("/"); for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join("/")); } }
    for (const f of this.app.folders) folders.add(f);
    const pick = await this.app.ui.pick({ title: `Move ${nameOf(path)} to…`, items: [...folders].sort(), label: (f) => f || "/ (vault root)" });
    if (pick == null) return;
    await this.move(path, pick);
  }

  private async doMove(from: string, to: string, isFolder: boolean) {
    try {
      const res = await this.app.api.rename(from, to, true);
      this.app.workspace.handleMoved(res.moved, isFolder ? from : undefined, isFolder ? to : undefined);
      if (isFolder) await this.app.reloadVault();
      if (res.updated.length) this.app.ui.notify(`Moved. Updated links in ${res.updated.length} note${res.updated.length === 1 ? "" : "s"}.`, "success");
    } catch (e) { this.app.ui.notify(`Could not move: ${errMsg(e)}`, "error"); }
  }

  async remove(path: string): Promise<void> {
    const isFolder = !this.app.index.files.has(path);
    const ok = await confirmModal({
      title: "Delete",
      message: `Move ${isFolder ? "folder " : ""}"${path}" to the vault's .trash folder? You can restore it from there.`,
      confirmLabel: "Move to trash", danger: true,
    });
    if (!ok) return;
    try {
      await this.app.workspace.handleRemoved(path);
      await this.app.api.remove(path);
      if (isFolder) await this.app.reloadVault();
      this.app.ui.notify(`Moved ${nameOf(path)} to trash`, "info");
    } catch (e) { this.app.ui.notify(`Could not delete: ${errMsg(e)}`, "error"); }
  }
}
