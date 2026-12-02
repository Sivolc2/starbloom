import test from "node:test";
import assert from "node:assert/strict";
import { parseSearch, matchesMeta, searchVault, fuzzyScore, fuzzyMatch } from "../core/search.ts";
import { buildVault } from "./helpers.ts";

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();

const vault = buildVault({
  "Recipe - Spaghetti.md": "---\ntags: [food/pasta]\nstatus: done\n---\nBoil water. Add salt.\nA good sauce takes time.\n",
  "Coffee brewing.md": "# Coffee brewing\n#drink\nPour over slowly. Water at 93 degrees.\n- [ ] buy beans\n",
  "Work/Project X.md": "---\nstatus: active\nowner: \"[[People/Ada]]\"\naliases: [PX]\n---\nTalk about coffee and water.\n- [x] kickoff\n- [ ] plan\nrating:: 4\n",
  "People/Ada.md": "Ada likes [[Coffee brewing]]. Water water water.\n",
  "Archive/Old.md": "Nothing here but coffee.\n",
}, {
  "Recipe - Spaghetti.md": day(2026, 1, 10),
  "Coffee brewing.md": day(2026, 2, 14),
  "Work/Project X.md": day(2026, 11, 20),
  "People/Ada.md": day(2026, 11, 21),
  "Archive/Old.md": day(2025, 12, 31),
});
const { index, content } = vault;
const meta = (q: string) => [...index.notes.values()].filter((n) => matchesMeta(parseSearch(q), n, index)).map((n) => n.path).sort();
const full = (q: string) => searchVault(parseSearch(q), index, content, 50).map((r) => r.path);

test("search: terms are ANDed and order-independent", () => {
  assert.deepEqual(full("spaghetti recipe"), ["Recipe - Spaghetti.md"]);
  assert.deepEqual(full("recipe spaghetti"), ["Recipe - Spaghetti.md"]);
  assert.deepEqual(full("coffee water").sort(), ["Coffee brewing.md", "People/Ada.md", "Work/Project X.md"]);
});

test("search: negation, OR and phrases", () => {
  assert.ok(!full("coffee -water").includes("Work/Project X.md"));
  assert.deepEqual(full("coffee -water"), ["Archive/Old.md"]);
  assert.deepEqual(full("spaghetti OR beans").sort(), ["Coffee brewing.md", "Recipe - Spaghetti.md"]);
  assert.deepEqual(full('"pour over"'), ["Coffee brewing.md"]);
  assert.deepEqual(full('"over pour"'), []);
});

test("search: title hits rank above body hits, with highlight ranges", () => {
  const r = searchVault(parseSearch("coffee"), index, content, 10);
  assert.equal(r[0].path, "Coffee brewing.md");
  assert.ok(r[0].score > r[1].score);
  const hit = r.find((x) => x.path === "Archive/Old.md")!;
  assert.deepEqual(hit.matches[0], { line: 0, text: "Nothing here but coffee.", ranges: [[17, 23]] });
});

test("search: limit applies and empty query returns nothing", () => {
  assert.equal(searchVault(parseSearch("coffee"), index, content, 2).length, 2);
  assert.deepEqual(full(""), []);
});

test("search: tag filters include nested tags", () => {
  assert.deepEqual(meta("tag:food"), ["Recipe - Spaghetti.md"]);
  assert.deepEqual(meta("tag:food/pasta"), ["Recipe - Spaghetti.md"]);
  assert.deepEqual(meta("#drink"), ["Coffee brewing.md"]);
  assert.deepEqual(meta("tag:fo"), []);
});

test("search: path, file, title, plain words (title, aliases, path, tags)", () => {
  assert.deepEqual(meta("path:Work/"), ["Work/Project X.md"]);
  assert.deepEqual(meta("file:ada"), ["People/Ada.md"]);
  assert.deepEqual(meta("title:brewing"), ["Coffee brewing.md"]);
  assert.deepEqual(meta("px"), ["Work/Project X.md"]); // alias
  assert.deepEqual(meta("pasta"), ["Recipe - Spaghetti.md"]); // tag
  assert.deepEqual(meta("-path:Work/ file:o"), ["Archive/Old.md", "Coffee brewing.md"]);
});

