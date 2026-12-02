// Split a note into Blocks: the unit for labels, clustering, retrieval and threads.
// Pure and shared by server and client. A block is a lens over the Markdown; nothing here rewrites text
// except the two explicit helpers at the bottom (addFieldToBlock / removeFieldFromBlock).
import type { Block, NoteMeta } from "./types.ts";
import { splitFrontmatter, readFrontmatter, maskCode, TAG_RE, basename } from "./parse.ts";

const ANCHOR_RE = /(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*\r?$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*(?:#+[ \t]*)?\r?$/;
const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*\r?$/;
const LIST_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const QUOTE_RE = /^ {0,3}>/;
const TABLE_SEP_RE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*\r?$/;
const BRACKET_FIELD_RE = /[\[(]([\p{L}_][\p{L}\p{N}_ \-]{0,40}?)::[ \t]*([^\])\n]{0,500})[\])]/gu;
const OWN_FIELD_RE = /^[ \t]*(?:[-*+][ \t]+)?([\p{L}_][\p{L}\p{N}_\-]{0,40})::(?:[ \t]+(.*)|[ \t]*)$/u;

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === " ") n++;
    else if (ch === "\t") n += 4;
    else break;
  }
  return n;
}

const isBlank = (l: string) => l.trim() === "";

/** FNV-1a (32-bit) over UTF-16 code units, as base-36. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, "0");
}

/** Text used for identity: ignores markup, labels, tags, task state and anchors so labelling a block never changes its id. */
export function normalizeForId(text: string): string {
  const raw = text.toLowerCase().replace(/\s+/g, " ").trim();
  let t = text
    .replace(/(?:^|\s)\^[A-Za-z0-9-]+[ \t]*$/m, " ")
    .replace(BRACKET_FIELD_RE, " ")
    .replace(/^[ \t]*[\p{L}_][\p{L}\p{N}_\-]{0,40}::[ \t].*$/gmu, " ")
    .replace(TAG_RE, "$1")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?/gm, "")
    .replace(/^[ \t]*>+[ \t]?/gm, "")
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, "")
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!t) t = raw;
  return t;
}

