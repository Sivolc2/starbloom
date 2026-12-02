// The in-memory vault index, shared by server and client.
// Link resolution follows Obsidian: case-insensitive, ".md" optional, path suffixes allowed,
// prefer a match in the linking note's folder, then the shortest path; aliases as a last resort.
import type { IndexedNote, FileEntry, LinkRef } from "./types.ts";
import { basename } from "./parse.ts";

export interface Backlink { source: string; link: LinkRef }

export interface GraphNode {
  id: string; // path, "tag:<name>" or "unresolved:<target>"
  label: string;
  kind: "note" | "attachment" | "tag" | "unresolved";
  degree: number;
  tags: string[];
  folder: string;
}
export interface GraphEdge { source: string; target: string; kind: "link" | "embed" | "tag" | "relation"; relation?: string }

export interface GraphOptions {
  /** Only these note paths (after filtering). Default: all notes. */
  include?: Set<string>;
  showTags?: boolean;
  showAttachments?: boolean;
  showUnresolved?: boolean;
  showOrphans?: boolean;
  /** Local graph: centre path and depth (links followed in both directions). */
  center?: string;
  depth?: number;
}

const lower = (s: string) => s.toLowerCase();
const folderOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export function normalizeTarget(target: string): string {
  let t = target.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  return t;
}

/** Resolve "a/../b" and "./x" relative to a folder. Returns null if it escapes the vault. */
export function joinPath(folder: string, rel: string): string | null {
  const parts = folder ? folder.split("/") : [];
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  return parts.join("/");
}

export class VaultIndex {
  notes = new Map<string, IndexedNote>();
  files = new Map<string, FileEntry>();
  /** lower-case basename (without .md for notes) -> paths */
  private byName = new Map<string, string[]>();
  private byAlias = new Map<string, string[]>();
  private backlinkCache: Map<string, Backlink[]> | null = null;
  private resolveCache = new Map<string, string | null>();

  load(notes: IndexedNote[], files: FileEntry[]) {
    this.notes.clear(); this.files.clear();
    for (const f of files) this.files.set(f.path, f);
    for (const n of notes) this.notes.set(n.path, n);
    this.rebuildNames();
  }

  upsert(file: FileEntry, note?: IndexedNote) {
    this.files.set(file.path, file);
    if (note) this.notes.set(note.path, note); else this.notes.delete(file.path);
    this.rebuildNames();
  }

  remove(path: string) {
    this.files.delete(path);
    this.notes.delete(path);
    this.rebuildNames();
  }

  private rebuildNames() {
    this.byName.clear(); this.byAlias.clear();
    this.backlinkCache = null; this.resolveCache.clear();
    for (const path of this.files.keys()) {
      const name = lower(path.split("/").pop()!);
      push(this.byName, name, path);
      if (name.endsWith(".md")) push(this.byName, name.slice(0, -3), path);
    }
    for (const n of this.notes.values()) for (const a of n.aliases) push(this.byAlias, lower(a), n.path);
  }

  /**
   * Resolve a link target (as written, without #subpath) from a source note to a vault path.
   * Returns null when unresolved. An empty target means "this note".
   */
  resolve(target: string, fromPath: string, kind: "wiki" | "md" | "prop" = "wiki"): string | null {
    const key = kind + "\u0000" + fromPath + "\u0000" + target;
    if (this.resolveCache.has(key)) return this.resolveCache.get(key)!;
    const r = this.resolveUncached(target, fromPath, kind);
    this.resolveCache.set(key, r);
    return r;
  }

