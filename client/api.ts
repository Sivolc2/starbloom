// Typed HTTP client for the Starbloom server. The server implements exactly these routes (see ARCHITECTURE.md).
import type {
  VaultSnapshot, SearchResult, Mention, ChangeEvent, IndexedNote, StarbloomConfig, Cluster, RelatedHit, Segment, Block, DatedEntry,
} from "../core/types.ts";

export class ConflictError extends Error {
  mtime: number;
  content: string;
  constructor(mtime: number, content: string) {
    super("File changed on disk");
    this.mtime = mtime;
    this.content = content;
  }
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const body = await res.json(); if (body?.error) msg = body.error; } catch { /* not json */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

const q = (params: Record<string, string | number | boolean | undefined>) =>
  "?" + Object.entries(params).filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const api = {
  vault: () => fetch("/api/vault").then((r) => json<VaultSnapshot>(r)),

  async read(path: string): Promise<{ content: string; mtime: number }> {
    const res = await fetch("/api/file" + q({ path }));
    if (!res.ok) throw new Error(`${res.status} reading ${path}`);
    return { content: await res.text(), mtime: Number(res.headers.get("x-mtime") ?? 0) };
  },

  /** Write a note. Pass the mtime you last read to get a ConflictError instead of clobbering an outside edit. */
  async write(path: string, content: string, baseMtime?: number): Promise<{ mtime: number; note?: IndexedNote }> {
    const headers: Record<string, string> = { "content-type": "text/plain; charset=utf-8" };
    if (baseMtime !== undefined) headers["x-base-mtime"] = String(baseMtime);
    const res = await fetch("/api/file" + q({ path }), { method: "PUT", headers, body: content });
    if (res.status === 409) {
      const body = await res.json();
      throw new ConflictError(body.mtime, body.content);
    }
    return json(res);
  },

  create: (path: string, content = "") => post("/api/create", { path, content }).then((r) => json<{ path: string; mtime: number }>(r)),
  /** Move/rename a file or folder; rewrites links to it across the vault unless updateLinks is false. */
  rename: (from: string, to: string, updateLinks = true) =>
    post("/api/rename", { from, to, updateLinks }).then((r) => json<{ moved: { from: string; to: string }[]; updated: string[] }>(r)),
  /** Moves to <vault>/.trash, never hard-deletes. */
  remove: (path: string) => post("/api/delete", { path }).then((r) => json<{ trashedTo: string }>(r)),
  mkdir: (path: string) => post("/api/mkdir", { path }).then((r) => json<{ path: string }>(r)),
  /** Append text to a note (creating it if missing). Adds a newline before when the file doesn't end with one. */
  append: (path: string, text: string) => post("/api/append", { path, text }).then((r) => json<{ mtime: number }>(r)),
  /** Edit frontmatter keys, preserving the rest of the YAML. */
  setProps: (path: string, set: Record<string, unknown>, unset: string[] = []) =>
    post("/api/frontmatter", { path, set, unset }).then((r) => json<{ mtime: number }>(r)),
  /** Toggle a task checkbox. `text` is the task text the client saw, checked so a stale line number can't hit the wrong line. */
  setTask: (path: string, line: number, text: string, done: boolean) =>
    post("/api/task", { path, line, text, done }).then((r) => json<{ mtime: number }>(r)),
  /** Move one line (e.g. a task) from one note to the end of another, or under a heading. Used by GTD processing. */
  moveLine: (from: string, line: number, text: string, to: string, opts: { heading?: string; replaceWith?: string } = {}) =>
    post("/api/move-line", { from, line, text, to, ...opts }).then((r) => json<{ ok: true }>(r)),

  search: (query: string, limit = 50) => fetch("/api/search" + q({ q: query, limit })).then((r) => json<{ results: SearchResult[] }>(r)),
  mentions: (path: string) => fetch("/api/mentions" + q({ path })).then((r) => json<{ mentions: Mention[] }>(r)),
  saveConfig: (config: Partial<StarbloomConfig>) => post("/api/config", config).then((r) => json<StarbloomConfig>(r)),

  /** URL for an attachment (images, PDFs, ...). */
  rawUrl: (path: string) => "/api/raw/" + path.split("/").map(encodeURIComponent).join("/"),

  ai: {
    status: () => fetch("/api/ai/status").then((r) => json<{ embeddings: string; chat: string; segments: number; ready: boolean }>(r)),
    /** Passages split by heading / paragraph block, optionally restricted to paths matching a search query. */
    segments: (query = "") => fetch("/api/ai/segments" + q({ q: query })).then((r) => json<{ segments: Segment[] }>(r)),
    cluster: (opts: { query?: string; k?: number; name?: boolean }) =>
      post("/api/ai/cluster", opts).then((r) => json<{ clusters: Cluster[]; method: string }>(r)),
    entries: (query = "") => fetch("/api/ai/entries" + q({ q: query })).then((r) => json<{ entries: DatedEntry[] }>(r)),
    related: (path: string, limit = 10) => fetch("/api/ai/related" + q({ path, limit })).then((r) => json<{ hits: RelatedHit[] }>(r)),
    /** Blocks matching a search query and optional field filter, e.g. {kind: "decision"}. Includes suggested labels. */
    blocks: (query = "", fields: Record<string, string> = {}) =>
      post("/api/blocks", { query, fields }).then((r) => json<{ blocks: Block[] }>(r)),
    /** Suggest labels for blocks (local nearest-centroid from your own labels, or the configured chat model). Writes suggestions to the sidecar only. */
    classify: (opts: { query?: string; field?: string; useChat?: boolean; limit?: number }) =>
      post("/api/blocks/classify", opts).then((r) => json<{ suggested: number; method: string }>(r)),
    /** Accept a label into the text (adds `[field:: value]` to the block's last line) or dismiss a suggestion. */
    label: (opts: { path: string; blockId: string; field: string; value: string; action: "accept" | "dismiss" | "remove" }) =>
      post("/api/blocks/label", opts).then((r) => json<{ mtime?: number }>(r)),
    /** Semantic (or TF-IDF fallback) retrieval over passages. */
    retrieve: (query: string, limit = 20) => fetch("/api/ai/retrieve" + q({ q: query, limit })).then((r) => json<{ hits: RelatedHit[]; method: string }>(r)),
  },

  /** Subscribe to vault changes. Returns an unsubscribe function. Reconnects automatically. */
  events(onEvent: (e: ChangeEvent) => void): () => void {
    const es = new EventSource("/api/events");
    es.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch { /* ignore malformed */ } };
    return () => es.close();
  },
};

export type Api = typeof api;
