// The AI/blocks engine: block extraction, TF-IDF / embedding spaces, clustering, related, retrieval,
// classification and label edits. Routes (index.ts) are thin wrappers around this class.
import type { Block, Cluster, RelatedHit } from "../../core/types.ts";
import { splitBlocks, plainText, isContentBlock, addFieldToBlock, removeFieldFromBlock, validField, validValue } from "../../core/blocks.ts";
import { parseSearch, matchesMeta, searchVault } from "../../core/search.ts";
import type { AiHost } from "./host.ts";
import { tokenize, surface } from "./text.ts";
import {
  buildTfidf, vectorize, buildBm25, bm25Scores, dot, normalizeDense, topTermsPerClass,
  type Vec, type SparseVec, type TfidfModel, type Bm25,
} from "./tfidf.ts";
import { kmeans, autoK } from "./kmeans.ts";
import { chatComplete, chatConfigured, embedBatch, embeddingsConfigured, extractJson } from "./llm.ts";
import { LabelStore, EmbeddingCache, type Suggestion } from "./store.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** Local classifier thresholds (exported for tests). */
export const MIN_COSINE = 0.12;
export const MIN_CONFIDENCE = 0.6;
const SOFTMAX_T = 12;

export interface Space {
  kind: "tfidf" | "embed";
  method: string;
  blocks: Block[];
  vecs: Vec[];
  tokens: string[][];
  bm25: Bm25;
  model?: TfidfModel;
  threshold: number;
  queryVec(q: string): Promise<Vec>;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const lc = (s: string) => s.toLowerCase();
const blockKey = (b: Block) => `${b.path}#${b.id}`;

function preview(b: Block, n = 200): string {
  return clip(plainText(b.text), n);
}
const headingOf = (b: Block) => b.headings[b.headings.length - 1] ?? "";

export class AiEngine {
  host: AiHost;
  version = 0;
  labels: LabelStore;
  embCache: EmbeddingCache;
  private blockCache = new Map<string, { src: string; blocks: Block[] }>();
  private tokenCache = new Map<string, string[]>();
  private scopeCache = new Map<string, Set<string> | null>();
  private spaces: { version: number; tfidf?: Space; best?: Promise<Space> } = { version: -1 };
  private embedFailUntil = 0;
  lastEmbedError = "";

  constructor(host: AiHost) {
    this.host = host;
    this.labels = new LabelStore(host.root);
    this.embCache = new EmbeddingCache(host.root);
    host.onChange((path) => this.invalidate(path));
  }

  invalidate(path?: string) {
    this.version++;
    this.scopeCache.clear();
    if (path) this.blockCache.delete(path); else this.blockCache.clear();
    if (this.tokenCache.size > 50000) this.tokenCache.clear();
  }

  // ---- blocks ----
  notePaths(): string[] {
    return [...this.host.index.notes.keys()].sort();
  }

  blocksOf(path: string): Block[] {
    const src = this.host.content(path);
    if (src === undefined) return [];
    const hit = this.blockCache.get(path);
    if (hit && hit.src === src) return hit.blocks;
    const meta = this.host.index.notes.get(path);
    const blocks = splitBlocks(path, src, meta);
    this.blockCache.set(path, { src, blocks });
    return blocks;
  }

  allBlocks(): Block[] {
    const out: Block[] = [];
    for (const p of this.notePaths()) out.push(...this.blocksOf(p));
    return out;
  }

  /** Paths of notes matching a search query; null means "all notes". */
  scope(query: string | undefined): Set<string> | null {
    const q = (query ?? "").trim();
    if (!q) return null;
    if (this.scopeCache.has(q)) return this.scopeCache.get(q)!;
    const parsed = parseSearch(q);
    const needsBody = parsed.clauses.some((c) => c.some((a) => a.kind === "word" || a.kind === "phrase" || a.kind === "line"));
    let paths: Set<string>;
    if (needsBody) {
      paths = new Set(searchVault(parsed, this.host.index, (p) => this.host.content(p), 1_000_000).map((r) => r.path));
    } else {
      paths = new Set();
      for (const note of this.host.index.notes.values()) if (matchesMeta(parsed, note, this.host.index)) paths.add(note.path);
    }
    this.scopeCache.set(q, paths);
    return paths;
  }

