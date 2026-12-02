import { test } from "node:test";
import assert from "node:assert/strict";
import { splitBlocks, noteEntries, parseDayMarker } from "../../core/blocks.ts";

const ms = (iso: string) => Date.parse(iso + "T12:00:00Z");

test("recognises the marker shapes", () => {
  const p = (t: string, h = false) => parseDayMarker(t, h);
  assert.deepEqual(p("Nov 22"), { month: 11, day: 22, year: undefined });
  assert.deepEqual(p("**November 4th, 2026**:"), { month: 11, day: 4, year: 2026 });
  assert.deepEqual(p("Tuesday, November 4th, 2026"), { month: 11, day: 4, year: 2026 });
  assert.deepEqual(p("Tue Nov 4"), { month: 11, day: 4, year: undefined });
  assert.deepEqual(p("22 Nov"), { month: 11, day: 22, year: undefined });
  assert.deepEqual(p("22nd of November 2026"), { month: 11, day: 22, year: 2026 });
  assert.deepEqual(p("2026-11-22"), { month: 11, day: 22, year: 2026 });
  assert.deepEqual(p("11/22"), { month: 11, day: 22, year: undefined });
  assert.deepEqual(p("11/22/26"), { month: 11, day: 22, year: 2026 });
  assert.deepEqual(p("Nov 22 -"), { month: 11, day: 22, year: undefined });
  assert.equal(p("Feb 30"), null);
  assert.equal(p("13/40"), null);
  assert.equal(p("I wrote on Nov 22 about it"), null);
  assert.equal(p("Nov 22: went out"), null);
  assert.equal(p("Nov 22 - Quiet day"), null, "free text after the date is not a marker outside headings");
  assert.deepEqual(p("Nov 22 - Quiet day", true), { month: 11, day: 22, year: undefined });
  assert.deepEqual(p("2026-11-22 Sunday", true), { month: 11, day: 22, year: 2026 });
});

const BODY = (h1: string) => `${h1}\n\nbefore any marker\n\n### Nov 22\n\nfirst thought\n\n- a list\n- of things\n\n#### Evening\n\nstill the 22nd\n\nNov 25:\n\nsecond thought\n\n**Nov 26**\nnot a marker start?\n\n## Other section\n\nafter the section\n`;

test("a marker dates every following block until the next marker or a same-level non-date heading", () => {
  const src = BODY("# Journal");
  const b = splitBlocks("Monthly log - 2026 - November.md", src);
  const by = (t: string) => b.find((x) => x.text.startsWith(t))!;
  assert.equal(by("before any").date, undefined);
  assert.equal(by("first thought").date, "2026-11-22");
  assert.equal(by("- a list").date, "2026-11-22");
  assert.equal(by("#### Evening").date, "2026-11-22");
  assert.equal(by("still the 22nd").date, "2026-11-22");
  assert.equal(by("Nov 25:").date, "2026-11-25");
  assert.equal(by("second thought").date, "2026-11-25");
  assert.equal(by("after the section").date, undefined);
});

test("year inference: marker, file name, frontmatter, earlier ISO, mtime with rollback", () => {
  const e = (path: string, src: string, mtime?: number) => noteEntries(path, src, { mtime }).map((x) => x.date);
  assert.deepEqual(e("Log 2024.md", "## Nov 22, 2026\n\ntext\n"), ["2026-11-22"]);
  assert.deepEqual(e("Log 2024.md", "## Nov 22\n\ntext\n"), ["2024-11-22"]);
  assert.deepEqual(e("Log.md", "---\ncreated: 2023-05-01\n---\n## Nov 22\n\ntext\n"), ["2023-11-22"]);
  assert.deepEqual(e("Log.md", "## 2025-03-02\n\none\n\n## Nov 22\n\ntwo\n", ms("2030-01-01")), ["2025-03-02", "2025-11-22"]);
  assert.deepEqual(e("Log.md", "## Nov 22\n\ntext\n", ms("2026-12-01")), ["2026-11-22"]);
  // edited in January: a December entry is from the previous year, a January one is not
  assert.deepEqual(e("Log.md", "## Dec 30\n\nold\n\n## Jan 2\n\nnew\n", ms("2027-01-05")), ["2026-12-30", "2027-01-02"]);
  assert.deepEqual(e("Log.md", "## Nov 22\n\ntext\n"), [], "no year source, no date");
  // an inferred year never lands after the last edit, even when it comes from frontmatter or the file name
  assert.deepEqual(e("Log.md", "---\ncreated: 2026-01-03\n---\n## Dec 30\n\nold\n\n## Jan 9\n\nnew\n", ms("2026-12-02")), ["2025-12-30", "2026-01-09"]);
  assert.deepEqual(e("Log 2026.md", "## Dec 30\n\nold\n", ms("2026-11-20")), ["2025-12-30"]);
});

