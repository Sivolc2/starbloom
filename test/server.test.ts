// Integration tests: spawn the real server on a temp copy of demo-vault and talk HTTP to it.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

const PORT = 4511;
const ROOT = path.resolve(import.meta.dirname, "..");
let dir = "";
let outside = "";
let child: ChildProcess;

interface Res { status: number; headers: http.IncomingHttpHeaders; text: string; json: any }

function request(method: string, url: string, opts: { body?: unknown; headers?: Record<string, string>; raw?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
    const headers: Record<string, string> = { ...(body !== undefined && opts.raw === undefined ? { "content-type": "application/json" } : {}), ...opts.headers };
    const req = http.request({ host: "127.0.0.1", port: PORT, method, path: url, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode!, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const get = (u: string, headers?: Record<string, string>) => request("GET", u, { headers });
const post = (u: string, body: unknown, headers?: Record<string, string>) => request("POST", u, { body, headers });
const q = (p: string) => encodeURIComponent(p);
const read = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | undefined | false, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(25);
  }
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "starbloom-vault-"));
  fs.cpSync(path.join(ROOT, "demo-vault"), dir, { recursive: true });
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "starbloom-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "TOP SECRET");
  fs.symlinkSync(outside, path.join(dir, "escape"));
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "leak.md"));
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".obsidian"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "config"), "[core]\n");
  fs.writeFileSync(path.join(dir, ".obsidian", "app.json"), "{}");
  fs.symlinkSync(".git", path.join(dir, "gitalias"));
  fs.symlinkSync(".obsidian", path.join(dir, "obsalias"));
  fs.symlinkSync(path.join(dir, ".git", "config"), path.join(dir, "gitconf.md"));
  child = spawn(process.execPath, ["server/cli.ts", dir, "--port", String(PORT)], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on("data", (d) => { if (String(d).includes("http://")) resolve(); });
    child.on("exit", (c) => reject(new Error("server exited " + c)));
    setTimeout(() => reject(new Error("server did not start")), 8000);
  });
});

after(() => {
  child?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("cli: bad vault dir exits nonzero", async () => {
  const r = await new Promise<number | null>((resolve) => {
    const c = spawn(process.execPath, ["server/cli.ts", "/definitely/not/a/dir", "--port", "4513"], { cwd: ROOT, stdio: "ignore" });
    c.on("exit", resolve);
  });
  assert.notEqual(r, 0);
});

test("vault snapshot lists notes, files and folders; ignores dot dirs and escaping symlinks", async () => {
  const r = await get("/api/vault");
  assert.equal(r.status, 200);
  assert.ok(r.json.notes.some((n: any) => n.path === "Welcome.md"));
  assert.ok(r.json.files.some((f: any) => f.path === "attachments/pixel.svg" && f.kind === "attachment"));
  assert.ok(r.json.folders.includes("Projects"));
  assert.ok(!r.json.files.some((f: any) => f.path.startsWith("escape") || f.path === "leak.md"));
  assert.equal(r.json.config.dailyFolder, "Daily");
});

test("path safety: traversal, absolute, NUL and encoded tricks are rejected", async () => {
  fs.writeFileSync(path.join(path.dirname(dir), "starbloom-sibling-secret.md"), "nope");
  const bad = [
    "../starbloom-sibling-secret.md", "..%2fstarbloom-sibling-secret.md", "%2e%2e/starbloom-sibling-secret.md", "a/../../x.md",
    "/etc/passwd", "C:\\Windows\\win.ini", "..\\x.md", "a%00b.md", "./x.md", "",
  ];
  for (const p of bad) {
    const url = "/api/file?path=" + (p.includes("%") ? p : q(p));
    assert.equal((await get(url)).status, 400, "GET " + p);
    assert.equal((await request("PUT", url, { raw: "pwn" })).status, 400, "PUT " + p);
  }
  assert.equal((await post("/api/create", { path: "../evil.md", content: "x" })).status, 400);
  assert.equal((await post("/api/rename", { from: "Welcome.md", to: "../evil.md", updateLinks: true })).status, 400);
  assert.equal((await post("/api/delete", { path: "../starbloom-sibling-secret.md" })).status, 400);
  assert.equal((await post("/api/append", { path: "/tmp/x.md", text: "x" })).status, 400);
  assert.equal((await get("/api/raw/..%2fstarbloom-sibling-secret.md")).status === 200, false);
  assert.equal((await get("/api/raw/a/..%2f..%2fstarbloom-sibling-secret.md")).status, 400);
  assert.equal((await get("/..%2f..%2fetc/passwd")).status === 200 && (await get("/..%2f..%2fetc/passwd")).text.includes("root:"), false);
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), "evil.md")));
  fs.rmSync(path.join(path.dirname(dir), "starbloom-sibling-secret.md"));
});

