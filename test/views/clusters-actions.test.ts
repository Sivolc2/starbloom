import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sortSegments, labelChoices, labelTargets, labelAll, describeLabelReport, isConflictError, clusterNotePath, wikiLinkTo, buildClusterNote,
} from "../../client/views/clusters-core.ts";
import type { Cluster } from "../../core/types.ts";
import type { LabelBlock } from "../../client/views/clusters-core.ts";

const seg = (id: string, path: string, date?: string, heading = "", startLine = 0, preview = "p") => ({ id, path, heading, startLine, date, score: 1, preview });

test("sortSegments: oldest first, undated last, stable by place", () => {
  const s = [seg("a", "z.md"), seg("b", "Daily/2026-02-01.md", "2026-02-01"), seg("c", "Daily/2026-01-01.md", "2026-01-01", "", 9), seg("d", "Daily/2026-01-01.md", "2026-01-01", "", 2)];
  assert.deepEqual(sortSegments(s).map((x) => x.id), ["d", "c", "b", "a"]);
});

test("labelChoices flattens config.ai.labels", () => {
  assert.deepEqual(labelChoices({ kind: ["idea", "log"], mood: ["calm"] }), [{ field: "kind", value: "idea" }, { field: "kind", value: "log" }, { field: "mood", value: "calm" }]);
  assert.deepEqual(labelChoices(undefined), []);
});

test("labelTargets: skips blocks that already have the value, expands note-level segments", () => {
  const blocks: LabelBlock[] = [
    { id: "h:1", path: "a.md", type: "paragraph", fields: { Kind: "Idea" }, text: "x" },
    { id: "h:2", path: "a.md", type: "paragraph", fields: {}, text: "y" },
    { id: "h:3", path: "a.md", type: "code", fields: {}, text: "z" },
    { id: "h:4", path: "b.md", type: "task", fields: { kind: "log" }, text: "w" },
  ];
  const r = labelTargets([{ id: "h:1", path: "a.md" }, { id: "h:2", path: "a.md" }, { id: "h:4", path: "b.md" }], blocks, "kind", "idea");
  assert.deepEqual(r.targets, [{ path: "a.md", blockId: "h:2" }, { path: "b.md", blockId: "h:4" }]);
  assert.equal(r.already, 1);
  const notes = labelTargets([{ id: "note:a.md", path: "a.md" }], blocks, "kind", "log");
  assert.deepEqual(notes.targets.map((t) => t.blockId), ["h:1", "h:2"], "code block excluded");
  assert.deepEqual(labelTargets([{ id: "note:a.md", path: "a.md" }], null, "kind", "x").targets, []);
  assert.deepEqual(labelTargets([{ id: "h:9", path: "q.md" }, { id: "h:9", path: "q.md" }], null, "kind", "x").targets.length, 1, "deduplicated");
});

test("labelAll counts written, 409 conflicts and other failures; one failure does not stop the rest", async () => {
  const seen: string[] = [];
  const rep = await labelAll(
    ["1", "2", "3", "4"].map((b) => ({ path: "a.md", blockId: b })),
    async (t) => {
      seen.push(t.blockId);
      if (t.blockId === "2") throw new Error("block no longer exists (the note changed); refresh and try again");
      if (t.blockId === "3") throw new Error("invalid label value");
    },
  );
  assert.deepEqual(seen, ["1", "2", "3", "4"]);
  assert.deepEqual(rep, { written: 2, conflicts: 1, failed: 1, firstError: "invalid label value" });
  const d = describeLabelReport(rep, "kind", "idea", 3);
  assert.equal(d.kind, "error");
  assert.match(d.text, /Labelled 2 blocks \[kind:: idea\]; 3 already had it; 1 skipped because the note changed \(409\); 1 failed: invalid label value/);
  assert.equal(describeLabelReport({ written: 1, conflicts: 0, failed: 0 }, "k", "v").kind, "success");
  assert.equal(describeLabelReport({ written: 1, conflicts: 2, failed: 0 }, "k", "v").kind, "info");
  assert.ok(isConflictError(new Error("409 Conflict")) && !isConflictError(new Error("500 boom")));
});

test("clusterNotePath and wikiLinkTo", () => {
  assert.equal(clusterNotePath("coffee, morning: focus?"), "Clusters/coffee, morning focus.md");
  assert.equal(clusterNotePath("coffee", "Clusters", 3), "Clusters/coffee 3.md");
  assert.equal(clusterNotePath("///"), "Clusters/Cluster.md");
  assert.equal(wikiLinkTo("Daily/2026-11-28.md", "Evening reflection"), "[[Daily/2026-11-28#Evening reflection]]");
  assert.equal(wikiLinkTo("A.md", "a [b] #c|d"), "[[A#a b c d]]");
  assert.equal(wikiLinkTo("A.md", ""), "[[A]]");
});

test("buildClusterNote: heading, terms, quotes with link and date, oldest first, no live tasks", () => {
  const c: Cluster = {
    id: "c1", label: "coffee, sleep", terms: ["coffee", "sleep", "morning"],
    segments: [seg("b", "Daily/2026-02-02.md", "2026-02-02", "Evening reflection", 4, "preview b"), seg("a", "Daily/2026-02-01.md", "2026-02-01", "Morning", 2, "preview a"), seg("u", "Notes.md", undefined, "", 0, "no date")],
  };
  const texts = new Map([["Daily/2026-02-01.md\0a", "Line one\n- [ ] buy beans\nline three"]]);
  const md = buildClusterNote(c, texts, "2026-12-01");
  assert.match(md, /^# coffee, sleep\n\nTop terms: coffee, sleep, morning\n\n3 blocks gathered on 2026-12-01\./);
  assert.ok(md.indexOf("Line one") < md.indexOf("preview b") && md.indexOf("preview b") < md.indexOf("no date"));
  assert.match(md, /> Line one\n> - buy beans\n> line three\n>\n> \[\[Daily\/2026-02-01#Morning\]\] · 2026-02-01/);
  assert.match(md, /> \[\[Notes\]\] · undated/);
  assert.doesNotMatch(md, /\[ \]/);
});
