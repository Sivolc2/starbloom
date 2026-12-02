// Data assumptions against the real demo vault: scope matching, daily dates, sections, graph edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseNote } from "../../core/parse.ts";
import { VaultIndex } from "../../core/vault-index.ts";
import { DEFAULT_CONFIG } from "../../core/types.ts";
import type { IndexedNote, FileEntry } from "../../core/types.ts";
import { matchingPaths } from "../../client/views/graph-filter.ts";
import { dateOf, sectionCounts, paragraphsWithTag } from "../../client/views/thread-core.ts";
import { runQuery, parseQuery } from "../../core/query.ts";

const root = new URL("../../demo-vault/", import.meta.url).pathname;
function walk(d: string, out: string[] = []): string[] {
  for (const f of readdirSync(d)) { if (f.startsWith(".")) continue; const p = join(d, f); statSync(p).isDirectory() ? walk(p, out) : out.push(p); }
  return out;
}
const idx = new VaultIndex();
const notes: IndexedNote[] = [], files: FileEntry[] = [];
for (const abs of walk(root)) {
  const rel = relative(root, abs).split("\\").join("/");
  const st = statSync(abs);
  files.push({ path: rel, kind: rel.endsWith(".md") ? "note" : "attachment", size: st.size, mtime: st.mtimeMs });
  if (rel.endsWith(".md")) notes.push({ ...parseNote(rel, readFileSync(abs, "utf8")), mtime: st.mtimeMs, ctime: st.birthtimeMs, size: st.size });
}
idx.load(notes, files);

test("default thread scope is the daily folder and every note has a filename date", () => {
  const paths = matchingPaths(`path:${DEFAULT_CONFIG.dailyFolder}/`, idx);
  assert.ok(paths.size >= 30);
  for (const p of paths) assert.equal(dateOf(idx.notes.get(p)!, DEFAULT_CONFIG.dailyFormat).source, "filename");
});

test("an evening section occurs across many notes", () => {
  const c = sectionCounts([...idx.notes.values()]);
  const ev = c.find((x) => /evening/i.test(x.name));
  assert.ok(ev && ev.count > 10, JSON.stringify(c.slice(0, 5)));
});

test("tag paragraphs found in demo daily notes for at least one tag", () => {
  let found = 0;
  const tags = [...idx.tagCounts().keys()];
  for (const t of tags) for (const n of idx.notes.values()) {
    if (!n.path.startsWith("Daily/")) continue;
    found += paragraphsWithTag(readFileSync(root + n.path, "utf8"), t).length;
  }
  assert.ok(found > 0);
});

test("graph: relation edges and local depth", () => {
  const g = idx.graph({ showOrphans: true });
  assert.ok(g.nodes.length > 10);
  const rel = g.edges.filter((e) => e.kind === "relation");
  console.log("relation edges:", rel.length, rel[0]);
  const first = g.edges[0].source;
  const local = idx.graph({ center: first, depth: 1 });
  assert.ok(local.nodes.length <= g.nodes.length);
  assert.ok(local.nodes.some((n) => n.id === first));
});

test("query runs over the demo vault", () => {
  const r = runQuery(parseQuery("from: path:Daily/\nfields: mood\nview: table"), idx);
  assert.ok(!r.error);
  assert.ok(r.total >= 30);
});