test("path safety: symlinks that leave the vault are refused", async () => {
  assert.equal((await get("/api/file?path=" + q("escape/secret.txt"))).status, 403);
  assert.equal((await get("/api/file?path=leak.md")).status, 403);
  assert.equal((await get("/api/raw/escape/secret.txt")).status, 403);
  assert.equal((await request("PUT", "/api/file?path=" + q("escape/new.md"), { raw: "x" })).status, 403);
  assert.equal((await request("PUT", "/api/file?path=leak.md", { raw: "overwrite" })).status, 403);
  assert.equal((await post("/api/create", { path: "escape/deep/new.md", content: "x" })).status, 403);
  assert.equal((await post("/api/append", { path: "escape/a.md", text: "x" })).status, 403);
  assert.equal((await post("/api/rename", { from: "Welcome.md", to: "escape/Welcome.md", updateLinks: true })).status, 403);
  assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "TOP SECRET");
  assert.deepEqual(fs.readdirSync(outside), ["secret.txt"]);
});

test("path safety: .obsidian, .git, .trash and .starbloom are write-protected (any case)", async () => {
  for (const p of [".obsidian/app.json", ".git/config", ".trash/x.md", ".OBSIDIAN/x.json", ".Git/hooks/x", ".starbloom/config.json"]) {
    assert.equal((await request("PUT", "/api/file?path=" + q(p), { raw: "x" })).status, 403, p);
  }
  assert.equal((await post("/api/create", { path: ".obsidian/x.json", content: "{}" })).status, 403);
  assert.equal((await post("/api/rename", { from: "Welcome.md", to: ".git/Welcome.md", updateLinks: false })).status, 403);
  assert.equal((await get("/api/file?path=" + q(".git/config"))).status, 403);
});

test("file read/write with the 409 conflict flow", async () => {
  const r = await get("/api/file?path=Welcome.md");
  assert.equal(r.status, 200);
  const mtime = Number(r.headers["x-mtime"]);
  assert.ok(mtime > 0);
  assert.ok(r.text.startsWith("---"));

  const w1 = await request("PUT", "/api/file?path=" + q("Notes/Draft.md"), { raw: "# Draft\n", headers: { "content-type": "text/plain" } });
  assert.equal(w1.status, 200);
  assert.equal(w1.json.note.title, "Draft");
  assert.equal(read("Notes/Draft.md"), "# Draft\n");
  assert.equal(fs.readdirSync(path.join(dir, "Notes")).length, 1, "no temp files left behind");

  const w2 = await request("PUT", "/api/file?path=" + q("Notes/Draft.md"), { raw: "# Draft 2\n", headers: { "x-base-mtime": String(w1.json.mtime) } });
  assert.equal(w2.status, 200);
  // An outside edit lands...
  const later = new Date(Date.now() + 5000);
  fs.writeFileSync(path.join(dir, "Notes/Draft.md"), "outside edit\n");
  fs.utimesSync(path.join(dir, "Notes/Draft.md"), later, later);
  // ...so saving against the old mtime must not clobber it.
  const w3 = await request("PUT", "/api/file?path=" + q("Notes/Draft.md"), { raw: "mine\n", headers: { "x-base-mtime": String(w2.json.mtime) } });
  assert.equal(w3.status, 409);
  assert.equal(w3.json.content, "outside edit\n");
  assert.ok(Math.abs(w3.json.mtime - later.getTime()) <= 1); // float mtimes: allow 1 ms
  assert.equal(read("Notes/Draft.md"), "outside edit\n");
  const w4 = await request("PUT", "/api/file?path=" + q("Notes/Draft.md"), { raw: "merged\n", headers: { "x-base-mtime": String(w3.json.mtime) } });
  assert.equal(w4.status, 200);
  assert.equal(read("Notes/Draft.md"), "merged\n");
  assert.equal((await get("/api/file?path=missing.md")).status, 404);
});

