// Pure helpers for threads: dates, sections, paragraphs, sequence neighbours. No DOM.

export interface DateInfo { iso: string; ms: number; source: "filename" | "frontmatter" | "ctime" }

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Build a regex from a daily-note format (tokens YYYY MM DD ddd) matching a file's basename. */
export function dailyFormatRegex(format: string): RegExp {
  let re = "";
  let order: string[] = [];
  const tokens = /YYYY|MM|DD|ddd/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = tokens.exec(format))) {
    re += esc(format.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[0] === "YYYY") { re += "(\\d{4})"; order.push("Y"); }
    else if (m[0] === "MM") { re += "(\\d{2})"; order.push("M"); }
    else if (m[0] === "DD") { re += "(\\d{2})"; order.push("D"); }
    else re += "[A-Za-z]{3}";
  }
  re += esc(format.slice(last));
  const rx = new RegExp("^" + re + "$");
  (rx as any).order = order;
  return rx;
}

export function isoToMs(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

function validIso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** ISO date from a daily-note file name per the configured format, or null. */
export function dateFromFilename(path: string, format = "YYYY-MM-DD"): string | null {
  const base = (path.split("/").pop() ?? path).replace(/\.md$/i, "");
  const rx = dailyFormatRegex(format);
  const m = rx.exec(base);
  if (!m) return null;
  const order: string[] = (rx as any).order;
  let y = 0, mo = 0, d = 0;
  order.forEach((o, i) => { const v = Number(m[i + 1]); if (o === "Y") y = v; else if (o === "M") mo = v; else d = v; });
  return validIso(y, mo, d);
}

export function dateFromFrontmatter(fm: Record<string, unknown>): string | null {
  const v = fm.date ?? fm.created;
  if (v instanceof Date && !isNaN(+v)) return v.toISOString().slice(0, 10);
  if (typeof v === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
    if (m) return validIso(+m[1], +m[2], +m[3]);
  }
  return null;
}

export function dateOf(note: { path: string; frontmatter: Record<string, unknown>; ctime: number }, format = "YYYY-MM-DD"): DateInfo {
  const f = dateFromFilename(note.path, format);
  if (f) return { iso: f, ms: isoToMs(f), source: "filename" };
  const fm = dateFromFrontmatter(note.frontmatter);
  if (fm) return { iso: fm, ms: isoToMs(fm), source: "frontmatter" };
  const iso = new Date(note.ctime || 0).toISOString().slice(0, 10);
  return { iso, ms: note.ctime || 0, source: "ctime" };
}

export function formatDateLong(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[dow]} ${d} ${MONTHS[m - 1]} ${y}`;
}
export const monthLabel = (iso: string) => `${MONTHS[+iso.slice(5, 7) - 1].slice(0, 3)} ${iso.slice(0, 4)}`;

/** Monday-based week key: ISO date of the Monday of that date's week. */
export function weekKey(iso: string): string {
  const ms = isoToMs(iso);
  const dow = (new Date(ms).getUTCDay() + 6) % 7;
  return new Date(ms - dow * 86400000).toISOString().slice(0, 10);
}

export interface Dated { path: string; date: DateInfo; title: string }

export function sortDated<T extends Dated>(items: T[], order: "asc" | "desc"): T[] {
  const s = [...items].sort((a, b) => a.date.ms - b.date.ms || a.path.localeCompare(b.path));
  return order === "desc" ? s.reverse() : s;
}

// ---- sections ----

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export interface SectionRange { heading: string; level: number; startLine: number; endLine: number }

/** Find the first heading whose text equals `name` (case/punctuation-insensitive) and its extent
 *  (until the next heading of the same or higher level). endLine is exclusive. */
export function findSection(headings: { level: number; text: string; line: number }[], name: string, totalLines: number): SectionRange | null {
  const want = norm(name);
  const i = headings.findIndex((h) => norm(h.text) === want);
  if (i < 0) return null;
  const h = headings[i];
  let end = totalLines;
  for (let j = i + 1; j < headings.length; j++) if (headings[j].level <= h.level) { end = headings[j].line; break; }
  return { heading: h.text, level: h.level, startLine: h.line, endLine: end };
}

/** Heading names with the number of notes containing each, most common first. */
export function sectionCounts(notes: { headings: { text: string }[] }[]): { name: string; count: number }[] {
  const m = new Map<string, { name: string; count: number }>();
  for (const n of notes) {
    const seen = new Set<string>();
    for (const h of n.headings) {
      const k = norm(h.text);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const e = m.get(k);
      if (e) e.count++; else m.set(k, { name: h.text, count: 1 });
    }
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Text of lines [start, end) with trailing blank lines trimmed. */
export function sliceLines(content: string, start: number, end: number): string {
  return content.split("\n").slice(start, end).join("\n").replace(/\s+$/, "");
}

// ---- paragraphs ----

export interface Para { text: string; startLine: number; endLine: number }

/** Paragraphs (blank-line separated, fenced code kept whole, frontmatter skipped). endLine exclusive. */
export function paragraphs(content: string): Para[] {
  const lines = content.split("\n");
  let i = 0;
  if (lines[0]?.trim() === "---") {
    const close = lines.findIndex((l, k) => k > 0 && (l.trim() === "---" || l.trim() === "..."));
    if (close > 0) i = close + 1;
  }
  const out: Para[] = [];
  let cur: string[] = [], start = 0, fence = false;
  const flush = (end: number) => { if (cur.length) out.push({ text: cur.join("\n"), startLine: start, endLine: end }); cur = []; };
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (!fence && l.trim() === "") { flush(i); continue; }
    if (!cur.length) start = i;
    cur.push(l);
  }
  flush(lines.length);
  return out;
}

export function tagRegex(tag: string): RegExp {
  const t = tag.replace(/^#/, "");
  return new RegExp("(^|[\\s(\\[{,;])#" + esc(t) + "(?![\\p{L}\\p{N}_\\-])", "iu");
}

/** Paragraphs containing `#tag` (or nested #tag/x), skipping heading-only paragraphs. */
export function paragraphsWithTag(content: string, tag: string): Para[] {
  const rx = tagRegex(tag);
  return paragraphs(content).filter((p) => rx.test(p.text));
}

export function paragraphsWithTerm(content: string, term: string): Para[] {
  const t = term.toLowerCase();
  return paragraphs(content).filter((p) => p.text.toLowerCase().includes(t));
}

// ---- sequence ----

export function neighbours<T>(seq: T[], isCurrent: (t: T) => boolean): { prev: T | null; next: T | null; index: number; count: number } {
  const i = seq.findIndex(isCurrent);
  if (i < 0) return { prev: null, next: null, index: -1, count: seq.length };
  return { prev: seq[i - 1] ?? null, next: seq[i + 1] ?? null, index: i, count: seq.length };
}

/** Parse the `key: value` lines of ```thread / ```graph blocks. Repeated keys are collected (`color`). */
export function parseKeyLines(src: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const raw of src.split("\n")) {
    const m = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    (out[m[1].toLowerCase()] ??= []).push(m[2]);
  }
  return out;
}

export function slugTitle(s: string): string { return s.replace(/[\\/:*?"<>|#^\[\]]/g, "-").trim(); }

// ---- merging ----

export function stripFrontmatterText(src: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(src);
  return m ? src.slice(m[0].length) : src;
}

/** Remove a leading `# Title` line (and following blank lines). */
export function stripFirstH1(body: string): string {
  return body.replace(/^\s*#[ \t]+[^\n]*\n?\s*/, "");
}

/** Shift every ATX heading down by `by` levels (max 6), leaving fenced code alone. */
export function demoteHeadings(body: string, by: number): string {
  let fence = false;
  return body.split("\n").map((l) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return l;
    const m = /^(#{1,6})([ \t].*)$/.exec(l);
    return m ? "#".repeat(Math.min(6, m[1].length + by)) + m[2] : l;
  }).join("\n");
}

export function buildMerged(name: string, parts: { title: string; content: string }[]): string {
  const sections = parts.map((p) => {
    const body = demoteHeadings(stripFirstH1(stripFrontmatterText(p.content)).replace(/\s+$/, ""), 1);
    return `## ${p.title}\n\n${body}\n`;
  });
  return `# ${name}\n\n${sections.join("\n")}`;
}
