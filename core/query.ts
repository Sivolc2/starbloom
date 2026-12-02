// ```query blocks: a small Dataview-like language over the vault index.
//
//   from: tag:project            a search string (core/search.ts), meta filters only
//   where: status = active and due < today
//   sort: due asc
//   group: status
//   view: table | list | board | cards | tasks
//   fields: status, due, owner
//   limit: 20
//
// parseQuery never throws: problems end up in `error`. runQuery likewise.
import type { IndexedNote } from "./types.ts";
import { VaultIndex } from "./vault-index.ts";
import { basename, TAG_RE } from "./parse.ts";
import { parseSearch, matchesMeta } from "./search.ts";

export type View = "table" | "list" | "board" | "cards" | "tasks";
const VIEWS: View[] = ["table", "list", "board", "cards", "tasks"];

export type Op = "=" | "!=" | ">" | "<" | ">=" | "<=" | "contains" | "exists" | "!exists";
export type Literal = string | number | boolean | { date: string };

export type Cond =
  | { type: "cmp"; field: string; op: Op; value?: Literal }
  | { type: "and"; left: Cond; right: Cond }
  | { type: "or"; left: Cond; right: Cond };

export interface QuerySpec {
  from: string;
  where: Cond | null;
  sort: { field: string; dir: "asc" | "desc" }[];
  group: string;
  view: View;
  fields: string[];
  limit: number;
  /** Set when the block could not be parsed; runQuery returns it as `error`. */
  error?: string;
}

export interface TaskRef { path: string; line: number; text: string; done: boolean; status: string }

export interface QueryRow {
  path: string;
  /** Note title, for the link cell. */
  title: string;
  /** Value per column (keys are the entries of `columns`). */
  cells: Record<string, unknown>;
  /** Present for `view: tasks`: one row per task. */
  task?: TaskRef;
}

export interface QueryResult {
  view: View;
  /** Column names (the `fields:`). The note link is not a column: use row.path / row.title. */
  columns: string[];
  rows: QueryRow[];
  groups?: { key: string; rows: QueryRow[] }[];
  /** Number of rows before `limit` was applied. */
  total: number;
  error?: string;
}

// ---------- parsing ----------

const KEYS = new Set(["from", "where", "sort", "group", "view", "fields", "limit"]);

export function parseQuery(src: string): QuerySpec {
  const spec: QuerySpec = { from: "", where: null, sort: [], group: "", view: "table", fields: [], limit: 0 };
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const c = line.indexOf(":");
    if (c < 1) return fail(spec, `Line ${i + 1}: expected "key: value"`);
    const key = line.slice(0, c).trim().toLowerCase();
    const value = line.slice(c + 1).trim();
    if (!KEYS.has(key)) return fail(spec, `Line ${i + 1}: unknown key "${key}" (use ${[...KEYS].join(", ")})`);
    switch (key) {
      case "from": spec.from = value; break;
      case "where": {
        const r = parseWhere(value);
        if (typeof r === "string") return fail(spec, `Line ${i + 1}: ${r}`);
        spec.where = r;
        break;
      }
      case "sort": {
        spec.sort = [];
        for (const part of value.split(",").map((s) => s.trim()).filter(Boolean)) {
          const [field, dir, extra] = part.split(/\s+/);
          if (extra || (dir && !/^(asc|desc)$/i.test(dir))) return fail(spec, `Line ${i + 1}: sort is "field asc|desc"`);
          spec.sort.push({ field, dir: dir?.toLowerCase() === "desc" ? "desc" : "asc" });
        }
        break;
      }
      case "group": spec.group = value; break;
      case "view": {
        const v = value.toLowerCase() as View;
        if (!VIEWS.includes(v)) return fail(spec, `Line ${i + 1}: view must be one of ${VIEWS.join(", ")}`);
        spec.view = v;
        break;
      }
      case "fields": spec.fields = value.split(",").map((s) => s.trim()).filter(Boolean); break;
      case "limit": {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0) return fail(spec, `Line ${i + 1}: limit must be a whole number`);
        spec.limit = n;
        break;
      }
    }
  }
  return spec;
}

function fail(spec: QuerySpec, error: string): QuerySpec {
  spec.error = error;
  return spec;
}