  scopedBlocks(query: string | undefined): Block[] {
    const s = this.scope(query);
    const out: Block[] = [];
    for (const p of this.notePaths()) if (!s || s.has(p)) out.push(...this.blocksOf(p));
    return out;
  }

  withSuggestions(b: Block): Block {
    const e = this.labels.get(b.path, b.id);
    if (!e || !e.suggestions.length) return b;
    const have = new Set(Object.keys(b.fields).map(lc));
    const suggested = e.suggestions
      .filter((s) => !have.has(lc(s.field)) && !this.labels.isDismissed(b.path, b.id, s.field, s.label))
      .map((s) => ({ label: s.label, field: s.field, score: s.score, by: s.by }));
    return suggested.length ? { ...b, suggested } : b;
  }

  async blocks(query: string, fields: Record<string, string>): Promise<Block[]> {
    await this.labels.load();
    const want = Object.entries(fields ?? {}).filter(([k]) => k);
    let list = this.scopedBlocks(query);
    if (want.length) {
      list = list.filter((b) => want.every(([k, v]) => {
        const key = lc(k);
        if (key === "tag" || key === "tags") {
          const t = lc(v).replace(/^#/, "");
          return v === "" || v === "*" ? b.tags.length > 0 : b.tags.some((x) => lc(x) === t || lc(x).startsWith(t + "/"));
        }
        const have = Object.entries(b.fields).find(([fk]) => lc(fk) === key);
        if (!have) return false;
        return v === "" || v === "*" || lc(have[1]) === lc(v);
      }));
    }
    return list.slice(0, 5000).map((b) => this.withSuggestions(b));
  }

  // ---- tokens & spaces ----
  tokensOf(b: Block): string[] {
    let t = this.tokenCache.get(b.text);
    if (!t) { t = tokenize(plainText(b.text)); this.tokenCache.set(b.text, t); }
    return t;
  }

  /** Vectors for texts, from cache or the embeddings endpoint. Throws on failure. */
  async embedTexts(texts: string[]): Promise<Float32Array[]> {
    const cfg = this.host.config().ai;
    if (!embeddingsConfigured(cfg)) throw new Error("embeddings are not configured");
    await this.embCache.load();
    const model = cfg.embeddings.model!;
    const keys = texts.map((t) => EmbeddingCache.key(model, t));
    const missing: number[] = [];
    const seen = new Set<string>();
    keys.forEach((k, i) => { if (!this.embCache.get(k) && !seen.has(k)) { seen.add(k); missing.push(i); } });
    if (missing.length) {
      const vecs = await embedBatch(cfg, missing.map((i) => texts[i]));
      missing.forEach((i, j) => this.embCache.set(keys[i], normalizeDense(vecs[j])));
      await this.embCache.save();
    }
    return keys.map((k) => this.embCache.get(k)!);
  }

  private embedText(b: Block): string { return clip(plainText(b.text), 2000); }

  private makeTfidfSpace(blocks: Block[], note = ""): Space {
    const tokens = blocks.map((b) => this.tokensOf(b));
    const model = buildTfidf(tokens);
    return {
      kind: "tfidf", method: "tfidf" + note, blocks, vecs: model.vecs, tokens, bm25: buildBm25(tokens), model, threshold: 0.08,
      queryVec: async (q) => vectorize(model, tokenize(q)),
    };
  }

  /** Space over every content block: embeddings when configured and reachable, else TF-IDF. */
  async allSpace(): Promise<Space> {
    if (this.spaces.version !== this.version) this.spaces = { version: this.version };
    if (!this.spaces.best) {
      const version = this.version;
      this.spaces.best = (async () => {
        const blocks = this.allBlocks().filter(isContentBlock);
        const cfg = this.host.config().ai;
        if (embeddingsConfigured(cfg) && Date.now() >= this.embedFailUntil) {
          try {
            const vecs = await this.embedTexts(blocks.map((b) => this.embedText(b)));
            const tokens = blocks.map((b) => this.tokensOf(b));
            const model = cfg.embeddings.model!;
            this.lastEmbedError = "";
            return {
              kind: "embed", method: `embeddings:${model}`, blocks, vecs, tokens, bm25: buildBm25(tokens), threshold: 0.2,
              queryVec: async (q: string) => (await this.embedTexts([clip(q, 2000)]))[0],
            } as Space;
          } catch (e) {
            this.lastEmbedError = (e as Error).message;
            this.embedFailUntil = Date.now() + 30_000;
            return this.makeTfidfSpace(blocks, ` (embeddings failed: ${this.lastEmbedError}; fell back to TF-IDF)`);
          }
        }
        const note = embeddingsConfigured(cfg) && this.lastEmbedError ? ` (embeddings failed: ${this.lastEmbedError}; fell back to TF-IDF)` : "";
        return this.makeTfidfSpace(blocks, note);
      })();
      this.spaces.best.catch(() => { if (this.spaces.version === version) this.spaces = { version: -1 }; });
    }
    return this.spaces.best;
  }

  /** Always-TF-IDF space over every content block (used by the local classifier). */
  tfidfSpace(): Space {
    if (this.spaces.version !== this.version) this.spaces = { version: this.version };
    return (this.spaces.tfidf ??= this.makeTfidfSpace(this.allBlocks().filter(isContentBlock)));
  }

  // ---- status ----
  status() {
    const cfg = this.host.config().ai;
    const emb = cfg.embeddings.provider === "openai-compatible" ? `openai-compatible:${cfg.embeddings.model ?? "?"}` : "local";
    const chat = cfg.chat.provider === "openai-compatible" ? `openai-compatible:${cfg.chat.model ?? "?"}` : "none";
    return {
      embeddings: emb,
      chat,
      segments: this.allBlocks().filter(isContentBlock).length,
      ready: true,
      chatReady: chatConfigured(cfg),
      embeddingsReady: embeddingsConfigured(cfg) && !this.lastEmbedError,
      ...(this.lastEmbedError ? { embeddingsError: this.lastEmbedError } : {}),
    };
  }

  // ---- clustering ----
  async cluster(opts: { query?: string; k?: number; name?: boolean }): Promise<{ clusters: Cluster[]; method: string }> {
    const cfg = this.host.config().ai;
    const all = this.scopedBlocks(opts.query).filter(isContentBlock);
    if (all.length < 2) return { clusters: [], method: "none (fewer than 2 blocks in scope)" };

    let blocks = all;
    let vecs: Vec[];
    let method: string;
    const tokensAll = all.map((b) => this.tokensOf(b));
    let tokens = tokensAll;
    let usedEmb = false;
    let embNote = "";
    if (embeddingsConfigured(cfg) && Date.now() >= this.embedFailUntil) {
      try {
        vecs = await this.embedTexts(all.map((b) => this.embedText(b)));
        method = `embeddings:${cfg.embeddings.model}+kmeans`;
        usedEmb = true;
        this.lastEmbedError = "";
      } catch (e) {
        this.lastEmbedError = (e as Error).message;
        this.embedFailUntil = Date.now() + 30_000;
        embNote = ` (embeddings failed: ${this.lastEmbedError}; fell back to TF-IDF)`;
        vecs = [];
        method = "";
      }
    } else { vecs = []; method = ""; }
    if (!usedEmb) {
      let model = buildTfidf(tokensAll, { minDf: 2 });
      if (model.terms.length < 3) model = buildTfidf(tokensAll);
      const keep = model.vecs.map((v, i) => (v.idx.length ? i : -1)).filter((i) => i >= 0);
      blocks = keep.map((i) => all[i]);
      tokens = keep.map((i) => tokensAll[i]);
      vecs = keep.map((i) => model.vecs[i]);
      method = "tfidf+kmeans" + embNote;
    }
    if (blocks.length < 2) return { clusters: [], method: method + " (too little shared vocabulary)" };

    const k = opts.k && opts.k >= 1 ? Math.min(Math.floor(opts.k), blocks.length) : undefined;
    const res = k ? kmeans(vecs, k) : autoK(vecs).res;
    method += `(k=${res.k}${k ? "" : ", auto"})`;

    const groups: number[][] = Array.from({ length: res.k }, () => []);
    res.assign.forEach((c, i) => groups[c].push(i));
    const order = groups.map((g, c) => ({ g, c })).filter((x) => x.g.length).sort((a, b) => b.g.length - a.g.length || a.c - b.c);
    const terms = topTermsPerClass(order.map((o) => o.g.map((i) => tokens[i])), 6).map((ts) => ts.map((t) => surface.show(t)));

    const clusters: Cluster[] = order.map((o, n) => ({
      id: `c${n + 1}`,
      label: terms[n].slice(0, 3).join(", ") || `cluster ${n + 1}`,
      terms: terms[n],
      segments: o.g
        .map((i) => ({ i, score: res.sims[i] }))
        .sort((a, b) => b.score - a.score || a.i - b.i)
        .slice(0, 300)
        .map(({ i, score }) => {
          const b = blocks[i];
          const seg: Cluster["segments"][number] = {
            id: b.id, path: b.path, heading: headingOf(b), startLine: b.startLine, score: Math.round(score * 1000) / 1000, preview: preview(b),
          };
          if (b.date) seg.date = b.date;
          return seg;
        }),
    }));

    if (opts.name) {
      if (!chatConfigured(cfg)) {
        method += " (naming skipped: chat is not configured)";
      } else {
        let failed = 0;
        const queue = clusters.map((_, i) => i);
        const worker = async () => {
          for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
            const c = clusters[i];
            try {
              const name = await this.nameCluster(c);
              if (name) c.label = name;
            } catch { failed++; }
          }
        };
        await Promise.all([worker(), worker(), worker()]);
        method += failed ? ` (named by ${cfg.chat.model}; ${failed} failed, kept terms)` : ` (named by ${cfg.chat.model})`;
      }
    }
    return { clusters, method };
  }

