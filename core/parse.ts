// Parse one Markdown note into the metadata the index needs.
// Pure and dependency-light so it runs in both the server and the browser.
import { parse as parseYaml } from "yaml";

export interface LinkRef {
  /** Raw target as written, e.g. "Folder/Note" or "image.png" (no #heading). */
  target: string;
  /** "#Heading" or "#^block" part, without the leading '#'. */
  subpath: string;
  /** Display text ([[a|alias]] or [alias](a.md)). */
  display: string;
  embed: boolean;
  /** "wiki" for [[...]], "md" for [..](..), "prop" for a frontmatter value. */
  kind: "wiki" | "md" | "prop";
  /** For kind "prop": the property name, which becomes a typed relation. */
  relation?: string;
  line: number;
  /** Character offsets of the whole link in the source (not set for "prop"). */
  from: number;
  to: number;
}

export interface Heading { level: number; text: string; line: number }
export interface Task { text: string; done: boolean; line: number; status: string }
/** Dataview-style inline field: `key:: value` on its own line, or `[key:: value]` / `(key:: value)` inline. */
export interface InlineField { key: string; value: string; line: number }

export interface NoteMeta {
  path: string;
  title: string;
  aliases: string[];
  tags: string[];
  links: LinkRef[];
  headings: Heading[];
  tasks: Task[];
  blocks: string[];
  fields: InlineField[];
  frontmatter: Record<string, unknown>;
  /** Number of characters before the body (0 when there is no frontmatter). */
  bodyStart: number;
  words: number;
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export function splitFrontmatter(src: string): { yaml: string | null; bodyStart: number } {
  const m = FM_RE.exec(src);
  if (!m) return { yaml: null, bodyStart: 0 };
  return { yaml: m[1], bodyStart: m[0].length };
}

export function readFrontmatter(src: string): Record<string, unknown> {
  const { yaml } = splitFrontmatter(src);
  if (yaml == null) return {};
  try {
    const v = parseYaml(yaml);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function basename(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.md$/i, "");
}

/** Mask fenced code, inline code, math and HTML comments with spaces, keeping offsets. */
export function maskCode(src: string): string {
  const out = src.split("");
  const blank = (a: number, b: number) => {
    for (let i = a; i < b; i++) if (out[i] !== "\n") out[i] = " ";
  };
  // fenced code blocks
  const fence = /^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1?\2[ \t]*$|(?![\s\S]))/gm;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(src))) blank(m.index, m.index + m[0].length);
  // inline code: a run of N backticks closes at the next run of exactly N (CommonMark), found in linear time
  const masked1 = out.join("");
  const runs: { at: number; len: number }[] = [];
  for (let i = 0; i < masked1.length;) {
    if (masked1.charCodeAt(i) !== 96) { i++; continue; }
    let j = i;
    while (masked1.charCodeAt(j) === 96) j++;
    runs.push({ at: i, len: j - i });
    i = j;
  }
  const byLen = new Map<number, number[]>();
  runs.forEach((r, k) => { const l = byLen.get(r.len); if (l) l.push(k); else byLen.set(r.len, [k]); });
  const ptr = new Map<number, number>();
  for (let k = 0; k < runs.length; k++) {
    const list = byLen.get(runs[k].len)!;
    let p = ptr.get(runs[k].len) ?? 0;
    while (p < list.length && list[p] <= k) p++;
    ptr.set(runs[k].len, p);
    if (p >= list.length) continue;
    const close = runs[list[p]];
    blank(runs[k].at, close.at + close.len);
    k = list[p];
  }
  // display math and comments: leftmost opener wins; a delimiter with no closer left can never match again
  const masked2 = out.join("");
  const kinds = [{ open: "$$", close: "$$" }, { open: "%%", close: "%%" }, { open: "<!--", close: "-->" }];
  const next = kinds.map(() => -1);
  const dead = kinds.map(() => false);
  let pos = 0;
  for (;;) {
    let best = -1, at = Infinity;
    for (let k = 0; k < kinds.length; k++) {
      if (dead[k]) continue;
      if (next[k] < pos) { next[k] = masked2.indexOf(kinds[k].open, pos); if (next[k] < 0) { dead[k] = true; continue; } }
      if (next[k] < at) { at = next[k]; best = k; }
    }
    if (best < 0) break;
    const k = kinds[best];
    const end = masked2.indexOf(k.close, at + k.open.length);
    if (end < 0) { dead[best] = true; continue; }
    blank(at, end + k.close.length);
    pos = end + k.close.length;
  }
  return out.join("");
}

