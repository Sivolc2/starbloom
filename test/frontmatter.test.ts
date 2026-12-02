import test from "node:test";
import assert from "node:assert/strict";
import { setFrontmatter } from "../core/frontmatter-edit.ts";
import { parseNote } from "../core/parse.ts";

test("frontmatter: keeps comments, key order and the body byte-for-byte", () => {
  const body = "# Title\r\n\n  weird   spacing\ttabs\n\n---\n\nend without newline";
  const src = "---\n# a leading comment\ntitle: Hello # trailing comment\nstatus: todo\n\n# section\ntags: [a, b]\nold: x\n---\n" + body;
  const out = setFrontmatter(src, { status: "done", due: "2026-12-01" }, ["old"]);
  assert.equal(out, "---\n# a leading comment\ntitle: Hello # trailing comment\nstatus: done\n\n# section\ntags: [a, b]\ndue: 2026-12-01\n---\n" + body);
  assert.ok(out.endsWith(body));
});

test("frontmatter: creates a block when there is none", () => {
  assert.equal(setFrontmatter("Just text\n", { status: "new", tags: ["a", "b"] }), "---\nstatus: new\ntags:\n  - a\n  - b\n---\nJust text\n");
  assert.equal(setFrontmatter("", { a: 1 }), "---\na: 1\n---\n");
});

test("frontmatter: values parse back; nested values and numbers", () => {
  const out = setFrontmatter("---\na: 1\n---\nbody", { n: 3, ok: true, obj: { x: [1, 2] }, s: "has: colon" }, []);
  const meta = parseNote("x.md", out);
  assert.deepEqual(meta.frontmatter, { a: 1, n: 3, ok: true, obj: { x: [1, 2] }, s: "has: colon" });
  assert.equal(out.slice(meta.bodyStart), "body");
});

test("frontmatter: unsetting everything removes the block; unknown keys are ignored", () => {
  assert.equal(setFrontmatter("---\na: 1\n---\nbody\n", {}, ["a"]), "body\n");
  assert.equal(setFrontmatter("---\na: 1\n---\nbody\n", {}, ["zzz"]), "---\na: 1\n---\nbody\n");
});

test("frontmatter: CRLF files keep CRLF; closing marker style kept", () => {
  assert.equal(setFrontmatter("---\r\na: 1\r\n---\r\nbody\r\n", { b: 2 }, []), "---\r\na: 1\r\nb: 2\r\n---\r\nbody\r\n");
  assert.equal(setFrontmatter("---\na: 1\n...\nbody", { a: 2 }, []), "---\na: 2\n...\nbody");
});

test("frontmatter: long strings are not re-wrapped; invalid YAML throws instead of clobbering", () => {
  const long = "word ".repeat(60).trim();
  assert.ok(setFrontmatter("---\na: 1\n---\n", { d: long }, []).includes("d: " + long + "\n"));
  assert.throws(() => setFrontmatter("---\ntitle: [unclosed\n---\nbody", { a: 1 }, []), /not valid YAML/);
});
