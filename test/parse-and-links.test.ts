import test from "node:test";
import assert from "node:assert/strict";
import { parseNote } from "../core/parse.ts";
import { buildVault } from "./helpers.ts";

test("parse: broken frontmatter keeps the body parsing", () => {
  const n = parseNote("a.md", "---\ntitle: [unclosed\n---\nBody [[Welcome]]\n");
  assert.deepEqual(n.frontmatter, {});
  assert.equal(n.links.length, 1);
  assert.equal(n.links[0].target, "Welcome");
  assert.equal(n.title, "a");
});

test("parse: wikilink parts, embeds, aliases and subpaths", () => {
  const n = parseNote("a.md", "[[Note#Head|shown]] ![[pic.png]] [[#local]] [[Folder/Deep note^blk]]");
  assert.equal(n.links[0].subpath, "Head");
  assert.equal(n.links[0].display, "shown");
  assert.equal(n.links[1].embed, true);
  assert.equal(n.links[2].target, "");
  assert.equal(n.links[2].subpath, "local");
  assert.equal(n.links[3].target, "Folder/Deep note^blk");
});

test("parse: code is masked, nested tags, tasks, inline fields", () => {
  const src = "---\ntags: [a, b/c]\naliases: [Home]\ntitle: Real Title\n---\n# H\n`[[inline]]`\n```\n[[fenced]] #nope\n```\n#proj/x #日本語\n- [ ] todo @ctx\n- [x] done\nkind:: decision\ntext [rating:: 5] more\n";
  const n = parseNote("x/y.md", src);
  assert.equal(n.title, "Real Title");
  assert.deepEqual(n.aliases, ["Home"]);
  assert.equal(n.links.length, 0);
  assert.ok(n.tags.includes("b/c") && n.tags.includes("proj/x") && n.tags.includes("日本語"));
  assert.ok(!n.tags.includes("nope"));
  assert.deepEqual(n.tasks.map((t) => [t.text, t.done]), [["todo @ctx", false], ["done", true]]);
  assert.deepEqual(n.fields.map((f) => [f.key, f.value]), [["kind", "decision"], ["rating", "5"]]);
});

test("parse: markdown links decode, skip URLs, keep anchors", () => {
  const n = parseNote("a.md", "[x](My%20Note.md#Sec) [web](https://e.com/a.md) ![i](<img/a b.png>)");
  assert.equal(n.links.length, 2);
  assert.equal(n.links[0].target, "My Note.md");
  assert.equal(n.links[0].subpath, "Sec");
  assert.equal(n.links[1].target, "img/a b.png");
  assert.equal(n.links[1].embed, true);
});

test("parse: frontmatter [[links]] become prop relations", () => {
  const n = parseNote("a.md", '---\nauthor: "[[People/Ada]]"\nsee: ["[[B]]", "[[C]]"]\n---\nbody');
  const props = n.links.filter((l) => l.kind === "prop");
  assert.deepEqual(props.map((l) => [l.relation, l.target]), [["author", "People/Ada"], ["see", "B"], ["see", "C"]]);
});

test("links: same-name notes prefer the linking note's folder, then the shortest path", () => {
  const { index } = buildVault({
    "Edge/Same/Gardening.md": "", "Edge/Other.md": "", "Edge/Gardening.md": "", "Zed/Gardening.md": "", "Zed/Deep/Gardening.md": "", "Home.md": "",
  });
  assert.equal(index.resolve("Gardening", "Zed/Deep/x.md"), "Zed/Deep/Gardening.md"); // linking note's folder first
  assert.equal(index.resolve("Gardening", "Edge/Other.md"), "Edge/Gardening.md");
  assert.equal(index.resolve("Gardening", "Home.md"), "Zed/Gardening.md"); // fewest segments, then shortest string
  assert.equal(index.resolve("Same/Gardening", "Home.md"), "Edge/Same/Gardening.md");
});

test("links: case-insensitive, optional .md, path suffixes", () => {
  const { index } = buildVault({ "A/B/Note One.md": "", "x.md": "" });
  assert.equal(index.resolve("note one", "x.md"), "A/B/Note One.md");
  assert.equal(index.resolve("Note One.md", "x.md"), "A/B/Note One.md");
  assert.equal(index.resolve("B/Note One", "x.md"), "A/B/Note One.md");
  assert.equal(index.resolve("A/B/Note One", "x.md"), "A/B/Note One.md");
  assert.equal(index.resolve("Missing", "x.md"), null);
});