test("markers inside code fences and mid-sentence mentions are ignored", () => {
  const src = "# J\n\n## Nov 3\n\nreal\n\n```\n## Nov 4\n\nNov 5\n```\n\nI wrote on Nov 6 about it.\n\nOn Nov 7 it rained.\n";
  const entries = noteEntries("J 2026.md", src);
  assert.deepEqual(entries.map((x) => x.date), ["2026-11-03"]);
  const blocks = splitBlocks("J 2026.md", src);
  assert.ok(blocks.filter((b) => b.type !== "heading" && b.startLine >= 4).every((b) => b.date === "2026-11-03"));
});

test("mixed formats in one note, and two entries for the same date stay separate", () => {
  const src = [
    "Journal",
    "",
    "### Nov 22",
    "",
    "alpha text",
    "",
    "2026-11-23",
    "",
    "beta text",
    "",
    "11/24",
    "",
    "gamma text",
    "",
    "**25 Nov:**",
    "",
    "delta text",
    "",
    "### Nov 22",
    "",
    "epsilon text",
    "",
  ].join("\n");
  const e = noteEntries("Topic 2026.md", src);
  assert.deepEqual(e.map((x) => x.date), ["2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-22"]);
  assert.deepEqual(e.map((x) => [x.startLine, x.endLine]), [[2, 5], [6, 9], [10, 13], [14, 17], [18, 21]]);
  assert.equal(e[0].heading, "Nov 22");
  assert.equal(e[3].heading, "25 Nov");
});

test("daily notes keep their file-name date and frontmatter date still applies before any marker", () => {
  const b = splitBlocks("Daily/2026-05-01.md", "# Nov 22\n\ntext here\n");
  assert.ok(b.every((x) => x.date === "2026-05-01"));
  const c = splitBlocks("Notes.md", "---\ndate: 2026-02-02\n---\nintro text here\n\n## Nov 22\n\ntext\n");
  assert.equal(c.find((x) => x.text.startsWith("intro"))!.date, "2026-02-02");
  assert.equal(c.find((x) => x.text === "text")!.date, "2026-11-22");
});

test("numeric dates need a plausible month/day and entries with no content are dropped", () => {
  assert.deepEqual(noteEntries("a 2026.md", "## 13/40\n\ntext\n"), []);
  assert.deepEqual(noteEntries("a 2026.md", "## Nov 1\n## Nov 2\n\ntext\n").map((x) => x.date), ["2026-11-02"]);
});

test("a date-only line right under a text line is a marker and splits the paragraph", () => {
  const src = "intro line\nNov 3\nentry text follows\nand continues\n";
  assert.deepEqual(noteEntries("J 2026.md", src).map((x) => [x.date, x.startLine, x.endLine]), [["2026-11-03", 1, 4]]);
  const b = splitBlocks("J 2026.md", src);
  assert.deepEqual(b.map((x) => [x.text.split("\n")[0], x.date]), [["intro line", undefined], ["Nov 3", "2026-11-03"], ["entry text follows", "2026-11-03"]]);
});
