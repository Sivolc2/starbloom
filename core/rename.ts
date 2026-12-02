// Plan the text edits needed so every link keeps resolving after files move.
//
// planRename works against the index as it is BEFORE the move. For each link it asks: does the
// link text as written still resolve to the moved target once the move has happened? If not, it
// picks new link text and checks it resolves correctly in a simulated post-move index.
//
// The returned `path` of an edit is the file's path BEFORE the move (apply edits, then move).
import type { IndexedNote } from "./types.ts";
import { VaultIndex, joinPath, normalizeTarget } from "./vault-index.ts";
import { rewriteFrontmatterLinks } from "./frontmatter-edit.ts";

export interface Move { from: string; to: string }
export interface Edit { path: string; content: string }

const folderOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const isNotePath = (p: string) => p.toLowerCase().endsWith(".md");

/** Relative path from a folder to a file: ("a/b", "a/c/x.md") -> "../c/x.md". */
export function relativePath(folder: string, target: string): string {
  const a = folder ? folder.split("/") : [];
  const b = target.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...new Array(a.length - i).fill(".."), ...b.slice(i)].join("/");
}

/** Where a markdown link points when read strictly as a path relative to the linking note (no name fallback). */
function strictTarget(idx: VaultIndex, from: string, target: string): string | null {
  const rel = joinPath(folderOf(from), normalizeTarget(target));
  if (rel == null) return null;
  for (const c of [rel, rel + ".md"]) if (idx.files.has(c)) return c;
  return null;
}

/** A move of a file is one move; a move of a folder is one move per file inside it. */
export function expandMoves(index: VaultIndex, from: string, to: string): Move[] {
  if (index.files.has(from)) return [{ from, to }];
  const src = from.replace(/\/+$/, "") + "/";
  const dst = to.replace(/\/+$/, "") + "/";
  const out: Move[] = [];
  for (const p of index.files.keys()) if (p.startsWith(src)) out.push({ from: p, to: dst + p.slice(src.length) });
  return out;
}

interface Replacement { from: number; to: number; text: string }

