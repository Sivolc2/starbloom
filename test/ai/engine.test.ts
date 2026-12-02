import { test } from "node:test";
import assert from "node:assert/strict";
import { AiEngine, HttpError } from "../../server/ai/engine.ts";
import { splitBlocks } from "../../core/blocks.ts";
import { makeHost, tmpVault, loadDir, readFileSync, existsSync, join, copyDir } from "./helpers.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

// A small synthetic vault: decisions mention "decided/commit", questions mention "wonder/why".
const notes: Record<string, string> = {
  "Daily/2026-01-01.md": "# Jan 1\n\nDecided to commit to a morning routine. [kind:: decision]\n\nI decided to stop checking email early. [kind:: decision]\n\nWhy does the garden soil stay wet? [kind:: question]\n\nI wonder why my sleep drifts later. [kind:: question]\n\nDecided to commit to weekly planning.\n\nI wonder why the compost smells sour.\n\nTotally unrelated sentence about lunch plates.\n",
  "Daily/2026-01-02.md": "# Jan 2\n\nCommitted and decided on the budget plan. [kind:: decision]\n\nWonder why the coffee tastes sour? [kind:: question]\n\nDecided to commit to cold showers.\n",
  "Other.md": "# Other\n\nEspresso grinder settings and coffee brewing notes for morning.\n",
};

function setup(files = notes) {
  const root = tmpVault(files);
  const host = makeHost(root, files);
  const engine = new AiEngine(host);
  return { root, host, engine };
}

test("local classifier: suggests for unlabeled blocks, only above threshold, and writes labels.json", async () => {
  const { root, engine } = setup();
  const r = await engine.classify({ field: "kind" });
  assert.match(r.method, /^local:nearest-centroid/);
  assert.ok(r.suggested >= 2, `suggested ${r.suggested}`);
  const blocks = await engine.blocks("", {});
  const byText = (s: string) => blocks.find((b) => b.text.startsWith(s))!;
  assert.equal(byText("Decided to commit to weekly").suggested?.[0].label, "decision");
  assert.equal(byText("I wonder why the compost").suggested?.[0].label, "question");
  assert.equal(byText("Totally unrelated").suggested, undefined);
  assert.equal(byText("Decided to commit to morning routine".replace("to morning", "to a morning")).suggested, undefined, "already labelled blocks get no suggestion");
  const side = JSON.parse(readFileSync(join(root, ".starbloom", "labels.json"), "utf8"));
  const entries = Object.values(side) as any[];
  assert.ok(entries.length >= 2 && entries.every((e) => e.path && Array.isArray(e.suggestions) && Array.isArray(e.dismissed)));
  assert.ok(entries.every((e) => e.suggestions.every((s: any) => s.by === "local" && s.field === "kind" && s.score > 0 && s.score <= 1)));
});

test("local classifier: says 'not enough labelled examples' with fewer than 2 classes of 2+", async () => {
  const files = { "a.md": "Decided to rest today friend. [kind:: decision]\n\nAnother decided thing here. [kind:: decision]\n\nWonder about stars tonight. [kind:: question]\n\nUnlabeled paragraph about decided things.\n" };
  const { engine, root } = setup(files);
  const r: any = await engine.classify({ field: "kind" });
  assert.equal(r.suggested, 0);
  assert.match(r.method, /not enough labelled examples/);
  assert.equal(r.message, "not enough labelled examples");
  assert.equal(existsSync(join(root, ".starbloom", "labels.json")), false, "nothing written when nothing was suggested");
});

test("accept writes [field:: value] to the block's last line and drops the suggestion", async () => {
  const { engine, host } = setup();
  await engine.classify({ field: "kind" });
  const target = (await engine.blocks("", {})).find((b) => b.text.startsWith("Decided to commit to weekly"))!;
  const res = await engine.label({ path: target.path, blockId: target.id, field: "kind", value: "decision", action: "accept" });
  assert.ok(typeof res.mtime === "number");
  assert.match(host.files.get(target.path)!, /Decided to commit to weekly planning\. \[kind:: decision\]\n/);
  const after = (await engine.blocks("", {})).find((b) => b.id === target.id && b.path === target.path)!;
  assert.equal(after.fields.kind, "decision");
  assert.equal(after.suggested, undefined);
});