test("create: 409 when it exists, makes parent folders", async () => {
  const a = await post("/api/create", { path: "New/Deep/Note.md", content: "hello" });
  assert.equal(a.status, 200);
  assert.equal(a.json.path, "New/Deep/Note.md");
  assert.equal(read("New/Deep/Note.md"), "hello");
  assert.equal((await post("/api/create", { path: "New/Deep/Note.md", content: "again" })).status, 409);
  assert.equal(read("New/Deep/Note.md"), "hello");
  assert.equal((await post("/api/mkdir", { path: "Empty/Folder" })).json.path, "Empty/Folder");
  assert.ok(fs.statSync(path.join(dir, "Empty/Folder")).isDirectory());
  assert.ok((await get("/api/vault")).json.folders.includes("Empty/Folder"));
});

test("append, frontmatter and task endpoints", async () => {
  await post("/api/create", { path: "Work.md", content: "---\n# keep me\nstatus: todo\n---\n# Work\n- [ ] first thing @home\n- [ ] second\nlast line" });
  assert.equal((await post("/api/append", { path: "Work.md", text: "appended\n" })).status, 200);
  assert.ok(read("Work.md").endsWith("last line\nappended\n"));
  assert.equal((await post("/api/append", { path: "Fresh/Log.md", text: "one\n" })).status, 200);
  assert.equal(read("Fresh/Log.md"), "one\n");

  const fm = await post("/api/frontmatter", { path: "Work.md", set: { status: "done", due: "2026-12-01" }, unset: [] });
  assert.equal(fm.status, 200);
  assert.ok(read("Work.md").startsWith("---\n# keep me\nstatus: done\ndue: 2026-12-01\n---\n# Work\n"));

  const t = await post("/api/task", { path: "Work.md", line: 6, text: "first thing @home", done: true });
  assert.equal(t.status, 200, JSON.stringify(t.json));
  assert.ok(read("Work.md").includes("- [x] first thing @home\n"));
  // The line moved or changed under the client: refuse rather than tick the wrong thing.
  const stale = await post("/api/task", { path: "Work.md", line: 7, text: "first thing @home", done: false });
  assert.equal(stale.status, 409);
  assert.equal((await post("/api/task", { path: "Work.md", line: 99, text: "x", done: true })).status, 409);
  assert.ok(read("Work.md").includes("- [x] first thing @home\n- [ ] second\n"));
  const back = await post("/api/task", { path: "Work.md", line: 6, text: "first thing @home", done: false });
  assert.equal(back.status, 200);
  assert.ok(read("Work.md").includes("- [ ] first thing @home\n"));
});

test("move-line: moves under a heading or to the end, 409 on mismatch", async () => {
  await post("/api/create", { path: "GTD/Src.md", content: "# Inbox\n- [ ] alpha\n- [ ] beta\n" });
  await post("/api/create", { path: "GTD/Dst.md", content: "# Next\n- [ ] one\n\n# Later\n- [ ] two\n" });
  const bad = await post("/api/move-line", { from: "GTD/Src.md", line: 1, text: "NOT alpha", to: "GTD/Dst.md" });
  assert.equal(bad.status, 409);
  assert.equal(read("GTD/Src.md"), "# Inbox\n- [ ] alpha\n- [ ] beta\n");
  const ok = await post("/api/move-line", { from: "GTD/Src.md", line: 1, text: "alpha", to: "GTD/Dst.md", heading: "Next" });
  assert.equal(ok.status, 200);
  assert.equal(read("GTD/Src.md"), "# Inbox\n- [ ] beta\n");
  assert.equal(read("GTD/Dst.md"), "# Next\n- [ ] one\n- [ ] alpha\n\n# Later\n- [ ] two\n");
  await post("/api/move-line", { from: "GTD/Src.md", line: 1, text: "- [ ] beta", to: "GTD/New.md", replaceWith: "- [x] beta done" });
  assert.equal(read("GTD/New.md"), "- [x] beta done\n");
  assert.equal(read("GTD/Src.md"), "# Inbox\n");
});

