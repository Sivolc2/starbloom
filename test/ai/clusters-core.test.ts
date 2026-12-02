import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocksSource, sortBlocks, sparkline, dateRange, noteName } from "../../client/views/clusters-core.ts";

test("parseBlocksSource: from/limit/sort and field filters", () => {
  const s = parseBlocksSource("from: Daily/\nkind: decision\nlimit: 5\nsort: date asc\ntag: #work\n");
  assert.deepEqual(s, { query: "path:Daily/", fields: { kind: "decision", tag: "work" }, limit: 5, sort: "date-asc" });
  const t = parseBlocksSource("from: tag:project -tag:done\n// comment\nsort: path\nmood: calm");
  assert.equal(t.query, "tag:project -tag:done");
  assert.equal(t.sort, "path");
  assert.deepEqual(t.fields, { mood: "calm" });
  assert.deepEqual(parseBlocksSource(""), { query: "", fields: {}, limit: 50, sort: "date-desc" });
});

test("sortBlocks: newest first, undated last", () => {
  const list = [{ path: "a", startLine: 0 }, { path: "b", startLine: 0, date: "2026-01-02" }, { path: "c", startLine: 0, date: "2026-03-01" }];
  assert.deepEqual(sortBlocks(list, "date-desc").map((b) => b.path), ["c", "b", "a"]);
  assert.deepEqual(sortBlocks(list, "date-asc").map((b) => b.path), ["b", "c", "a"]);
});

test("sparkline buckets dates across a shared range", () => {
  const range = { min: "2026-01-01", max: "2026-01-11" };
  const s = sparkline(["2026-01-01", "2026-01-01", "2026-01-11", undefined], range, 10);
  assert.equal(s.counts.length, 10);
  assert.equal(s.counts[0], 2);
  assert.equal(s.counts[9], 1);
  assert.equal(s.counts.reduce((a, b) => a + b, 0), 3);
  assert.deepEqual(sparkline(["2026-01-01"], null, 4).counts, [0, 0, 0, 0]);
});

test("dateRange and noteName", () => {
  const seg = (date?: string) => ({ id: "x", path: "p", heading: "", startLine: 0, date, score: 1, preview: "" });
  assert.deepEqual(dateRange([{ id: "c1", label: "", terms: [], segments: [seg("2026-02-01"), seg(), seg("2026-01-05")] }]), { min: "2026-01-05", max: "2026-02-01" });
  assert.equal(dateRange([]), null);
  assert.equal(noteName("Daily/2026-11-27.md"), "2026-11-27");
});

test("mergeSmallClusters folds tiny clusters into the nearest large one", async () => {
  const { kmeans, mergeSmallClusters } = await import("../../server/ai/kmeans.ts");
  const { buildTfidf } = await import("../../server/ai/tfidf.ts");
  const docs = [
    ...Array.from({ length: 6 }, (_, i) => ["coffee", "espresso", "grind", `x${i}`]),
    ...Array.from({ length: 6 }, (_, i) => ["garden", "tomato", "compost", `y${i}`]),
    ["coffee", "unique"],
  ];
  const m = buildTfidf(docs);
  const res = kmeans(m.vecs, 3);
  const merged = mergeSmallClusters(m.vecs, res, 3);
  assert.ok(new Set(merged.assign).size <= 2);
  assert.equal(merged.assign.length, docs.length);
});
