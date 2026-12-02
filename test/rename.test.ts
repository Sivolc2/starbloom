import test from "node:test";
import assert from "node:assert/strict";
import { planRename, expandMoves, relativePath } from "../core/rename.ts";
import { parseNote } from "../core/parse.ts";
import { buildVault, applyPlan } from "./helpers.ts";

/** Plan, apply in memory, rebuild the index, and return the new files. */
function run(files: Record<string, string>, moves: { from: string; to: string }[]) {
  const v = buildVault(files);
  const edits = planRename(v.index, moves, v.content);
  return { edits, after: applyPlan(files, edits, moves), before: v };
}

/** Every link that resolved before must resolve to the (moved) same target after. */
function assertLinksPreserved(files: Record<string, string>, moves: { from: string; to: string }[]) {
  const { after, before } = run(files, moves);
  const map = new Map(moves.map((m) => [m.from, m.to]));
  const post = buildVault(after);
  for (const note of before.index.notes.values()) {
    const targets = before.index.outgoing(note.path).map((o) => o.resolved ? (map.get(o.resolved) ?? o.resolved) : null);
    const newPath = map.get(note.path) ?? note.path;
    const after2 = post.index.outgoing(newPath).map((o) => o.resolved);
    assert.deepEqual(after2, targets, `links of ${note.path} (now ${newPath})`);
  }
}

test("rename: moving a note into a folder keeps unique short wikilinks, fixes md links", () => {
  const files = {
    "Plan.md": "# Plan\n## Goals\n",
    "Home.md": "[[Plan]] [[Plan#Goals|goals]] ![[Plan]] [see](Plan.md#Goals) [bare](Plan)\n",
  };
  const moves = [{ from: "Plan.md", to: "Archive/Plan.md" }];
  const { edits, after } = run(files, moves);
  assert.equal(edits.length, 1);
  assert.equal(after["Home.md"], "[[Plan]] [[Plan#Goals|goals]] ![[Plan]] [see](Archive/Plan.md#Goals) [bare](Archive/Plan)\n");
  assertLinksPreserved(files, moves);
});

test("rename: a link written with a path keeps a path style; alias, heading and embed survive", () => {
  const files = {
    "Notes/Plan.md": "",
    "Home.md": "[[Notes/Plan|p]] [[Notes/Plan#Goals]] ![[Notes/Plan.md|big]] [[notes/plan#^blk|x]]\n",
  };
  const moves = [{ from: "Notes/Plan.md", to: "Archive/2026/Plan.md" }];
  const { after } = run(files, moves);
  assert.equal(after["Home.md"], "[[Archive/2026/Plan|p]] [[Archive/2026/Plan#Goals]] ![[Archive/2026/Plan.md|big]] [[Archive/2026/Plan#^blk|x]]\n");
  assertLinksPreserved(files, moves);
});

test("rename: renaming a note changes the link text of short links", () => {
  const files = { "Old name.md": "", "A.md": "[[Old name]] [[old name#H|shown]] ![[Old name]]", "B/c.md": "[x](../Old%20name.md)" };
  const moves = [{ from: "Old name.md", to: "New name.md" }];
  const { after } = run(files, moves);
  assert.equal(after["A.md"], "[[New name]] [[New name#H|shown]] ![[New name]]");
  assert.equal(after["B/c.md"], "[x](../New%20name.md)");
  assertLinksPreserved(files, moves);
});

test("rename: folder rename is many moves at once", () => {
  const files = {
    "Projects/A.md": "[[B]] [rel](B.md) [up](../Home.md) [[Home]]",
    "Projects/B.md": "[[A]]",
    "Projects/Sub/C.md": "[[Projects/A]] [a](../A.md) [h](../../Home.md)",
    "Home.md": "[[Projects/A#H|x]] [[B]] ![[Projects/B]] [m](Projects/Sub/C.md) [[Projects/Sub/C]]",
  };
  const v = buildVault(files);
  const moves = expandMoves(v.index, "Projects", "Work/Active");
  assert.equal(moves.length, 3);
  assert.deepEqual(moves[0], { from: "Projects/A.md", to: "Work/Active/A.md" });
  const { edits, after } = run(files, moves);
  assert.equal(after["Work/Active/A.md"], "[[B]] [rel](B.md) [up](../../Home.md) [[Home]]");
  assert.equal(after["Work/Active/B.md"], "[[A]]");
  assert.equal(after["Work/Active/Sub/C.md"], "[[Work/Active/A]] [a](../A.md) [h](../../../Home.md)");
  assert.equal(after["Home.md"], "[[Work/Active/A#H|x]] [[B]] ![[Work/Active/B]] [m](Work/Active/Sub/C.md) [[Work/Active/Sub/C]]");
  // Edit paths are pre-move paths.
  assert.ok(edits.every((e) => e.path in files));
  assertLinksPreserved(files, moves);
});