test("search and mentions endpoints", async () => {
  const s = await get("/api/search?q=" + q("coffee -tomatoes") + "&limit=5");
  assert.equal(s.status, 200);
  assert.ok(s.json.results.length > 0 && s.json.results.length <= 5);
  assert.equal(s.json.results[0].path, "Coffee brewing.md");
  assert.ok(!s.json.results.some((r: any) => r.path === "Gardening.md"));
  assert.deepEqual((await get("/api/search?q=")).json.results, []);
  const m = await get("/api/mentions?path=Gardening.md");
  assert.equal(m.status, 200);
  assert.ok(m.json.mentions.some((x: any) => x.path === "GTD/Inbox.md" && x.text.includes("gardening")));
  assert.ok(!m.json.mentions.some((x: any) => x.path === "Gardening.md"));
  assert.equal((await get("/api/mentions?path=nope.md")).status, 404);
});

test("rename: moves the file and rewrites links on disk; 409 if target exists", async () => {
  const r = await post("/api/rename", { from: "Coffee brewing.md", to: "Coffee.md", updateLinks: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.moved, [{ from: "Coffee brewing.md", to: "Coffee.md" }]);
  assert.ok(r.json.updated.includes("Welcome.md") && r.json.updated.includes("Gardening.md"));
  assert.ok(!fs.existsSync(path.join(dir, "Coffee brewing.md")));
  assert.ok(fs.existsSync(path.join(dir, "Coffee.md")));
  assert.ok(read("Welcome.md").includes("[[Coffee]]") && read("Welcome.md").includes("![[Coffee#Pour over]]"));
  assert.ok(read("Gardening.md").includes("See [[Coffee]].") && read("Gardening.md").includes('related: "[[Coffee]]"'));
  const snap = (await get("/api/vault")).json;
  assert.ok(snap.notes.some((n: any) => n.path === "Coffee.md") && !snap.notes.some((n: any) => n.path === "Coffee brewing.md"));
  assert.equal((await post("/api/rename", { from: "Coffee.md", to: "Welcome.md", updateLinks: true })).status, 409);
  assert.equal((await post("/api/rename", { from: "Nope.md", to: "X.md", updateLinks: true })).status, 404);
});

test("rename: a folder moves with its files and links follow; updateLinks:false leaves text alone", async () => {
  const r = await post("/api/rename", { from: "Projects", to: "Work", updateLinks: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.moved.length >= 4);
  assert.ok(fs.existsSync(path.join(dir, "Work/Build a treehouse.md")) && !fs.existsSync(path.join(dir, "Projects")));
  assert.ok(read("Welcome.md").includes("[[Work/Build a treehouse|the treehouse project]]"));
  assert.equal((await post("/api/rename", { from: "Work", to: "Work/Inside", updateLinks: true })).status, 400);
  const bare = await post("/api/rename", { from: "Work/Learn Japanese.md", to: "Japanese.md", updateLinks: false });
  assert.equal(bare.status, 200);
  assert.deepEqual(bare.json.updated, []);
  const folders = (await get("/api/vault")).json.folders;
  assert.ok(folders.includes("Work") && !folders.includes("Projects"));
});

test("delete: moves into .trash and never overwrites an earlier trashed file", async () => {
  await post("/api/create", { path: "A/Trash me.md", content: "first" });
  await post("/api/create", { path: "B/Trash me.md", content: "second" });
  const d1 = await post("/api/delete", { path: "A/Trash me.md" });
  const d2 = await post("/api/delete", { path: "B/Trash me.md" });
  assert.equal(d1.json.trashedTo, ".trash/Trash me.md");
  assert.equal(d2.json.trashedTo, ".trash/Trash me 2.md");
  assert.equal(read(".trash/Trash me.md"), "first");
  assert.equal(read(".trash/Trash me 2.md"), "second");
  assert.ok(!fs.existsSync(path.join(dir, "A/Trash me.md")));
  const snap = (await get("/api/vault")).json;
  assert.ok(!snap.files.some((f: any) => f.path.startsWith(".trash")));
  const folder = await post("/api/delete", { path: "New" });
  assert.equal(folder.status, 200);
  assert.ok(fs.existsSync(path.join(dir, folder.json.trashedTo, "Deep/Note.md")));
  assert.equal((await post("/api/delete", { path: "Gone.md" })).status, 404);
  assert.equal((await post("/api/delete", { path: ".trash/Trash me.md" })).status, 403);
});

test("config: merged over defaults and persisted to .starbloom/config.json", async () => {
  const c = await post("/api/config", { dailyFolder: "Journal", ai: { chat: { provider: "openai-compatible", model: "m" } } });
  assert.equal(c.status, 200);
  assert.equal(c.json.dailyFolder, "Journal");
  assert.equal(c.json.dailyFormat, "YYYY-MM-DD");
  assert.equal(c.json.ai.chat.model, "m");
  assert.equal(c.json.ai.embeddings.provider, "local");
  const stored = JSON.parse(read(".starbloom/config.json"));
  assert.equal(stored.dailyFolder, "Journal");
  assert.equal(stored.dailyFormat, undefined);
  const c2 = await post("/api/config", { ai: { chat: { model: "m2" } } });
  assert.equal(c2.json.ai.chat.provider, "openai-compatible");
  assert.equal(c2.json.ai.chat.model, "m2");
  assert.equal((await get("/api/vault")).json.config.dailyFolder, "Journal");
  assert.equal((await request("POST", "/api/config", { raw: "[1]" })).status, 400);
});

test("raw: right content-type, nosniff, sandboxed svg/html, ranges", async () => {
  const svg = await get("/api/raw/attachments/pixel.svg");
  assert.equal(svg.status, 200);
  assert.equal(svg.headers["content-type"], "image/svg+xml");
  assert.equal(svg.headers["x-content-type-options"], "nosniff");
  assert.equal(svg.headers["content-security-policy"], "sandbox");
  fs.writeFileSync(path.join(dir, "attachments/page.html"), "<script>alert(1)</script>");
  fs.writeFileSync(path.join(dir, "attachments/blob.bin"), Buffer.from("0123456789"));
  const html = await get("/api/raw/attachments/page.html");
  assert.match(String(html.headers["content-type"]), /^text\/html/);
  assert.equal(html.headers["content-security-policy"], "sandbox");
  const bin = await get("/api/raw/attachments/blob.bin", { range: "bytes=2-4" });
  assert.equal(bin.status, 206);
  assert.equal(bin.text, "234");
  assert.equal((await get("/api/raw/attachments/blob.bin")).headers["content-type"], "application/octet-stream");
  assert.equal((await get("/api/raw/attachments/none.png")).status, 404);
  const md = await get("/api/raw/Welcome.md");
  assert.equal(md.headers["content-security-policy"], undefined);
  assert.equal(md.headers["x-content-type-options"], "nosniff");
});

test("host and origin guards", async () => {
  assert.equal((await get("/api/vault", { host: "evil.example.com" })).status, 403);
  assert.equal((await get("/api/vault", { host: "evil.example.com:4511" })).status, 403);
  assert.equal((await get("/api/vault", { host: "localhost:4511" })).status, 200);
  assert.equal((await get("/api/vault", { host: "[::1]:4511" })).status, 200);
  assert.equal((await get("/", { host: "attacker.test" })).status, 403);
  const body = { path: "Origin Test.md", content: "x" };
  assert.equal((await post("/api/create", body, { origin: "https://evil.example.com" })).status, 403);
  assert.equal((await post("/api/create", body, { origin: "null" })).status, 403);
  assert.equal((await post("/api/create", body, { origin: "http://localhost:9999" })).status, 403);
  assert.ok(!fs.existsSync(path.join(dir, "Origin Test.md")));
  assert.equal((await post("/api/create", body, { origin: `http://127.0.0.1:${PORT}` })).status, 200);
  assert.equal((await request("PUT", "/api/file?path=x.md", { raw: "x", headers: { origin: "https://evil.example.com" } })).status, 403);
  assert.equal((await request("DELETE", "/api/file?path=x.md", { headers: { origin: "https://evil.example.com" } })).status, 403);
});

test("unknown routes, static hint page", async () => {
  const a = await get("/api/nope");
  assert.equal(a.status, 404);
  assert.ok(a.json.error);
  assert.equal((await get("/api/ai/definitely-not-a-route")).status, 404); // AI module declines, server answers 404
  const page = await get("/some/client/route");
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>|Starbloom/);
});

test("SSE: external writes arrive as upserts, own writes broadcast once, deletes", async () => {
  const events: any[] = [];
  let raw = "";
  const sse = http.get({ host: "127.0.0.1", port: PORT, path: "/api/events" }, (res) => {
    res.setEncoding("utf8");
    res.on("data", (d: string) => {
      raw += d;
      for (const line of d.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
    });
  });
  try {
    await waitFor(() => raw.includes("connected"));
    fs.writeFileSync(path.join(dir, "External.md"), "# External\nlinks [[Welcome]]\n");
    const up = await waitFor(() => events.find((e) => e.type === "upsert" && e.path === "External.md"));
    assert.equal(up.note.title, "External");
    assert.equal(up.file.kind, "note");
    assert.equal((await get("/api/vault")).json.notes.find((n: any) => n.path === "External.md").links[0].target, "Welcome");

    // our own write: exactly one upsert even though the watcher fires too
    events.length = 0;
    await request("PUT", "/api/file?path=Own.md", { raw: "# Own\n" });
    await waitFor(() => events.some((e) => e.type === "upsert" && e.path === "Own.md"));
    await sleep(600);
    assert.equal(events.filter((e) => e.path === "Own.md").length, 1);

    fs.rmSync(path.join(dir, "External.md"));
    await waitFor(() => events.find((e) => e.type === "delete" && e.path === "External.md"));

    events.length = 0;
    fs.appendFileSync(path.join(dir, "Own.md"), "more text\n");
    const again = await waitFor(() => events.find((e) => e.type === "upsert" && e.path === "Own.md"));
    assert.ok(again.note.words >= 3);
    assert.ok(!(await get("/api/vault")).json.notes.some((n: any) => n.path === "External.md"));
  } finally {
    sse.destroy();
  }
});

test("path safety: a symlink inside the vault cannot reach .git or .obsidian", async () => {
  assert.equal((await get("/api/file?path=" + q("gitalias/config"))).status, 403);
  assert.equal((await get("/api/file?path=gitconf.md")).status, 403);
  assert.equal((await get("/api/raw/gitalias/config")).status, 403);
  assert.equal((await request("PUT", "/api/file?path=" + q("gitalias/config"), { raw: "pwn" })).status, 403);
  assert.equal((await request("PUT", "/api/file?path=" + q("gitalias/hooks/x"), { raw: "pwn" })).status, 403);
  assert.equal((await request("PUT", "/api/file?path=" + q("obsalias/app.json"), { raw: "pwn" })).status, 403);
  assert.equal((await request("PUT", "/api/file?path=gitconf.md", { raw: "pwn" })).status, 403);
  assert.equal((await post("/api/create", { path: "obsalias/new.json", content: "x" })).status, 403);
  assert.equal((await post("/api/append", { path: "gitalias/config", text: "x" })).status, 403);
  assert.equal((await post("/api/delete", { path: "obsalias/app.json" })).status, 403);
  assert.equal((await post("/api/rename", { from: "Welcome.md", to: "gitalias/Welcome.md", updateLinks: false })).status, 403);
  assert.equal(read(".git/config"), "[core]\n");
  assert.equal(read(".obsidian/app.json"), "{}");
  assert.ok(!fs.existsSync(path.join(dir, ".git", "hooks")));
  // Reading through an alias to .obsidian stays allowed (only writes are protected there).
  assert.equal((await get("/api/file?path=" + q("obsalias/app.json"))).status, 200);
});

test("delete: refuses when .trash is a symlink that leaves the vault", async () => {
  const vdir = fs.mkdtempSync(path.join(os.tmpdir(), "starbloom-trashvault-"));
  const away = fs.mkdtempSync(path.join(os.tmpdir(), "starbloom-away-"));
  fs.writeFileSync(path.join(vdir, "Keep.md"), "# keep");
  fs.symlinkSync(away, path.join(vdir, ".trash"));
  const port = 4514;
  const c = spawn(process.execPath, ["server/cli.ts", vdir, "--port", String(port)], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise<void>((resolve, reject) => {
      c.stdout!.on("data", (d) => { if (String(d).includes("http://")) resolve(); });
      setTimeout(() => reject(new Error("server did not start")), 8000);
    });
    const r = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const body = JSON.stringify({ path: "Keep.md" });
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/delete", headers: { "content-type": "application/json" } }, (res) => {
        const ch: Buffer[] = [];
        res.on("data", (x) => ch.push(x));
        res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(ch).toString() }));
      });
      req.on("error", reject);
      req.end(body);
    });
    assert.equal(r.status, 500);
    assert.match(r.body, /\.trash/);
    assert.ok(fs.existsSync(path.join(vdir, "Keep.md")), "note must stay in the vault");
    assert.deepEqual(fs.readdirSync(away), []);
  } finally {
    c.kill();
    fs.rmSync(vdir, { recursive: true, force: true });
    fs.rmSync(away, { recursive: true, force: true });
  }
});

