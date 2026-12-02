// Pure helpers for the clusters/blocks views (no DOM), so they can be unit-tested.
import type { Cluster } from "../../core/types.ts";

export interface BlocksSpec { query: string; fields: Record<string, string>; limit: number; sort: "date-desc" | "date-asc" | "path" }

/** Parse the body of a ```blocks code block. `from:` is a search query; `limit:`/`sort:` are options; any other `key: value` filters on that inline field. */
export function parseBlocksSource(src: string): BlocksSpec {
  const spec: BlocksSpec = { query: "", fields: {}, limit: 50, sort: "date-desc" };
  const extra: string[] = [];
  for (const raw of src.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("#")) continue;
    const m = /^([^\s:][^:]*?)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    const value = m[2].trim();
    if (key === "from") spec.query = /^[^\s:]+\/$/.test(value) ? `path:${value}` : value;
    else if (key === "limit") { const n = Number.parseInt(value, 10); if (n > 0) spec.limit = Math.min(n, 500); }
    else if (key === "sort") {
      const v = value.toLowerCase();
      spec.sort = v.startsWith("path") ? "path" : v.includes("asc") && !v.includes("desc") ? "date-asc" : "date-desc";
    } else if (key === "tag" || key === "tags") spec.fields.tag = value.replace(/^#/, "");
    else if (key === "where" || key === "query") extra.push(value);
    else spec.fields[m[1].trim()] = value;
  }
  if (extra.length) spec.query = [spec.query, ...extra].filter(Boolean).join(" ");
  return spec;
}

export interface Sortable { path: string; startLine: number; date?: string }

export function sortBlocks<T extends Sortable>(list: T[], how: BlocksSpec["sort"]): T[] {
  const out = [...list];
  const byPos = (a: T, b: T) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.startLine - b.startLine);
  if (how === "path") return out.sort(byPos);
  const dir = how === "date-asc" ? 1 : -1;
  return out.sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return a.date < b.date ? -dir : dir;
    if (!a.date !== !b.date) return a.date ? -1 : 1; // undated last
    return byPos(a, b);
  });
}

const dayNum = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;

export interface Spark { counts: number[]; min?: string; max?: string }

/** Histogram of dates into `buckets` equal time slices between min and max (shared across clusters so sparklines are comparable). */
export function sparkline(dates: (string | undefined)[], range: { min: string; max: string } | null, buckets = 24): Spark {
  const counts = new Array(buckets).fill(0);
  if (!range) return { counts };
  const a = dayNum(range.min), b = dayNum(range.max);
  const span = Math.max(1, b - a);
  for (const d of dates) {
    if (!d) continue;
    const i = Math.min(buckets - 1, Math.max(0, Math.floor(((dayNum(d) - a) / span) * buckets)));
    counts[i]++;
  }
  return { counts, min: range.min, max: range.max };
}

export function dateRange(clusters: Cluster[]): { min: string; max: string } | null {
  let min = "", max = "";
  for (const c of clusters) for (const s of c.segments) {
    if (!s.date) continue;
    if (!min || s.date < min) min = s.date;
    if (!max || s.date > max) max = s.date;
  }
  return min ? { min, max } : null;
}

export function noteName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}
