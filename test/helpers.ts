// Shared test helpers: build a VaultIndex from an in-memory vault.
import { parseNote } from "../core/parse.ts";
import { VaultIndex } from "../core/vault-index.ts";
import type { FileEntry, IndexedNote } from "../core/types.ts";

export const T0 = new Date(2026, 10, 15, 12, 0).getTime();

export function buildVault(files: Record<string, string>, mtimes: Record<string, number> = {}) {
  const index = new VaultIndex();
  const notes: IndexedNote[] = [];
  const entries: FileEntry[] = [];
  for (const [path, src] of Object.entries(files)) {
    const mtime = mtimes[path] ?? T0;
    const isNote = path.endsWith(".md");
    if (isNote) notes.push({ ...parseNote(path, src), mtime, ctime: mtime, size: src.length });
    entries.push({ path, kind: isNote ? "note" : "attachment", size: src.length, mtime });
  }
  index.load(notes, entries);
  return { index, content: (p: string) => files[p], files };
}

/** Apply planRename edits and moves to an in-memory vault. */
export function applyPlan(files: Record<string, string>, edits: { path: string; content: string }[], moves: { from: string; to: string }[]) {
  const out: Record<string, string> = { ...files };
  for (const e of edits) out[e.path] = e.content;
  const map = new Map(moves.map((m) => [m.from, m.to]));
  const moved: Record<string, string> = {};
  for (const [p, c] of Object.entries(out)) moved[map.get(p) ?? p] = c;
  return moved;
}