test("search: properties, including inline fields", () => {
  assert.deepEqual(meta("[status:done]"), ["Recipe - Spaghetti.md"]);
  assert.deepEqual(meta("prop:status=active"), ["Work/Project X.md"]);
  assert.deepEqual(meta("prop:status").sort(), ["Recipe - Spaghetti.md", "Work/Project X.md"]);
  assert.deepEqual(meta("[rating:4]"), ["Work/Project X.md"]);
  assert.deepEqual(meta("-[status]").length, 3);
  assert.deepEqual(meta("[status:active] OR [status:done]").length, 2);
});

test("search: has:tasks and task:todo / task:done", () => {
  assert.deepEqual(meta("has:tasks"), ["Coffee brewing.md", "Work/Project X.md"]);
  assert.deepEqual(meta("task:done"), ["Work/Project X.md"]);
  assert.deepEqual(meta("task:todo"), ["Coffee brewing.md", "Work/Project X.md"]);
});

test("search: links: and from:", () => {
  assert.deepEqual(meta("links:Coffee brewing"), []); // unquoted: two terms
  assert.deepEqual(meta('links:"Coffee brewing"'), ["People/Ada.md"]);
  assert.deepEqual(meta("links:[[Ada]]"), ["Work/Project X.md"]); // frontmatter relation counts
  assert.deepEqual(meta("from:Ada"), ["Coffee brewing.md"]);
  assert.deepEqual(meta("from:Nowhere"), []);
});

test("search: modified / created with partial dates", () => {
  assert.deepEqual(meta("modified:>2026-11-01"), ["People/Ada.md", "Work/Project X.md"]);
  assert.deepEqual(meta("modified:>2026-11-20"), ["People/Ada.md"]);
  assert.deepEqual(meta("modified:>=2026-11-20"), ["People/Ada.md", "Work/Project X.md"]);
  assert.deepEqual(meta("created:<2026-02"), ["Archive/Old.md", "Recipe - Spaghetti.md"]);
  assert.deepEqual(meta("modified:2026-02"), ["Coffee brewing.md"]);
  assert.deepEqual(meta("modified:2025"), ["Archive/Old.md"]);
  assert.deepEqual(meta("modified:<2026 -path:Archive"), []);
});

test("search: line:(a b) needs both words on one line", () => {
  assert.deepEqual(full("line:(water salt)"), ["Recipe - Spaghetti.md"]);
  assert.deepEqual(full("line:(sauce salt)"), []);
  assert.deepEqual(full("-line:(water salt) spaghetti"), []);
  const r = searchVault(parseSearch("line:(water salt)"), index, content, 5)[0];
  assert.equal(r.matches[0].line, 4);
});

test("search: filters combine with words in full-text mode", () => {
  assert.deepEqual(full("coffee tag:drink"), ["Coffee brewing.md"]);
  assert.deepEqual(full("tag:drink"), ["Coffee brewing.md"]);
  assert.deepEqual(full('coffee prop:status=active'), ["Work/Project X.md"]);
});

test("search: parse shape", () => {
  const q = parseSearch('a OR b -c "d e" tag:x [k:v]');
  assert.equal(q.clauses.length, 5);
  assert.equal(q.clauses[0].length, 2);
  assert.deepEqual(q.clauses[1][0], { neg: true, kind: "word", text: "c" });
  assert.deepEqual(q.clauses[2][0], { neg: false, kind: "phrase", text: "d e" });
  assert.deepEqual(q.clauses[4][0], { neg: false, kind: "prop", key: "k", value: "v" });
});

test("fuzzy: subsequence with word-start and consecutive bonuses", () => {
  assert.equal(fuzzyScore("xyz", "Coffee"), 0);
  assert.ok(fuzzyScore("cb", "Coffee brewing") > fuzzyScore("cb", "Scrabble"));
  assert.ok(fuzzyScore("coff", "Coffee brewing") > fuzzyScore("coff", "Cooking off the cuff"));
  assert.ok(fuzzyScore("brew", "Coffee brewing") > fuzzyScore("brew", "Bar crew"));
  assert.ok(fuzzyScore("coffee", "Coffee") > fuzzyScore("coffee", "Coffee brewing"));
  assert.deepEqual(fuzzyMatch("cb", "Coffee brewing")!.positions, [0, 7]);
  assert.ok(fuzzyScore("", "anything") > 0);
});