test("rename: a moved note's own relative markdown links are fixed for its new folder", () => {
  const files = {
    "Docs/Guide.md": "[img](../attachments/pic.png) [sib](Other.md) ![i](<../attachments/pic.png>) [web](https://example.com/x.md) [self](#top)",
    "Docs/Other.md": "",
    "attachments/pic.png": "bin",
  };
  const moves = [{ from: "Docs/Guide.md", to: "Deep/Er/Guide.md" }];
  const { edits, after } = run(files, moves);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].path, "Docs/Guide.md");
  assert.equal(after["Deep/Er/Guide.md"], "[img](../../attachments/pic.png) [sib](../../Docs/Other.md) ![i](<../../attachments/pic.png>) [web](https://example.com/x.md) [self](#top)");
  assertLinksPreserved(files, moves);
});

test("rename: moving an attachment rewrites embeds and md image links, keeps encoding", () => {
  const files = { "attachments/my pic.png": "x", "N.md": "![[my pic.png]] ![a](attachments/my%20pic.png) ![b](<attachments/my pic.png>)" };
  const moves = [{ from: "attachments/my pic.png", to: "media/my pic.png" }];
  const { after } = run(files, moves);
  assert.equal(after["N.md"], "![[my pic.png]] ![a](media/my%20pic.png) ![b](<media/my pic.png>)");
  assertLinksPreserved(files, moves);
});

test("rename: frontmatter [[links]] are rewritten", () => {
  const files = {
    "Notes/Plan.md": "",
    "Home.md": '---\nrelated: "[[Notes/Plan]]"\nlist:\n  - "[[Notes/Plan|p]]"\n  - "[[Other]]"\n---\nbody [[Notes/Plan]]\n',
    "Other.md": "",
  };
  const moves = [{ from: "Notes/Plan.md", to: "Archive/Plan.md" }];
  const { after } = run(files, moves);
  assert.equal(after["Home.md"], '---\nrelated: "[[Archive/Plan]]"\nlist:\n  - "[[Archive/Plan|p]]"\n  - "[[Other]]"\n---\nbody [[Archive/Plan]]\n');
  const links = parseNote("Home.md", after["Home.md"]).links.filter((l) => l.kind === "prop").map((l) => l.target);
  assert.deepEqual(links, ["Archive/Plan", "Archive/Plan", "Other"]);
  assertLinksPreserved(files, moves);
});

test("rename: a name collision makes the short link ambiguous, so a longer one is used", () => {
  const files = { "A/Idea.md": "", "B/Idea2.md": "", "Home.md": "[[Idea]] [[Idea2]] [[A/Idea]]", "C/n.md": "[[Idea2]]" };
  const moves = [{ from: "B/Idea2.md", to: "Idea.md" }];
  const { after } = run(files, moves);
  // [[Idea]] used to mean A/Idea; with a root Idea.md it would silently switch targets.
  assert.equal(after["Home.md"], "[[A/Idea]] [[Idea]] [[A/Idea]]");
  assert.equal(after["C/n.md"], "[[Idea]]");
  assertLinksPreserved(files, moves);
});

test("rename: moving a note onto an existing name keeps old links on the old target and qualifies the moved one", () => {
  const files = { "P/Same.md": "", "Q/Diff.md": "", "R/n.md": "[[Same]] [[Diff]]", "Home.md": "[[Same]] [[Diff]]" };
  const moves = [{ from: "Q/Diff.md", to: "R/Same.md" }];
  const { after } = run(files, moves);
  assert.equal(after["Home.md"], "[[Same]] [[R/Same]]"); // [[Same]] still resolves to P/Same from the root
  assertLinksPreserved(files, moves);
});

