// Pure helpers for the graph view: block parsing, colour groups, spatial hit-testing, adjacency.
import { parseKeyLines } from "./thread-core.ts";

export interface ColorGroup { query: string; color: string }

export interface GraphState {
  query?: string;
  center?: string;
  depth?: number;
  showTags?: boolean;
  showOrphans?: boolean;
  showUnresolved?: boolean;
  showAttachments?: boolean;
  colorGroups?: ColorGroup[];
}

/** "tag:project = #e8462a" -> {query, color}. The colour is the text after the last '='. */
export function parseColorGroup(s: string): ColorGroup | null {
  const i = s.lastIndexOf("=");
  if (i < 0) return null;
  const query = s.slice(0, i).trim();
  const color = s.slice(i + 1).trim();
  if (!query || !/^(#[0-9a-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([^)]*\))$/i.test(color)) return null;
  return { query, color };
}

const bool = (v: string | undefined) => (v == null ? undefined : /^(true|yes|on|1)$/i.test(v.trim()));

/** Parse the body of a ```graph block. `center: this` is returned as the literal "this". */
export function parseGraphBlock(src: string): { state: GraphState; height: number } {
  const k = parseKeyLines(src);
  const first = (n: string) => k[n]?.[0];
  const state: GraphState = {};
  if (first("from") !== undefined) state.query = first("from");
  const c = first("center");
  if (c) state.center = c.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
  const d = Number(first("depth"));
  if (Number.isFinite(d) && first("depth") !== undefined) state.depth = Math.max(0, Math.min(6, Math.round(d)));
  const tags = bool(first("tags")); if (tags !== undefined) state.showTags = tags;
  const orph = bool(first("orphans")); if (orph !== undefined) state.showOrphans = orph;
  const unres = bool(first("unresolved")); if (unres !== undefined) state.showUnresolved = unres;
  const att = bool(first("attachments")); if (att !== undefined) state.showAttachments = att;
  const groups = (k.color ?? []).map(parseColorGroup).filter((g): g is ColorGroup => !!g);
  if (groups.length) state.colorGroups = groups;
  const h = Number(first("height"));
  return { state, height: Number.isFinite(h) && h >= 120 ? Math.min(h, 1200) : 300 };
}

export function adjacency(edges: { source: string; target: string }[]): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  const add = (a: string, b: string) => { let s = m.get(a); if (!s) m.set(a, (s = new Set())); s.add(b); };
  for (const e of edges) { add(e.source, e.target); add(e.target, e.source); }
  return m;
}

/** Node radius from degree (sqrt scale, clamped). */
export const radiusFor = (degree: number) => 3 + Math.min(11, Math.sqrt(degree) * 1.8);

/** Uniform-grid spatial index: O(1)-ish nearest-node lookup, rebuilt cheaply after each tick. */
export class SpatialIndex<T extends { x?: number; y?: number }> {
  private cells = new Map<number, T[]>();
  private cell: number;
  constructor(cell = 40) { this.cell = cell; }
  private key(cx: number, cy: number) { return (cx + 32768) * 65536 + (cy + 32768); }
  build(items: T[]) {
    this.cells.clear();
    for (const it of items) {
      const cx = Math.floor((it.x ?? 0) / this.cell), cy = Math.floor((it.y ?? 0) / this.cell);
      const k = this.key(cx, cy);
      const arr = this.cells.get(k);
      if (arr) arr.push(it); else this.cells.set(k, [it]);
    }
  }
  /** Closest item within `radiusOf(item)` of (x, y); later (drawn on top) items win ties. */
  find(x: number, y: number, radiusOf: (t: T) => number, maxR = 20): T | null {
    const r = Math.ceil(maxR / this.cell);
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell);
    let best: T | null = null, bestD = Infinity;
    for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
      const arr = this.cells.get(this.key(i, j));
      if (!arr) continue;
      for (const it of arr) {
        const dx = (it.x ?? 0) - x, dy = (it.y ?? 0) - y;
        const d = Math.hypot(dx, dy);
        if (d <= radiusOf(it) && d <= bestD) { best = it; bestD = d; }
      }
    }
    return best;
  }
}