  private async nameCluster(c: Cluster): Promise<string> {
    const cfg = this.host.config().ai;
    const excerpts = c.segments.slice(0, 3).map((s) => `- ${clip(s.preview, 160)}`).join("\n");
    const reply = await chatComplete(cfg, [
      { role: "system", content: "You name themes in a personal notebook. Reply with only a 2 to 4 word theme name. No quotes, no punctuation, no explanation." },
      { role: "user", content: `Top terms: ${c.terms.join(", ")}\nExcerpts:\n${excerpts}` },
    ], { timeoutMs: 20000, maxTokens: 24 });
    const name = reply.split("\n")[0].replace(/^["'`*\s]+|["'`*.\s]+$/g, "").trim();
    return name && name.length <= 48 ? name : "";
  }

  // ---- related & retrieval ----
  private toHit(b: Block, score: number): RelatedHit {
    return { path: b.path, segmentId: b.id, heading: headingOf(b), startLine: b.startLine, score: Math.round(score * 1000) / 1000, preview: preview(b) };
  }

  async related(path: string, limit = 10): Promise<{ hits: RelatedHit[]; method: string }> {
    const space = await this.allSpace();
    const mine: number[] = [];
    space.blocks.forEach((b, i) => { if (b.path === path) mine.push(i); });
    if (!mine.length) return { hits: [], method: space.method };
    mine.sort((a, b) => space.tokens[b].length - space.tokens[a].length || a - b);
    const queries = mine.slice(0, 12);
    const best = new Map<number, number>();
    for (const qi of queries) {
      const scored: [number, number][] = [];
      for (let j = 0; j < space.blocks.length; j++) {
        if (space.blocks[j].path === path) continue;
        const s = dot(space.vecs[qi], space.vecs[j]);
        if (s >= space.threshold) scored.push([j, s]);
      }
      scored.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
      for (const [j, s] of scored.slice(0, 3)) if (s > (best.get(j) ?? 0)) best.set(j, s);
    }
    const hits = this.dedupe([...best.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([j, s]) => ({ b: space.blocks[j], s })), limit);
    return { hits: hits.map(({ b, s }) => this.toHit(b, s)), method: space.method };
  }

  /** Collapse blocks with identical text (daily templates repeat), keeping the best-scored. */
  private dedupe(list: { b: Block; s: number }[], limit: number): { b: Block; s: number }[] {
    const seen = new Set<string>();
    const out: { b: Block; s: number }[] = [];
    for (const x of list) {
      const key = lc(plainText(x.b.text));
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(x);
      if (out.length >= limit) break;
    }
    return out;
  }

  async retrieve(q: string, limit = 20): Promise<{ hits: RelatedHit[]; method: string }> {
    q = q.trim();
    if (!q) return { hits: [], method: "none (empty query)" };
    let space = await this.allSpace();
    let qv: Vec;
    try { qv = await space.queryVec(q); } catch (e) {
      this.lastEmbedError = (e as Error).message;
      this.embedFailUntil = Date.now() + 30_000;
      space = this.tfidfSpace();
      space = { ...space, method: `tfidf (embeddings failed: ${this.lastEmbedError}; fell back to TF-IDF)` };
      qv = await space.queryVec(q);
    }
    const bm = bm25Scores(space.bm25, tokenize(q));
    let max = 0;
    for (const v of bm) if (v > max) max = v;
    const scored: { b: Block; s: number }[] = [];
    for (let i = 0; i < space.blocks.length; i++) {
      const cos = Math.max(0, dot(qv, space.vecs[i]));
      const s = 0.7 * cos + 0.3 * (max ? bm[i] / max : 0);
      if (s > 0.03) scored.push({ b: space.blocks[i], s });
    }
    scored.sort((a, b) => b.s - a.s || (a.b.path < b.b.path ? -1 : 1) || a.b.startLine - b.b.startLine);
    return { hits: this.dedupe(scored, limit).map(({ b, s }) => this.toHit(b, s)), method: space.method + "+bm25" };
  }

  // ---- classification ----
  private fieldVocab(field: string): string[] {
    const labels = this.host.config().ai.labels ?? {};
    const key = Object.keys(labels).find((k) => lc(k) === lc(field));
    return key ? labels[key] : [];
  }

  async classify(opts: { query?: string; field?: string; useChat?: boolean; limit?: number }): Promise<{ suggested: number; method: string; message?: string }> {
    await this.labels.load();
    const cfg = this.host.config().ai;
    const field = opts.field || Object.keys(cfg.labels ?? {})[0] || "kind";
    if (!validField(field)) throw new HttpError(400, "invalid field name");
    const space = this.tfidfSpace();
    const scope = this.scope(opts.query);
    const hasField = (b: Block) => Object.keys(b.fields).some((k) => lc(k) === lc(field));
    const targets: number[] = [];
    space.blocks.forEach((b, i) => { if ((!scope || scope.has(b.path)) && !hasField(b) && b.type !== "heading") targets.push(i); });

    let method: string;
    let results: { i: number; label: string; score: number }[] = [];
    let by: string;
    let note = "";
    let processed = targets;

    if (opts.useChat) {
      if (!chatConfigured(cfg)) throw new HttpError(400, "chat model is not configured (set ai.chat in .starbloom/config.json)");
      const vocab = this.fieldVocab(field);
      if (!vocab.length) throw new HttpError(400, `no label vocabulary for field "${field}" in config.ai.labels`);
      by = "chat";
      try {
        processed = targets.slice(0, Math.max(1, opts.limit ?? 60));
        results = await this.classifyWithChat(space, processed, field, vocab);
        method = `chat:${cfg.chat.model}`;
      } catch (e) {
        note = `chat failed (${(e as Error).message}); used local classifier`;
        const local = this.classifyLocal(space, targets, field);
        results = local.results; by = "local"; method = `local:${local.note}`; processed = targets;
        if (local.insufficient) method = `${method}; ${note}`; else method = `${method} (${note})`;
      }
    } else {
      const local = this.classifyLocal(space, targets, field);
      results = local.results; by = "local"; method = `local:${local.note}`;
      if (local.insufficient) {
        return { suggested: 0, method, message: "not enough labelled examples" };
      }
    }

    // Replace suggestions for this field across all targets (so re-running refreshes), then store the new ones.
    const byBlock = new Map<number, { label: string; score: number }>();
    for (const r of results) byBlock.set(r.i, { label: r.label, score: r.score });
    let count = 0;
    const cap = opts.limit && !opts.useChat ? opts.limit : 500;
    for (const i of processed) {
      const b = space.blocks[i];
      const r = byBlock.get(i);
      if (r && count < cap && !this.labels.isDismissed(b.path, b.id, field, r.label)) {
        const s: Suggestion = { field, label: r.label, score: Math.round(r.score * 100) / 100, by };
        this.labels.setSuggestions(b.path, b.id, field, [s]);
        count++;
      } else if (this.labels.get(b.path, b.id)) this.labels.setSuggestions(b.path, b.id, field, []);
    }
    await this.labels.save();
    return { suggested: count, method };
  }

  private classifyLocal(space: Space, targets: number[], field: string): { results: { i: number; label: string; score: number }[]; note: string; insufficient: boolean } {
    const byLabel = new Map<string, number[]>();
    space.blocks.forEach((b, i) => {
      const key = Object.keys(b.fields).find((k) => lc(k) === lc(field));
      if (!key) return;
      const v = lc(b.fields[key].trim());
      if (!v) return;
      if ((space.vecs[i] as SparseVec).idx.length === 0) return;
      (byLabel.get(v) ?? byLabel.set(v, []).get(v)!).push(i);
    });
    const classes = [...byLabel.entries()].filter(([, ids]) => ids.length >= 2).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (classes.length < 2) return { results: [], note: `not enough labelled examples for "${field}" (need 2+ labels with 2+ examples each)`, insufficient: true };

    const dim = space.model!.terms.length;
    const centroids = classes.map(([, ids]) => {
      const c = new Float64Array(dim);
      for (const i of ids) { const v = space.vecs[i] as SparseVec; for (let t = 0; t < v.idx.length; t++) c[v.idx[t]] += v.val[t]; }
      let n = 0;
      for (let t = 0; t < dim; t++) n += c[t] * c[t];
      n = Math.sqrt(n) || 1;
      for (let t = 0; t < dim; t++) c[t] /= n;
      return c;
    });
    const results: { i: number; label: string; score: number }[] = [];
    for (const i of targets) {
      const v = space.vecs[i] as SparseVec;
      if (!v.idx.length) continue;
      const b = space.blocks[i];
      const sims: { label: string; cos: number }[] = [];
      classes.forEach(([label], ci) => {
        if (this.labels.isDismissed(b.path, b.id, field, label)) return;
        let s = 0;
        for (let t = 0; t < v.idx.length; t++) s += v.val[t] * centroids[ci][v.idx[t]];
        sims.push({ label, cos: s });
      });
      if (!sims.length) continue;
      const exps = sims.map((x) => Math.exp(SOFTMAX_T * x.cos));
      const sum = exps.reduce((a, c) => a + c, 0);
      let bi = 0;
      sims.forEach((x, k) => { if (x.cos > sims[bi].cos) bi = k; });
      const conf = exps[bi] / sum;
      if (sims[bi].cos >= MIN_COSINE && conf >= MIN_CONFIDENCE) results.push({ i, label: sims[bi].label, score: conf });
    }
    const nEx = classes.reduce((a, [, ids]) => a + ids.length, 0);
    return { results, note: `nearest-centroid(${field}: ${classes.length} labels, ${nEx} examples)`, insufficient: false };
  }

  private async classifyWithChat(space: Space, targets: number[], field: string, vocab: string[]): Promise<{ i: number; label: string; score: number }[]> {
    const cfg = this.host.config().ai;
    const out: { i: number; label: string; score: number }[] = [];
    const canon = new Map(vocab.map((v) => [lc(v), v] as const));
    for (let off = 0; off < targets.length; off += 20) {
      const batch = targets.slice(off, off + 20);
      const lines = batch.map((ti, n) => `${n}. ${clip(plainText(space.blocks[ti].text), 400)}`).join("\n");
      const reply = await chatComplete(cfg, [
        {
          role: "system",
          content: `You label passages from a personal notebook. For each numbered passage choose the single best "${field}" label from this list: ${vocab.join(", ")}. ` +
            `Use null if none fits. Reply with strict JSON only, no prose: {"labels":[{"i":0,"label":"<one of the list or null>","score":0.0}]} where score is your confidence from 0 to 1.`,
        },
        { role: "user", content: lines },
      ], { timeoutMs: 45000, maxTokens: 1200 });
      const parsed = extractJson(reply) as any;
      const arr = Array.isArray(parsed) ? parsed : parsed?.labels;
      if (!Array.isArray(arr)) throw new Error("reply was not the expected JSON");
      for (const r of arr) {
        if (!r || !Number.isInteger(r.i) || r.i < 0 || r.i >= batch.length || typeof r.label !== "string") continue;
        const label = canon.get(lc(r.label.trim()));
        if (!label) continue;
        const score = typeof r.score === "number" && Number.isFinite(r.score) ? Math.min(1, Math.max(0, r.score)) : 0.7;
        if (score < 0.4) continue;
        out.push({ i: batch[r.i], label, score });
      }
    }
    return out;
  }

  // ---- label actions ----
  async label(opts: { path: string; blockId: string; field: string; value: string; action: string }): Promise<{ mtime?: number }> {
    const { path, blockId, field } = opts;
    const value = (opts.value ?? "").trim();
    if (!path || !blockId || !field) throw new HttpError(400, "path, blockId and field are required");
    if (!validField(field)) throw new HttpError(400, "invalid field name");
    await this.labels.load();

    if (opts.action === "dismiss") {
      if (!value) throw new HttpError(400, "value is required");
      this.labels.dismiss(path, blockId, field, value);
      await this.labels.save();
      return {};
    }
    if (opts.action !== "accept" && opts.action !== "remove") throw new HttpError(400, `unknown action "${opts.action}"`);

    const src = this.host.content(path);
    if (src === undefined) throw new HttpError(404, `no such note: ${path}`);
    const block = splitBlocks(path, src, this.host.index.notes.get(path)).find((b) => b.id === blockId);
    if (!block) throw new HttpError(409, "block no longer exists (the note changed); refresh and try again");

    if (opts.action === "accept") {
      if (!validValue(value)) throw new HttpError(400, "invalid label value");
      if (block.type === "code" || block.type === "table") throw new HttpError(400, `cannot label a ${block.type} block`);
      const next = addFieldToBlock(src, block, field, value);
      const mtime = await this.host.writeNote(path, next);
      this.invalidate(path);
      this.labels.clearSuggestion(path, blockId, field);
      await this.labels.save();
      return { mtime };
    }
    const next = removeFieldFromBlock(src, block, field, value || undefined);
    if (next == null) throw new HttpError(404, "that label is not in the block text");
    const mtime = await this.host.writeNote(path, next);
    this.invalidate(path);
    return { mtime };
  }
}
