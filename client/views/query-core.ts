// Pure helpers for query views: cell splitting, sorting, excerpts, templates.

export type Piece = { text: string; link?: string };

/** Split a string into text and [[wikilink]] pieces. */
export function splitLinks(s: string): Piece[] {
  const out: Piece[] = [];
  const re = /\[\[([^\[\]\n]*?)\]\]/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    const inner = m[1];
    const bar = inner.indexOf("|");
    const target = (bar >= 0 ? inner.slice(0, bar) : inner).split("#")[0].trim();
    out.push({ text: (bar >= 0 ? inner.slice(bar + 1) : inner).trim() || target, link: target });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** Display text of any cell value (used for sorting and plain output). */
export function cellText(v: unknown): string {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(cellText).join(", ");
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") return JSON.stringify(v);
  return splitLinks(String(v)).map((p) => p.text).join("");
}

function sortable(v: unknown): string | number | null {
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return null;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return cellText(v[0]).toLowerCase();
  const s = cellText(v);
  return s.trim() !== "" && !isNaN(Number(s)) ? Number(s) : s.toLowerCase();
}

export function compareCells(a: unknown, b: unknown, dir: "asc" | "desc"): number {
  const x = sortable(a), y = sortable(b);
  if (x === null && y === null) return 0;
  if (x === null) return 1; // empty last, either direction
  if (y === null) return -1;
  const r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
  return dir === "asc" ? r : -r;
}

/** First meaningful lines of a note body for a card, with Markdown noise stripped. */
export function excerpt(content: string, maxLines = 2, maxChars = 200): string {
  let body = content.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, "");
  const lines: string[] = [];
  let fence = false;
  for (const raw of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence) continue;
    const l = raw.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[.\]\s+)?|>\s*|\d+[.)]\s+)/, "")
      .replace(/!?\[\[([^\]|]*)\|?([^\]]*)\]\]/g, (_m, a, b) => b || a)
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`~=]{1,3}/g, "")
      .replace(/\[\w+::[^\]]*\]/g, "")
      .trim();
    if (!l) continue;
    lines.push(l);
    if (lines.length >= maxLines) break;
  }
  const s = lines.join(" · ");
  return s.length > maxChars ? s.slice(0, maxChars - 1) + "…" : s;
}

export const QUERY_TEMPLATES: { name: string; detail: string; text: string }[] = [
  { name: "Table", detail: "Notes with columns, sortable", text: "```query\nfrom: tag:project\nfields: status, due\nsort: due asc\nview: table\n```\n" },
  { name: "List", detail: "Plain list of notes", text: "```query\nfrom: path:Projects/\nview: list\n```\n" },
  { name: "Board", detail: "Kanban grouped by a property; drag cards to change it", text: "```query\nfrom: tag:project\ngroup: status\nfields: due\nview: board\n```\n" },
  { name: "Cards", detail: "Title, first lines and properties", text: "```query\nfrom: path:Daily/\nsort: file.mtime desc\nlimit: 12\nfields: mood\nview: cards\n```\n" },
  { name: "Tasks", detail: "Open tasks grouped by note", text: "```query\nwhere: task.done = false\nview: tasks\n```\n" },
];
