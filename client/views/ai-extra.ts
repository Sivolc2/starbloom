// Server AI calls the typed client (client/api.ts) does not cover yet: summaries and cluster options.
// Same wire format as api.ai.*; errors carry the server's message.
import type { Cluster } from "../../core/types.ts";
import type { StarbloomApp } from "../plugin-api.ts";

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  let data: any = null;
  try { data = await res.json(); } catch { /* not json */ }
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export interface ClusterRequest {
  query?: string; k?: number; name?: boolean;
  /** "passages" (default) or "notes": cluster whole notes. */
  granularity?: "passages" | "notes";
  /** Heading trail as a weak feature. Omit for automatic (on when the scope is mostly the daily folder). */
  headings?: boolean;
}

export const clusterRequest = (req: ClusterRequest) => postJson<{ clusters: Cluster[]; method: string }>("/api/ai/cluster", req);

/** POST /api/ai/summarize: either a search `query` or explicit `blockIds` (`path#id`). */
export const summarize = (req: { query: string } | { blockIds: string[] }) => postJson<{ summary: string; method: string }>("/api/ai/summarize", req);

export const CHAT_HINT = "Configure ai.chat in .starbloom/config.json (provider \"openai-compatible\", baseUrl, model) to enable summaries.";

/** Whether the server has a chat model configured. */
export async function chatReady(app: StarbloomApp): Promise<boolean> {
  try {
    const s: any = await app.api.ai.status();
    return typeof s.chatReady === "boolean" ? s.chatReady : /^openai/.test(String(s.chat));
  } catch { return false; }
}

/** A "Summarise" button that stays disabled (with an explanatory tooltip) until chat is configured, and shows the result in `out`. */
export function summariseButton(app: StarbloomApp, cls: string, request: () => Promise<{ query: string } | { blockIds: string[] }>, out: HTMLElement): HTMLElement {
  const wrap = document.createElement("span");
  wrap.title = CHAT_HINT;
  const b = document.createElement("button");
  b.type = "button"; b.className = cls; b.textContent = "Summarise"; b.disabled = true;
  wrap.append(b);
  void chatReady(app).then((ok) => {
    b.disabled = !ok;
    wrap.title = ok ? "Summarise these passages with your chat model (sends up to about 6k characters of excerpts)" : CHAT_HINT;
  });
  b.addEventListener("click", async () => {
    b.disabled = true;
    out.hidden = false; out.classList.add("ai-summary"); out.classList.remove("ai-summary-err"); out.textContent = "Summarising…";
    try {
      const r = await summarize(await request());
      out.textContent = "";
      const p = document.createElement("p"); p.textContent = r.summary;
      const m = document.createElement("div"); m.className = "ai-summary-method"; m.textContent = r.method;
      out.append(p, m);
    } catch (e) {
      out.classList.add("ai-summary", "ai-summary-err"); out.textContent = "Could not summarise: " + (e as Error).message;
    } finally { b.disabled = false; }
  });
  return wrap;
}
