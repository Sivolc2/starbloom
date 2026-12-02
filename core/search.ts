// The Starbloom search language: parse a query string, filter notes by metadata, rank full-text hits,
// and fuzzy-match names for the quick switcher. Pure; runs in the browser and on the server.
import type { IndexedNote, SearchMatch, SearchResult } from "./types.ts";
import { VaultIndex } from "./vault-index.ts";
import { basename } from "./parse.ts";

// ---------- query model ----------

export type DateOp = ">" | "<" | ">=" | "<=" | "=";

/** One filter or word. `neg` flips it. */
export type Atom = { neg: boolean } & (
  | { kind: "word"; text: string }
  | { kind: "phrase"; text: string }
  | { kind: "tag" | "path" | "file" | "title" | "links" | "from"; value: string }
  | { kind: "prop"; key: string; value?: string }
  | { kind: "has"; what: string }
  | { kind: "task"; state: "todo" | "done" }
  | { kind: "date"; field: "modified" | "created"; op: DateOp; value: string }
  | { kind: "line"; words: string[] }
);

/** A query is clauses ANDed together; each clause is atoms ORed (`a OR b`). */
export interface SearchQuery {
  raw: string;
  clauses: Atom[][];
}

const lower = (s: string) => s.toLowerCase();

// ---------- parsing ----------

/** Split into raw tokens, keeping quoted strings, [bracket] filters and (paren) groups together. */
type Token = { text: string; quoted: boolean; neg: boolean };

function tokenize(q: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < q.length) {
    if (/\s/.test(q[i])) { i++; continue; }
    let neg = false;
    if (q[i] === "-" && i + 1 < q.length && !/\s/.test(q[i + 1])) { neg = true; i++; }
    if (q[i] === '"') {
      const end = q.indexOf('"', i + 1);
      const stop = end < 0 ? q.length : end;
      out.push({ text: q.slice(i + 1, stop), quoted: true, neg });
      i = stop + 1;
    } else if (q[i] === "[") {
      const end = q.indexOf("]", i);
      const stop = end < 0 ? q.length : end;
      out.push({ text: q.slice(i, stop + 1), quoted: false, neg });
      i = stop + 1;
    } else {
      let j = i;
      let word = "";
      while (j < q.length && !/\s/.test(q[j])) {
        if (q[j] === '"') {
          // key:"quoted value"
          const end = q.indexOf('"', j + 1);
          const stop = end < 0 ? q.length : end;
          word += q.slice(j + 1, stop);
          j = stop + 1;
        } else if (q[j] === "(" && /:$/.test(word)) {
          const end = q.indexOf(")", j);
          const stop = end < 0 ? q.length : end;
          word += "(" + q.slice(j + 1, stop) + ")";
          j = stop + 1;
        } else word += q[j++];
      }
      out.push({ text: word, quoted: false, neg });
      i = j;
    }
  }
  return out;
}

const FILTERS = new Set(["tag", "path", "file", "title", "links", "from", "prop", "has", "task", "modified", "created", "line"]);

