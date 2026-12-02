// /api/ai/* and /api/blocks* routes. See ARCHITECTURE.md "Server AI module".
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AiHost } from "./host.ts";
import { AiEngine, HttpError } from "./engine.ts";

export { AiEngine, HttpError };

const MAX_BODY = 2 * 1024 * 1024;

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > MAX_BODY) throw new HttpError(413, "request body too large");
    chunks.push(c as Buffer);
  }
  if (!n) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return v && typeof v === "object" ? v : {};
  } catch { throw new HttpError(400, "body is not valid JSON"); }
}

const int = (s: string | null | undefined, d: number, lo = 1, hi = 500) => {
  const n = Number.parseInt(String(s ?? ""), 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

export function createAiRoutes(host: AiHost, engine: AiEngine = new AiEngine(host)) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    const p = url.pathname;
    if (!p.startsWith("/api/ai/") && p !== "/api/blocks" && !p.startsWith("/api/blocks/")) return false;
    const method = req.method ?? "GET";
    try {
      const need = (m: string) => { if (method !== m) throw new HttpError(405, `${p} expects ${m}`); };
      switch (p) {
        case "/api/ai/status": need("GET"); send(res, 200, engine.status()); break;
        case "/api/ai/segments": {
          need("GET");
          send(res, 200, { segments: await engine.blocks(url.searchParams.get("q") ?? "", {}) });
          break;
        }
        case "/api/ai/entries": {
          need("GET");
          send(res, 200, { entries: engine.entries(url.searchParams.get("q") ?? "", int(url.searchParams.get("limit"), 5000, 1, 20000)) });
          break;
        }
        case "/api/ai/cluster": {
          need("POST");
          const b = await readBody(req);
          send(res, 200, await engine.cluster({
            query: typeof b.query === "string" ? b.query : undefined,
            k: typeof b.k === "number" ? b.k : undefined,
            name: b.name === true,
            granularity: b.granularity === "notes" ? "notes" : "passages",
            headings: typeof b.headings === "boolean" ? b.headings : undefined,
          }));
          break;
        }
        case "/api/ai/summarize": {
          need("POST");
          const b = await readBody(req);
          const blockIds = Array.isArray(b.blockIds) ? b.blockIds.filter((x: unknown): x is string => typeof x === "string") : undefined;
          send(res, 200, await engine.summarize({ query: typeof b.query === "string" ? b.query : undefined, blockIds }));
          break;
        }
        case "/api/ai/related": {
          need("GET");
          const path = url.searchParams.get("path");
          if (!path) throw new HttpError(400, "path is required");
          const r = await engine.related(path, int(url.searchParams.get("limit"), 10));
          send(res, 200, { hits: r.hits, method: r.method });
          break;
        }
        case "/api/ai/retrieve": {
          need("GET");
          const r = await engine.retrieve(url.searchParams.get("q") ?? "", int(url.searchParams.get("limit"), 20));
          send(res, 200, r);
          break;
        }
        case "/api/blocks": {
          need("POST");
          const b = await readBody(req);
          const fields: Record<string, string> = {};
          if (b.fields && typeof b.fields === "object") for (const [k, v] of Object.entries(b.fields)) fields[k] = String(v ?? "");
          send(res, 200, { blocks: await engine.blocks(typeof b.query === "string" ? b.query : "", fields) });
          break;
        }
        case "/api/blocks/classify": {
          need("POST");
          const b = await readBody(req);
          send(res, 200, await engine.classify({
            query: typeof b.query === "string" ? b.query : undefined,
            field: typeof b.field === "string" ? b.field : undefined,
            useChat: b.useChat === true,
            limit: typeof b.limit === "number" ? b.limit : undefined,
          }));
          break;
        }
        case "/api/blocks/label": {
          need("POST");
          const b = await readBody(req);
          send(res, 200, await engine.label({
            path: String(b.path ?? ""), blockId: String(b.blockId ?? ""), field: String(b.field ?? ""),
            value: String(b.value ?? ""), action: String(b.action ?? ""),
          }));
          break;
        }
        default:
          throw new HttpError(404, `unknown route ${p}`);
      }
    } catch (e) {
      if (e instanceof HttpError) send(res, e.status, { error: e.message });
      else send(res, 500, { error: `ai module error: ${(e as Error).message}` });
    }
    return true;
  };
}
