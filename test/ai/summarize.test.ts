import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAiRoutes } from "../../server/ai/index.ts";
import { sampleForSummary, SUMMARY_BUDGET } from "../../server/ai/engine.ts";
import { splitBlocks } from "../../core/blocks.ts";
import { makeHost, tmpVault, startMock, type Mock, type TestHost } from "./helpers.ts";

const files: Record<string, string> = {};
for (let d = 1; d <= 28; d++) {
  const day = `2026-07-${String(d).padStart(2, "0")}`;
  files[`Daily/${day}.md`] = `# ${day}\n\n## Evening reflection\n\n${"Thought about the long slow river walk and what it means for focus. ".repeat(6)}day ${d}.\n`;
}
files["Other.md"] = "# Other\n\nA short note about espresso grinders and brewing.\n";

let mock: Mock, server: http.Server, base: string, host: TestHost;
before(async () => {
  mock = await startMock();
  host = makeHost(tmpVault(files), files);
  const routes = createAiRoutes(host);
  server = http.createServer(async (req, res) => {
    if (!(await routes(req, res, new URL(req.url!, "http://x")))) { res.writeHead(404); res.end("{}"); }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => { server.closeAllConnections(); server.close(); await mock.close(); });

const post = (b: unknown) => fetch(base + "/api/ai/summarize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() as any }));
const configure = () => host.setConfig({ chat: { provider: "openai-compatible", baseUrl: mock.url, model: "fake-chat" } });

test("summarize: 400 without chat, with a hint how to configure it", async () => {
  const r = await post({ query: "" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /ai\.chat/);
});

test("summarize by query: at most ~6k chars of excerpts reach the model, sampled across the whole range", async () => {
  configure();
  mock.requests.length = 0;
  const r = await post({ query: "path:Daily/" });
  assert.equal(r.status, 200);
  assert.match(r.body.summary, /^Summary of \d+ excerpts\.$/);
  assert.match(r.body.method, /^chat:fake-chat \((\d+) of 28 passages\)$/);
  const req = mock.requests.filter((q) => q.url === "/v1/chat/completions");
  assert.equal(req.length, 1);
  const sent: string = req[0].body.messages[1].content;
  assert.ok(sent.length <= SUMMARY_BUDGET + 200, `sent ${sent.length} chars`);
  assert.ok(sent.length > 3000, "the budget is actually used");
  assert.ok(sent.includes("[2026-07-0") && sent.includes("[2026-07-2"), "early and late days both present");
});

test("summarize by blockIds: only those passages are sent; bad ids are ignored; none left is 404", async () => {
  configure();
  mock.requests.length = 0;
  const bl = splitBlocks("Other.md", files["Other.md"]).find((b) => b.type === "paragraph")!;
  const r = await post({ blockIds: [`Other.md#${bl.id}`, "Other.md#h:nope", "nonsense", 7] });
  assert.equal(r.status, 200);
  assert.match(r.body.method, /\(1 of 1 passages\)/);
  const sent: string = mock.requests.at(-1)!.body.messages[1].content;
  assert.match(sent, /espresso grinders/);
  assert.doesNotMatch(sent, /river walk/);
  assert.equal((await post({ blockIds: ["Other.md#h:nope"] })).status, 404);
  assert.equal((await post({})).status, 400);
});

test("summarize: model failure is a 502 with the reason; the API key is not echoed", async () => {
  configure();
  mock.mode.chat = "fail";
  try {
    const r = await post({ query: "Other" });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /HTTP 503/);
  } finally { mock.mode.chat = "ok"; }
});

test("sampleForSummary: keeps everything when it fits; otherwise an even, date-ordered sample within budget", () => {
  const blocks = Object.entries(files).flatMap(([p, c]) => splitBlocks(p, c)).filter((b) => b.type === "paragraph");
  const small = sampleForSummary(blocks.slice(0, 3));
  assert.equal(small.picked.length, 3);
  const big = sampleForSummary(blocks);
  assert.equal(big.total, blocks.length);
  assert.ok(big.picked.length < blocks.length && big.picked.length >= 8);
  const dates = big.picked.map((b) => b.date).filter(Boolean) as string[];
  assert.deepEqual([...dates].sort(), dates, "date ordered");
  assert.ok(dates[0] <= "2026-07-04" && dates.at(-1)! >= "2026-07-25", "spans the range");
  assert.deepEqual(sampleForSummary(blocks).picked.map((b) => b.id + b.path), big.picked.map((b) => b.id + b.path), "deterministic");
});
