// OpenAI-compatible chat + embeddings clients. API keys come only from the env var named in apiKeyEnv;
// they are never written to config, cache or logs, and never included in error messages.
import type { AiConfig } from "../../core/types.ts";

type Endpoint = { baseUrl?: string; model?: string; apiKeyEnv?: string };

function headersFor(ep: Endpoint): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const key = ep.apiKeyEnv ? process.env[ep.apiKeyEnv] : undefined;
  if (key) h.authorization = `Bearer ${key}`;
  return h;
}

function urlFor(ep: Endpoint, tail: string): string {
  if (!ep.baseUrl) throw new Error("baseUrl is not configured");
  return ep.baseUrl.replace(/\/+$/, "") + tail;
}

async function post(ep: Endpoint, tail: string, body: unknown, timeoutMs: number): Promise<any> {
  let res: Response;
  try {
    res = await fetch(urlFor(ep, tail), { method: "POST", headers: headersFor(ep), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const err = e as Error;
    throw new Error(err.name === "TimeoutError" ? `request timed out after ${timeoutMs}ms` : `request failed: ${err.message}`);
  }
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.text()).slice(0, 200); } catch { /* ignore */ }
    throw new Error(`HTTP ${res.status}${detail ? ": " + detail.replace(/\s+/g, " ") : ""}`);
  }
  try { return await res.json(); } catch { throw new Error("response was not JSON"); }
}

export function chatConfigured(cfg: AiConfig): boolean {
  return cfg.chat.provider === "openai-compatible" && !!cfg.chat.baseUrl && !!cfg.chat.model;
}
export function embeddingsConfigured(cfg: AiConfig): boolean {
  return cfg.embeddings.provider === "openai-compatible" && !!cfg.embeddings.baseUrl && !!cfg.embeddings.model;
}

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string }

export async function chatComplete(cfg: AiConfig, messages: ChatMessage[], opts: { timeoutMs?: number; maxTokens?: number } = {}): Promise<string> {
  if (!chatConfigured(cfg)) throw new Error("chat model is not configured");
  const data = await post(cfg.chat, "/chat/completions", {
    model: cfg.chat.model, messages, temperature: 0, max_tokens: opts.maxTokens ?? 600,
  }, opts.timeoutMs ?? 30000);
  const c = data?.choices?.[0]?.message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("");
  throw new Error("unexpected chat response shape");
}

/** Embed texts in batches; returns one vector per input, in order. Throws on any failure (callers fall back to TF-IDF). */
export async function embedBatch(cfg: AiConfig, texts: string[], opts: { batch?: number; timeoutMs?: number } = {}): Promise<number[][]> {
  if (!embeddingsConfigured(cfg)) throw new Error("embeddings are not configured");
  const size = opts.batch ?? 64;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += size) {
    const input = texts.slice(i, i + size);
    const data = await post(cfg.embeddings, "/embeddings", { model: cfg.embeddings.model, input }, opts.timeoutMs ?? 30000);
    const rows = data?.data;
    if (!Array.isArray(rows) || rows.length !== input.length) throw new Error("unexpected embeddings response shape");
    const sorted = [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const r of sorted) {
      if (!Array.isArray(r?.embedding) || r.embedding.length === 0) throw new Error("unexpected embeddings response shape");
      out.push(r.embedding as number[]);
    }
  }
  return out;
}

/** Pull the first JSON object/array out of a model reply (tolerates code fences and chatter). */
export function extractJson(reply: string): unknown {
  const t = reply.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(t); } catch { /* fall through */ }
  const a = t.search(/[\[{]/);
  if (a < 0) throw new Error("no JSON in reply");
  const open = t[a], close = open === "{" ? "}" : "]";
  const b = t.lastIndexOf(close);
  if (b <= a) throw new Error("no JSON in reply");
  return JSON.parse(t.slice(a, b + 1));
}
