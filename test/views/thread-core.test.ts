import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseNote } from "../../core/parse.ts";
import * as t from "../../client/views/thread-core.ts";

const dir = new URL("../../demo-vault/Daily/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".md"));

test("daily filename date", () => {
  assert.equal(t.dateFromFilename("Daily/2026-10-20.md"), "2026-10-20");
  assert.equal(t.dateFromFilename("Daily/2026-13-40.md"), null);
  assert.equal(t.dateFromFilename("Daily/20-10-2026.md", "DD-MM-YYYY"), "2026-10-20");
  assert.equal(t.dateFromFilename("Daily/Notes.md"), null);
});

test("dateOf falls back to frontmatter then ctime", () => {
  assert.equal(t.dateOf({ path: "x.md", frontmatter: { date: "2026-01-02" }, ctime: 0 }).source, "frontmatter");
  assert.equal(t.dateOf({ path: "x.md", frontmatter: {}, ctime: Date.UTC(2026, 0, 5) }).iso, "2026-01-05");
});

test("every demo daily note has a date and an evening section", () => {
  assert.ok(files.length > 20);
  let withEvening = 0;
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), "utf8");
    const meta = parseNote("Daily/" + f, src);
    assert.ok(t.dateFromFilename(meta.path));
    const sec = t.findSection(meta.headings, "Evening reflection", src.split("\n").length);
    if (sec) {
      withEvening++;
      assert.match(t.sliceLines(src, sec.startLine, sec.endLine), /^## Evening reflection/);
    }
  }
  assert.ok(withEvening > 10);
});

test("section extent stops at next same-level heading", () => {
  const src = "# T\n\n## A\none\n### sub\ntwo\n## B\nthree\n";
  const m = parseNote("x.md", src);
  const s = t.findSection(m.headings, "a", src.split("\n").length)!;
  assert.equal(t.sliceLines(src, s.startLine, s.endLine), "## A\none\n### sub\ntwo");
});

test("section counts", () => {
  const c = t.sectionCounts([{ headings: [{ text: "Morning" }, { text: "Day" }] }, { headings: [{ text: "morning" }] }]);
  assert.deepEqual(c[0], { name: "Morning", count: 2 });
});

test("paragraphs with tag", () => {
  const src = "---\ntags: [x]\n---\n# H\n\nWorked on #work stuff\nsecond line\n\nnothing\n\n```\n#work in code\n\nmore\n```\n\n#workshop is different\n\n#work/deep too\n";
  const ps = t.paragraphsWithTag(src, "work");
  assert.equal(ps.length, 3);
  assert.equal(ps[0].startLine, 5);
  assert.equal(ps[0].endLine, 7);
});

test("neighbours and weeks", () => {
  const n = t.neighbours(["a", "b", "c"], (x) => x === "b");
  assert.deepEqual([n.prev, n.next, n.index], ["a", "c", 1]);
  assert.equal(t.weekKey("2026-10-20"), "2026-10-19");
  assert.equal(t.formatDateLong("2026-10-20"), "Tuesday 20 October 2026");
});

test("key lines", () => {
  const k = t.parseKeyLines("from: tag:x\ncolor: a = #fff\ncolor: b = #000\nlimit: 3");
  assert.deepEqual(k.color, ["a = #fff", "b = #000"]);
  assert.equal(k.limit[0], "3");
});

test("merge builds sections with demoted headings", () => {
  const out = t.buildMerged("All", [
    { title: "2026-10-20", content: "---\ndate: 2026-10-20\n---\n# Tuesday\n\n## Morning\nWater.\n" },
    { title: "2026-10-21", content: "Plain\n```\n# not heading\n```\n" },
  ]);
  assert.match(out, /^# All\n\n## 2026-10-20\n\n### Morning\nWater\.\n\n## 2026-10-21\n\nPlain/);
  assert.ok(out.includes("# not heading"));
  assert.ok(!out.includes("## not heading"));
});
