// Test helpers: a fake AiHost over a temp vault, and a mock OpenAI-compatible HTTP server.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import http from "node:http";
import { parseNote } from "../../core/parse.ts";
import { VaultIndex } from "../../core/vault-index.ts";
import { DEFAULT_CONFIG } from "../../core/types.ts";
import type { StarbloomConfig, IndexedNote } from "../../core/types.ts";
import type { AiHost } from "../../server/ai/host.ts";

export function tmpVault(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "starbloom-ai-"));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

export function copyDir(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const a = join(from, name), b = join(to, name);
    if (statSync(a).isDirectory()) copyDir(a, b); else writeFileSync(b, readFileSync(a));
  }
}

export interface TestHost extends AiHost {
  files: Map<string, string>;
  setConfig(c: Partial<StarbloomConfig["ai"]>): void;
  writes: string[];
}

export function makeHost(root: string, files: Record<string, string>): TestHost {
  const contents = new Map(Object.entries(files));
  const index = new VaultIndex();
  const listeners: ((p: string) => void)[] = [];
  let ai = structuredClone(DEFAULT_CONFIG.ai);
  const reindex = (path: string) => {
    const src = contents.get(path)!;
    const n: IndexedNote = { ...parseNote(path, src), mtime: Date.now(), ctime: Date.now(), size: src.length };
    index.upsert({ path, kind: "note", size: src.length, mtime: n.mtime }, n);
  };
  for (const p of contents.keys()) reindex(p);
  const host: TestHost = {
    root, index, files: contents, writes: [],
    content: (p) => contents.get(p),
    config: () => ({ ...DEFAULT_CONFIG, ai }),
    setConfig: (c) => { ai = { ...ai, ...c }; },
    async writeNote(path, content) {
      contents.set(path, content);
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
      host.writes.push(path);
      reindex(path);
      for (const l of listeners) l(path);
      return Date.now();
    },
    onChange: (cb) => { listeners.push(cb); },
  };
  return host;
}

export function loadDir(dir: string, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) Object.assign(out, loadDir(full, prefix + name + "/"));
    else if (name.endsWith(".md")) out[prefix + name] = readFileSync(full, "utf8");
  }
  return out;
}

export interface Mock {
  url: string;
  requests: { url: string; auth?: string; body: any }[];
  mode: { embeddings: "ok" | "fail"; chat: "ok" | "fail" | "garbage" };
  close(): Promise<void>;
}

/** Hash a text into a small deterministic dense vector (word-bucket counts). */
export function fakeEmbed(text: string, dim = 32): number[] {
  const v = new Array(dim).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % dim] += 1;
  }
  return v;
}

export async function startMock(): Promise<Mock> {
  const requests: Mock["requests"] = [];
  const mode: Mock["mode"] = { embeddings: "ok", chat: "ok" };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      requests.push({ url: req.url ?? "", auth: req.headers.authorization, body });
      const json = (status: number, o: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.url === "/v1/embeddings") {
        if (mode.embeddings === "fail") return json(500, { error: "boom" });
        const input: string[] = body.input;
        return json(200, { data: input.map((t, i) => ({ index: i, embedding: fakeEmbed(t) })) });
      }
      if (req.url === "/v1/chat/completions") {
        if (mode.chat === "fail") return json(503, { error: "down" });
        const sys: string = body.messages[0].content;
        const user: string = body.messages[1].content;
        if (mode.chat === "garbage") return json(200, { choices: [{ message: { content: "sorry, I cannot do that" } }] });
        if (sys.includes("summarise")) {
          return json(200, { choices: [{ message: { content: `Summary of ${user.split("\n\n").length} excerpts.` } }] });
        }
        if (sys.includes("name themes")) {
          return json(200, { choices: [{ message: { content: '"Morning Focus Theme."' } }] });
        }
        // classification: label every passage mentioning "decid" as decision, "?" as question, others null/invalid
        const rows = user.split("\n").map((l) => /^(\d+)\.\s(.*)$/.exec(l)).filter(Boolean) as RegExpExecArray[];
        const labels = rows.map((m) => {
          const t = m[2].toLowerCase();
          const label = t.includes("decid") ? "decision" : t.includes("?") ? "question" : t.includes("wacky") ? "not-in-vocab" : null;
          return { i: Number(m[1]), label, score: 0.9 };
        });
        labels.push({ i: 999, label: "idea", score: 1 }); // out of range: must be ignored
        return json(200, { choices: [{ message: { content: "```json\n" + JSON.stringify({ labels }) + "\n```" } }] });
      }
      json(404, { error: "not found" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/v1`, requests, mode, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

export { existsSync, readFileSync, join };
