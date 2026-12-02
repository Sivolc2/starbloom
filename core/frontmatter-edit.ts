// Edit YAML frontmatter keys without disturbing comments, key order or the note body.
import { parseDocument, visit, YAMLMap, isMap, type Scalar } from "yaml";

// Same shape as parse.ts splitFrontmatter, but keeps the pieces so we can put them back.
const FM = /^---(\r?\n)(?:([\s\S]*?)\r?\n)?((?:---|\.\.\.)[ \t]*)(\r?\n|$)/;

/**
 * Set and unset top-level frontmatter keys. Creates the block when the note has none.
 * Throws if the existing frontmatter is not valid YAML (so callers never overwrite it blindly).
 */
export function setFrontmatter(src: string, set: Record<string, unknown>, unset: string[] = []): string {
  const m = FM.exec(src);
  const eol = m ? m[1] : src.includes("\r\n") ? "\r\n" : "\n";
  const yamlText = m ? (m[2] ?? "") : "";
  const doc = parseDocument(yamlText);
  if (doc.errors.length) throw new Error("Frontmatter is not valid YAML: " + doc.errors[0].message);
  if (doc.contents != null && !isMap(doc.contents)) throw new Error("Frontmatter is not a mapping");
  if (doc.contents == null) (doc as { contents: unknown }).contents = new YAMLMap();

  for (const key of unset) doc.delete(key);
  for (const [key, value] of Object.entries(set)) {
    if (value === undefined) doc.delete(key);
    else doc.set(key, doc.createNode(value));
  }

  const map = doc.contents as YAMLMap;
  const hasComments = !!(doc.commentBefore || doc.comment);
  const body = m ? src.slice(m[0].length) : src;

  if (map.items.length === 0 && !hasComments) return body; // nothing left to keep
  let text = doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  if (map.items.length === 0 && text.trim() === "{}") text = "";
  text = text.replace(/\n$/, "").replace(/\n/g, eol);
  const open = "---" + eol;
  const close = m ? m[3] + m[4] : "---" + eol;
  const block = open + (text ? text + eol : "") + close;
  return block + body;
}

/**
 * Rewrite `[[links]]` in a frontmatter block (`fm` = the text from the opening `---` up to the body).
 * `rewrite` maps the text inside one link to its replacement (null = leave alone). Replacements are escaped
 * for the YAML scalar they sit in, so a name like `Ada's notes` or `A: B` never breaks the block.
 */
export function rewriteFrontmatterLinks(fm: string, rewrite: (inner: string) => string | null): string {
  const m = FM.exec(fm);
  if (!m) return fm;
  const y0 = 3 + m[1].length;
  const yaml = m[2] ?? "";
  const doc = parseDocument(yaml);
  const scalars: Scalar[] = [];
  if (!doc.errors.length) visit(doc, { Scalar(_k, node) { if (node.range) scalars.push(node); } });
  const hostOf = (a: number, b: number) => scalars.find((n) => n.range![0] <= a && b <= n.range![1]) ?? null;

  type Hit = { from: number; to: number; inner: string };
  const groups = new Map<Scalar | null, Hit[]>();
  const loose: Hit[] = [];
  for (const lm of yaml.matchAll(/\[\[([^\[\]\n]*?)\]\]/g)) {
    const inner = rewrite(lm[1]);
    if (inner === null) continue;
    const hit = { from: lm.index!, to: lm.index! + lm[0].length, inner };
    const host = hostOf(hit.from, hit.to);
    if (!host) { loose.push(hit); continue; }
    const g = groups.get(host);
    if (g) g.push(hit); else groups.set(host, [hit]);
  }

  const edits: { from: number; to: number; text: string }[] = [];
  for (const h of loose) {
    // An unquoted `[[X]]` is a flow sequence in a flow sequence: only plain-safe text may stay unquoted.
    const safe = !/[,\[\]{}]|: | #|:$|^[\s!&*|>'"%@`?:#-]|\s$/.test(h.inner);
    edits.push({ from: h.from, to: h.to, text: safe ? "[[" + h.inner + "]]" : JSON.stringify("[[" + h.inner + "]]") });
  }
  for (const [host, hits] of groups) {
    const [a, b] = host!.range!;
    const esc = host!.type === "QUOTE_SINGLE" ? (t: string) => t.replace(/'/g, "''")
      : host!.type === "QUOTE_DOUBLE" ? (t: string) => t.replace(/[\\"]/g, (c) => "\\" + c) : (t: string) => t;
    let token = yaml.slice(a, b);
    for (const h of [...hits].sort((x, y) => y.from - x.from)) token = token.slice(0, h.from - a) + esc("[[" + h.inner + "]]") + token.slice(h.to - a);
    if (host!.type === "PLAIN" && /: | #|:$/.test(token)) token = JSON.stringify(token.replace(/\s*\n\s*/g, " "));
    edits.push({ from: a, to: b, text: token });
  }
  edits.sort((x, y) => y.from - x.from);
  let out = yaml;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out === yaml ? fm : fm.slice(0, y0) + out + fm.slice(y0 + yaml.length);
}
