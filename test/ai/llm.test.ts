import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { AiEngine } from "../../server/ai/engine.ts";
import { makeHost, tmpVault, startMock, readFileSync, existsSync, join, type Mock } from "./helpers.ts";
import { readdirSync } from "node:fs";

let mock: Mock;
before(async () => { mock = await startMock(); process.env.STARBLOOM_TEST_KEY = "sk-secret-123"; });
after(async () => { await mock.close(); delete process.env.STARBLOOM_TEST_KEY; });

const files: Record<string, string> = {};
for (let d = 1; d <= 6; d++) {
  files[`Daily/2026-03-0${d}.md`] =
    `# d${d}\n\nDecided to protect mornings for deep work number ${d}.\n\nWhy does the coffee taste sour today?\n\nWalked along the river and listened to birds singing.\n\nSpent hours debugging the parser grammar problem.\n`;
}

function setup(ai: Record<string, unknown>) {
  const root = tmpVault(files);
  const host = makeHost(root, files);
  host.setConfig(ai as any);
  mock.requests.length = 0;
  mock.mode.embeddings = "ok"; mock.mode.chat = "ok";
  return { root, host, engine: new AiEngine(host) };
}
const emb = () => ({ embeddings: { provider: "openai-compatible" as const, baseUrl: mock.url, model: "fake-embed", apiKeyEnv: "STARBLOOM_TEST_KEY" } });
const chat = () => ({ chat: { provider: "openai-compatible" as const, baseUrl: mock.url, model: "fake-chat", apiKeyEnv: "STARBLOOM_TEST_KEY" } });

test("embeddings: used for clustering/retrieval, batched, cached on disk, key sent as Bearer but never persisted", async () => {
  const { root, engine } = setup(emb());
  const r = await engine.cluster({ query: "path:Daily/", k: 3 });
  assert.match(r.method, /^embeddings:fake-embed\+kmeans\(k=3\)/);
  const calls = mock.requests.filter((q) => q.url === "/v1/embeddings");
  assert.ok(calls.length >= 1 && calls.every((c) => c.auth === "Bearer sk-secret-123" && c.body.model === "fake-embed"));
  assert.ok(calls.every((c) => c.body.input.length <= 64));
  const file = join(root, ".starbloom", "cache", "embeddings.json");
  assert.ok(existsSync(file));
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes("sk-secret") && !raw.includes("protect mornings"), "no key and no note text in the cache");

  // a fresh engine reuses the cache: no new embedding requests for the same blocks
  mock.requests.length = 0;
  const { engine: e2 } = (() => { const h = makeHost(root, files); h.setConfig(emb() as any); return { engine: new AiEngine(h) }; })();
  await e2.cluster({ query: "path:Daily/", k: 3 });
  assert.equal(mock.requests.filter((q) => q.url === "/v1/embeddings").length, 0);

  const hits = await e2.retrieve("coffee sour", 3);
  assert.match(hits.method, /^embeddings:fake-embed\+bm25/);
  assert.match(hits.hits[0].preview, /coffee/);
  const rel = await e2.related("Daily/2026-03-01.md", 5);
  assert.match(rel.method, /^embeddings:/);
});

test("embeddings failure falls back to TF-IDF and says so in the method", async () => {
  const { engine } = setup(emb());
  mock.mode.embeddings = "fail";
  const r = await engine.cluster({ query: "path:Daily/", k: 3 });
  assert.match(r.method, /^tfidf\+kmeans \(embeddings failed: HTTP 500.*fell back to TF-IDF\)\(k=3\)/);
  assert.ok(r.clusters.length >= 2);
  const q = await engine.retrieve("coffee", 3);
  assert.match(q.method, /tfidf.*embeddings failed/);
  assert.ok(q.hits.length > 0);
  assert.equal(engine.status().embeddingsReady, false);
});

test("embeddings: unreachable server also falls back", async () => {
  const { engine } = setup({ embeddings: { provider: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1", model: "x" } });
  const r = await engine.retrieve("coffee", 3);
  assert.match(r.method, /embeddings failed/);
  assert.ok(r.hits.length > 0);
});

test("chat naming: sends only top terms + 3 short excerpts, cleans the reply, falls back to terms on failure", async () => {
  const { engine } = setup(chat());
  const named = await engine.cluster({ query: "path:Daily/", k: 3, name: true });
  assert.match(named.method, /named by fake-chat/);
  assert.ok(named.clusters.every((c) => c.label === "Morning Focus Theme"));
  const prompts = mock.requests.filter((q) => q.url === "/v1/chat/completions");
  assert.equal(prompts.length, 3);
  for (const p of prompts) {
    assert.equal(p.auth, "Bearer sk-secret-123");
    const user: string = p.body.messages[1].content;
    assert.match(user, /^Top terms: /);
    assert.equal((user.match(/\n- /g) ?? []).length, 3);
    assert.ok(user.length < 800);
  }
  mock.mode.chat = "fail";
  const failed = await engine.cluster({ query: "path:Daily/", k: 3, name: true });
  assert.match(failed.method, /3 failed, kept terms/);
  assert.ok(failed.clusters.every((c) => c.label === c.terms.slice(0, 3).join(", ")));
});

test("chat naming is skipped (with a note) when chat is not configured; nothing is sent", async () => {
  const { engine } = setup({});
  const r = await engine.cluster({ query: "path:Daily/", k: 2, name: true });
  assert.match(r.method, /naming skipped/);
  assert.equal(mock.requests.length, 0);
  assert.equal(engine.status().chat, "none");
});

test("classify with chat: validates the JSON, ignores out-of-vocabulary and out-of-range answers", async () => {
  const { engine, root } = setup(chat());
  const r = await engine.classify({ field: "kind", useChat: true, query: "path:Daily/2026-03-01.md" });
  assert.equal(r.method, "chat:fake-chat");
  assert.equal(r.suggested, 2); // the "decid" block -> decision, the "?" block -> question
  const blocks = await engine.blocks("path:Daily/2026-03-01.md", {});
  const labels = blocks.flatMap((b) => (b.suggested ?? []).map((s) => `${s.label}/${s.by}`)).sort();
  assert.deepEqual(labels, ["decision/chat", "question/chat"]);
  const side = readFileSync(join(root, ".starbloom", "labels.json"), "utf8");
  assert.ok(!side.includes("sk-secret"));
  const sent = mock.requests.find((q) => q.url === "/v1/chat/completions")!;
  assert.match(sent.body.messages[0].content, /idea, decision, question, insight, feeling, action, reference, log/);
});

test("classify with chat: garbage reply or outage falls back to the local classifier, and says so", async () => {
  const { engine } = setup(chat());
  mock.mode.chat = "garbage";
  const g = await engine.classify({ field: "kind", useChat: true });
  assert.match(g.method, /chat failed/);
  assert.match(g.method, /^local:/);
  mock.mode.chat = "fail";
  const f = await engine.classify({ field: "kind", useChat: true });
  assert.match(f.method, /chat failed \(HTTP 503/);
});

test("classify with chat when chat is not configured is a 400", async () => {
  const { engine } = setup({});
  await assert.rejects(engine.classify({ useChat: true }), (e: any) => e.status === 400);
});

test("no key and no cache files are written when AI endpoints are not configured", async () => {
  const { engine, root } = setup({});
  await engine.cluster({ query: "path:Daily/" });
  await engine.retrieve("coffee");
  assert.equal(mock.requests.length, 0);
  assert.equal(existsSync(join(root, ".starbloom")), false);
  assert.ok(!readdirSync(root).includes(".starbloom"));
});
