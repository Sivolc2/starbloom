// TF-IDF vectors (sparse, L2-normalised), BM25, and cosine helpers. No dependencies.
export interface SparseVec { idx: Int32Array; val: Float32Array }
export type Vec = SparseVec | Float32Array;

export interface TfidfModel {
  vocab: Map<string, number>;
  terms: string[];
  idf: Float32Array;
  vecs: SparseVec[];
  N: number;
}

export const isSparse = (v: Vec): v is SparseVec => !(v instanceof Float32Array);

function toSparse(counts: Map<number, number>, idf: Float32Array): SparseVec {
  const idx = [...counts.keys()].sort((a, b) => a - b);
  const val = new Float32Array(idx.length);
  let norm = 0;
  for (let i = 0; i < idx.length; i++) {
    const w = (1 + Math.log(counts.get(idx[i])!)) * idf[idx[i]];
    val[i] = w;
    norm += w * w;
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < val.length; i++) val[i] /= norm;
  return { idx: Int32Array.from(idx), val };
}

/** Build a model from tokenised documents. Terms with document frequency < minDf are dropped from the vocabulary. */
export function buildTfidf(docs: string[][], opts: { minDf?: number } = {}): TfidfModel {
  const minDf = opts.minDf ?? 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const terms = [...df.entries()].filter(([, c]) => c >= minDf).map(([t]) => t).sort();
  const vocab = new Map(terms.map((t, i) => [t, i] as const));
  const N = docs.length;
  const idf = new Float32Array(terms.length);
  for (let i = 0; i < terms.length; i++) idf[i] = Math.log((1 + N) / (1 + df.get(terms[i])!)) + 1;
  const vecs = docs.map((d) => vectorizeWith(vocab, idf, d));
  return { vocab, terms, idf, vecs, N };
}

function vectorizeWith(vocab: Map<string, number>, idf: Float32Array, tokens: string[]): SparseVec {
  const counts = new Map<number, number>();
  for (const t of tokens) {
    const i = vocab.get(t);
    if (i !== undefined) counts.set(i, (counts.get(i) ?? 0) + 1);
  }
  return toSparse(counts, idf);
}

export function vectorize(model: TfidfModel, tokens: string[]): SparseVec {
  return vectorizeWith(model.vocab, model.idf, tokens);
}

export function dotSparse(a: SparseVec, b: SparseVec): number {
  let i = 0, j = 0, s = 0;
  while (i < a.idx.length && j < b.idx.length) {
    const x = a.idx[i], y = b.idx[j];
    if (x === y) { s += a.val[i++] * b.val[j++]; } else if (x < y) i++; else j++;
  }
  return s;
}

export function dot(a: Vec, b: Vec): number {
  if (isSparse(a) && isSparse(b)) return dotSparse(a, b);
  if (!isSparse(a) && !isSparse(b)) {
    let s = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) s += a[i] * b[i];
    return s;
  }
  return 0; // mixed spaces never meet
}

export function normalizeDense(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

// ---- BM25 ----
export interface Bm25 { postings: Map<string, [number, number][]>; len: Int32Array; avg: number; N: number }

export function buildBm25(docs: string[][]): Bm25 {
  const postings = new Map<string, [number, number][]>();
  const len = new Int32Array(docs.length);
  let total = 0;
  docs.forEach((d, di) => {
    len[di] = d.length;
    total += d.length;
    const tf = new Map<string, number>();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const [t, c] of tf) {
      let p = postings.get(t);
      if (!p) postings.set(t, (p = []));
      p.push([di, c]);
    }
  });
  return { postings, len, avg: docs.length ? total / docs.length : 0, N: docs.length };
}

export function bm25Scores(idx: Bm25, query: string[], k1 = 1.2, b = 0.75): Float64Array {
  const out = new Float64Array(idx.N);
  for (const t of new Set(query)) {
    const p = idx.postings.get(t);
    if (!p) continue;
    const idf = Math.log(1 + (idx.N - p.length + 0.5) / (p.length + 0.5));
    for (const [d, tf] of p) {
      out[d] += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (idx.len[d] / (idx.avg || 1)))));
    }
  }
  return out;
}

/** Top terms of each class by c-TF-IDF (class-based TF-IDF). `classes[i]` is the token lists of class i's documents. */
export function topTermsPerClass(classes: string[][][], n: number): string[][] {
  const tfs = classes.map((docs) => {
    const m = new Map<string, number>();
    for (const d of docs) for (const t of d) m.set(t, (m.get(t) ?? 0) + 1);
    return m;
  });
  const total = new Map<string, number>();
  let words = 0;
  for (const m of tfs) for (const [t, c] of m) { total.set(t, (total.get(t) ?? 0) + c); words += c; }
  const avg = words / Math.max(1, classes.length);
  return tfs.map((m) => {
    const size = [...m.values()].reduce((a, b) => a + b, 0) || 1;
    return [...m.entries()]
      .map(([t, c]) => [t, (c / size) * Math.log(1 + avg / total.get(t)!)] as const)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, n)
      .map(([t]) => t);
  });
}
