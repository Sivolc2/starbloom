// Adapter over core/search.ts: turn a search query into a note predicate (metadata filters only;
// content-only atoms are ignored by matchesMeta).
import type { IndexedNote } from "../../core/types.ts";
import type { VaultIndex } from "../../core/vault-index.ts";
import { parseSearch, matchesMeta } from "../../core/search.ts";

export function makeMatcher(query: string, index: VaultIndex): (note: IndexedNote) => boolean {
  const q = (query ?? "").trim();
  if (!q) return () => true;
  const parsed = parseSearch(q);
  return (note) => matchesMeta(parsed, note, index);
}

export function matchingPaths(query: string, index: VaultIndex): Set<string> {
  const m = makeMatcher(query, index);
  const out = new Set<string>();
  for (const n of index.notes.values()) if (m(n)) out.add(n.path);
  return out;
}