test("accept returns 409 when the block is gone, 404 for missing notes, 400 for bad input", async () => {
  const { engine, host, root } = setup();
  const b = (await engine.blocks("", {})).find((x) => x.text.startsWith("Totally unrelated"))!;
  host.files.set(b.path, host.files.get(b.path)!.replace("Totally unrelated sentence about lunch plates.", "Rewritten line entirely."));
  (await import("node:fs")).writeFileSync(join(root, b.path), host.files.get(b.path)!); // labels are applied to the file on disk
  engine.invalidate(b.path);
  await assert.rejects(engine.label({ path: b.path, blockId: b.id, field: "kind", value: "log", action: "accept" }), (e: any) => e instanceof HttpError && e.status === 409);
  await assert.rejects(engine.label({ path: "nope.md", blockId: "x", field: "kind", value: "log", action: "accept" }), (e: any) => e.status === 404);
  const live = splitBlocks(b.path, host.files.get(b.path)!)[1];
  await assert.rejects(engine.label({ path: b.path, blockId: live.id, field: "kind", value: "a]b", action: "accept" }), (e: any) => e.status === 400);
  await assert.rejects(engine.label({ path: b.path, blockId: live.id, field: "bad::field", value: "x", action: "accept" }), (e: any) => e.status === 400);
});

test("dismiss persists across engine restarts and suppresses the suggestion", async () => {
  const { engine, root, host } = setup();
  await engine.classify({ field: "kind" });
  const t = (await engine.blocks("", {})).find((b) => b.text.startsWith("I wonder why the compost"))!;
  assert.equal(t.suggested?.[0].label, "question");
  await engine.label({ path: t.path, blockId: t.id, field: "kind", value: "question", action: "dismiss" });
  assert.equal((await engine.blocks("", {})).find((b) => b.id === t.id)!.suggested, undefined);
  assert.equal(host.writes.length, 0, "dismiss never touches the note");
  const side = JSON.parse(readFileSync(join(root, ".starbloom", "labels.json"), "utf8"));
  const entry = Object.values(side).find((e: any) => e.blockId === t.id) as any;
  assert.deepEqual(entry.dismissed, [{ field: "kind", label: "question" }]);
  // new engine on the same vault: dismissal survives and a re-run does not bring it back
  const engine2 = new AiEngine(host);
  await engine2.classify({ field: "kind" });
  const again = (await engine2.blocks("", {})).find((b) => b.id === t.id)!;
  assert.equal(again.suggested, undefined);
});

test("remove deletes an inline label from the note", async () => {
  const { engine, host } = setup();
  const t = (await engine.blocks("", {})).find((b) => b.text.startsWith("Why does the garden"))!;
  await engine.label({ path: t.path, blockId: t.id, field: "kind", value: "question", action: "remove" });
  assert.match(host.files.get(t.path)!, /Why does the garden soil stay wet\?\n/);
  await assert.rejects(engine.label({ path: t.path, blockId: t.id, field: "kind", value: "question", action: "remove" }), (e: any) => e.status === 404);
});

test("blocks(): search scope and field filter", async () => {
  const { engine } = setup();
  const decisions = await engine.blocks("path:Daily/", { kind: "decision" });
  assert.equal(decisions.length, 3);
  assert.ok(decisions.every((b) => b.path.startsWith("Daily/")));
  assert.equal((await engine.blocks("", { kind: "*" })).length, 6);
  assert.equal((await engine.blocks("espresso", {})).every((b) => b.path === "Other.md"), true);
  assert.equal((await engine.blocks("path:nonexistent/", {})).length, 0);
});

test("cluster: deterministic, themed labels, dates, and honours k", async () => {
  const files: Record<string, string> = {};
  const topics = [
    ["coffee espresso grinder beans brew", "Coffee"],
    ["treehouse wood ladder platform build", "Wood"],
    ["japanese grammar kanji study vocabulary", "Japanese"],
  ];
  for (let d = 1; d <= 6; d++) {
    const day = `2026-02-0${d}`;
    files[`Daily/${day}.md`] = `# ${day}\n\n` + topics.map(([t]) => `Today I worked on ${t} again and again.`).join("\n\n") + "\n";
  }
  const { engine } = setup(files);
  const a = await engine.cluster({ query: "path:Daily/" });
  const b = await engine.cluster({ query: "path:Daily/" });
  assert.deepEqual(a, b);
  assert.equal(a.clusters.length, 3);
  assert.match(a.method, /^tfidf\+kmeans\(k=3, auto\)/);
  for (const c of a.clusters) {
    assert.equal(c.segments.length, 6);
    assert.ok(c.terms.length >= 3);
    assert.ok(c.segments.every((s) => /^2026-02-0\d$/.test(s.date!)));
    assert.ok(c.segments.every((s) => s.preview.length > 0));
  }
  const two = await engine.cluster({ query: "path:Daily/", k: 2 });
  assert.equal(two.clusters.length, 2);
  assert.equal((await engine.cluster({ query: "path:none/" })).clusters.length, 0);
});

