// HTTP server: the routes in ARCHITECTURE.md, SSE, raw file serving and the built client.
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChangeEvent } from "../core/types.ts";
import { parseSearch, searchVault } from "../core/search.ts";
import { planRename, expandMoves, type Edit } from "../core/rename.ts";
import { setFrontmatter } from "../core/frontmatter-edit.ts";
import { HttpError, Vault, isPlainObject } from "./vault.ts";
import { findMentions } from "./mentions.ts";
import { insertLine, lineMatches, removeLine, setTaskDone } from "./line-edits.ts";
import { createAiRoutes } from "./ai/index.ts";
import type { AiHost } from "./ai/host.ts";

export interface ServerOptions {
  root: string;
  port: number;
  host: string;
  /** Built client folder. Defaults to ../dist next to this file. */
  distDir?: string;
  /** Let the client load JS plugins from <vault>/.starbloom/plugins. Off unless the user passes --allow-vault-plugins. */
  allowVaultPlugins?: boolean;
}

export interface RunningServer {
  server: http.Server;
  vault: Vault;
  url: string;
  close(): Promise<void>;
}

const MAX_JSON = 10 * 1024 * 1024;
const MAX_FILE = 64 * 1024 * 1024;

const MIME: Record<string, string> = {
  md: "text/markdown; charset=utf-8", txt: "text/plain; charset=utf-8", json: "application/json",
  canvas: "application/json", csv: "text/csv; charset=utf-8", html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", pdf: "application/pdf",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", map: "application/json", xml: "application/xml",
};
const mimeOf = (p: string) => MIME[p.slice(p.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
/** Types a browser could run as script in the app's origin if served plainly. */
const ACTIVE = new Set(["svg", "html", "htm", "xml"]);

// ---------- helpers ----------

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(data);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBody(req, MAX_JSON);
  try {
    const v = JSON.parse(buf.toString("utf8") || "{}");
    if (!isPlainObject(v)) throw new Error("not an object");
    return v;
  } catch {
    throw new HttpError(400, "invalid JSON body");
  }
}

function hostAllowed(header: string | undefined, bound: string): boolean {
  if (!header) return false;
  let h = header.toLowerCase();
  h = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.replace(/:\d+$/, "");
  if (h === "localhost" || h === "127.0.0.1" || h === "[::1]") return true;
  const b = bound.toLowerCase();
  if (h === b || h === `[${b}]`) return true;
  // Bound to every interface: any IP literal is fine (DNS rebinding needs a name).
  if (b === "0.0.0.0" || b === "::") return /^(\d{1,3}\.){3}\d{1,3}$/.test(h) || /^\[[0-9a-f:.]+\]$/.test(h);
  return false;
}

function originAllowed(req: IncomingMessage): boolean {
  const method = req.method ?? "GET";
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  const origin = req.headers.origin;
  if (origin === undefined) return req.headers["sec-fetch-site"] !== "cross-site";
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string") throw new HttpError(400, `${name} must be a string`);
  return v;
};

// ---------- server ----------

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const vault = new Vault(opts.root);
  vault.allowVaultPlugins = opts.allowVaultPlugins === true;
  await vault.init();
  vault.watch();

  const distDir = opts.distDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
  const clients = new Set<ServerResponse>();
  vault.subscribe((e: ChangeEvent) => {
    const line = `data: ${JSON.stringify(e)}\n\n`;
    for (const c of clients) c.write(line);
  });
  const heartbeat = setInterval(() => { for (const c of clients) c.write(": ping\n\n"); }, 15000);
  heartbeat.unref();

  const aiHost: AiHost = {
    root: vault.root,
    index: vault.index,
    content: (p) => vault.content(p),
    config: () => vault.config,
    writeNote: async (p, content) => {
      const { rel } = await vault.resolveSafe(p, { write: true });
      return vault.exclusive(() => vault.writeText(rel, content));
    },
    onChange: (cb) => vault.onChange(cb),
  };
  const ai = createAiRoutes(aiHost);

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL) {
    const method = req.method === "HEAD" ? "GET" : req.method ?? "GET";
    const route = url.pathname;
    const q = url.searchParams;

    if (route === "/api/vault" && method === "GET") {
      await vault.loadConfig();
      return sendJson(res, 200, vault.snapshot());
    }

    if (route === "/api/events" && method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream", "cache-control": "no-cache, no-transform",
        connection: "keep-alive", "x-accel-buffering": "no",
      });
      res.write("retry: 2000\n\n: connected\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    if (route === "/api/file") {
      if (method === "GET") {
        const { abs } = await vault.resolveSafe(q.get("path"));
        const st = await vault.stat(abs);
        if (!st || !st.isFile()) throw new HttpError(404, "not found");
        if (st.size > MAX_FILE) throw new HttpError(413, "file too large");
        const text = await fsp.readFile(abs, "utf8");
        res.writeHead(200, {
          "content-type": "text/plain; charset=utf-8", "x-mtime": String(Math.floor(st.mtimeMs)),
          "cache-control": "no-store", "x-content-type-options": "nosniff",
        });
        return void res.end(text);
      }
      if (method === "PUT") {
        const { rel, abs } = await vault.resolveSafe(q.get("path"), { write: true });
        const text = (await readBody(req, MAX_FILE)).toString("utf8");
        const baseHeader = req.headers["x-base-mtime"];
        const out = await vault.exclusive(async () => {
          const st = await vault.stat(abs);
          if (st && !st.isFile()) throw new HttpError(400, "not a file");
          if (baseHeader !== undefined && st && Math.floor(st.mtimeMs) !== Number(baseHeader)) {
            throw new HttpError(409, "file changed on disk", { mtime: Math.floor(st.mtimeMs), content: await fsp.readFile(abs, "utf8") });
          }
          const mtime = await vault.writeText(rel, text);
          return { mtime, note: vault.index.notes.get(rel) };
        });
        return sendJson(res, 200, out);
      }
    }

    if (method === "POST") {
      switch (route) {
        case "/api/create": {
          const body = await readJson(req);
          const { rel, abs } = await vault.resolveSafe(body.path, { write: true });
          const content = typeof body.content === "string" ? body.content : "";
          const out = await vault.exclusive(async () => {
            if (await vault.stat(abs)) throw new HttpError(409, "already exists");
            const mtime = await vault.writeText(rel, content);
            return { path: rel, mtime };
          });
          return sendJson(res, 200, out);
        }

        case "/api/rename": {
          const body = await readJson(req);
          const from = await vault.resolveSafe(body.from, { write: true });
          const to = await vault.resolveSafe(body.to, { write: true });
          const updateLinks = body.updateLinks !== false;
          const out = await vault.exclusive(async () => {
            let stFrom;
            try { stFrom = await fsp.lstat(from.abs); } catch { throw new HttpError(404, "source not found"); }
            if (from.rel === to.rel) return { moved: [], updated: [] };
            if (stFrom.isDirectory() && to.rel.startsWith(from.rel + "/")) throw new HttpError(400, "cannot move a folder into itself");
            const stTo = await vault.stat(to.abs);
            const sameFile = stTo && stTo.ino === stFrom.ino && stTo.dev === stFrom.dev && from.rel.toLowerCase() === to.rel.toLowerCase();
            if (stTo && !sameFile) throw new HttpError(409, "target already exists");

            const moves = expandMoves(vault.index, from.rel, to.rel);
            // The watcher may not have seen a recent edit yet: plan from what is on disk now, never from a stale cache.
            let edits: Edit[] = [];
            for (let attempt = 0; updateLinks; attempt++) {
              await vault.rescan(attempt > 0);
              edits = planRename(vault.index, moves, (p) => vault.content(p));
              let fresh = true;
              for (const e of edits) {
                const disk = await fsp.readFile(path.join(vault.root, e.path), "utf8").catch(() => null);
                if (disk !== vault.content(e.path)) { fresh = false; break; }
              }
              if (fresh) break;
              if (attempt >= 2) throw new HttpError(409, "notes changed on disk during the rename; try again");
            }
            for (const e of edits) await vault.atomicWrite(path.join(vault.root, e.path), e.content);
            await fsp.mkdir(path.dirname(to.abs), { recursive: true });
            await vault.checkInside(path.dirname(to.abs));
            await fsp.rename(from.abs, to.abs);

            const moved = new Map(moves.map((m) => [m.from, m.to]));
            vault.forget(from.rel);
            await vault.syncPath(to.rel, true);
            for (const m of moves) await vault.syncPath(m.to, true);
            for (const e of edits) if (!moved.has(e.path)) await vault.syncPath(e.path, true);
            return { moved: moves, updated: edits.map((e) => moved.get(e.path) ?? e.path) };
          });
          return sendJson(res, 200, out);
        }

        case "/api/delete": {
          const body = await readJson(req);
          const { rel, abs } = await vault.resolveSafe(body.path, { write: true });
          const out = await vault.exclusive(async () => {
            let st;
            try { st = await fsp.lstat(abs); } catch { throw new HttpError(404, "not found"); }
            const trash = path.join(vault.root, ".trash");
            await fsp.mkdir(trash, { recursive: true });
            const realTrash = await fsp.realpath(trash).catch(() => "");
            if (!realTrash.startsWith(vault.root + path.sep)) throw new HttpError(500, ".trash leaves the vault (it is a symlink to somewhere else); refusing to delete");
            const base = path.posix.basename(rel);
            const ext = st.isFile() && base.includes(".") ? base.slice(base.lastIndexOf(".")) : "";
            const stem = base.slice(0, base.length - ext.length);
            let name = base;
            const taken = (n: string) => fsp.lstat(path.join(trash, n)).then(() => true, () => false);
            for (let n = 2; await taken(name); n++) {
              name = `${stem} ${n}${ext}`;
            }
            await fsp.rename(abs, path.join(trash, name));
            vault.forget(rel);
            return { trashedTo: ".trash/" + name };
          });
          return sendJson(res, 200, out);
        }

        case "/api/mkdir": {
          const body = await readJson(req);
          const { rel } = await vault.resolveSafe(body.path, { write: true });
          await vault.exclusive(() => vault.mkdir(rel));
          return sendJson(res, 200, { path: rel });
        }

        case "/api/append": {
          const body = await readJson(req);
          const { rel, abs } = await vault.resolveSafe(body.path, { write: true });
          const text = str(body.text, "text");
          const out = await vault.exclusive(async () => {
            let existing = "";
            try { existing = await fsp.readFile(abs, "utf8"); } catch { /* new file */ }
            const sep = existing && !existing.endsWith("\n") ? "\n" : "";
            return { mtime: await vault.writeText(rel, existing + sep + text) };
          });
          return sendJson(res, 200, out);
        }

        case "/api/frontmatter": {
          const body = await readJson(req);
          const { rel, abs } = await vault.resolveSafe(body.path, { write: true });
          const set = isPlainObject(body.set) ? body.set : {};
          const unset = Array.isArray(body.unset) ? body.unset.filter((k): k is string => typeof k === "string") : [];
          const out = await vault.exclusive(async () => {
            let src: string;
            try { src = await fsp.readFile(abs, "utf8"); } catch { throw new HttpError(404, "not found"); }
            let next: string;
            try { next = setFrontmatter(src, set, unset); } catch (e) { throw new HttpError(400, (e as Error).message); }
            return { mtime: next === src ? Math.floor((await fsp.stat(abs)).mtimeMs) : await vault.writeText(rel, next) };
          });
          return sendJson(res, 200, out);
        }

        case "/api/task": {
          const body = await readJson(req);
          const { rel, abs } = await vault.resolveSafe(body.path, { write: true });
          const line = Number(body.line);
          if (!Number.isInteger(line) || line < 0) throw new HttpError(400, "line must be a whole number");
          const text = str(body.text, "text");
          const out = await vault.exclusive(async () => {
            let src: string;
            try { src = await fsp.readFile(abs, "utf8"); } catch { throw new HttpError(404, "not found"); }
            const next = setTaskDone(src, line, text, body.done === true);
            if (next === null) throw new HttpError(409, "the task on that line has changed", { current: src.split("\n")[line]?.replace(/\r$/, "") ?? null });
            return { mtime: next === src ? Math.floor((await fsp.stat(abs)).mtimeMs) : await vault.writeText(rel, next) };
          });
          return sendJson(res, 200, out);
        }

        case "/api/move-line": {
          const body = await readJson(req);
          const from = await vault.resolveSafe(body.from, { write: true });
          const to = await vault.resolveSafe(body.to, { write: true });
          const line = Number(body.line);
          if (!Number.isInteger(line) || line < 0) throw new HttpError(400, "line must be a whole number");
          const text = str(body.text, "text");
          const heading = typeof body.heading === "string" && body.heading ? body.heading : undefined;
          await vault.exclusive(async () => {
            let src: string;
            try { src = await fsp.readFile(from.abs, "utf8"); } catch { throw new HttpError(404, "source not found"); }
            const lines = src.split("\n");
            if (!lineMatches(lines[line], text)) throw new HttpError(409, "that line has changed", { current: lines[line]?.replace(/\r$/, "") ?? null });
            const moving = typeof body.replaceWith === "string" ? body.replaceWith : lines[line].replace(/\r$/, "");
            const stripped = removeLine(src, line);
            // Same file under another spelling (case, symlink, ./): one write, never two competing ones.
            const stA = await fsp.stat(from.abs), stB = await vault.stat(to.abs);
            if (from.rel === to.rel || (stB && stA.ino === stB.ino && stA.dev === stB.dev)) {
              await vault.writeText(from.rel, insertLine(stripped, moving, heading));
              return;
            }
            let dest = "";
            try { dest = await fsp.readFile(to.abs, "utf8"); } catch { /* new note */ }
            // Destination first: a crash between the two writes duplicates the line rather than losing it.
            await vault.writeText(to.rel, insertLine(dest, moving, heading));
            await vault.writeText(from.rel, stripped);
          });
          return sendJson(res, 200, { ok: true });
        }

        case "/api/config": {
          const body = await readJson(req);
          return sendJson(res, 200, await vault.updateConfig(body));
        }
      }
    }

    if (route === "/api/search" && method === "GET") {
      const limit = Math.min(500, Math.max(1, Number(q.get("limit")) || 50));
      const results = searchVault(parseSearch(q.get("q") ?? ""), vault.index, (p) => vault.content(p), limit);
      return sendJson(res, 200, { results });
    }

    if (route === "/api/mentions" && method === "GET") {
      const { rel } = vault.safePath(q.get("path"));
      const note = vault.index.notes.get(rel);
      if (!note) throw new HttpError(404, "note not found");
      return sendJson(res, 200, { mentions: findMentions(note, vault.index, (p) => vault.content(p)) });
    }

    if (route.startsWith("/api/raw/") && method === "GET") {
      let rel: string;
      try { rel = route.slice("/api/raw/".length).split("/").map(decodeURIComponent).join("/"); } catch { throw new HttpError(400, "bad path encoding"); }
      const { abs } = await vault.resolveSafe(rel);
      return serveFile(req, res, abs, mimeOf(rel), ACTIVE.has(rel.slice(rel.lastIndexOf(".") + 1).toLowerCase()));
    }

    if (route.startsWith("/api/ai/") || route.startsWith("/api/blocks")) {
      if (await ai(req, res, url)) return;
    }
    throw new HttpError(404, "unknown API route");
  }

  async function serveFile(req: IncomingMessage, res: ServerResponse, abs: string, type: string, sandbox: boolean, cache?: string) {
    const st = await vault.stat(abs);
    if (!st || !st.isFile()) throw new HttpError(404, "not found");
    const headers: Record<string, string | number> = {
      "content-type": type, "x-content-type-options": "nosniff", "accept-ranges": "bytes",
      "cache-control": cache ?? "no-cache", "cross-origin-resource-policy": "same-origin",
    };
    if (sandbox) headers["content-security-policy"] = "sandbox";
    let start = 0, end = st.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
      else { start = Math.max(0, st.size - Number(range[2])); }
      if (start > end || start >= st.size) {
        res.writeHead(416, { "content-range": `bytes */${st.size}` });
        return void res.end();
      }
      status = 206;
      headers["content-range"] = `bytes ${start}-${end}/${st.size}`;
    }
    headers["content-length"] = st.size === 0 ? 0 : end - start + 1;
    res.writeHead(status, headers);
    if (req.method === "HEAD" || st.size === 0) return void res.end();
    fs.createReadStream(abs, { start, end }).on("error", () => res.destroy()).pipe(res);
  }

  async function serveClient(req: IncomingMessage, res: ServerResponse, url: URL) {
    let rel: string;
    try { rel = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, "bad path encoding"); }
    const segs = rel.split("/").filter(Boolean);
    if (segs.some((s) => s === ".." || s === "." || s.includes("\0") || s.includes("\\"))) throw new HttpError(400, "invalid path");
    const file = path.join(distDir, ...segs);
    const st = await vault.stat(file);
    if (st?.isFile()) {
      const immutable = segs[0] === "assets" ? "public, max-age=31536000, immutable" : "no-cache";
      return serveFile(req, res, file, mimeOf(file), false, immutable);
    }
    const index = path.join(distDir, "index.html");
    if (!segs.length || !/\.[a-z0-9]+$/i.test(segs[segs.length - 1])) {
      if ((await vault.stat(index))?.isFile()) return serveFile(req, res, index, "text/html; charset=utf-8", false);
      const hint = "<!doctype html><meta charset=utf-8><title>Starbloom</title><p style=\"font:16px system-ui;margin:3em\">Starbloom client not built yet. Run <code>npm run build</code>, or use <code>npm run dev</code> for the dev server.</p>";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return void res.end(hint);
    }
    throw new HttpError(404, "not found");
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostAllowed(req.headers.host, opts.host)) throw new HttpError(403, "host not allowed");
      if (!originAllowed(req)) throw new HttpError(403, "cross-origin request rejected");
      const url = new URL(req.url ?? "/", "http://localhost");
      res.setHeader("referrer-policy", "no-referrer");
      if (url.pathname.startsWith("/api/") || url.pathname === "/api") {
        await handleApi(req, res, url);
      } else if (req.method === "GET" || req.method === "HEAD") {
        res.setHeader("x-frame-options", "DENY");
        await serveClient(req, res, url);
      } else throw new HttpError(405, "method not allowed");
    } catch (e) {
      const err = e instanceof HttpError ? e : new HttpError(500, "internal error");
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) return void res.destroy();
      sendJson(res, err.status, { error: err.message, ...err.extra });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => { server.off("error", reject); resolve(); });
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;
  const shown = opts.host.includes(":") ? `[${opts.host}]` : opts.host;

  return {
    server,
    vault,
    url: `http://${shown}:${port}`,
    close: () => new Promise<void>((resolve) => {
      clearInterval(heartbeat);
      vault.close();
      for (const c of clients) c.end();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
