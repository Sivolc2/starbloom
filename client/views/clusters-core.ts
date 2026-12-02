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

// ---- from clusters to something durable: thread order, label all, save as note ----

type Seg = Cluster["segments"][number];

/** A cluster's blocks in reading order: oldest first, undated last, then by place in the vault. */
export function sortSegments<T extends { date?: string; path: string; startLine: number }>(segs: T[]): T[] {
  return [...segs].sort((a, b) =>
    (a.date && b.date ? (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) : a.date ? -1 : b.date ? 1 : 0)
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.startLine - b.startLine));
}

/** Every field/value pair in config.ai.labels, in config order. */
export function labelChoices(labels: Record<string, string[]> | undefined): { field: string; value: string }[] {
  const out: { field: string; value: string }[] = [];
  for (const [field, values] of Object.entries(labels ?? {})) for (const value of values ?? []) out.push({ field, value });
  return out;
}

export interface LabelTarget { path: string; blockId: string }
export interface LabelBlock { id: string; path: string; type: string; fields: Record<string, string>; text: string }

const contentLike = (b: LabelBlock) => b.type !== "code" && b.type !== "heading" && b.type !== "table";

/**
 * The blocks to label for a cluster. Passage clusters list block ids; note clusters (id `note:<path>`) expand to every
 * labellable block of that note. When `blocks` (the current blocks of the scope) are known, blocks that already carry this
 * exact field value are left out and counted in `already`.
 */
export function labelTargets(segments: Pick<Seg, "id" | "path">[], blocks: LabelBlock[] | null, field: string, value: string): { targets: LabelTarget[]; already: number } {
  const byKey = new Map((blocks ?? []).map((b) => [`${b.path}\0${b.id}`, b]));
  const has = (b: LabelBlock | undefined) => {
    if (!b) return false;
    const k = Object.keys(b.fields).find((x) => x.toLowerCase() === field.toLowerCase());
    return k !== undefined && b.fields[k].trim().toLowerCase() === value.trim().toLowerCase();
  };
  const targets: LabelTarget[] = [];
  const seen = new Set<string>();
  let already = 0;
  const add = (path: string, blockId: string, b?: LabelBlock) => {
    const key = `${path}\0${blockId}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (has(b)) already++; else targets.push({ path, blockId });
  };
  for (const s of segments) {
    if (s.id.startsWith("note:")) {
      if (!blocks) continue; // cannot expand a note without its blocks
      for (const b of blocks) if (b.path === s.path && contentLike(b)) add(b.path, b.id, b);
    } else add(s.path, s.id, byKey.get(`${s.path}\0${s.id}`));
  }
  return { targets, already };
}

export interface LabelReport { written: number; conflicts: number; failed: number; firstError?: string }

/** The server answers 409 for "block no longer exists"; api.ts only keeps the message, so recognise both. */
export const isConflictError = (e: unknown) => /\b409\b|no longer exists|note changed/i.test(e instanceof Error ? e.message : String(e));

/** Accept a label on each target, one at a time (writes to the same note must not race). 409s are counted, not fatal. */
export async function labelAll(targets: LabelTarget[], accept: (t: LabelTarget) => Promise<unknown>, onProgress?: (done: number) => void): Promise<LabelReport> {
  const r: LabelReport = { written: 0, conflicts: 0, failed: 0 };
  let done = 0;
  for (const t of targets) {
    try { await accept(t); r.written++; }
    catch (e) {
      if (isConflictError(e)) r.conflicts++;
      else { r.failed++; r.firstError ??= e instanceof Error ? e.message : String(e); }
    }
    onProgress?.(++done);
  }
  return r;
}

export function describeLabelReport(r: LabelReport, field: string, value: string, already = 0): { text: string; kind: "success" | "error" | "info" } {
  const parts = [`Labelled ${r.written} block${r.written === 1 ? "" : "s"} [${field}:: ${value}]`];
  if (already) parts.push(`${already} already had it`);
  if (r.conflicts) parts.push(`${r.conflicts} skipped because the note changed (409)`);
  if (r.failed) parts.push(`${r.failed} failed${r.firstError ? ": " + r.firstError : ""}`);
  return { text: parts.join("; "), kind: r.failed ? "error" : r.conflicts ? "info" : "success" };
}

const FILE_BAD = /[\\/:*?"<>|#^\[\]]/g;
export const clusterNotePath = (label: string, folder = "Clusters", n = 1) => {
  const stem = label.replace(FILE_BAD, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim() || "Cluster";
  return `${folder}/${stem}${n > 1 ? ` ${n}` : ""}.md`;
};

/** `[[Daily/2026-11-28#Evening reflection]]`: path without `.md`, heading text cleaned of link syntax. */
export function wikiLinkTo(path: string, heading?: string): string {
  const h = (heading ?? "").replace(/[\[\]#^|]/g, " ").replace(/\s+/g, " ").trim();
  return `[[${path.replace(/\.md$/i, "")}${h ? "#" + h : ""}]]`;
}

/** A quoted block must not turn into a live task in the new note (GTD would count it twice). */
const quoted = (text: string) => text.replace(/\s+$/, "").split("\n")
  .map((l) => "> " + l.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[[^\]]\]\s+/, "$1")).join("\n");

/** Markdown for "Save as note": heading, top terms, then each block as a quote with a link back and its date, oldest first. */
export function buildClusterNote(c: Cluster, texts: Map<string, string>, today: string): string {
  const segs = sortSegments(c.segments);
  const out = [`# ${c.label}`, ""];
  if (c.terms.length) out.push(`Top terms: ${c.terms.join(", ")}`, "");
  out.push(`${segs.length} block${segs.length === 1 ? "" : "s"} gathered on ${today}.`, "");
  for (const s of segs) {
    const text = texts.get(`${s.path}\0${s.id}`) ?? s.preview;
    out.push(quoted(text), ">", `> ${wikiLinkTo(s.path, s.heading)} · ${s.date ?? "undated"}`, "");
  }
  return out.join("\n");
}