  private resolveUncached(target: string, fromPath: string, kind: string): string | null {
    if (!target) return this.files.has(fromPath) ? fromPath : null;
    const t = normalizeTarget(target);
    if (kind === "md") {
      // Markdown links are relative to the source folder first, then vault-absolute.
      const rel = joinPath(folderOf(fromPath), t);
      for (const cand of rel == null ? [] : [rel, rel + ".md"]) if (this.files.has(cand)) return cand;
      const ci = rel == null ? undefined : this.findCaseInsensitive([rel, rel + ".md"]);
      if (ci) return ci;
    }
    // Exact vault path (with or without .md). A bare name skips this so that a same-named
    // note in the linking note's own folder wins over one at the vault root.
    if (t.includes("/")) {
      for (const cand of [t, t + ".md"]) if (this.files.has(cand)) return cand;
      const exactCi = this.findCaseInsensitive([t, t + ".md"]);
      if (exactCi) return exactCi;
    }
    // Name or path-suffix match.
    const lt = lower(t);
    const name = lt.split("/").pop()!;
    const candidates = (this.byName.get(name) ?? []).filter((p) => {
      if (!lt.includes("/")) return true;
      const lp = lower(p);
      return lp.endsWith("/" + lt) || lp.endsWith("/" + lt + ".md") || lp === lt || lp === lt + ".md";
    });
    // Prefer notes over same-named attachments when the target has no extension.
    const pool = /\.[a-z0-9]{1,5}$/i.test(name) && !name.endsWith(".md") ? candidates : preferNotes(candidates);
    if (pool.length) return pickBest(pool, fromPath);
    const aliasHits = this.byAlias.get(lt);
    if (aliasHits?.length) return pickBest(aliasHits, fromPath);
    return null;
  }

  private findCaseInsensitive(cands: string[]): string | undefined {
    const want = new Set(cands.map(lower));
    for (const p of this.files.keys()) if (want.has(lower(p))) return p;
    return undefined;
  }

  /** The shortest link text that resolves uniquely to `path` from anywhere (Obsidian "shortest path when possible"). */
  linkTextFor(path: string): string {
    const isNote = path.toLowerCase().endsWith(".md");
    const full = isNote ? path.slice(0, -3) : path;
    const parts = full.split("/");
    for (let i = parts.length - 1; i >= 0; i--) {
      const suffix = parts.slice(i).join("/");
      const ln = lower(suffix.split("/").pop()!);
      const same = (this.byName.get(ln) ?? []).filter((p) => {
        const lp = lower(isNote ? p.replace(/\.md$/i, "") : p);
        return lp === lower(suffix) || lp.endsWith("/" + lower(suffix));
      });
      const sameKind = isNote ? preferNotes(same) : same;
      if (sameKind.length <= 1) return suffix;
    }
    return full;
  }

  outgoing(path: string): { link: LinkRef; resolved: string | null }[] {
    const n = this.notes.get(path);
    if (!n) return [];
    return n.links.map((link) => ({ link, resolved: this.resolve(link.target, path, link.kind) }));
  }

  private buildBacklinks() {
    const map = new Map<string, Backlink[]>();
    for (const n of this.notes.values()) {
      for (const link of n.links) {
        const r = this.resolve(link.target, n.path, link.kind);
        if (r) push(map, r, { source: n.path, link });
      }
    }
    this.backlinkCache = map;
    return map;
  }

  backlinks(path: string): Backlink[] {
    return (this.backlinkCache ?? this.buildBacklinks()).get(path) ?? [];
  }