export const WIKILINK_RE = /(!?)\[\[([^\[\]\n]*?)\]\]/g;
const MDLINK_RE = /(!?)\[((?:[^\[\]\n]|\[[^\[\]\n]*\])*)\]\(\s*(<[^>\n]{1,1000}>|[^)\s]{1,1000})(?:\s+"[^"\n]{0,500}")?\s*\)/g;
// A tag needs a non-digit char, may nest with '/', and must not follow a word char.
export const TAG_RE = /(^|[\s(\[{,;])#((?=[\p{L}\p{N}_\-/]*[\p{L}_\-])[\p{L}\p{N}_\-/]+)/gu;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.\-]*:/i;

export function splitWikiInner(inner: string): { target: string; subpath: string; display: string } {
  let display = "";
  const bar = inner.indexOf("|");
  if (bar >= 0) {
    display = inner.slice(bar + 1);
    inner = inner.slice(0, bar);
  }
  let subpath = "";
  const hash = inner.indexOf("#");
  if (hash >= 0) {
    subpath = inner.slice(hash + 1);
    inner = inner.slice(0, hash);
  }
  return { target: inner.trim(), subpath: subpath.trim(), display: display.trim() };
}

function lineAt(lineStarts: number[], pos: number): number {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function asList(v: unknown): unknown[] {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

function normTag(t: string): string {
  return t.replace(/^#/, "").trim();
}

export function parseNote(path: string, src: string): NoteMeta {
  const { yaml, bodyStart } = splitFrontmatter(src);
  let frontmatter: Record<string, unknown> = {};
  if (yaml != null) {
    try {
      const v = parseYaml(yaml);
      if (v && typeof v === "object" && !Array.isArray(v)) frontmatter = v as Record<string, unknown>;
    } catch {
      /* invalid YAML: keep empty properties, body still parses */
    }
  }
  const masked = maskCode(src);
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);

  const links: LinkRef[] = [];
  const body = masked.slice(bodyStart);
  const off = bodyStart;
  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(body))) {
    const { target, subpath, display } = splitWikiInner(m[2]);
    if (!target && !subpath) continue;
    links.push({ target, subpath, display, embed: m[1] === "!", kind: "wiki",
      line: lineAt(lineStarts, m.index + off), from: m.index + off, to: m.index + off + m[0].length });
  }
  MDLINK_RE.lastIndex = 0;
  while ((m = MDLINK_RE.exec(body))) {
    let raw = m[3];
    if (raw.startsWith("<")) raw = raw.slice(1, -1);
    if (URL_SCHEME_RE.test(raw) || raw.startsWith("#") && raw.length < 2) continue;
    // Split on the literal "#" first: an encoded %23 is part of the file name, not a heading anchor.
    const decode = (x: string) => { try { return decodeURIComponent(x); } catch { return x; } };
    const hash = raw.indexOf("#");
    const target = decode(hash >= 0 ? raw.slice(0, hash) : raw);
    const subpath = hash >= 0 ? decode(raw.slice(hash + 1)) : "";
    if (!target && !subpath) continue;
    links.push({ target, subpath, display: m[2], embed: m[1] === "!", kind: "md",
      line: lineAt(lineStarts, m.index + off), from: m.index + off, to: m.index + off + m[0].length });
  }

  // Frontmatter values holding [[links]] become typed relations: `author: "[[Ada]]"`.
  for (const [key, value] of Object.entries(frontmatter)) {
    for (const item of asList(value)) {
      if (typeof item !== "string") continue;
      const re = /\[\[([^\[\]\n]*?)\]\]/g;
      let lm: RegExpExecArray | null;
      while ((lm = re.exec(item))) {
        const { target, subpath, display } = splitWikiInner(lm[1]);
        if (target) links.push({ target, subpath, display, embed: false, kind: "prop", relation: key, line: 0, from: -1, to: -1 });
      }
    }
  }
  links.sort((a, b) => a.from - b.from);

  const tags = new Set<string>();
  for (const t of [...asList(frontmatter.tags), ...asList(frontmatter.tag)]) {
    if (typeof t === "string") for (const part of t.split(/[,\s]+/)) if (normTag(part)) tags.add(normTag(part));
  }
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(body))) {
    // ignore headings ("# Title") — TAG_RE already requires no space after '#'
    tags.add(m[2].replace(/\/+$/, ""));
  }

  const headings: Heading[] = [];
  const tasks: Task[] = [];
  const blocks: string[] = [];
  const fields: InlineField[] = [];
  const lines = masked.split("\n").map((l) => l.replace(/\r$/, ""));
  const srcLines = src.split("\n").map((l) => l.replace(/\r$/, ""));
  const firstBodyLine = lineAt(lineStarts, bodyStart);
  for (let i = firstBodyLine; i < lines.length; i++) {
    const ml = lines[i];
    const h = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/.exec(ml);
    if (h) headings.push({ level: h[1].length, text: srcLines[i].replace(/^#{1,6}[ \t]+/, "").replace(/[ \t#]*$/, ""), line: i });
    const t = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[(.)\][ \t]+(.*)$/.exec(ml);
    // Match on masked text (so tasks inside code fences are skipped) but keep the real text.
    const tReal = t && /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[(.)\][ \t]+(.*)$/.exec(srcLines[i]);
    if (t) tasks.push({ text: (tReal ? tReal[2] : t[2]).trim(), done: t[1] !== " ", status: t[1], line: i });
    const b = /(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*$/.exec(ml);
    if (b) blocks.push(b[1]);
    const own = /^[ \t]*(?:[-*+][ \t]+)?([\p{L}_][\p{L}\p{N}_ \-]{0,40}?)::[ \t]*(.*)$/u.exec(ml);
    if (own && !/[\[(]/.test(own[1])) fields.push({ key: own[1].trim(), value: own[2].trim(), line: i });
    const inl = /[\[(]([\p{L}_][\p{L}\p{N}_ \-]{0,40}?)::[ \t]*([^\])\n]{0,500})[\])]/gu;
    let fm2: RegExpExecArray | null;
    while ((fm2 = inl.exec(ml))) fields.push({ key: fm2[1].trim(), value: fm2[2].trim(), line: i });
  }

  const aliases = asList(frontmatter.aliases ?? frontmatter.alias)
    .filter((a): a is string => typeof a === "string" && a.trim() !== "")
    .map((a) => a.trim());
  const fmTitle = typeof frontmatter.title === "string" ? frontmatter.title.trim() : "";
  const title = fmTitle || basename(path);

  const words = (body.match(/[\p{L}\p{N}']+/gu) ?? []).length;
  return { path, title, aliases, tags: [...tags], links, headings, tasks, blocks, fields, frontmatter, bodyStart, words };
}

/** Obsidian-style heading slug comparison: case and punctuation-insensitive. */
export function headingKey(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