test("related: nearest blocks in other notes, identical text collapsed", async () => {
  const { engine } = setup();
  const r = await engine.related("Other.md", 5);
  assert.ok(r.hits.length >= 1);
  assert.ok(r.hits.every((h) => h.path !== "Other.md"));
  assert.ok(r.hits.some((h) => /coffee/i.test(h.preview)), "the coffee block in another note is found");
  const none = await engine.related("Missing.md");
  assert.deepEqual(none.hits, []);
});

test("retrieve: query -> blocks, with bm25 boost", async () => {
  const { engine } = setup();
  const r = await engine.retrieve("coffee espresso", 5);
  assert.equal(r.hits[0].path, "Other.md");
  assert.match(r.method, /tfidf\+bm25/);
  assert.ok(r.hits[0].score > 0);
  assert.deepEqual((await engine.retrieve("   ")).hits, []);
  assert.deepEqual((await engine.retrieve("zzzzqqqq")).hits, []);
});

test("changes invalidate caches", async () => {
  const { engine, host } = setup();
  assert.equal((await engine.retrieve("quantum entanglement")).hits.length, 0);
  await host.writeNote("New.md", "Quantum entanglement is spooky action at a distance.\n");
  const r = await engine.retrieve("quantum entanglement");
  assert.equal(r.hits[0]?.path, "New.md");
});

test("demo vault: classifies and clusters daily notes end to end (on a temp copy)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "starbloom-demo-"));
  copyDir(new URL("../../demo-vault", import.meta.url).pathname, dir);
  const files = loadDir(dir);
  const host = makeHost(dir, files);
  const engine = new AiEngine(host);
  const c = await engine.cluster({ query: "path:Daily/" });
  assert.ok(c.clusters.length >= 2, c.method);
  const total = c.clusters.reduce((a, x) => a + x.segments.length, 0);
  assert.ok(total > 50);
  const decisions = await engine.blocks("path:Daily/", { kind: "decision" });
  assert.ok(decisions.length >= 5);
  const cls: any = await engine.classify({ field: "kind", query: "path:Daily/" });
  assert.ok(typeof cls.method === "string");
});

test("concurrent accepts on one note both land (writes are serialised per note)", async () => {
  const { engine, host } = setup();
  const blocks = await engine.blocks("", {});
  const a = blocks.find((b) => b.text.startsWith("Decided to commit to weekly"))!;
  const b = blocks.find((x) => x.text.startsWith("I wonder why the compost"))!;
  assert.equal(a.path, b.path);
  const write = host.writeNote.bind(host);
  host.writeNote = async (p, c) => { await new Promise((r) => setTimeout(r, 15)); return write(p, c); }; // widen the read-modify-write window
  await Promise.all([
    engine.label({ path: a.path, blockId: a.id, field: "kind", value: "decision", action: "accept" }),
    engine.label({ path: b.path, blockId: b.id, field: "kind", value: "question", action: "accept" }),
  ]);
  const text = host.files.get(a.path)!;
  assert.match(text, /Decided to commit to weekly planning\. \[kind:: decision\]/);
  assert.match(text, /I wonder why the compost smells sour\. \[kind:: question\]/);
});

test("concurrent dismissals all reach the sidecar", async () => {
  const { engine, root } = setup();
  const blocks = await engine.blocks("", {});
  const [a, b] = [blocks[0], blocks[1]];
  await Promise.all([
    engine.label({ path: a.path, blockId: a.id, field: "kind", value: "x", action: "dismiss" }),
    engine.label({ path: b.path, blockId: b.id, field: "kind", value: "y", action: "dismiss" }),
  ]);
  const side = JSON.parse(readFileSync(join(root, ".starbloom", "labels.json"), "utf8"));
  assert.equal(Object.keys(side).length, 2);
});

test("accept builds on what is on disk, not the cache: an unindexed outside edit survives", async () => {
  const { engine, host, root } = setup();
  const { writeFileSync } = await import("node:fs");
  const t = (await engine.blocks("", {})).find((b) => b.text.startsWith("Totally unrelated"))!;
  const onDisk = host.files.get(t.path)! + "\nAdded outside the app.\n";
  writeFileSync(join(root, t.path), onDisk); // the watcher has not seen this: host cache and index are stale
  await engine.label({ path: t.path, blockId: t.id, field: "kind", value: "log", action: "accept" });
  const final = readFileSync(join(root, t.path), "utf8");
  assert.match(final, /Totally unrelated sentence about lunch plates\. \[kind:: log\]/);
  assert.match(final, /Added outside the app\./, "the outside edit was not overwritten");
  await assert.rejects(engine.label({ path: "../escape.md", blockId: t.id, field: "kind", value: "log", action: "accept" }), (e: any) => e.status === 400);
  await assert.rejects(engine.label({ path: "Missing.md", blockId: t.id, field: "kind", value: "log", action: "accept" }), (e: any) => e.status === 404);
});