test("rename: aliases keep their displayed text when the link has to change", () => {
  const files = { "Welcome.md": "---\naliases: [Home]\n---\n", "Other.md": "[[Home]] [[Welcome]]", "Sub/x.md": "" };
  const moves = [{ from: "Sub/x.md", to: "Home.md" }];
  const { after } = run(files, moves);
  // a real note named Home now outranks the alias, so the alias link is pointed at Welcome explicitly
  assert.equal(after["Other.md"], "[[Welcome|Home]] [[Welcome]]");
  assertLinksPreserved(files, moves);
});

test("rename: unresolved links, code, other moves and no-op plans leave notes alone", () => {
  const files = { "A.md": "[[Missing]] `[[B]]` ```\n[[B]]\n```", "B.md": "", "C.md": "[[A]]" };
  assert.deepEqual(planRename(buildVault(files).index, [{ from: "B.md", to: "Z/B.md" }], (p) => files[p as keyof typeof files]), []);
  assert.deepEqual(planRename(buildVault(files).index, [], (p) => files[p as keyof typeof files]), []);
});

test("rename: relativePath", () => {
  assert.equal(relativePath("a/b", "a/c/x.md"), "../c/x.md");
  assert.equal(relativePath("", "x.md"), "x.md");
  assert.equal(relativePath("a", "a/x.md"), "x.md");
  assert.equal(relativePath("a/b", "x.md"), "../../x.md");
});

import { parseDocument } from "yaml";

test("rename: frontmatter links stay valid YAML when the new name has an apostrophe or a colon", () => {
  for (const name of ["Ada's notes", "Ada: notes", "Ada, notes", 'Say "hi" there']) {
    const fm = [
      "---",
      "a: '[[Ada]]'",
      'b: "[[Ada]]"',
      "c: [[Ada]]",
      "d: [\"[[Ada]]\", '[[Ada|x]]']",
      "e: see [[Ada]] now",
      "f:",
      "  - '[[Ada]]'",
      "  - \"[[Ada#H]]\"",
      "---",
      "body [[Ada]]",
    ].join("\n");
    const files = { "Ada.md": "# H\n", "Home.md": fm };
    const moves = [{ from: "Ada.md", to: name + ".md" }];
    const { after } = run(files, moves);
    const out = after["Home.md"];
    const yaml = out.slice(4, out.indexOf("\n---\n", 3));
    const doc = parseDocument(yaml);
    assert.deepEqual(doc.errors.map((e) => e.message), [], `valid YAML for ${name}:\n${out}`);
    const js = doc.toJS();
    assert.ok(String(js.a).includes("[[" + name + "]]") || String(js.a).includes("[[" + name), `a for ${name}: ${js.a}`);
    assert.ok(js.f.length === 2 && String(js.f[1]).includes("#H"));
    assert.ok(String(js.e).startsWith("see [[") && String(js.e).endsWith(" now"));
    const post = buildVault(after);
    for (const o of post.index.outgoing("Home.md")) assert.equal(o.resolved, name + ".md", `link ${o.link.target} -> ${o.resolved}`);
  }
});

test("rename: names containing # or ^ get a markdown link that resolves; md links are percent-encoded", () => {
  for (const name of ["Plan #2", "Plan ^x", "100% done", "Q&A #1 (draft)"]) {
    const files = {
      "Plan.md": "# Goals\n",
      "Home.md": "[[Plan]] [[Plan#Goals|goals]] ![[Plan]] [see](Plan.md#Goals) [b](Plan)\n",
      "Sub/Other.md": "[[Plan|shown]] [up](../Plan.md)\n",
    };
    const moves = [{ from: "Plan.md", to: name + ".md" }];
    const { after } = run(files, moves);
    assertLinksPreserved(files, moves);
    const post = buildVault(after);
    for (const p of ["Home.md", "Sub/Other.md"]) for (const o of post.index.outgoing(p)) assert.equal(o.resolved, name + ".md", `${p}: ${o.link.target} (${name})\n${after[p]}`);
  }
});
