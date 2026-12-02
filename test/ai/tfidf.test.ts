import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenize, stem } from "../../server/ai/text.ts";
import { buildTfidf, vectorize, dotSparse, buildBm25, bm25Scores, topTermsPerClass } from "../../server/ai/tfidf.ts";
import { kmeans, autoK } from "../../server/ai/kmeans.ts";

test("tokenize: lowercases, drops stopwords, stems lightly, handles unicode", () => {
  assert.deepEqual(tokenize("The running dogs were happily jumping over Café Naïve"), ["run", "dog", "happi", "jump", "café", "naïve"]);
  assert.equal(stem("studies"), "study");
  assert.equal(stem("walked"), "walk");
  assert.equal(stem("class"), "class");
  assert.deepEqual(tokenize("2026 and 12 are numbers"), ["number"]);
});

test("tf-idf: related docs are closer than unrelated ones; rare terms weigh more", () => {
  const docs = ["coffee grind espresso pour", "espresso coffee beans roast", "treehouse build wood platform", "wood treehouse ladder build"].map(tokenize);
  const m = buildTfidf(docs);
  const s01 = dotSparse(m.vecs[0], m.vecs[1]);
  const s02 = dotSparse(m.vecs[0], m.vecs[2]);
  assert.ok(s01 > 0.3 && s02 === 0);
  const q = vectorize(m, tokenize("espresso"));
  assert.ok(dotSparse(q, m.vecs[0]) > dotSparse(q, m.vecs[2]));
  const norm = Math.sqrt(Array.from(m.vecs[0].val).reduce((a, v) => a + v * v, 0));
  assert.ok(Math.abs(norm - 1) < 1e-5);
});

test("bm25 ranks docs containing the query terms first", () => {
  const docs = ["alpha beta", "beta gamma gamma", "delta"].map(tokenize);
  const s = bm25Scores(buildBm25(docs), tokenize("gamma"));
  assert.ok(s[1] > s[0] && s[2] === 0);
});

const corpus = [
  ...Array.from({ length: 8 }, (_, i) => `coffee espresso grinder beans brew ${i}`),
  ...Array.from({ length: 8 }, (_, i) => `treehouse wood ladder platform build ${i}`),
  ...Array.from({ length: 8 }, (_, i) => `japanese grammar kanji study vocabulary ${i}`),
];

test("k-means separates obvious topics and is deterministic", () => {
  const m = buildTfidf(corpus.map(tokenize), { minDf: 2 });
  const a = kmeans(m.vecs, 3);
  const b = kmeans(m.vecs, 3);
  assert.deepEqual([...a.assign], [...b.assign]);
  for (let g = 0; g < 3; g++) {
    const set = new Set([...a.assign.slice(g * 8, g * 8 + 8)]);
    assert.equal(set.size, 1, `group ${g} stays together`);
  }
  assert.equal(new Set([...a.assign]).size, 3);
});

test("autoK picks k=3 for three topics (silhouette sweep)", () => {
  const m = buildTfidf(corpus.map(tokenize), { minDf: 2 });
  const { res, sweep } = autoK(m.vecs);
  assert.equal(res.k, 3);
  assert.ok(sweep.length >= 2);
  assert.deepEqual([...autoK(m.vecs).res.assign], [...res.assign]);
});

test("c-TF-IDF terms characterise each class", () => {
  const classes = [corpus.slice(0, 8), corpus.slice(8, 16), corpus.slice(16)].map((c) => c.map(tokenize));
  const terms = topTermsPerClass(classes, 5);
  const vocab = [["coffee", "espresso", "grinder", "bean", "brew"], ["treehouse", "wood", "ladder", "platform", "build"], ["japanese", "grammar", "kanji", "study", "vocabulary"]];
  terms.forEach((ts, i) => { assert.equal(ts.length, 5); assert.ok(ts.every((t) => vocab[i].includes(t)), `class ${i}: ${ts}`); });
});