function parseAtom(tok: Token): Atom | null {
  const text = tok.text;
  const neg = tok.neg;
  if (tok.quoted) return text ? { neg, kind: "phrase", text } : null;

  if (text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim();
    if (!inner) return null;
    const c = inner.indexOf(":");
    if (c < 0) return { neg, kind: "prop", key: inner };
    const key = inner.slice(0, c).trim();
    const value = inner.slice(c + 1).trim();
    return { neg, kind: "prop", key, value: value || undefined };
  }
  if (text.startsWith("#") && text.length > 1) return { neg, kind: "tag", value: text.slice(1) };

  const colon = text.indexOf(":");
  if (colon > 0) {
    const name = lower(text.slice(0, colon));
    const value = text.slice(colon + 1);
    if (FILTERS.has(name)) {
      switch (name) {
        case "tag": case "path": case "file": case "title": case "links": case "from":
          return value ? { neg, kind: name, value: name === "tag" ? value.replace(/^#/, "") : value } : null;
        case "prop": {
          const eq = value.search(/[=:]/);
          if (!value) return null;
          if (eq < 0) return { neg, kind: "prop", key: value };
          const v = value.slice(eq + 1);
          return { neg, kind: "prop", key: value.slice(0, eq), value: v || undefined };
        }
        case "has": return value ? { neg, kind: "has", what: lower(value) } : null;
        case "task": return value === "todo" || value === "done" ? { neg, kind: "task", state: value } : null;
        case "modified": case "created": {
          const m = /^(>=|<=|>|<|=)?(\d{4}(?:-\d{2}(?:-\d{2})?)?)$/.exec(value);
          return m ? { neg, kind: "date", field: name, op: (m[1] as DateOp) ?? "=", value: m[2] } : null;
        }
        case "line": {
          const inner = value.startsWith("(") && value.endsWith(")") ? value.slice(1, -1) : value;
          const words = inner.split(/\s+/).filter(Boolean);
          return words.length ? { neg, kind: "line", words } : null;
        }
      }
    }
  }
  return { neg, kind: "word", text };
}

export function parseSearch(q: string): SearchQuery {
  const clauses: Atom[][] = [];
  const tokens = tokenize(q);
  let orNext = false;
  for (const tok of tokens) {
    if (!tok.quoted && tok.text === "OR") { orNext = clauses.length > 0; continue; }
    const atom = parseAtom(tok);
    if (!atom) continue;
    if (orNext) clauses[clauses.length - 1].push(atom);
    else clauses.push([atom]);
    orNext = false;
  }
  return { raw: q, clauses };
}

// ---------- dates ----------

/** Local-time [start, end) of a partial date: "2026", "2026-02" or "2026-02-14". */
export function dateRange(value: string): [number, number] | null {
  const p = value.split("-").map(Number);
  if (!p[0]) return null;
  if (p.length === 1) return [new Date(p[0], 0, 1).getTime(), new Date(p[0] + 1, 0, 1).getTime()];
  if (p.length === 2) return [new Date(p[0], p[1] - 1, 1).getTime(), new Date(p[0], p[1], 1).getTime()];
  return [new Date(p[0], p[1] - 1, p[2]).getTime(), new Date(p[0], p[1] - 1, p[2] + 1).getTime()];
}

/** `>` means after the whole period, `<` before it; `>=` / `<=` include it. */
function dateMatches(ts: number, op: DateOp, value: string): boolean {
  const r = dateRange(value);
  if (!r) return false;
  const [start, end] = r;
  switch (op) {
    case ">": return ts >= end;
    case ">=": return ts >= start;
    case "<": return ts < start;
    case "<=": return ts < end;
    default: return ts >= start && ts < end;
  }
}

// ---------- metadata matching ----------

function propValues(note: IndexedNote, key: string): string[] {
  const k = lower(key);
  const out: string[] = [];
  const add = (v: unknown) => {
    if (v == null) return;
    if (Array.isArray(v)) { for (const x of v) add(x); return; }
    if (typeof v === "object") return;
    out.push(String(v));
  };
  for (const [fk, fv] of Object.entries(note.frontmatter)) if (lower(fk) === k) add(fv);
  for (const f of note.fields) if (lower(f.key) === k) add(f.value);
  return out;
}

function hasProp(note: IndexedNote, key: string): boolean {
  const k = lower(key);
  return Object.keys(note.frontmatter).some((x) => lower(x) === k) || note.fields.some((f) => lower(f.key) === k);
}

/** "Name", "[[Name]]" or "Name.md" -> the path it resolves to, else null. */
function resolveName(index: VaultIndex, value: string, from = ""): string | null {
  const v = value.replace(/^\[\[|\]\]$/g, "");
  return index.resolve(v, from, "wiki");
}

function nameFields(note: IndexedNote): string[] {
  return [note.title, ...note.aliases, note.path, ...note.tags.map((t) => "#" + t)];
}

/** Evaluate an atom against metadata only. Returns null for atoms that need the note body. */
function metaAtom(atom: Atom, note: IndexedNote, index: VaultIndex): boolean | null {
  switch (atom.kind) {
    case "word": { const w = lower(atom.text); return nameFields(note).some((f) => lower(f).includes(w)); }
    case "phrase": { const w = lower(atom.text); return nameFields(note).some((f) => lower(f).includes(w)); }
    case "tag": return VaultIndex.hasTag(note, atom.value);
    case "path": return lower(note.path).includes(lower(atom.value));
    case "file": return lower(basename(note.path)).includes(lower(atom.value.replace(/\.md$/i, "")));
    case "title": return lower(note.title).includes(lower(atom.value));
    case "prop": {
      if (atom.value === undefined) return hasProp(note, atom.key);
      const want = lower(atom.value);
      return propValues(note, atom.key).some((v) => lower(v) === want);
    }
    case "has": return atom.what === "tasks" || atom.what === "task" ? note.tasks.length > 0 : false;
    case "task": return note.tasks.some((t) => (atom.state === "done" ? t.done : !t.done));
    case "date": return dateMatches(atom.field === "modified" ? note.mtime : note.ctime, atom.op, atom.value);
    case "links": {
      const target = resolveName(index, atom.value);
      const want = lower(atom.value.replace(/^\[\[|\]\]$/g, "").replace(/\.md$/i, ""));
      return index.outgoing(note.path).some(({ link, resolved }) =>
        target ? resolved === target : !resolved && lower(link.target.replace(/\.md$/i, "")) === want);
    }
    case "from": {
      const src = resolveName(index, atom.value);
      return src ? index.backlinks(note.path).some((b) => b.source === src) : false;
    }
    case "line": return null;
  }
}

/** Does the note satisfy every meta-only filter? Body-only atoms (`line:`) are ignored. */
export function matchesMeta(query: SearchQuery, note: IndexedNote, index: VaultIndex): boolean {
  return query.clauses.every((clause) => {
    const results = clause.map((a) => { const r = metaAtom(a, note, index); return r === null ? null : r !== a.neg; });
    const known = results.filter((r): r is boolean => r !== null);
    return known.length === 0 || known.some(Boolean);
  });
}

// ---------- full text ----------

const MAX_MATCHES = 8;

interface Highlight { words: string[] }

/** Positive words and phrases anywhere in the query, lower-cased, for highlighting. */
function highlightWords(query: SearchQuery): Highlight {
  const words: string[] = [];
  for (const clause of query.clauses) for (const a of clause) {
    if (a.neg) continue;
    if (a.kind === "word" || a.kind === "phrase") words.push(lower(a.text));
    else if (a.kind === "line") words.push(...a.words.map(lower));
  }
  return { words: [...new Set(words)].filter(Boolean) };
}

function rangesIn(lineLower: string, words: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (const w of words) {
    let at = lineLower.indexOf(w);
    while (at >= 0) { out.push([at, at + w.length]); at = lineLower.indexOf(w, at + w.length); }
  }
  out.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([r[0], r[1]]);
  }
  return merged;
}

/** Score of one word/phrase against a note: title beats alias beats path beats tags beats body. */
function textScore(text: string, note: IndexedNote, bodyLower: string): number {
  const w = lower(text);
  let s = 0;
  const title = lower(note.title);
  if (title === w) s += 20; else if (title.startsWith(w)) s += 14; else if (title.includes(w)) s += 10;
  if (note.aliases.some((a) => lower(a).includes(w))) s += 6;
  if (lower(note.path).includes(w)) s += 4;
  if (note.tags.some((t) => lower(t).includes(w))) s += 3;
  let count = 0;
  for (let at = bodyLower.indexOf(w); at >= 0 && count < 20; at = bodyLower.indexOf(w, at + w.length)) count++;
  if (count) s += 1 + Math.log2(count);
  return s;
}

function bodyHas(text: string, bodyLower: string): boolean {
  return bodyLower.includes(lower(text));
}

function lineHasAll(lineLower: string, words: string[]): boolean {
  return words.every((w) => lineLower.includes(lower(w)));
}

/** Evaluate an atom for full-text search. Returns a score contribution when it matches (negated atoms score 0). */
function fullAtom(atom: Atom, note: IndexedNote, index: VaultIndex, bodyLower: string, lines: string[]): number | null {
  let hit: boolean;
  let score = 1;
  if (atom.kind === "word" || atom.kind === "phrase") {
    const s = textScore(atom.text, note, bodyLower);
    hit = s > 0;
    score = s;
  } else if (atom.kind === "line") {
    hit = lines.some((l) => lineHasAll(lower(l), atom.words));
    score = 3;
  } else {
    hit = metaAtom(atom, note, index) === true;
  }
  if (atom.neg) return hit ? null : 0;
  return hit ? score : null;
}

function lineMatches(lines: string[], note: IndexedNote, query: SearchQuery): SearchMatch[] {
  const { words } = highlightWords(query);
  if (!words.length) return [];
  const lineAtoms: string[][] = [];
  for (const clause of query.clauses) for (const a of clause) if (a.kind === "line" && !a.neg) lineAtoms.push(a.words);
  const out: SearchMatch[] = [];
  const start = note.bodyStart ? lines.join("\n").slice(0, note.bodyStart).split("\n").length - 1 : 0;
  for (let i = start; i < lines.length && out.length < MAX_MATCHES; i++) {
    const ll = lower(lines[i]);
    const ranges = rangesIn(ll, words);
    if (!ranges.length) continue;
    if (lineAtoms.length && !lineAtoms.some((ws) => lineHasAll(ll, ws)) && !query.clauses.some((c) => c.some((a) => (a.kind === "word" || a.kind === "phrase") && !a.neg))) continue;
    let text = lines[i].replace(/\r$/, "");
    let shift = 0;
    if (text.length > 240) {
      shift = Math.max(0, ranges[0][0] - 60);
      text = text.slice(shift, shift + 240);
    }
    const rs = ranges.map(([a, b]) => [a - shift, Math.min(b - shift, text.length)] as [number, number]).filter(([a, b]) => a >= 0 && a < text.length && b > a);
    out.push({ line: i, text, ranges: rs });
  }
  return out;
}

/** Full-text search over every note. Order-independent AND; title hits outrank body hits. */
export function searchVault(
  query: SearchQuery,
  index: VaultIndex,
  content: (path: string) => string | undefined,
  limit = 50,
): SearchResult[] {
  if (!query.clauses.length) return [];
  const results: SearchResult[] = [];
  for (const note of index.notes.values()) {
    const src = content(note.path) ?? "";
    const bodyLower = lower(src.slice(note.bodyStart));
    const lines = src.split("\n");
    let total = 0;
    let ok = true;
    for (const clause of query.clauses) {
      let best: number | null = null;
      for (const atom of clause) {
        const s = fullAtom(atom, note, index, bodyLower, lines);
        if (s !== null && (best === null || s > best)) best = s;
      }
      if (best === null) { ok = false; break; }
      total += best;
    }
    if (!ok) continue;
    const matches = lineMatches(lines, note, query);
    results.push({ path: note.path, title: note.title, score: Math.round((total || 1) * 100) / 100, matches });
  }
  results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return results.slice(0, limit);
}

// ---------- fuzzy (quick switcher) ----------

const BOUNDARY = /[\s\-_/.()\[\]]/;

/**
 * Subsequence match of `query` in `text` with bonuses for word starts, consecutive runs and prefixes.
 * Returns the best score and matched positions, or null when `query` is not a subsequence.
 */
export function fuzzyMatch(query: string, text: string): { score: number; positions: number[] } | null {
  const q = lower(query).replace(/\s+/g, "");
  if (!q) return { score: 1, positions: [] };
  const t = text.length > 256 ? text.slice(0, 256) : text;
  const tl = lower(t);
  const n = tl.length, m = q.length;
  if (m > n) return null;
  const NEG = -Infinity;
  // best[i][j]: best score with q[i] matched at t[j]
  const best: number[][] = Array.from({ length: m }, () => new Array(n).fill(NEG));
  const from: number[][] = Array.from({ length: m }, () => new Array(n).fill(-1));
  const bonus = (j: number) => (j === 0 ? 8 : BOUNDARY.test(t[j - 1]) ? 6 : t[j] !== tl[j] && t[j - 1] === tl[j - 1] ? 3 : 0);
  for (let i = 0; i < m; i++) {
    for (let j = i; j < n; j++) {
      if (tl[j] !== q[i]) continue;
      const base = 2 + bonus(j);
      if (i === 0) { best[0][j] = base - Math.min(j, 6) * 0.2; continue; }
      let top = NEG, arg = -1;
      for (let k = i - 1; k < j; k++) {
        if (best[i - 1][k] === NEG) continue;
        const s = best[i - 1][k] + (k === j - 1 ? 5 : -Math.min(j - k - 1, 4) * 0.5);
        if (s > top) { top = s; arg = k; }
      }
      if (arg >= 0) { best[i][j] = top + base; from[i][j] = arg; }
    }
  }
  let end = -1, top = NEG;
  for (let j = 0; j < n; j++) if (best[m - 1][j] > top) { top = best[m - 1][j]; end = j; }
  if (end < 0) return null;
  const positions: number[] = [];
  for (let i = m - 1, j = end; i >= 0; i--) { positions.unshift(j); j = from[i][j]; }
  // Whole-word and exact matches beat scattered ones; shorter text beats longer.
  let score = top - n * 0.02;
  if (tl === q) score += 20; else if (tl.startsWith(q)) score += 8; else if (tl.includes(q)) score += 4;
  return { score: Math.max(0.01, Math.round(score * 100) / 100), positions };
}

/** Score for ranking switcher entries: higher is better, 0 means no match. */
export function fuzzyScore(query: string, text: string): number {
  const m = fuzzyMatch(query, text);
  return m ? m.score : 0;
}
