// ui.mountEditor: a small live-preview editor over a line range of a note, saving back by splicing.
// Lines are 0-based; toLine is exclusive (like Block.startLine / Block.endLine).
import type { Disposable } from "../plugin-api.ts";
import type { AppInternal } from "../ui/internal.ts";
import { createEditor, type EditorHandle } from "./editor.ts";

export async function mountRangeEditor(
  app: AppInternal,
  el: HTMLElement,
  opts: { path: string; fromLine?: number; toLine?: number; minimal?: boolean },
): Promise<Disposable> {
  const { path } = opts;
  const first = await app.api.read(path);
  const lines0 = first.content.split("\n");
  const from = Math.max(0, Math.min(opts.fromLine ?? 0, lines0.length));
  let curLen = Math.max(0, Math.min(opts.toLine ?? lines0.length, lines0.length) - from);
  let lastSaved = lines0.slice(from, from + curLen).join("\n");

  const host = document.createElement("div");
  host.className = "range-editor" + (opts.minimal === false ? "" : " minimal");
  el.append(host);

  let ed: EditorHandle | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;
  let again = false;
  let dead = false;

  async function save() {
    if (!ed) return;
    if (saving) { again = true; return; }
    const text = ed.getDoc();
    if (text === lastSaved) return;
    saving = true;
    try {
      // Re-read, and splice into the freshest copy only if our range is still what we last saved.
      const cur = await app.api.read(path);
      const lines = cur.content.split("\n");
      if (lines.slice(from, from + curLen).join("\n") !== lastSaved) throw new Error("the note changed on disk in this range; reopen it to continue");
      lines.splice(from, curLen, ...text.split("\n"));
      await app.api.write(path, lines.join("\n"), cur.mtime);
      lastSaved = text;
      curLen = text.split("\n").length;
    } catch (e) {
      app.ui.notify("Save failed: " + (e instanceof Error ? e.message : e), "error");
    } finally {
      saving = false;
      if (again) { again = false; schedule(); }
    }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => void save(), 400); };

  ed = createEditor({
    parent: host, doc: lastSaved, app, path, mode: "live", minimal: opts.minimal ?? true,
    onChange: () => { if (!dead) schedule(); },
  });

  return {
    destroy() {
      dead = true;
      clearTimeout(timer);
      void save().finally(() => { ed?.destroy(); host.remove(); });
    },
  };
}