test("rename: plans from disk, not from a cache the watcher has not refreshed", async () => {
  fs.mkdirSync(path.join(dir, "RS"), { recursive: true });
  assert.equal((await post("/api/create", { path: "RS/Target.md", content: "# t" })).status, 200);
  assert.equal((await post("/api/create", { path: "RS/Linker.md", content: "[[Target]] v1" })).status, 200);
  fs.writeFileSync(path.join(dir, "RS/Linker.md"), "[[Target]] v2 with a newer line\nnewer line\n");
  const r = await post("/api/rename", { from: "RS/Target.md", to: "RS/Renamed.md", updateLinks: true });
  assert.equal(r.status, 200);
  assert.equal(read("RS/Linker.md"), "[[Renamed]] v2 with a newer line\nnewer line\n");
  // A link added on disk and not yet indexed is rewritten too.
  fs.writeFileSync(path.join(dir, "RS/Late.md"), "see [[Renamed]]");
  const r2 = await post("/api/rename", { from: "RS/Renamed.md", to: "RS/Final.md", updateLinks: true });
  assert.equal(r2.status, 200);
  assert.equal(read("RS/Late.md"), "see [[Final]]");
});

test("move-line: the same file under two names is edited once, not lost", async () => {
  fs.writeFileSync(path.join(dir, "GTD", "Same.md"), "- keep\n- move me\n");
  fs.symlinkSync("Same.md", path.join(dir, "GTD", "SameAlias.md"));
  await waitFor(async () => true);
  const r = await post("/api/move-line", { from: "GTD/Same.md", line: 1, text: "- move me", to: "GTD/SameAlias.md" });
  assert.equal(r.status, 200);
  const lines = read("GTD/Same.md").trim().split("\n").sort();
  assert.deepEqual(lines, ["- keep", "- move me"]);
  const r2 = await post("/api/move-line", { from: "GTD/Same.md", line: 0, text: "- keep", to: "GTD/Same.md", heading: "Done" });
  assert.equal(r2.status, 200);
  assert.equal(read("GTD/Same.md").split("\n").filter((l) => l.includes("keep")).length, 1);
});

test("vault plugins: a vault's own config can never enable them", async () => {
  const c = await post("/api/config", { allowVaultPlugins: true });
  assert.equal(c.status, 200);
  assert.equal(c.json.allowVaultPlugins, false);
  assert.equal(JSON.parse(read(".starbloom/config.json")).allowVaultPlugins, undefined);
  fs.writeFileSync(path.join(dir, ".starbloom", "config.json"), JSON.stringify({ allowVaultPlugins: true }));
  await sleep(400);
  assert.equal((await get("/api/vault")).json.config.allowVaultPlugins, false);
});

test("indexer: symlink aliases of protected folders are not indexed or searchable", async () => {
  const snap = (await get("/api/vault")).json;
  assert.ok(!snap.notes.some((n: { path: string }) => n.path === "gitconf.md"));
  const s = await get("/api/search?q=core");
  assert.ok(!s.json.results.some((r: { path: string }) => r.path === "gitconf.md"));
});