/** Markdown-free text for tokenising/embedding. Inline fields are removed so labels never leak into features. */
export function plainText(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/(?:^|\s)\^[A-Za-z0-9-]+[ \t]*$/gm, " ")
    .replace(BRACKET_FIELD_RE, " ")
    .replace(/^[ \t]*(?:[-*+][ \t]+)?[\p{L}_][\p{L}\p{N}_\-]{0,40}::(?:[ \t].*)?$/gmu, " ")
    .replace(/!?\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (_m, target: string, sub: string | undefined, alias: string | undefined) => alias || [target, sub].filter(Boolean).join(" "))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/^[ \t]*>+[ \t]?(?:\[![\w-]+\][+-]?[ \t]*)?/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?/gm, "")
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, "")
    .replace(/[|*_~=`#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseDateFrom(s: string): string | undefined {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso && +iso[2] >= 1 && +iso[2] <= 12 && +iso[3] >= 1 && +iso[3] <= 31) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const names = MONTHS.join("|");
  const dmy = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${names})\\s+(\\d{4})\\b`, "i").exec(s);
  if (dmy) return mk(+dmy[3], MONTHS.indexOf(dmy[2].toLowerCase()) + 1, +dmy[1]);
  const mdy = new RegExp(`\\b(${names})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "i").exec(s);
  if (mdy) return mk(+mdy[3], MONTHS.indexOf(mdy[1].toLowerCase()) + 1, +mdy[2]);
  return undefined;
}

function mk(y: number, m: number, d: number): string | undefined {
  if (m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function frontmatterDate(fm: Record<string, unknown>): string | undefined {
  const v = fm.date ?? fm.created;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "string") return parseDateFrom(v);
  return undefined;
}

function extractLabels(masked: string): { tags: string[]; fields: Record<string, string> } {
  const tags = new Set<string>();
  const fields: Record<string, string> = {};
  let m: RegExpExecArray | null;
  const tagRe = new RegExp(TAG_RE.source, "gu");
  while ((m = tagRe.exec(masked))) tags.add(m[2].replace(/\/+$/, ""));
  for (const line of masked.split("\n")) {
    const own = OWN_FIELD_RE.exec(line);
    if (own) {
      if (!(own[1] in fields)) fields[own[1]] = (own[2] ?? "").trim();
    }
    const inl = new RegExp(BRACKET_FIELD_RE.source, "gu");
    while ((m = inl.exec(line))) {
      const key = m[1].trim();
      if (!(key in fields)) fields[key] = m[2].trim();
    }
  }
  return { tags: [...tags], fields };
}

interface Raw {
  type: Block["type"];
  start: number;
  end: number; // exclusive
  headings: string[];
  anchor?: string;
}

/** Scan body lines into raw blocks (no ids yet). */
function scan(lines: string[], first: number): Raw[] {
  const out: Raw[] = [];
  const stack: { level: number; text: string }[] = [];
  const trail = () => stack.map((s) => s.text);
  const n = lines.length;
  let i = first;

  const startsBlock = (idx: number): boolean => {
    const l = lines[idx];
    return FENCE_RE.test(l) || HEADING_RE.test(l) || HR_RE.test(l) || QUOTE_RE.test(l) || LIST_RE.test(l) || /^[ \t]*\|/.test(l);
  };

  while (i < n) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const ch = fence[1][0], len = fence[1].length;
      let j = i + 1;
      while (j < n) {
        const m = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(lines[j]);
        if (m && m[1][0] === ch && m[1].length >= len) break;
        j++;
      }
      const end = Math.min(j + 1, n);
      out.push({ type: "code", start: i, end, headings: trail() });
      i = end;
      continue;
    }

    const h = HEADING_RE.exec(line);
    if (h) {
      const level = h[1].length;
      const text = h[2].replace(/(?:^|\s)\^[A-Za-z0-9-]+$/, "").trim();
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, text });
      out.push({ type: "heading", start: i, end: i + 1, headings: trail() });
      i++;
      continue;
    }

    if (HR_RE.test(line)) { i++; continue; }

    if (QUOTE_RE.test(line)) {
      let j = i + 1;
      while (j < n && QUOTE_RE.test(lines[j])) j++;
      const callout = /^ {0,3}>[ \t]*\[![\w-]+\]/.test(line);
      out.push({ type: callout ? "callout" : "quote", start: i, end: j, headings: trail() });
      i = j;
      continue;
    }

    const li = LIST_RE.exec(line);
    if (li) {
      const base = indentOf(li[1]);
      let j = i + 1;
      while (j < n) {
        const l = lines[j];
        if (isBlank(l)) {
          let k = j;
          while (k < n && isBlank(lines[k])) k++;
          if (k < n && indentOf(lines[k]) > base) { j = k; continue; }
          break;
        }
        const ind = indentOf(l);
        if (ind > base) { j++; continue; }
        // same or shallower level: a new item or a block ends it; a plain line right after is lazy continuation
        if (LIST_RE.test(l) || startsBlock(j)) break;
        j++;
      }
      let end = j;
      while (end > i + 1 && isBlank(lines[end - 1])) end--;
      const task = /^\[.\][ \t]/.test(li[3]);
      out.push({ type: task ? "task" : "list", start: i, end, headings: trail() });
      i = end;
      continue;
    }

    const isTableStart = /^[ \t]*\|/.test(line) || (line.includes("|") && i + 1 < n && TABLE_SEP_RE.test(lines[i + 1]) && lines[i + 1].includes("-") && lines[i + 1].includes("|"));
    if (isTableStart) {
      let j = i + 1;
      while (j < n && !isBlank(lines[j]) && lines[j].includes("|")) j++;
      out.push({ type: "table", start: i, end: j, headings: trail() });
      i = j;
      continue;
    }

    // paragraph
    let j = i + 1;
    while (j < n && !isBlank(lines[j]) && !startsBlock(j)) j++;
    out.push({ type: "paragraph", start: i, end: j, headings: trail() });
    i = j;
  }
  return out;
}

export function splitBlocks(path: string, src: string, meta?: NoteMeta): Block[] {
  const { bodyStart } = splitFrontmatter(src);
  let first = 0;
  for (let p = 0; p < bodyStart; p++) if (src.charCodeAt(p) === 10) first++;
  const lines = src.split("\n");
  const raws = scan(lines, first);

  // An anchor alone on a line after a block (Obsidian style) belongs to the previous block.
  const merged: Raw[] = [];
  for (const r of raws) {
    if (r.type === "paragraph" && r.end - r.start === 1) {
      const m = /^[ \t]*\^([A-Za-z0-9-]+)[ \t]*\r?$/.exec(lines[r.start]);
      const prev = merged[merged.length - 1];
      if (m && prev && !prev.anchor) { prev.anchor = m[1]; continue; }
    }
    merged.push(r);
  }

  const fm = meta?.frontmatter ?? readFrontmatter(src);
  const fmDate = frontmatterDate(fm);
  const name = basename(path);
  const fileDate = /^\d{4}-\d{2}-\d{2}$/.test(name) ? parseDateFrom(name) : undefined;

  const seen = new Map<string, number>();
  const blocks: Block[] = [];
  for (const r of merged) {
    const text = lines.slice(r.start, r.end).join("\n").replace(/\s+$/, "");
    const anchor = r.anchor ?? ANCHOR_RE.exec(lines[r.end - 1] ?? "")?.[1];
    const masked = r.type === "code" ? "" : maskCode(text);
    const { tags, fields } = extractLabels(masked);

    let base: string;
    if (anchor) base = anchor;
    else base = "h:" + fnv1a(normalizeForId(text));
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const id = count === 1 ? base : `${base}~${count}`;

    let date = fileDate ?? fmDate;
    if (!date) {
      for (let k = r.headings.length - 1; k >= 0 && !date; k--) date = parseDateFrom(r.headings[k]);
    }

    const block: Block = { id, path, type: r.type, headings: r.headings, startLine: r.start, endLine: r.end, text, tags, fields };
    if (anchor) block.anchor = anchor;
    if (date) block.date = date;
    blocks.push(block);
  }
  return blocks;
}

/** Blocks a classifier or retriever should look at: not code or headings, and long enough to carry meaning. */
export function isContentBlock(b: Block): boolean {
  if (b.type === "code" || b.type === "heading") return false;
  return plainText(b.text).split(/\s+/).filter((w) => w.length > 1).length >= 3;
}

// ---- label editing (pure string transforms) ----

export function validField(field: string): boolean {
  return /^[\p{L}_][\p{L}\p{N}_ \-]{0,40}$/u.test(field) && !field.includes("::");
}
export function validValue(value: string): boolean {
  return value.trim() !== "" && value.length <= 120 && !/[\]\)\n\r]/.test(value) && !value.includes("::");
}

/** Append ` [field:: value]` to the block's last line (before a trailing ^anchor). Replaces an existing value of that field. */
export function addFieldToBlock(src: string, block: Block, field: string, value: string): string {
  if (block.type === "code" || block.type === "table") throw new Error(`cannot label a ${block.type} block`);
  if (block.fields[field] !== undefined) {
    const cleared = removeFieldFromBlock(src, block, field);
    if (cleared != null) src = cleared;
  }
  const lines = src.split("\n");
  // after removal the block's line range is unchanged (we only edit within lines)
  let idx = block.endLine - 1;
  // inline field on its own removed line may leave an empty line; find last non-blank line of the block
  while (idx > block.startLine && isBlank(lines[idx])) idx--;
  const line = lines[idx];
  const label = ` [${field}:: ${value.trim()}]`;
  const cr = line.endsWith("\r") ? "\r" : "";
  let body = cr ? line.slice(0, -1) : line;
  const a = /([ \t]+\^[A-Za-z0-9-]+)[ \t]*$/.exec(body);
  if (a) body = body.slice(0, a.index).replace(/[ \t]+$/, "") + label + a[1];
  else body = body.replace(/[ \t]+$/, "") + label;
  lines[idx] = body + cr;
  return lines.join("\n");
}

/** Remove inline `[field:: value]` / `(field:: value)` (any value if value is omitted) within the block. Returns null if nothing matched. */
export function removeFieldFromBlock(src: string, block: Block, field: string, value?: string): string | null {
  const lines = src.split("\n");
  let changed = false;
  const want = value?.trim().toLowerCase();
  let end = block.endLine;
  for (let i = block.startLine; i < end && i < lines.length; i++) {
    const before = lines[i];
    const re = new RegExp(BRACKET_FIELD_RE.source, "gu");
    let out = before.replace(re, (all, k: string, v: string) => {
      if (k.trim().toLowerCase() !== field.toLowerCase()) return all;
      if (want !== undefined && want !== "" && v.trim().toLowerCase() !== want) return all;
      return "";
    });
    if (out !== before) out = out.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+(\r?)$/, "$1").replace(/[ \t]+(\^[A-Za-z0-9-]+)(\r?)$/, " $1$2");
    else {
      const own = OWN_FIELD_RE.exec(before.replace(/\r$/, ""));
      if (own && own[1].toLowerCase() === field.toLowerCase() && (want === undefined || want === "" || (own[2] ?? "").trim().toLowerCase() === want)) {
        out = "";
        lines.splice(i, 1);
        changed = true;
        i--;
        end--;
        continue;
      }
    }
    if (out !== before) { lines[i] = out; changed = true; }
  }
  return changed ? lines.join("\n") : null;
}