interface Tok { t: "str" | "num" | "word" | "op" | "(" | ")"; v: string }

function lexWhere(src: string): Tok[] | string {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "(" || ch === ")") { out.push({ t: ch, v: ch }); i++; continue; }
    if (ch === '"' || ch === "'") {
      let j = i + 1, s = "";
      while (j < src.length && src[j] !== ch) { if (src[j] === "\\" && j + 1 < src.length) j++; s += src[j++]; }
      if (j >= src.length) return "unterminated string";
      out.push({ t: "str", v: s });
      i = j + 1;
      continue;
    }
    const op = /^(!=|>=|<=|==|=|>|<)/.exec(src.slice(i));
    if (op) { out.push({ t: "op", v: op[1] === "==" ? "=" : op[1] }); i += op[1].length; continue; }
    let j = i;
    while (j < src.length && !/[\s()=!<>"']/.test(src[j])) j++;
    // "!exists" is one word
    if (src[j] === "!" && src.slice(j, j + 7) === "!exists" && j === i) j += 7;
    if (j === i) { j = i + 1; }
    const word = src.slice(i, j);
    out.push({ t: /^-?\d+(\.\d+)?$/.test(word) ? "num" : "word", v: word });
    i = j;
  }
  return out;
}

function parseWhere(src: string): Cond | string {
  const toks = lexWhere(src);
  if (typeof toks === "string") return toks;
  if (!toks.length) return "empty where";
  let pos = 0;
  const peek = () => toks[pos];
  const isKw = (t: Tok | undefined, kw: string) => t?.t === "word" && t.v.toLowerCase() === kw;
  const err = (m: string): never => { throw new Error(m); };

  const literal = (): Literal => {
    const t = toks[pos++];
    if (!t) return err("expected a value");
    if (t.t === "str") return t.v;
    if (t.t === "num") return Number(t.v);
    if (t.t === "word") {
      const l = t.v.toLowerCase();
      if (l === "true") return true;
      if (l === "false") return false;
      if (l === "today") return { date: "today" };
      if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(t.v)) return { date: t.v };
      return t.v;
    }
    return err(`unexpected "${t.v}"`);
  };
  const cmp = (): Cond => {
    const f = toks[pos++];
    if (!f || f.t !== "word") return err(f ? `expected a field name, got "${f.v}"` : "expected a field name");
    const n = toks[pos];
    if (n?.t === "word" && n.v.toLowerCase() === "exists") { pos++; return { type: "cmp", field: f.v, op: "exists" }; }
    if (n?.t === "word" && n.v.toLowerCase() === "!exists") { pos++; return { type: "cmp", field: f.v, op: "!exists" }; }
    if (n?.t === "word" && n.v.toLowerCase() === "contains") { pos++; return { type: "cmp", field: f.v, op: "contains", value: literal() }; }
    if (n?.t === "op") { pos++; return { type: "cmp", field: f.v, op: n.v as Op, value: literal() }; }
    return err(`expected an operator after "${f.v}" (= != > < >= <= contains exists !exists)`);
  };
  const primary = (): Cond => {
    if (peek()?.t === "(") {
      pos++;
      const e = or();
      if (peek()?.t !== ")") err("missing )");
      pos++;
      return e;
    }
    return cmp();
  };
  const and = (): Cond => {
    let left = primary();
    while (isKw(peek(), "and")) { pos++; left = { type: "and", left, right: primary() }; }
    return left;
  };
  const or = (): Cond => {
    let left = and();
    while (isKw(peek(), "or")) { pos++; left = { type: "or", left, right: and() }; }
    return left;
  };
  try {
    const c = or();
    if (pos < toks.length) return `unexpected "${toks[pos].v}"`;
    return c;
  } catch (e) {
    return (e as Error).message;
  }
}

// ---------- evaluation ----------

interface Ctx { note: IndexedNote; index: VaultIndex; now: Date; task?: TaskRef & { tags: string[]; contexts: string[] } }

