// Pure helpers for threads: dates, sections, paragraphs, sequence neighbours, merging. No DOM.
import { readFrontmatter } from "../../core/parse.ts";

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

/** No filename date and no frontmatter date: the date is only the file's creation time, which says nothing about the entry. */
export const isUndated = (d: DateInfo) => d.source === "ctime";

/**
 * Order for reading as a thread: dated entries by date (asc or desc), then every undated entry in a separate group at the
 * end (by title, whatever the order), so a note without a date never lands among the days.
 */
export function sortThread<T extends Dated>(items: T[], order: "asc" | "desc"): T[] {
  const dated = sortDated(items.filter((i) => !isUndated(i.date)), order);
  const undated = items.filter((i) => isUndated(i.date)).sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
  return [...dated, ...undated];
}

export const UNDATED_LABEL = "Undated";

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

/** `date:: 2026-11-28 · mood:: good` from a note's frontmatter ("" when it has none). */
export function propsLine(content: string): string {
  const fm = readFrontmatter(content);
  const show = (v: unknown): string => {
    if (v instanceof Date) return isNaN(+v) ? "" : v.toISOString().slice(0, 10);
    if (Array.isArray(v)) return v.map(show).filter(Boolean).join(", ");
    if (v && typeof v === "object") return JSON.stringify(v);
    return String(v ?? "").replace(/\s+/g, " ").trim();
  };
  return Object.entries(fm).map(([k, v]) => [k, show(v)]).filter(([, v]) => v !== "").map(([k, v]) => `${k}:: ${v}`).join(" · ");
}

/** A heading that is only a date ("Monday 02 November 2026", "2026-11-28", "Nov 2, 2026"): weekday/month words, digits and punctuation, nothing else. */
export function isDateHeading(text: string): boolean {
  const words = text.toLowerCase().replace(/\d+(st|nd|rd|th)?/g, " ").match(/\p{L}+/gu) ?? [];
  const known = new Set([...DAYS, ...MONTHS].flatMap((n) => [n.toLowerCase(), n.slice(0, 3).toLowerCase()]).concat(["of", "the", "sept"]));
  return /\d/.test(text) && words.every((w) => known.has(w));
}

/** Line range [from, to) of a note's editable body: below the frontmatter and below a leading H1 that just repeats the title or date; trailing blank lines excluded. */
export function bodyRange(content: string, names: string[]): { from: number; to: number } {
  const lines = content.split("\n");
  const fm = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(content);
  let from = 0;
  if (fm) for (let p = 0; p < fm[0].length; p++) if (content.charCodeAt(p) === 10) from++;
  const blank = (l: string | undefined) => l !== undefined && l.trim() === "";
  while (from < lines.length && blank(lines[from])) from++;
  const h1 = /^#[ \t]+(.*?)[ \t]*#*[ \t]*\r?$/.exec(lines[from] ?? "");
  if (h1 && (names.map(norm).filter(Boolean).includes(norm(h1[1])) || isDateHeading(h1[1]))) {
    from++;
    while (from < lines.length && blank(lines[from])) from++;
  }
  let to = lines.length;
  while (to > from && blank(lines[to - 1])) to--;
  return { from, to: Math.max(from, to) };
}

/** Names a note's own H1 may repeat: title, ISO date, long date, file name. */
export function titleNames(path: string, title: string, iso: string): string[] {
  return [title, (path.split("/").pop() ?? path).replace(/\.md$/i, ""), ...(iso ? [iso, formatDateLong(iso)] : [])];
}

const TASK_OPEN = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[ \][ \t]/;

/** Open task lines (`- [ ] ...`) outside frontmatter and code fences: 0-based line numbers. */
export function openTaskLines(content: string): number[] {
  const lines = content.split("\n");
  let i = 0;
  if (lines[0]?.trim() === "---") { const close = lines.findIndex((l, k) => k > 0 && (l.trim() === "---" || l.trim() === "...")); if (close > 0) i = close + 1; }
  const out: number[] = [];
  let fence = false;
  for (; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fence = !fence; continue; }
    if (!fence && TASK_OPEN.test(lines[i])) out.push(i);
  }
  return out;
}

/** Replace a note's open tasks by one line linking to where they went (first task's place), removing the rest. */
export function replaceOpenTasks(content: string, link: string): { content: string; count: number } {
  const at = openTaskLines(content);
  if (!at.length) return { content, count: 0 };
  const lines = content.split("\n");
  const indent = /^[ \t]*/.exec(lines[at[0]])![0];
  lines[at[0]] = `${indent}- ${at.length === 1 ? "Open task" : at.length + " open tasks"} moved to ${link}`;
  for (const l of at.slice(1).reverse()) lines.splice(l, 1);
  return { content: lines.join("\n"), count: at.length };
}

