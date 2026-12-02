import { test } from "node:test";
import assert from "node:assert/strict";
import { AiEngine, headingFeatures } from "../../server/ai/engine.ts";
import { splitBlocks } from "../../core/blocks.ts";
import { makeHost, tmpVault } from "./helpers.ts";

function setup(files: Record<string, string>) {
  const host = makeHost(tmpVault(files), files);
  return new AiEngine(host);
}

// Every block is about a different mix of the same eight words; only the heading says which kind of block it is.
const POOL = ["river", "stone", "lamp", "bread", "window", "ladder", "violin", "copper"];
function daily(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let d = 1; d <= 10; d++) {
    const w = (n: number) => POOL[(d * 3 + n * 5 + (n % 2) * d) % POOL.length];
    files[`Daily/2026-05-${String(d).padStart(2, "0")}.md`] =
      `# Day ${d}\n\n## Morning\n\nWorked with ${w(0)} and ${w(1)} and ${w(2)} today.\n\n## Evening reflection\n\nThought about ${w(3)} and ${w(4)} and ${w(5)} tonight.\n`;
  }
  return files;
}
const purity = (clusters: { segments: { heading: string }[] }[]) =>
  clusters.reduce((a, c) => {
    const n = new Map<string, number>();
    for (const s of c.segments) n.set(s.heading, (n.get(s.heading) ?? 0) + 1);
    return a + Math.max(...n.values());
  }, 0) / clusters.reduce((a, c) => a + c.segments.length, 0);

test("headingFeatures: innermost heading, namespaced, dated headings skipped", () => {
  const [b] = splitBlocks("Daily/x.md", "# 2026-05-01\n\n## Evening reflection\n\nSome text about it all.\n");
  const blocks = splitBlocks("Daily/x.md", "# 2026-05-01\n\n## Evening reflection\n\nSome text about it all.\n").filter((x) => x.type === "paragraph");
  assert.deepEqual(headingFeatures(blocks[0]), ["§evening reflection", "§evening", "§reflection"]);
  const dated = splitBlocks("Daily/y.md", "# 2026-05-01\n\nJust a paragraph here today.\n").filter((x) => x.type === "paragraph");
  assert.deepEqual(headingFeatures(dated[0]), []);
  assert.ok(b);
});

test("heading trail as a weak feature: groups blocks by their section when the words are ambiguous; off when disabled", async () => {
  const engine = setup(daily());
  const on = await engine.cluster({ query: "path:Daily/", k: 2 });
  const off = await engine.cluster({ query: "path:Daily/", k: 2, headings: false });
  assert.match(on.method, /headings/);
  assert.doesNotMatch(off.method, /headings/);
  assert.ok(purity(on.clusters) > purity(off.clusters), `purity on ${purity(on.clusters)} vs off ${purity(off.clusters)}`);
  assert.ok(purity(on.clusters) >= 0.9, `purity ${purity(on.clusters)}`);
  assert.deepEqual(on, await engine.cluster({ query: "path:Daily/", k: 2 }), "deterministic");
  // terms never contain the namespaced heading features
  assert.ok(on.clusters.every((c) => c.terms.every((t) => !t.includes("§"))));
});

test("headings default to off outside the daily folder", async () => {
  const files: Record<string, string> = {};
  for (const [p, c] of Object.entries(daily())) files[p.replace("Daily/", "Journal/")] = c;
  const engine = setup(files);
  const r = await engine.cluster({ query: "path:Journal/", k: 2 });
  assert.doesNotMatch(r.method, /headings/);
  const forced = await engine.cluster({ query: "path:Journal/", k: 2, headings: true });
  assert.match(forced.method, /headings/);
});

test("notes granularity: one segment per note, sorted into themes, deterministic", async () => {
  const files: Record<string, string> = {};
  const coffee = "coffee espresso grinder beans brew roast";
  const wood = "treehouse wood ladder platform saw hammer";
  for (let d = 1; d <= 5; d++) {
    files[`Daily/2026-06-0${d}.md`] = `# Day\n\nMorning ${coffee} and notes number ${d}.\n\nMore about ${coffee} in the cup.\n`;
    files[`Daily/2026-06-1${d}.md`] = `# Day\n\nAfternoon ${wood} and plans number ${d}.\n\nMore ${wood} outside.\n`;
  }
  const engine = setup(files);
  const r = await engine.cluster({ query: "path:Daily/", k: 2, granularity: "notes" });
  assert.match(r.method, /notes/);
  assert.equal(r.clusters.length, 2);
  for (const c of r.clusters) {
    assert.equal(c.segments.length, 5, "each note appears once");
    assert.ok(c.segments.every((s) => s.id.startsWith("note:") && s.date));
    assert.equal(new Set(c.segments.map((s) => s.path.slice(0, 13))).size, 1, "a cluster holds one theme: " + c.segments.map((s) => s.path));
  }
  assert.deepEqual(r, await engine.cluster({ query: "path:Daily/", k: 2, granularity: "notes" }));
  const passages = await engine.cluster({ query: "path:Daily/", k: 2 });
  assert.equal(passages.clusters.reduce((a, c) => a + c.segments.length, 0), 20);
  assert.match((await engine.cluster({ query: "path:Daily/2026-06-01", granularity: "notes" })).method, /fewer than 2 notes/);
});
