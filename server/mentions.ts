// Unlinked mentions: places where other notes write a note's title or alias without linking to it.
import type { IndexedNote, Mention } from "../core/types.ts";
import type { VaultIndex } from "../core/vault-index.ts";
import { maskCode } from "../core/parse.ts";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function findMentions(note: IndexedNote, index: VaultIndex, content: (p: string) => string | undefined, limit = 200): Mention[] {
  const names = [note.title, ...note.aliases].map((n) => n.trim()).filter((n) => n.length >= 3);
  if (!names.length) return [];
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...new Set(names)].sort((a, b) => b.length - a.length).map(escapeRe).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  const out: Mention[] = [];
  for (const other of index.notes.values()) {
    if (other.path === note.path) continue;
    const src = content(other.path);
    if (src === undefined) continue;
    // Blank code, frontmatter and every existing link so only plain prose is searched.
    let masked = maskCode(src).replace(/\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)/g, (m) => " ".repeat(m.length));
    masked = " ".repeat(other.bodyStart) + masked.slice(other.bodyStart);
    const lines = src.split("\n");
    const mlines = masked.split("\n");
    for (let i = 0; i < mlines.length; i++) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(mlines[i]))) {
        out.push({ path: other.path, line: i, text: lines[i].replace(/\r$/, ""), from: m.index, to: m.index + m[0].length });
        if (out.length >= limit) return out;
        if (m[0].length === 0) re.lastIndex++;
      }
    }
  }
  return out;
}
