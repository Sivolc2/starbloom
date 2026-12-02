import { test } from "node:test";
import assert from "node:assert/strict";
import * as g from "../../client/views/graph-core.ts";

test("graph block parsing", () => {
  const { state, height } = g.parseGraphBlock("from: tag:project\ncenter: [[Welcome]]\ndepth: 3\ntags: true\ncolor: tag:project = #e8462a\ncolor: path:People/ = teal\nheight: 400");
  assert.equal(state.query, "tag:project");
  assert.equal(state.center, "Welcome");
  assert.equal(state.depth, 3);
  assert.equal(state.showTags, true);
  assert.deepEqual(state.colorGroups, [{ query: "tag:project", color: "#e8462a" }, { query: "path:People/", color: "teal" }]);
  assert.equal(height, 400);
  assert.equal(g.parseGraphBlock("center: this").state.center, "this");
  assert.equal(g.parseGraphBlock("").height, 300);
});

test("color group rejects junk", () => {
  assert.equal(g.parseColorGroup("tag:x = ;drop"), null);
  assert.equal(g.parseColorGroup("nocolour"), null);
});

test("spatial index finds nodes at 2000 scale", () => {
  const items = Array.from({ length: 2000 }, (_, i) => ({ x: (i % 50) * 30, y: Math.floor(i / 50) * 30, id: i }));
  const s = new g.SpatialIndex<typeof items[0]>(40);
  s.build(items);
  assert.equal(s.find(61, 31, () => 5)?.id, 52);
  assert.equal(s.find(15, 15, () => 5), null);
  const t = performance.now();
  for (let i = 0; i < 5000; i++) s.find(Math.random() * 1500, Math.random() * 1200, () => 8);
  assert.ok(performance.now() - t < 500);
});

test("adjacency", () => {
  const a = g.adjacency([{ source: "a", target: "b" }, { source: "b", target: "c" }]);
  assert.deepEqual([...a.get("b")!].sort(), ["a", "c"]);
});