  /** Unresolved targets -> sources that link to them. */
  unresolved(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const n of this.notes.values())
      for (const l of n.links) if (l.target && !this.resolve(l.target, n.path, l.kind)) push(out, l.target, n.path);
    return out;
  }

  /** Tag -> count, including parent tags of nested tags ("a/b" also counts toward "a"). */
  tagCounts(): Map<string, number> {
    const out = new Map<string, number>();
    for (const n of this.notes.values()) {
      const seen = new Set<string>();
      for (const t of n.tags) {
        const parts = t.split("/");
        for (let i = 1; i <= parts.length; i++) seen.add(parts.slice(0, i).join("/"));
      }
      for (const t of seen) out.set(t, (out.get(t) ?? 0) + 1);
    }
    return out;
  }

  /** True if the note has the tag or a nested child of it (case-insensitive). */
  static hasTag(note: IndexedNote, tag: string): boolean {
    const t = lower(tag.replace(/^#/, ""));
    return note.tags.some((x) => { const lx = lower(x); return lx === t || lx.startsWith(t + "/"); });
  }

  graph(opts: GraphOptions = {}): { nodes: GraphNode[]; edges: GraphEdge[] } {
    const nodes = new Map<string, GraphNode>();
    const edges: GraphEdge[] = [];
    const edgeKeys = new Set<string>();
    const include = opts.include;
    const addNode = (id: string, label: string, kind: GraphNode["kind"], tags: string[] = []) => {
      if (!nodes.has(id)) nodes.set(id, { id, label, kind, degree: 0, tags, folder: kind === "note" || kind === "attachment" ? folderOf(id) : "" });
      return nodes.get(id)!;
    };
    const addEdge = (e: GraphEdge) => {
      const k = e.source + "\u0000" + e.target + "\u0000" + e.kind + (e.relation ?? "");
      if (e.source === e.target || edgeKeys.has(k)) return;
      edgeKeys.add(k); edges.push(e);
    };
    for (const n of this.notes.values()) {
      if (include && !include.has(n.path)) continue;
      addNode(n.path, n.title, "note", n.tags);
    }
    for (const n of this.notes.values()) {
      if (include && !include.has(n.path)) continue;
      for (const l of n.links) {
        if (!l.target) continue;
        const r = this.resolve(l.target, n.path, l.kind);
        if (r) {
          const isNote = this.notes.has(r);
          if (isNote && include && !include.has(r)) continue;
          if (!isNote && !opts.showAttachments) continue;
          if (!isNote) addNode(r, r.split("/").pop()!, "attachment");
          addEdge({ source: n.path, target: r, kind: l.kind === "prop" ? "relation" : l.embed ? "embed" : "link", relation: l.relation });
        } else if (opts.showUnresolved) {
          const id = "unresolved:" + lower(l.target);
          addNode(id, l.target, "unresolved");
          addEdge({ source: n.path, target: id, kind: l.kind === "prop" ? "relation" : "link", relation: l.relation });
        }
      }
      if (opts.showTags) for (const t of n.tags) {
        addNode("tag:" + lower(t), "#" + t, "tag");
        addEdge({ source: n.path, target: "tag:" + lower(t), kind: "tag" });
      }
    }
    for (const e of edges) { nodes.get(e.source)!.degree++; nodes.get(e.target)!.degree++; }

    let keep: Set<string> | null = null;
    if (opts.center && nodes.has(opts.center)) {
      const depth = Math.max(0, opts.depth ?? 1);
      const adj = new Map<string, string[]>();
      for (const e of edges) { push(adj, e.source, e.target); push(adj, e.target, e.source); }
      keep = new Set([opts.center]);
      let frontier = [opts.center];
      for (let d = 0; d < depth; d++) {
        const next: string[] = [];
        for (const id of frontier) for (const nb of adj.get(id) ?? []) if (!keep.has(nb)) { keep.add(nb); next.push(nb); }
        frontier = next;
      }
    }
    let outNodes = [...nodes.values()].filter((n) => !keep || keep.has(n.id));
    if (opts.showOrphans === false) outNodes = outNodes.filter((n) => n.degree > 0 || n.id === opts.center);
    const ids = new Set(outNodes.map((n) => n.id));
    return { nodes: outNodes, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
  }

  /** Notes sorted by path, for stable lists. */
  allNotes(): IndexedNote[] {
    return [...this.notes.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  static basename = basename;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const arr = m.get(k);
  if (arr) arr.push(v); else m.set(k, [v]);
}

function preferNotes(paths: string[]): string[] {
  const notes = paths.filter((p) => p.toLowerCase().endsWith(".md"));
  return notes.length ? notes : paths;
}

function pickBest(paths: string[], fromPath: string): string {
  const folder = folderOf(fromPath);
  const same = paths.filter((p) => folderOf(p) === folder);
  const pool = same.length ? same : paths;
  return [...pool].sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length || a.localeCompare(b))[0];
}
