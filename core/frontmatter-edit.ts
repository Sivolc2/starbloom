// Edit YAML frontmatter keys without disturbing comments, key order or the note body.
import { parseDocument, YAMLMap, isMap } from "yaml";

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
