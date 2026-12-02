import { test } from "node:test";
import assert from "node:assert/strict";
import * as q from "../../client/views/query-core.ts";

test("splitLinks", () => {
  assert.deepEqual(q.splitLinks("by [[Ada Lovelace|Ada]] and [[Bob#h]]"), [
    { text: "by " }, { text: "Ada", link: "Ada Lovelace" }, { text: " and " }, { text: "Bob#h", link: "Bob" },
  ]);
  assert.equal(q.cellText(["[[A]]", "b"]), "A, b");
});

test("compareCells: numbers numeric, empty last in both directions", () => {
  const vals = ["10", 2, null, "x", ""];
  const asc = [...vals].sort((a, b) => q.compareCells(a, b, "asc"));
  assert.deepEqual(asc.slice(0, 2), [2, "10"]);
  assert.ok(asc.slice(-2).every((v) => v === null || v === ""));
  const desc = [...vals].sort((a, b) => q.compareCells(a, b, "desc"));
  assert.equal(desc[0], "x");
  assert.ok(desc.slice(-2).every((v) => v === null || v === ""));
});

test("excerpt", () => {
  const e = q.excerpt("---\na: 1\n---\n# Title\n\nSome **bold** [[Link|text]] here.\n\n- [ ] a task\n- third");
  assert.equal(e, "Title · Some bold text here.");
});
