// k-means++ with cosine similarity on L2-normalised vectors (sparse or dense). Deterministic.
import { isSparse, type Vec, type SparseVec } from "./tfidf.ts";

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dimOf(vecs: Vec[]): number {
  if (!vecs.length) return 0;
  const v = vecs[0];
  if (!isSparse(v)) return v.length;
  let m = 0;
  for (const x of vecs as SparseVec[]) if (x.idx.length) m = Math.max(m, x.idx[x.idx.length - 1] + 1);
  return m;
}

function dotC(v: Vec, c: Float64Array): number {
  let s = 0;
  if (isSparse(v)) { for (let i = 0; i < v.idx.length; i++) s += v.val[i] * c[v.idx[i]]; } else { for (let i = 0; i < v.length; i++) s += v[i] * c[i]; }
  return s;
}
function addC(v: Vec, c: Float64Array) {
  if (isSparse(v)) { for (let i = 0; i < v.idx.length; i++) c[v.idx[i]] += v.val[i]; } else { for (let i = 0; i < v.length; i++) c[i] += v[i]; }
}
function normC(c: Float64Array) {
  let n = 0;
  for (let i = 0; i < c.length; i++) n += c[i] * c[i];
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < c.length; i++) c[i] /= n;
}

export interface KMeansResult { assign: Int32Array; centroids: Float64Array[]; sims: Float64Array; inertia: number; k: number }

function run(vecs: Vec[], dim: number, k: number, rand: () => number, maxIter = 40): KMeansResult {
  const n = vecs.length;
  // k-means++ seeding on cosine distance 1 - sim
  const cents: Float64Array[] = [];
  const first = Math.floor(rand() * n);
  const c0 = new Float64Array(dim); addC(vecs[first], c0); cents.push(c0);
  const best = new Float64Array(n).fill(-1);
  while (cents.length < k) {
    const last = cents[cents.length - 1];
    let total = 0;
    const d2 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const s = dotC(vecs[i], last);
      if (s > best[i]) best[i] = s;
      const d = Math.max(0, 1 - best[i]);
      d2[i] = d * d;
      total += d2[i];
    }
    let pick = n - 1;
    if (total <= 0) pick = Math.floor(rand() * n);
    else {
      let r = rand() * total;
      for (let i = 0; i < n; i++) { r -= d2[i]; if (r <= 0) { pick = i; break; } }
    }
    const c = new Float64Array(dim); addC(vecs[pick], c); cents.push(c);
  }
  const assign = new Int32Array(n).fill(-1);
  const sims = new Float64Array(n);
  for (let iter = 0; iter < maxIter; iter++) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      let bc = 0, bs = -Infinity;
      for (let c = 0; c < k; c++) {
        const s = dotC(vecs[i], cents[c]);
        if (s > bs) { bs = s; bc = c; }
      }
      sims[i] = bs;
      if (assign[i] !== bc) { assign[i] = bc; changed++; }
    }
    const next = Array.from({ length: k }, () => new Float64Array(dim));
    const size = new Int32Array(k);
    for (let i = 0; i < n; i++) { addC(vecs[i], next[assign[i]]); size[assign[i]]++; }
    for (let c = 0; c < k; c++) {
      if (size[c] === 0) {
        // re-seat an empty cluster on the worst-fitting point
        let w = 0;
        for (let i = 1; i < n; i++) if (sims[i] < sims[w]) w = i;
        addC(vecs[w], next[c]);
        assign[w] = c; sims[w] = 1; changed++;
      }
      normC(next[c]);
      cents[c] = next[c];
    }
    if (changed === 0 && iter > 0) break;
  }
  let inertia = 0;
  for (let i = 0; i < n; i++) { sims[i] = dotC(vecs[i], cents[assign[i]]); inertia += 1 - sims[i]; }
  return { assign, centroids: cents, sims, inertia, k };
}

export function kmeans(vecs: Vec[], k: number, opts: { seed?: number; restarts?: number } = {}): KMeansResult {
  const n = vecs.length;
  k = Math.max(1, Math.min(k, n));
  const dim = dimOf(vecs);
  let bestR: KMeansResult | null = null;
  const restarts = opts.restarts ?? 3;
  for (let r = 0; r < restarts; r++) {
    const res = run(vecs, dim, k, mulberry32((opts.seed ?? 42) * 7919 + k * 104729 + r * 31), 40);
    if (!bestR || res.inertia < bestR.inertia) bestR = res;
  }
  return bestR!;
}

/** Simplified silhouette: own-centroid distance vs nearest other centroid, averaged over points. */
export function silhouette(vecs: Vec[], res: KMeansResult): number {
  const n = vecs.length;
  if (res.k < 2 || n === 0) return 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const own = res.assign[i];
    const a = 1 - dotC(vecs[i], res.centroids[own]);
    let b = Infinity;
    for (let c = 0; c < res.k; c++) if (c !== own) b = Math.min(b, 1 - dotC(vecs[i], res.centroids[c]));
    const m = Math.max(a, b);
    total += m > 0 ? (b - a) / m : 0;
  }
  return total / n;
}

export function autoK(vecs: Vec[], opts: { seed?: number; kmin?: number; kmax?: number } = {}): { res: KMeansResult; sweep: [number, number][] } {
  const n = vecs.length;
  if (n < 4) return { res: kmeans(vecs, Math.min(n, 1) || 1, opts), sweep: [] };
  const kmin = Math.max(2, Math.min(opts.kmin ?? (n >= 12 ? 3 : 2), n - 1));
  const kmax = Math.max(kmin, Math.min(opts.kmax ?? 10, Math.floor(n / 3)));
  const sweep: [number, number][] = [];
  const results: KMeansResult[] = [];
  for (let k = kmin; k <= kmax; k++) {
    const res = kmeans(vecs, k, opts);
    results.push(res);
    sweep.push([k, silhouette(vecs, res)]);
  }
  // Smallest k whose silhouette is within 5% of the best: silhouette creeps up with k on repetitive text,
  // and fewer, broader themes read better than many near-duplicates.
  const top = Math.max(...sweep.map(([, s]) => s));
  const cutoff = top > 0 ? top * 0.95 : top;
  const pick = sweep.findIndex(([, s]) => s >= cutoff - 1e-12);
  return { res: results[pick], sweep };
}

/** Fold clusters smaller than `minSize` into the nearest larger cluster (by centroid), so a few stray
 *  lines don't each become a "theme". Keeps at least one cluster; cluster ids are not renumbered (empty ones just vanish). */
export function mergeSmallClusters(vecs: Vec[], res: KMeansResult, minSize: number): KMeansResult {
  const size = new Int32Array(res.k);
  for (const c of res.assign) size[c]++;
  const keep = [...size.keys()].filter((c) => size[c] >= minSize);
  if (!keep.length) keep.push(size.indexOf(Math.max(...size)));
  if (keep.length === res.k) return res;
  const assign = Int32Array.from(res.assign);
  const sims = Float64Array.from(res.sims);
  for (let i = 0; i < assign.length; i++) {
    if (keep.includes(assign[i])) continue;
    let bc = keep[0], bs = -Infinity;
    for (const c of keep) { const s = dotC(vecs[i], res.centroids[c]); if (s > bs) { bs = s; bc = c; } }
    assign[i] = bc; sims[i] = bs;
  }
  return { ...res, assign, sims };
}