const pad = (n: number) => String(n).padStart(2, "0");
const isoDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isoDateTime = (ms: number) => { const d = new Date(ms); return `${isoDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

const folderOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** Value of a field for a note (or task). Frontmatter keys and inline fields are looked up case-insensitively. */
export function fieldValue(name: string, ctx: Ctx): unknown {
  const { note, index } = ctx;
  const f = name.toLowerCase();
  switch (f) {
    case "file.name": return basename(note.path);
    case "file.path": return note.path;
    case "file.folder": return folderOf(note.path);
    case "file.mtime": return isoDateTime(note.mtime);
    case "file.ctime": return isoDateTime(note.ctime);
    case "file.size": return note.size;
    case "file.tags": return note.tags;
    case "file.links": return [...new Set(index.outgoing(note.path).map((o) => o.resolved ?? o.link.target).filter(Boolean))];
    case "file.backlinks": return [...new Set(index.backlinks(note.path).map((b) => b.source))];
    case "file.words": return note.words;
    case "title": return note.title;
  }
  if (f.startsWith("task.")) {
    const t = ctx.task;
    if (!t) return undefined;
    switch (f) {
      case "task.text": return t.text;
      case "task.done": return t.done;
      case "task.line": return t.line;
      case "task.status": return t.status;
      case "task.tags": return t.tags;
      case "task.contexts": return t.contexts;
    }
    return undefined;
  }
  for (const [k, v] of Object.entries(note.frontmatter)) if (k.toLowerCase() === f) return v;
  const inline = note.fields.filter((x) => x.key.toLowerCase() === f).map((x) => x.value);
  if (inline.length) return inline.length === 1 ? inline[0] : inline;
  return undefined;
}

const DATE_RE = /^\d{4}-\d{2}(-\d{2})?/;

function isEmpty(v: unknown): boolean {
  return v == null || v === "" || (Array.isArray(v) && v.length === 0);
}

function strip(s: string): string {
  return s.replace(/^\[\[|\]\]$/g, "").replace(/\|.*$/, "");
}

function flat(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [v];
}

function litValue(l: Literal, now: Date): string | number | boolean {
  if (typeof l === "object") return l.date === "today" ? isoDate(now) : l.date;
  return l;
}

/** Compare two scalars: dates by prefix, numbers numerically, anything else as lower-case text. */
function compare(a: unknown, b: string | number | boolean): number | null {
  if (typeof b === "boolean") return String(a).toLowerCase() === String(b) ? 0 : 1;
  if (typeof b === "number" || (typeof a === "number" && typeof b === "string" && b.trim() !== "" && !isNaN(Number(b)))) {
    const x = typeof a === "number" ? a : typeof a === "string" && a.trim() !== "" ? Number(a) : NaN;
    const y = Number(b);
    if (isNaN(x) || isNaN(y)) return null;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (typeof a === "string" && DATE_RE.test(a) && DATE_RE.test(b)) {
    const n = Math.min(a.length, b.length);
    const x = a.slice(0, n), y = b.slice(0, n);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const x = strip(String(a)).toLowerCase(), y = strip(b).toLowerCase();
  // A link to "People/Ada Lovelace" also equals "Ada Lovelace".
  if (x !== y && x.includes("/") && x.split("/").pop() === y) return 0;
  return x < y ? -1 : x > y ? 1 : 0;
}

function evalCond(c: Cond, ctx: Ctx): boolean {
  if (c.type === "and") return evalCond(c.left, ctx) && evalCond(c.right, ctx);
  if (c.type === "or") return evalCond(c.left, ctx) || evalCond(c.right, ctx);
  const v = fieldValue(c.field, ctx);
  if (c.op === "exists") return !isEmpty(v);
  if (c.op === "!exists") return isEmpty(v);
  const want = litValue(c.value!, ctx.now);
  const items = flat(v).filter((x) => x != null && typeof x !== "object");
  switch (c.op) {
    case "=": return items.some((x) => compare(x, want) === 0);
    case "!=": return !items.some((x) => compare(x, want) === 0);
    case "contains": {
      const w = String(want).toLowerCase();
      return items.some((x) => strip(String(x)).toLowerCase().includes(w));
    }
    default: {
      return items.some((x) => {
        const r = compare(x, want);
        if (r === null) return false;
        return c.op === ">" ? r > 0 : c.op === "<" ? r < 0 : c.op === ">=" ? r >= 0 : r <= 0;
      });
    }
  }
}

function taskTags(text: string): { tags: string[]; contexts: string[] } {
  const tags: string[] = [];
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(text))) tags.push(m[2]);
  const contexts = [...text.matchAll(/(?:^|\s)@([\p{L}\p{N}_\-]+)/gu)].map((x) => x[1]);
  return { tags, contexts };
}

function cellValue(v: unknown): unknown {
  if (v == null) return null;
  if (v instanceof Date) return isoDate(v);
  return v;
}

function sortKey(v: unknown): string | number | null {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) return v.length ? String(v[0]).toLowerCase() : null;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return strip(String(v)).toLowerCase();
}

function cmpKeys(a: string | number | null, b: string | number | null): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const x = String(a), y = String(b);
  return x.localeCompare(y, undefined, { numeric: true });
}

export function runQuery(spec: QuerySpec, index: VaultIndex, now: Date | number = new Date()): QueryResult {
  const nowDate = typeof now === "number" ? new Date(now) : now;
  const fields = spec.fields.length ? spec.fields : spec.view === "table" ? ["file.folder", "file.mtime"] : [];
  const empty: QueryResult = { view: spec.view, columns: fields, rows: [], total: 0 };
  if (spec.error) return { ...empty, error: spec.error };
  try {
    const search = parseSearch(spec.from);
    const items: { ctx: Ctx; row: QueryRow }[] = [];
    for (const note of index.allNotes()) {
      if (spec.from && !matchesMeta(search, note, index)) continue;
      const base: Ctx = { note, index, now: nowDate };
      if (spec.view === "tasks") {
        for (const t of note.tasks) {
          const task = { path: note.path, line: t.line, text: t.text, done: t.done, status: t.status, ...taskTags(t.text) };
          const ctx: Ctx = { ...base, task };
          if (spec.where && !evalCond(spec.where, ctx)) continue;
          items.push({ ctx, row: { path: note.path, title: note.title, cells: {},
            task: { path: note.path, line: t.line, text: t.text, done: t.done, status: t.status } } });
        }
      } else {
        if (spec.where && !evalCond(spec.where, base)) continue;
        items.push({ ctx: base, row: { path: note.path, title: note.title, cells: {} } });
      }
    }

    for (let i = spec.sort.length - 1; i >= 0; i--) {
      const { field, dir } = spec.sort[i];
      const keyed = items.map((it) => ({ it, k: sortKey(fieldValue(field, it.ctx)) }));
      keyed.sort((a, b) => {
        if (a.k === null && b.k === null) return 0;
        if (a.k === null) return 1; // missing values last, either direction
        if (b.k === null) return -1;
        return dir === "asc" ? cmpKeys(a.k, b.k) : cmpKeys(b.k, a.k);
      });
      keyed.forEach((x, n) => { items[n] = x.it; });
    }

    const total = items.length;
    const kept = spec.limit > 0 ? items.slice(0, spec.limit) : items;
    for (const it of kept) for (const f of fields) it.row.cells[f] = cellValue(fieldValue(f, it.ctx));
    const rows = kept.map((it) => it.row);
    const result: QueryResult = { view: spec.view, columns: fields, rows, total };

    if (spec.group) {
      const groups = new Map<string, QueryRow[]>();
      for (const it of kept) {
        const v = fieldValue(spec.group, it.ctx);
        const keys = isEmpty(v) ? ["(none)"] : flat(v).map((x) => strip(String(x)));
        for (const k of keys) { const g = groups.get(k); if (g) g.push(it.row); else groups.set(k, [it.row]); }
      }
      result.groups = [...groups.entries()]
        .sort(([a], [b]) => (a === "(none)" ? 1 : b === "(none)" ? -1 : a.localeCompare(b, undefined, { numeric: true })))
        .map(([key, rs]) => ({ key, rows: rs }));
    }
    return result;
  } catch (e) {
    return { ...empty, error: (e as Error).message };
  }
}

/** Parse and run in one go, for callers that only have the block text. */
export function runQueryText(src: string, index: VaultIndex, now: Date | number = new Date()): QueryResult {
  return runQuery(parseQuery(src), index, now);
}
