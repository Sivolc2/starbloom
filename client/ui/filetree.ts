// File tree panel: folders collapse, drag to move, context menu for new/rename/move/delete.
import type { PanelSpec } from "../plugin-api.ts";
import type { AppInternal } from "./internal.ts";
import { h, clear, stripMd, nameOf, folderOf, extOf } from "./dom.ts";
import { showMenu } from "./modal.ts";

interface TNode { name: string; path: string; folders: Map<string, TNode>; files: string[] }

const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const hidden = (p: string) => p.split("/").some((s) => s.startsWith("."));

export function filesPanel(app: AppInternal): PanelSpec {
  return {
    id: "files", title: "Files", side: "left", icon: "▤",
    mount(el) {
      let open = new Set<string>();
      try { open = new Set(JSON.parse(localStorage.getItem("starbloom.tree.open") ?? "[]")); } catch { /* ignore */ }
      let active: string | null = null;
      let known = new Set<string>();
      const saveOpen = () => { try { localStorage.setItem("starbloom.tree.open", JSON.stringify([...open])); } catch { /* ignore */ } };

      const root = h("div", { class: "tree", role: "tree" });
      const bar = h("div", { class: "panel-toolbar" },
        h("button", { class: "icon-btn", type: "button", title: "New note", onclick: () => void app.fileOps.newNote() }, "+ note"),
        h("button", { class: "icon-btn", type: "button", title: "New folder", onclick: () => void app.fileOps.newFolder() }, "+ folder"),
        h("button", { class: "icon-btn", type: "button", title: "Collapse all folders", onclick: () => { open.clear(); saveOpen(); render(); } }, "collapse"));
      el.append(bar, root);

      function build(): TNode {
        const top: TNode = { name: "", path: "", folders: new Map(), files: [] };
        const ensure = (parts: string[]) => {
          let n = top;
          for (let i = 0; i < parts.length; i++) {
            const seg = parts[i];
            let c = n.folders.get(seg);
            if (!c) { c = { name: seg, path: parts.slice(0, i + 1).join("/"), folders: new Map(), files: [] }; n.folders.set(seg, c); }
            n = c;
          }
          return n;
        };
        for (const p of app.index.files.keys()) {
          if (hidden(p)) continue;
          const parts = p.split("/");
          ensure(parts.slice(0, -1)).files.push(p);
        }
        for (const f of app.folders) if (f && !hidden(f)) ensure(f.split("/"));
        return top;
      }

      let rafId = 0;
      const renderSoon = () => { cancelAnimationFrame(rafId); rafId = requestAnimationFrame(render); };

      function render() {
        const scroll = root.scrollTop;
        clear(root);
        known = new Set();
        const frag = document.createDocumentFragment();
        const draw = (n: TNode, depth: number) => {
          const folders = [...n.folders.values()].sort((a, b) => cmp(a.name, b.name));
          for (const f of folders) {
            const isOpen = open.has(f.path);
            frag.append(h("div", { class: "tree-row folder" + (isOpen ? " open" : ""), "data-path": f.path, "data-kind": "folder", draggable: "true", role: "treeitem", "aria-expanded": String(isOpen), style: { paddingLeft: 8 + depth * 14 + "px" } },
              h("span", { class: "tree-caret" }, isOpen ? "▾" : "▸"), h("span", { class: "tree-name" }, f.name)));
            if (isOpen) draw(f, depth + 1);
          }
          const files = [...n.files].sort((a, b) => cmp(nameOf(a), nameOf(b)));
          for (const p of files) {
            known.add(p);
            const isNote = app.index.notes.has(p);
            const label = isNote ? stripMd(nameOf(p)) : nameOf(p);
            frag.append(h("div", { class: "tree-row file" + (isNote ? "" : " attachment") + (p === active ? " active" : ""), "data-path": p, "data-kind": "file", draggable: "true", role: "treeitem", title: p, style: { paddingLeft: 8 + depth * 14 + 14 + "px" } },
              h("span", { class: "tree-name" }, label), !isNote && extOf(p) ? h("span", { class: "tree-ext" }, extOf(p)) : null));
          }
        };
        draw(build(), 0);
        if (!frag.childNodes.length) frag.append(h("div", { class: "panel-empty" }, "This vault is empty. Create a note with the + button."));
        root.append(frag);
        root.scrollTop = scroll;
      }

      function setActive(path: string | null) {
        active = path;
        root.querySelectorAll(".tree-row.active").forEach((r) => r.classList.remove("active"));
        if (path) root.querySelector<HTMLElement>(`.tree-row[data-path="${CSS.escape(path)}"]`)?.classList.add("active");
      }

      function reveal(path: string) {
        const parts = path.split("/").slice(0, -1);
        let changed = false;
        for (let i = 1; i <= parts.length; i++) { const f = parts.slice(0, i).join("/"); if (!open.has(f)) { open.add(f); changed = true; } }
        if (changed) { saveOpen(); render(); }
        setActive(path);
        root.querySelector<HTMLElement>(".tree-row.active")?.scrollIntoView({ block: "nearest" });
      }

      const rowOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>(".tree-row");

      root.addEventListener("click", (e) => {
        const row = rowOf(e); if (!row) return;
        const path = row.dataset.path!;
        if (row.dataset.kind === "folder") {
          if (open.has(path)) open.delete(path); else open.add(path);
          saveOpen(); render();
        } else if (app.index.notes.has(path)) {
          void app.workspace.openNote(path, { newTab: e.metaKey || e.ctrlKey });
        } else window.open(app.api.rawUrl(path), "_blank", "noopener");
      });
      root.addEventListener("auxclick", (e) => {
        const row = rowOf(e); if (!row || e.button !== 1 || row.dataset.kind !== "file") return;
        e.preventDefault();
        if (app.index.notes.has(row.dataset.path!)) void app.workspace.openNote(row.dataset.path!, { newTab: true });
      });
      root.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const row = rowOf(e);
        const x = e.clientX, y = e.clientY;
        if (!row) {
          showMenu(x, y, [{ label: "New note", run: () => void app.fileOps.newNote("") }, { label: "New folder", run: () => void app.fileOps.newFolder("") }]);
          return;
        }
        const path = row.dataset.path!;
        if (row.dataset.kind === "folder") {
          showMenu(x, y, [
            { label: "New note", run: () => void app.fileOps.newNote(path) },
            { label: "New folder", run: () => void app.fileOps.newFolder(path) },
            { sep: true },
            { label: "Rename", run: () => void app.fileOps.rename(path) },
            { label: "Move to…", run: () => void app.fileOps.moveTo(path) },
            { label: "Copy path", run: () => void navigator.clipboard?.writeText(path) },
            { sep: true },
            { label: "Delete", danger: true, run: () => void app.fileOps.remove(path) },
          ]);
        } else {
          const isNote = app.index.notes.has(path);
          showMenu(x, y, [
            ...(isNote ? [
              { label: "Open in new tab", run: () => void app.workspace.openNote(path, { newTab: true }) },
              { label: "Open to the right", run: () => void app.workspace.openNote(path, { split: true }) },
              { sep: true } as const,
            ] : [{ label: "Open raw file", run: () => window.open(app.api.rawUrl(path), "_blank", "noopener") }, { sep: true } as const]),
            { label: "New note here", run: () => void app.fileOps.newNote(folderOf(path)) },
            { label: "Rename", run: () => void app.fileOps.rename(path) },
            { label: "Move to…", run: () => void app.fileOps.moveTo(path) },
            { label: "Copy path", run: () => void navigator.clipboard?.writeText(path) },
            { sep: true },
            { label: "Delete", danger: true, run: () => void app.fileOps.remove(path) },
          ]);
        }
      });

      // drag and drop to move
      let dragPath: string | null = null;
      const clearDrop = () => root.querySelectorAll(".drop-target").forEach((r) => r.classList.remove("drop-target"));
      root.addEventListener("dragstart", (e) => {
        const row = rowOf(e); if (!row) return;
        dragPath = row.dataset.path!;
        e.dataTransfer?.setData("text/plain", dragPath);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      });
      root.addEventListener("dragend", () => { dragPath = null; clearDrop(); });
      root.addEventListener("dragover", (e) => {
        if (!dragPath) return;
        e.preventDefault();
        clearDrop();
        const row = rowOf(e);
        if (row?.dataset.kind === "folder") row.classList.add("drop-target");
        else if (!row) root.classList.add("drop-target");
      });
      root.addEventListener("dragleave", (e) => { if (e.target === root) root.classList.remove("drop-target"); });
      root.addEventListener("drop", (e) => {
        if (!dragPath) return;
        e.preventDefault();
        const row = rowOf(e);
        const src = dragPath;
        dragPath = null; clearDrop(); root.classList.remove("drop-target");
        const target = !row ? "" : row.dataset.kind === "folder" ? row.dataset.path! : folderOf(row.dataset.path!);
        if (folderOf(src) === target) return;
        void app.fileOps.move(src, target);
      });

      const offChange = app.onChange((ev) => {
        if (ev.type === "upsert" && known.has(ev.path)) return;
        renderSoon();
      });
      const onTree = () => renderSoon();
      const onReveal = (e: Event) => { reveal((e as CustomEvent<string>).detail); };
      document.addEventListener("starbloom:tree", onTree);
      document.addEventListener("starbloom:reveal", onReveal);
      render();

      return {
        destroy() { offChange(); document.removeEventListener("starbloom:tree", onTree); document.removeEventListener("starbloom:reveal", onReveal); },
        refresh(path) { if (path) reveal(path); else setActive(null); },
      };
    },
  };
}
