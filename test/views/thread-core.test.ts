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

// ---- undated group, body range, merge ----

test("sortThread: dated by date, undated in their own group at the end whatever the order", () => {
  const mk = (path: string, iso: string, source: t.DateInfo["source"], title = path) => ({ path, title, date: { iso, ms: t.isoToMs(iso), source } });
  const items = [
    mk("Daily/2026-01-03.md", "2026-01-03", "filename"), mk("zeta.md", "2026-12-01", "ctime", "Zeta"),
    mk("Daily/2026-01-01.md", "2026-01-01", "filename"), mk("alpha.md", "2026-12-02", "ctime", "Alpha"), mk("fm.md", "2026-01-02", "frontmatter"),
  ];
  assert.deepEqual(t.sortThread(items, "asc").map((i) => i.path), ["Daily/2026-01-01.md", "fm.md", "Daily/2026-01-03.md", "alpha.md", "zeta.md"]);
  assert.deepEqual(t.sortThread(items, "desc").map((i) => i.path), ["Daily/2026-01-03.md", "fm.md", "Daily/2026-01-01.md", "alpha.md", "zeta.md"]);
  assert.ok(t.isUndated(items[1].date) && !t.isUndated(items[0].date));
});

test("bodyRange: skips frontmatter and a leading H1 that repeats the date/title; keeps other H1s; trims trailing blanks", () => {
  const names = t.titleNames("Daily/2026-11-28.md", "2026-11-28", "2026-11-28");
  const src = "---\ndate: 2026-11-28\nmood: low\n---\n# Saturday 28 November 2026\n\n## Morning\nShipped.\n\n## Day\nKanji.\n\n\n";
  const r = t.bodyRange(src, names);
  assert.equal(src.split("\n").slice(r.from, r.to).join("\n"), "## Morning\nShipped.\n\n## Day\nKanji.");
  const other = "# Morning pages\n\ntext\n";
  const o = t.bodyRange(other, names);
  assert.deepEqual(o, { from: 0, to: 3 }, "an H1 that says something else is content");
  assert.deepEqual(t.bodyRange("---\ndate: 2026-01-01\n---\n# 2026-11-28\n", names), { from: 5, to: 5 }, "empty body: an insertion point after the heading");
  assert.deepEqual(t.bodyRange("plain\nlines", names), { from: 0, to: 2 });
});

test("bodyRange on every demo daily note starts at the first section", () => {
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), "utf8");
    const path = "Daily/" + f;
    const iso = t.dateFromFilename(path)!;
    const { from, to } = t.bodyRange(src, t.titleNames(path, iso, iso));
    const lines = src.split("\n");
    assert.match(lines[from], /^## /, f);
    assert.ok(to > from && lines[to - 1].trim() !== "");
  }
});

test("isDateHeading", () => {
  for (const h of ["Monday 02 November 2026", "2026-11-28", "Nov 2, 2026", "Sat 28th of November 2026"]) assert.ok(t.isDateHeading(h), h);
  for (const h of ["Trip to Paris 2026", "Morning pages", "Weekly review"]) assert.ok(!t.isDateHeading(h), h);
});

test("propsLine: compact frontmatter line", () => {
  assert.equal(t.propsLine("---\ndate: 2026-11-28\nmood: good\ntags: [a, b]\n---\nx"), "date:: 2026-11-28 · mood:: good · tags:: a, b");
  assert.equal(t.propsLine("no frontmatter"), "");
});

test("replaceOpenTasks: one link replaces the open tasks; done tasks and fenced code stay", () => {
  const src = "# A\n\n- [ ] one\n- [x] done\n  - [ ] sub\n```\n- [ ] in code\n```\ntext\n";
  const r = t.replaceOpenTasks(src, "[[M#A]]");
  assert.equal(r.count, 3 - 1);
  assert.equal(r.content, "# A\n\n- 2 open tasks moved to [[M#A]]\n- [x] done\n```\n- [ ] in code\n```\ntext\n");
  assert.deepEqual(t.replaceOpenTasks("nothing", "[[M]]"), { content: "nothing", count: 0 });
});

test("planMerge: section headings, properties line, nested headings, tasks only in the merged note", () => {
  const a = { path: "Daily/2026-11-27.md", title: "2026-11-27", content: "---\ndate: 2026-11-27\nmood: good\n---\n# 2026-11-27\n\n## Morning\nRan.\n\n- [ ] buy beans @errands\n- [x] emailed\n" };
  const b = { path: "Daily/2026-11-28.md", title: "2026-11-28", content: "# Notes of the day\n\nsome text\n\n- [ ] call Sam\n" };
  const plan = t.planMerge("Week 48", [a, b]);
  assert.match(plan.merged, /^# Week 48\n\n## 2026-11-27\n\ndate:: 2026-11-27 · mood:: good\n\n### Morning\nRan\./);
  assert.match(plan.merged, /## 2026-11-28\n\n### Notes of the day/, "an H1 that is real content is pushed below the section heading");
  assert.ok(plan.merged.includes("- [ ] buy beans @errands") && plan.merged.includes("- [ ] call Sam"));
  assert.doesNotMatch(plan.merged, /^# 2026-11-27/m);
  assert.equal(plan.tasks, 2);
  const [oa, ob] = plan.originals;
  assert.ok(!oa.content.includes("- [ ]") && oa.content.includes("- Open task moved to [[Week 48#2026-11-27]]") && oa.content.includes("- [x] emailed"));
  assert.ok(!ob.content.includes("- [ ]") && ob.content.includes("[[Week 48#2026-11-28]]"));
  assert.ok(oa.content.endsWith("\nMerged into [[Week 48]]\n"));
  assert.equal(oa.tasks, 1);
});

test("entry helpers: group by day, entry at a line, adjacent entries and days, flat vault", () => {
  const E = (path: string, date: string, startLine: number, endLine: number) => ({ path, date, startLine, endLine, heading: date });
  const list = [E("b.md", "2026-11-22", 3, 9), E("a.md", "2026-11-22", 0, 4), E("a.md", "2026-11-25", 10, 14), E("a.md", "2026-11-22", 20, 25)];
  const days = t.groupDays(list, "asc");
  assert.deepEqual(days.map((d) => [d.date, d.parts.length]), [["2026-11-22", 3], ["2026-11-25", 1]]);
  assert.deepEqual(days[0].parts.map((p) => p.path + p.startLine), ["a.md0", "a.md20", "b.md3"], "same day keeps separate entries in path/line order");
  assert.equal(t.groupDays(list, "desc")[0].date, "2026-11-25");
  assert.equal(t.entryAt(list, "a.md", 12)!.date, "2026-11-25");
  assert.equal(t.entryAt(list, "a.md", 7), null);
  assert.equal(t.entryAt(list, "a.md", 14), null, "endLine is exclusive");
  const first = list[1];
  assert.equal(t.adjacentEntry(list, first, -1), null);
  assert.deepEqual(t.adjacentEntry(list, first, 1), list[3]);
  assert.deepEqual(t.adjacentEntry(list, list[2], -1), list[0]);
  assert.equal(t.adjacentDay(list, "2026-11-22", 1), "2026-11-25");
  assert.equal(t.adjacentDay(list, "2026-11-22", -1), null);
  assert.equal(t.adjacentDay(list, "2026-11-23", -1), "2026-11-22");
  assert.ok(t.isFlatVault("", 2061));
  assert.ok(!t.isFlatVault("", 40));
  assert.ok(!t.isFlatVault("Daily", 2061));
});
