import { test } from "node:test";
import assert from "node:assert/strict";
import { splitBlocks, addFieldToBlock, removeFieldFromBlock, plainText } from "../../core/blocks.ts";
import { loadDir } from "./helpers.ts";

const demo = loadDir(new URL("../../demo-vault", import.meta.url).pathname);

test("splits a daily note into heading/paragraph/task blocks with dates and labels", () => {
  const path = "Daily/2026-11-27.md";
  const blocks = splitBlocks(path, demo[path]);
  const types = blocks.map((b) => b.type);
  assert.deepEqual(types, ["heading", "heading", "paragraph", "heading", "paragraph", "heading", "paragraph", "task", "paragraph"]);
  assert.ok(blocks.every((b) => b.date === "2026-11-27"));
  const decision = blocks.find((b) => b.fields.kind === "decision")!;
  assert.match(decision.text, /protect mornings/);
  assert.deepEqual(decision.headings, ["Friday 27 November 2026", "Evening reflection"]);
  assert.ok(blocks[0].startLine >= 4, "frontmatter is skipped");
});

test("ids are stable across unrelated edits and unique within a note", () => {
  const src = "# T\n\nAlpha paragraph here.\n\nBeta paragraph there.\n\nAlpha paragraph here.\n";
  const a = splitBlocks("n.md", src);
  const ids = a.map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.some((i) => i.endsWith("~2")), "duplicate text gets ~2");
  const edited = src.replace("Beta paragraph there.", "Completely different beta text now.").replace("# T", "# T\n\nNew first block inserted.");
  const b = splitBlocks("n.md", edited);
  const alpha = (list: typeof a) => list.filter((x) => x.text.startsWith("Alpha")).map((x) => x.id);
  assert.deepEqual(alpha(b), alpha(a));
});

test("labelling or ticking a block does not change its id", () => {
  const a = splitBlocks("n.md", "- [ ] Call the plumber #home\n")[0];
  const b = splitBlocks("n.md", "- [x] Call the plumber #home [kind:: action]\n")[0];
  assert.equal(a.id, b.id);
  assert.equal(a.type, "task");
  assert.deepEqual(b.tags, ["home"]);
  assert.equal(b.fields.kind, "action");
});

test("explicit anchors become ids (inline and on their own line)", () => {
  const blocks = splitBlocks("n.md", "First one ^one\n\n- item a\n- item b\n^lst\n\nPlain.\n");
  assert.equal(blocks[0].id, "one");
  assert.equal(blocks[0].anchor, "one");
  const list = blocks.filter((b) => b.type === "list");
  assert.equal(list.length, 2);
  assert.equal(list[1].anchor, "lst");
  assert.equal(blocks.at(-1)!.type, "paragraph");
});

test("lists: top-level items own their children; code, tables, quotes and callouts are single blocks", () => {
  const src = [
    "- parent one", "  - child a", "  - child b", "- parent two", "",
    "```js", "# not a heading", "", "const x = 1;", "```", "",
    "| a | b |", "|---|---|", "| 1 | 2 |", "",
    "> quote line 1", "> quote line 2", "", "> [!note] Title", "> body", "",
    "1. numbered", "2. second",
  ].join("\n");
  const blocks = splitBlocks("n.md", src);
  assert.deepEqual(blocks.map((b) => b.type), ["list", "list", "code", "table", "quote", "callout", "list", "list"]);
  assert.equal(blocks[0].text, "- parent one\n  - child a\n  - child b");
  assert.equal(blocks[2].text.split("\n").length, 5);
  assert.equal(blocks[2].headings.length, 0);
});

test("dates: filename, then frontmatter, then dated headings", () => {
  assert.equal(splitBlocks("Daily/2026-03-04.md", "---\ndate: 2020-01-01\n---\nText here ok.\n")[0].date, "2026-03-04");
  assert.equal(splitBlocks("Log.md", "---\ndate: 2025-12-24\n---\nText here ok.\n")[0].date, "2025-12-24");
  const b = splitBlocks("Log.md", "## 5 November 2026\n\nSomething happened today.\n\n## 2026-11-06\n\nAnd then more.\n");
  assert.equal(b[1].date, "2026-11-05");
  assert.equal(b[3].date, "2026-11-06");
  assert.equal(splitBlocks("Log.md", "No date at all.\n")[0].date, undefined);
});

test("inline fields, tags and own-line fields are read; code is ignored", () => {
  const blocks = splitBlocks("n.md", "Thought #idea/new and (mood:: calm) [kind:: insight]\n\nstatus:: done\n\n```\n[kind:: nope] #nope\n```\n");
  assert.deepEqual(blocks[0].tags, ["idea/new"]);
  assert.equal(blocks[0].fields.kind, "insight");
  assert.equal(blocks[0].fields.mood, "calm");
  assert.equal(blocks[1].fields.status, "done");
  assert.deepEqual(blocks[2].fields, {});
  assert.deepEqual(blocks[2].tags, []);
});

test("plainText drops labels so they never leak into features", () => {
  assert.equal(plainText("- [ ] See [[Gardening|the garden]] now [kind:: decision] ^abc"), "See the garden now");
});

test("addFieldToBlock appends to the last line, before a trailing anchor, and replaces an existing value", () => {
  const src = "Intro\n\nDecided to rest.\n\n- item one\n  - child ^c1\n";
  const [, para, list] = splitBlocks("n.md", src);
  assert.equal(addFieldToBlock(src, para, "kind", "decision"), "Intro\n\nDecided to rest. [kind:: decision]\n\n- item one\n  - child ^c1\n");
  const withAnchor = addFieldToBlock(src, list, "kind", "action");
  assert.ok(withAnchor.endsWith("  - child [kind:: action] ^c1\n"), withAnchor);
  const labelled = addFieldToBlock(src, para, "kind", "idea");
  const again = splitBlocks("n.md", labelled)[1];
  assert.equal(again.id, para.id);
  const replaced = addFieldToBlock(labelled, again, "kind", "decision");
  assert.equal((replaced.match(/\[kind::/g) ?? []).length, 1);
  assert.match(replaced, /Decided to rest\. \[kind:: decision\]/);
});

test("addFieldToBlock keeps CRLF and refuses code/tables", () => {
  const src = "Line one\r\n\r\nLine two\r\n";
  const b = splitBlocks("n.md", src)[1];
  assert.equal(addFieldToBlock(src, b, "kind", "idea"), "Line one\r\n\r\nLine two [kind:: idea]\r\n");
  const code = splitBlocks("n.md", "```\nx\n```\n")[0];
  assert.throws(() => addFieldToBlock("```\nx\n```\n", code, "kind", "idea"));
});

test("removeFieldFromBlock removes the inline field only", () => {
  const src = "Decided to rest. [kind:: decision] more #tag\n\nOther [kind:: decision]\n";
  const [a] = splitBlocks("n.md", src);
  const out = removeFieldFromBlock(src, a, "kind", "decision")!;
  assert.equal(out, "Decided to rest. more #tag\n\nOther [kind:: decision]\n");
  assert.equal(removeFieldFromBlock(src, a, "kind", "idea"), null);
  assert.equal(removeFieldFromBlock("plain\n", splitBlocks("n.md", "plain\n")[0], "kind"), null);
});

test("every demo-vault note splits without throwing and ids are unique per note", () => {
  for (const [path, src] of Object.entries(demo)) {
    const blocks = splitBlocks(path, src);
    assert.equal(new Set(blocks.map((b) => b.id)).size, blocks.length, path);
    for (const b of blocks) assert.ok(b.endLine > b.startLine && b.text.length > 0, `${path}:${b.startLine}`);
  }
});
