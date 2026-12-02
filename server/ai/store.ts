// Sidecar stores under <vault>/.starbloom/: label suggestions (labels.json) and embedding vectors (cache/embeddings.json).
// Nothing else is written. Embedding vectors are keyed by a hash of model+text; note text is never stored here.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data), "utf8");
  await rename(tmp, file);
}

async function readJson(file: string): Promise<any | null> {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; }
}

// ---- labels ----
export interface Suggestion { field: string; label: string; score: number; by: string }
export interface Dismissal { field: string; label: string }
export interface LabelEntry { path: string; blockId: string; suggestions: Suggestion[]; dismissed: Dismissal[] }

/** Keyed by `<path>#<blockId>`: block ids are only unique within a note (identical lines recur across daily notes). */
export const labelKey = (path: string, blockId: string) => `${path}#${blockId}`;

export class LabelStore {
  private file: string;
  private data: Record<string, LabelEntry> = {};
  private loading: Promise<void> | null = null;
  private chain: Promise<void> = Promise.resolve();
  constructor(root: string) { this.file = join(root, ".starbloom", "labels.json"); }

  /** Concurrent callers share one load, so none of them mutates the data before it has been read. */
  load(): Promise<void> { return (this.loading ??= this.read()); }

  private async read(): Promise<void> {
    const raw = await readJson(this.file);
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw as Record<string, any>)) {
        if (!v || typeof v.path !== "string") continue;
        const blockId = typeof v.blockId === "string" ? v.blockId : k.slice(k.lastIndexOf("#") + 1);
        const key = labelKey(v.path, blockId);
        this.data[key] = {
          path: v.path, blockId,
          suggestions: Array.isArray(v.suggestions) ? v.suggestions.filter((s: any) => s && typeof s.field === "string" && typeof s.label === "string") : [],
          dismissed: Array.isArray(v.dismissed) ? v.dismissed.filter((s: any) => s && typeof s.field === "string" && typeof s.label === "string") : [],
        };
      }
    }
  }

  get(path: string, blockId: string): LabelEntry | undefined { return this.data[labelKey(path, blockId)]; }

  private ensure(path: string, blockId: string): LabelEntry {
    const k = labelKey(path, blockId);
    return (this.data[k] ??= { path, blockId, suggestions: [], dismissed: [] });
  }
  private tidy(path: string, blockId: string) {
    const k = labelKey(path, blockId);
    const e = this.data[k];
    if (e && !e.suggestions.length && !e.dismissed.length) delete this.data[k];
  }

  isDismissed(path: string, blockId: string, field: string, label: string): boolean {
    const e = this.get(path, blockId);
    return !!e && e.dismissed.some((d) => d.field.toLowerCase() === field.toLowerCase() && d.label.toLowerCase() === label.toLowerCase());
  }

  /** Replace the suggestions for one field on one block. */
  setSuggestions(path: string, blockId: string, field: string, list: Suggestion[]) {
    const e = this.ensure(path, blockId);
    e.suggestions = e.suggestions.filter((s) => s.field.toLowerCase() !== field.toLowerCase()).concat(list);
    this.tidy(path, blockId);
  }

  clearSuggestion(path: string, blockId: string, field: string, label?: string) {
    const e = this.get(path, blockId);
    if (!e) return;
    e.suggestions = e.suggestions.filter((s) => !(s.field.toLowerCase() === field.toLowerCase() && (label === undefined || s.label.toLowerCase() === label.toLowerCase())));
    this.tidy(path, blockId);
  }

  dismiss(path: string, blockId: string, field: string, label: string) {
    const e = this.ensure(path, blockId);
    if (!this.isDismissed(path, blockId, field, label)) e.dismissed.push({ field, label });
    e.suggestions = e.suggestions.filter((s) => !(s.field.toLowerCase() === field.toLowerCase() && s.label.toLowerCase() === label.toLowerCase()));
  }

  /** Drop entries of `path` whose block id is no longer present (keeps dismissals of blocks that still exist). */
  prunePath(path: string, liveIds: Set<string>) {
    for (const [k, e] of Object.entries(this.data)) if (e.path === path && !liveIds.has(e.blockId)) delete this.data[k];
  }
  dropPath(path: string) {
    for (const [k, e] of Object.entries(this.data)) if (e.path === path) delete this.data[k];
  }

  save(): Promise<void> {
    const snapshot = JSON.parse(JSON.stringify(this.data));
    this.chain = this.chain.then(() => writeJsonAtomic(this.file, snapshot)).catch(() => { /* surfaced on next read */ });
    return this.chain;
  }
}

// ---- embeddings ----
export class EmbeddingCache {
  private file: string;
  private mem = new Map<string, Float32Array>();
  private loaded = false;
  private chain: Promise<void> = Promise.resolve();
  constructor(root: string) { this.file = join(root, ".starbloom", "cache", "embeddings.json"); }

  static key(model: string, text: string): string {
    return createHash("sha1").update(model).update("\0").update(text).digest("hex").slice(0, 24);
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const raw = await readJson(this.file);
    const entries = raw?.entries;
    if (entries && typeof entries === "object") {
      for (const [k, b64] of Object.entries(entries as Record<string, unknown>)) {
        if (typeof b64 !== "string") continue;
        const buf = Buffer.from(b64, "base64");
        this.mem.set(k, new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
      }
    }
  }
  get(key: string) { return this.mem.get(key); }
  set(key: string, v: Float32Array) { this.mem.set(key, v); }
  size() { return this.mem.size; }

  save(): Promise<void> {
    const entries: Record<string, string> = {};
    for (const [k, v] of this.mem) entries[k] = Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
    this.chain = this.chain.then(() => writeJsonAtomic(this.file, { version: 1, entries })).catch(() => { /* cache is best-effort */ });
    return this.chain;
  }
}
