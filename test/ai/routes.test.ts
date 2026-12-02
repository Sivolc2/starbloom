import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAiRoutes } from "../../server/ai/index.ts";
import { makeHost, tmpVault } from "./helpers.ts";

const files = {
  "Daily/2026-04-01.md": "# One\n\nDecided to rest. [kind:: decision]\n\nDecided to ship the thing. [kind:: decision]\n\nWonder why it rains? [kind:: question]\n\nWonder why it snows? [kind:: question]\n\nDecided to plan next week.\n",
  "Daily/2026-04-02.md": "# Two\n\nWonder why it hails today.\n\nRaining coffee tastes sour.\n",
};
let server: http.Server, base: string;
const host = makeHost(tmpVault(files), files);

before(async () => {
  const routes = createAiRoutes(host);
  server = http.createServer(async (req, res) => {
    if (!(await routes(req, res, new URL(req.url!, "http://x")))) { res.writeHead(404); res.end("{}"); }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

const get = (p: string) => fetch(base + p).then(async (r) => ({ status: r.status, body: await r.json() as any }));
const post = (p: string, b: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() as any }));

test("/api/ai/entries lists dated entries inside notes, sorted by date, narrowed by query terms", async () => {
  const f = {
    "Journal 2026.md": "# Journal\n\n### Nov 22\n\nwalked by the river\n\n### Nov 20\n\nplanted bulbs\n\n2026-11-22\n\nsecond note that day about rivers\n",
    "Topic.md": "---\ncreated: 2026-01-01\n---\n## Nov 21\n\nsolo entry\n",
  };
  const h2 = makeHost(tmpVault(f), f);
  const routes = createAiRoutes(h2);
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url!, "http://x")))) { res.writeHead(404); res.end("{}"); } });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const b2 = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const all = await fetch(b2 + "/api/ai/entries").then((r) => r.json() as Promise<any>);
    assert.deepEqual(all.entries.map((e: any) => [e.date, e.path]), [["2026-11-20", "Journal 2026.md"], ["2026-11-21", "Topic.md"], ["2026-11-22", "Journal 2026.md"], ["2026-11-22", "Journal 2026.md"]]);
    assert.deepEqual(Object.keys(all.entries[0]).sort(), ["date", "endLine", "heading", "path", "preview", "startLine"]);
    assert.match(all.entries[0].preview, /planted bulbs/);
    const q = await fetch(b2 + "/api/ai/entries?q=" + encodeURIComponent("river")).then((r) => r.json() as Promise<any>);
    assert.equal(q.entries.length, 2, "only entries whose own text matches");
    const seg = await fetch(b2 + "/api/ai/segments").then((r) => r.json() as Promise<any>);
    assert.ok(seg.segments.some((s: any) => s.date === "2026-11-20"), "blocks carry marker dates");
  } finally { srv.closeAllConnections(); srv.close(); }
});

test("every route answers with the documented shape", async () => {
  const st = await get("/api/ai/status");
  assert.equal(st.status, 200);
  assert.deepEqual(Object.keys(st.body).slice(0, 4), ["embeddings", "chat", "segments", "ready"]);
  assert.equal(st.body.embeddings, "local");
  assert.equal(st.body.chat, "none");

  const seg = await get("/api/ai/segments?q=" + encodeURIComponent("path:Daily/"));
  assert.ok(seg.body.segments.length >= 8);

  const cl = await post("/api/ai/cluster", { query: "path:Daily/", k: 2 });
  assert.equal(cl.body.clusters.length, 2);
  assert.ok(cl.body.method.startsWith("tfidf+kmeans"));

  const rel = await get("/api/ai/related?path=" + encodeURIComponent("Daily/2026-04-02.md") + "&limit=3");
  assert.ok(rel.body.hits.length >= 1 && rel.body.hits.length <= 3);
  assert.deepEqual(Object.keys(rel.body.hits[0]).sort(), ["heading", "path", "preview", "score", "segmentId", "startLine"]);

  const ret = await get("/api/ai/retrieve?q=coffee&limit=2");
  assert.match(ret.body.hits[0].preview, /coffee/);
  assert.ok(ret.body.method.includes("bm25"));

  const bl = await post("/api/blocks", { query: "", fields: { kind: "decision" } });
  assert.equal(bl.body.blocks.length, 2);

  const cls = await post("/api/blocks/classify", { field: "kind" });
  assert.equal(cls.status, 200);
  assert.ok(cls.body.suggested >= 1, JSON.stringify(cls.body));
  const withSug = (await post("/api/blocks", { query: "path:2026-04-02", fields: {} })).body.blocks.filter((b: any) => b.suggested);
  assert.ok(withSug.length >= 1);

  const s = (await post("/api/blocks", { query: "", fields: {} })).body.blocks.find((b: any) => b.text.startsWith("Decided to plan"));
  assert.ok(s.suggested?.length, "suggested is merged into /api/blocks");
  const acc = await post("/api/blocks/label", { path: s.path, blockId: s.id, field: "kind", value: s.suggested[0].label, action: "accept" });
  assert.equal(acc.status, 200);
  assert.ok(typeof acc.body.mtime === "number");
  assert.match(host.files.get(s.path)!, /Decided to plan next week\. \[kind:: decision\]/);
  const gone = await post("/api/blocks/label", { path: s.path, blockId: "h:nonexistent", field: "kind", value: "decision", action: "accept" });
  assert.equal(gone.status, 409);
  const dis = await post("/api/blocks/label", { path: s.path, blockId: "h:whatever", field: "kind", value: "idea", action: "dismiss" });
  assert.equal(dis.status, 200);
});

test("errors are JSON; unknown /api/ai routes are 404 handled here; other paths are not ours", async () => {
  assert.equal((await get("/api/ai/related")).status, 400);
  assert.equal((await get("/api/ai/nope")).status, 404);
  assert.equal((await get("/api/blocks")).status, 405);
  const bad = await fetch(base + "/api/ai/cluster", { method: "POST", body: "{not json" });
  assert.equal(bad.status, 400);
  assert.ok((await bad.json() as any).error);
  assert.equal((await get("/api/file")).status, 404); // falls through (test server's own 404)
  assert.equal((await post("/api/blocks/label", { path: "x.md", blockId: "a", field: "kind", value: "x", action: "explode" })).status, 400);
});