test("links: notes win over same-named attachments; extension picks the attachment", () => {
  const { index } = buildVault({ "pixel.md": "", "attachments/pixel": "bin", "attachments/pixel.svg": "<svg/>", "x.md": "" });
  assert.equal(index.resolve("pixel", "x.md"), "pixel.md");
  assert.equal(index.resolve("pixel.svg", "x.md"), "attachments/pixel.svg");
});

test("links: aliases resolve as a last resort, never beat a real name", () => {
  const { index } = buildVault({ "Welcome.md": "---\naliases: [Home, Start here]\n---\n", "Home page.md": "", "Other.md": "---\naliases: [Welcome]\n---\n", "x.md": "" });
  assert.equal(index.resolve("Start here", "x.md"), "Welcome.md");
  assert.equal(index.resolve("Home", "x.md"), "Welcome.md");
  assert.equal(index.resolve("Welcome", "x.md"), "Welcome.md");
});

test("links: markdown relative links with ../ and vault-absolute fallback", () => {
  const { index } = buildVault({ "a/b/c.md": "", "a/up.md": "", "root.md": "", "a/b/sib.md": "", "img/p.png": "x" });
  assert.equal(index.resolve("../up.md", "a/b/c.md", "md"), "a/up.md");
  assert.equal(index.resolve("sib.md", "a/b/c.md", "md"), "a/b/sib.md");
  assert.equal(index.resolve("../../img/p.png", "a/b/c.md", "md"), "img/p.png");
  assert.equal(index.resolve("img/p.png", "a/b/c.md", "md"), "img/p.png");
  assert.equal(index.resolve("../../../root.md", "a/b/c.md", "md"), null); // escapes the vault
});

test("links: backlinks, unresolved, linkTextFor", () => {
  const { index } = buildVault({ "A.md": "[[B]] [[Nope]]", "B.md": "", "F/B.md": "", "G/C.md": "" });
  assert.deepEqual(index.backlinks("B.md").map((b) => b.source), ["A.md"]);
  assert.deepEqual([...index.unresolved().keys()], ["Nope"]);
  assert.equal(index.linkTextFor("G/C.md"), "C");
  assert.equal(index.linkTextFor("F/B.md"), "F/B");
});

test("parse: adversarial backtick, math and comment runs are linear time", () => {
  const cases = [
    "`".repeat(50_000),
    "` ``".repeat(15_000),
    "`a ``b ```c ````d ".repeat(4_000),
    "<!--".repeat(30_000),
    "$$ ".repeat(30_001),
    "%% <!-- $$ ".repeat(8_000),
    "[a](".repeat(20_000),
    "[x](<".repeat(20_000),
    "[k:: ".repeat(30_000),
  ];
  for (const src of cases) {
    const t0 = performance.now();
    const n = parseNote("X.md", src + "\n[[Real]]");
    const ms = performance.now() - t0;
    assert.ok(ms < 200, `parse took ${Math.round(ms)}ms for ${src.slice(0, 12)}`);
    assert.ok(n.links.length <= 1);
  }
});

test("parse: inline code and comments still mask links (CommonMark backtick runs)", () => {
  const n = parseNote("X.md", "`[[a]]` ``[[b`c]]`` ```[[d]]``` [[e]] <!-- [[f]] --> %% [[g]] %% $$ [[h]] $$ `unclosed [[i]]");
  assert.deepEqual(n.links.map((l) => l.target), ["e", "i"]);
});

test("parse: an encoded %23 in a markdown link is part of the file name, not a heading anchor", () => {
  const n = parseNote("X.md", "[a](Plan%20%232.md) [b](Plan%20%232.md#Goals%20here)");
  assert.deepEqual(n.links.map((l) => [l.target, l.subpath]), [["Plan #2.md", ""], ["Plan #2.md", "Goals here"]]);
});

test("md links: %23 in a file name is part of the name, a literal # starts the subpath", () => {
  const n = parseNote("a.md", "[x](C%23%20notes.md#Intro)");
  assert.equal(n.links[0].target, "C# notes.md");
  assert.equal(n.links[0].subpath, "Intro");
});