export function planRename(index: VaultIndex, moves: Move[], content: (path: string) => string | undefined): Edit[] {
  if (!moves.length) return [];
  const map = new Map(moves.map((m) => [m.from, m.to]));
  const newPath = (p: string) => map.get(p) ?? p;

  // The vault as it will be after the move. Link text is untouched, so resolution there tells us what breaks.
  const post = new VaultIndex();
  post.load(
    [...index.notes.values()].map((n): IndexedNote => ({ ...n, path: newPath(n.path) })),
    [...index.files.values()].map((f) => ({ ...f, path: newPath(f.path) })),
  );

  /** New wikilink inner text (target#sub|display) if the old one stops resolving to the moved file; else null. */
  const rewriteWiki = (inner: string, kind: "wiki" | "prop", note: IndexedNote, newSrc: string, embed = false): string | null | { md: string } => {
    const bar = inner.indexOf("|");
    const left = bar >= 0 ? inner.slice(0, bar) : inner;
    const rest = bar >= 0 ? inner.slice(bar) : "";
    const hash = left.indexOf("#");
    const sub = hash >= 0 ? left.slice(hash) : "";
    const target = (hash >= 0 ? left.slice(0, hash) : left).trim();
    if (!target) return null;
    const T = index.resolve(target, note.path, kind);
    if (!T) return null;
    const newT = newPath(T);
    if (post.resolve(target, newSrc, kind) === newT) return null;

    const keepMd = isNotePath(newT) && /\.md$/i.test(target);
    const ext = keepMd ? ".md" : "";
    const full = (isNotePath(newT) ? newT.slice(0, -3) : newT) + ext;
    const short = post.linkTextFor(newT) + ext;
    const candidates = (target.includes("/") ? [full, short, newT] : [short, full, newT]).filter((c) => !/[#|\[\]^]/.test(c));
    const text = candidates.find((c) => post.resolve(c, newSrc, kind) === newT);
    if (text === undefined) {
      // The new name holds characters a wikilink cannot carry (# | ^): point at it with a markdown link instead.
      if (kind === "prop") return null;
      const rel = relativePath(folderOf(newSrc), newT);
      if (post.resolve(rel, newSrc, "md") !== newT) return null;
      const label = rest ? rest.slice(1) : target.replace(/\.md$/i, "");
      const dest = rel.split("/").map(encodeURIComponent).join("/").replace(/[()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
      return { md: (embed ? "!" : "") + "[" + label + "](" + dest + (sub ? "#" + encodeURIComponent(sub.slice(1)) : "") + ")" };
    }

    // A link written with an alias keeps showing that alias after we point it at the real name.
    const bare = target.replace(/\.md$/i, "").toLowerCase();
    const oldBare = (isNotePath(T) ? T.slice(0, -3) : T).toLowerCase();
    const viaAlias = oldBare !== bare && !oldBare.endsWith("/" + bare);
    return text + sub + (viaAlias && !rest ? "|" + target : rest);
  };

  const MD_DEST = /^!?\[(?:[^\[\]\n]|\[[^\[\]\n]*\])*\]\(\s*(<[^>\n]+>|[^)\s]+)/d;

  const rewriteMd = (raw: string, targetDecoded: string, note: IndexedNote, newSrc: string): Replacement | null => {
    const T = index.resolve(targetDecoded, note.path, "md");
    if (!T) return null;
    const newT = newPath(T);
    // A proper relative link must stay proper (not just resolve through the name fallback).
    const wasStrict = strictTarget(index, note.path, targetDecoded) !== null;
    const stillOk = wasStrict ? strictTarget(post, newSrc, targetDecoded) === newT : post.resolve(targetDecoded, newSrc, "md") === newT;
    if (stillOk) return null;
    const m = MD_DEST.exec(raw);
    if (!m || !m.indices) return null;
    const [ds, de] = m.indices[1]!;
    const dest = m[1];
    const angled = dest.startsWith("<");
    const inner = angled ? dest.slice(1, -1) : dest;
    const hash = inner.indexOf("#");
    const pathPart = hash >= 0 ? inner.slice(0, hash) : inner;
    const hashPart = hash >= 0 ? inner.slice(hash) : "";
    let rel = relativePath(folderOf(newSrc), newT);
    if (isNotePath(newT) && !/\.md$/i.test(targetDecoded)) rel = rel.slice(0, -3);
    if (strictTarget(post, newSrc, rel) !== newT) return null;
    let out = rel;
    if (angled) out = "<" + rel.replace(/[#%]/g, (c) => (c === "#" ? "%23" : "%25")) + hashPart + ">";
    else if (/%[0-9a-f]{2}/i.test(pathPart) || /[\s()<>#%]/.test(rel)) {
      out = rel.split("/").map(encodeURIComponent).join("/").replace(/[()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()) + hashPart;
    } else out = rel + hashPart;
    return { from: ds, to: de, text: out };
  };

  const edits: Edit[] = [];
  for (const note of index.notes.values()) {
    const src = content(note.path);
    if (src === undefined) continue;
    const newSrc = newPath(note.path);
    const reps: Replacement[] = [];

    for (const link of note.links) {
      if (link.kind === "prop" || link.from < 0) continue;
      const raw = src.slice(link.from, link.to);
      if (link.kind === "wiki") {
        const m = /^(!?)\[\[([\s\S]*)\]\]$/.exec(raw);
        if (!m) continue;
        const inner = rewriteWiki(m[2], "wiki", note, newSrc, m[1] === "!");
        if (typeof inner === "string") reps.push({ from: link.from, to: link.to, text: m[1] + "[[" + inner + "]]" });
        else if (inner) reps.push({ from: link.from, to: link.to, text: inner.md });
      } else {
        const r = rewriteMd(raw, link.target, note, newSrc);
        if (r) reps.push({ from: link.from + r.from, to: link.from + r.to, text: r.text });
      }
    }

    // [[links]] inside frontmatter values: rewritten so the YAML stays valid.
    if (note.bodyStart > 0) {
      const fm = src.slice(0, note.bodyStart);
      const next = rewriteFrontmatterLinks(fm, (inner) => { const r = rewriteWiki(inner, "prop", note, newSrc); return typeof r === "string" ? r : null; });
      if (next !== fm) reps.push({ from: 0, to: note.bodyStart, text: next });
    }

    if (!reps.length) continue;
    reps.sort((a, b) => b.from - a.from);
    let out = src;
    for (const r of reps) out = out.slice(0, r.from) + r.text + out.slice(r.to);
    if (out !== src) edits.push({ path: note.path, content: out });
  }
  return edits;
}