const minHeading = (body: string): number => {
  let fence = false, min = 7;
  for (const l of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6})[ \t]/.exec(l);
    if (m) min = Math.min(min, m[1].length);
  }
  return min;
};

export interface MergePart { path: string; title: string; content: string }
export interface MergePlan {
  merged: string;
  /** New content of each original: open tasks replaced by a link to the merged note, plus a "Merged into" line. */
  originals: { path: string; title: string; content: string; tasks: number }[];
  tasks: number;
}

/**
 * Plan merging notes (oldest first) into one. Each note becomes a `##` section: its frontmatter as a compact
 * `key:: value · key:: value` line, then its body with headings demoted so they nest under the section heading.
 * Open tasks live only in the merged note; the originals get a link instead.
 */
export function planMerge(name: string, parts: MergePart[]): MergePlan {
  const sections = parts.map((p) => {
    const iso = dateFromFilename(p.path) ?? dateFromFrontmatter(readFrontmatter(p.content)) ?? "";
    const { from, to } = bodyRange(p.content, titleNames(p.path, p.title, iso));
    const body = p.content.split("\n").slice(from, to).join("\n");
    const props = propsLine(p.content);
    const shift = minHeading(body) === 1 ? 2 : 1;
    return `## ${p.title}\n\n${props ? props + "\n\n" : ""}${demoteHeadings(body, shift)}\n`;
  });
  const merged = `# ${name}\n\n${sections.join("\n")}`;
  let tasks = 0;
  const originals = parts.map((p) => {
    const link = `[[${name}#${p.title.replace(/[\[\]#^|]/g, " ").replace(/\s+/g, " ").trim()}]]`;
    const r = replaceOpenTasks(p.content, link);
    tasks += r.count;
    const content = r.content.replace(/\s*$/, "\n") + `\nMerged into [[${name}]]\n`;
    return { path: p.path, title: p.title, content, tasks: r.count };
  });
  return { merged, originals, tasks };
}

export function buildMerged(name: string, parts: { title: string; content: string }[]): string {
  const sections = parts.map((p) => {
    const body = demoteHeadings(stripFirstH1(stripFrontmatterText(p.content)).replace(/\s+$/, ""), 1);
    return `## ${p.title}\n\n${body}\n`;
  });
  return `# ${name}\n\n${sections.join("\n")}`;
}

// ---- dated entries (day markers inside notes) ----

export interface EntryLike { path: string; date: string; startLine: number; endLine: number; heading: string }

/** Order used to walk entries: by date, then path, then position in the note. */
export const compareEntries = (a: EntryLike, b: EntryLike) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path) || a.startLine - b.startLine;

/** Group entries by calendar day, days ordered asc or desc; within a day entries keep the (path, line) order. */
export function groupDays<T extends EntryLike>(entries: T[], order: "asc" | "desc"): { date: string; parts: T[] }[] {
  const by = new Map<string, T[]>();
  for (const e of [...entries].sort(compareEntries)) { const a = by.get(e.date); if (a) a.push(e); else by.set(e.date, [e]); }
  const days = [...by].map(([date, parts]) => ({ date, parts }));
  return order === "desc" ? days.reverse() : days;
}

/** The entry of `path` containing 0-based `line` (the innermost start wins when ranges touch), or null. */
export function entryAt<T extends EntryLike>(entries: T[], path: string, line: number): T | null {
  let best: T | null = null;
  for (const e of entries) if (e.path === path && line >= e.startLine && line < e.endLine && (!best || e.startLine > best.startLine)) best = e;
  return best;
}

/** The previous/next entry of `cur` in date order across all notes. */
export function adjacentEntry<T extends EntryLike>(entries: T[], cur: T, dir: 1 | -1): T | null {
  const s = [...entries].sort(compareEntries);
  const i = s.findIndex((e) => e.path === cur.path && e.startLine === cur.startLine);
  return i < 0 ? null : s[i + dir] ?? null;
}

/** Previous/next calendar day that has entries, relative to a date. */
export function adjacentDay(entries: EntryLike[], date: string, dir: 1 | -1): string | null {
  const days = [...new Set(entries.map((e) => e.date))].sort();
  const c = dir === 1 ? days.find((d) => d > date) : [...days].reverse().find((d) => d < date);
  return c ?? null;
}

/** A flat vault: the folder is the vault root and it holds so many notes that "n of m in (vault root)" says nothing. */
export const isFlatVault = (folder: string, notesInFolder: number) => folder === "" && notesInFolder > 200;
