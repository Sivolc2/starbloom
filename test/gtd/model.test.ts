import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseNote } from "../../core/parse.ts";
import { VaultIndex } from "../../core/vault-index.ts";
import type { IndexedNote } from "../../core/types.ts";
import {
  buildModel, parseTaskText, buildActionLine, parseDueInput, parseQuerySource, filterTasks, removeLine,
  noteNameFor, buildReviewNote, projectNoteContent, GTD_DEFAULTS, addDays, daysBetween,
} from "../../plugins/gtd/model.ts";

function indexOf(files: Record<string, string>): VaultIndex {
  const idx = new VaultIndex();
  const notes: IndexedNote[] = [];
  for (const [path, src] of Object.entries(files)) notes.push({ ...parseNote(path, src), mtime: 0, ctime: 0, size: src.length });
  idx.load(notes, notes.map((n) => ({ path: n.path, kind: "note" as const, size: n.size, mtime: 0 })));
  return idx;
}

function walk(dir: string, base = dir, out: Record<string, string> = {}) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, base, out);
    else if (f.endsWith(".md")) out[p.slice(base.length + 1)] = readFileSync(p, "utf8");
  }
  return out;
}

const TODAY = "2026-12-01";

test("parseTaskText pulls out contexts, tags, dates, waiting, links", () => {
  const p = parseTaskText("Call [[Ada Lovelace|Ada]] about the quote @phone @Office #waiting #urgent [waiting:: Ada] [since:: 2026-11-20] 📅 2026-12-03");
  assert.deepEqual(p.contexts, ["@phone", "@office"]);
  assert.deepEqual(p.tags.sort(), ["urgent", "waiting"]);
  assert.equal(p.due, "2026-12-03");
  assert.equal(p.waitingFor, "Ada");
  assert.equal(p.since, "2026-11-20");
  assert.deepEqual(p.links, ["Ada Lovelace"]);
  assert.equal(p.title, "Call Ada about the quote #urgent");
});

test("parseTaskText: due field, emails are not contexts", () => {
  const p = parseTaskText("mail bob@example.com [due:: 2026-12-01]");
  assert.deepEqual(p.contexts, []);
  assert.equal(p.due, "2026-12-01");
});

test("buildActionLine replaces old metadata and round-trips", () => {
  const line = buildActionLine({ text: "Buy stamps @home #next 📅 2026-01-01", contexts: ["@errands"], due: "2026-12-05" });
  assert.equal(line, "- [ ] Buy stamps @errands 📅 2026-12-05");
  const w = buildActionLine({ text: "Chase invoice", tags: ["waiting"], waitingFor: "Sam", since: TODAY, due: "2026-12-10" });
  assert.equal(w, "- [ ] Chase invoice #waiting [waiting:: Sam] [since:: 2026-12-01] 📅 2026-12-10");
  const p = parseTaskText(w.slice(6));
  assert.equal(p.waitingFor, "Sam");
  assert.equal(p.title, "Chase invoice");
});

test("parseDueInput", () => {
  assert.equal(parseDueInput("", TODAY), null);
  assert.equal(parseDueInput("today", TODAY), TODAY);
  assert.equal(parseDueInput("tomorrow", TODAY), "2026-12-02");
  assert.equal(parseDueInput("+3d", TODAY), "2026-12-04");
  assert.equal(parseDueInput("+2w", TODAY), "2026-12-15");
  assert.equal(parseDueInput("2027-01-09", TODAY), "2027-01-09");
  assert.equal(parseDueInput("fri", TODAY), "2026-12-04"); // 2026-12-01 is a Tuesday
  assert.equal(parseDueInput("tue", TODAY), "2026-12-08");
  assert.equal(parseDueInput("nonsense", TODAY), null);
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(daysBetween("2026-11-20", TODAY), 11);
});

test("demo vault: lists, contexts, stalled projects", () => {
  const files = walk(new URL("../../demo-vault", import.meta.url).pathname);
  const m = buildModel(indexOf(files), GTD_DEFAULTS, { today: TODAY });
  assert.equal(m.inbox.length, 3);
  assert.equal(m.inbox[0].title, "Look into a standing desk");
  // Active projects: Analytical notes + Build a treehouse (2 open tasks each, one waiting); Kitchen is done, Japanese someday.
  assert.equal(m.waiting.length, 2);
  assert.equal(m.next.filter((t) => t.path.startsWith("Projects/")).length, 2);
  const novel = m.projects.find((p) => p.title === "Write a novel")!;
  assert.equal(novel.status, "active");
  assert.equal(novel.stalled, true);
  assert.equal(novel.nextCount, 0);
  assert.equal(m.projects[0].title, "Write a novel", "stalled projects sort first");
  const tree = m.projects.find((p) => p.title === "Build a treehouse")!;
  assert.equal(tree.stalled, false);
  assert.equal(tree.nextCount, 1);
  assert.equal(tree.waitingCount, 1);
  assert.deepEqual(m.somedayProjects.map((p) => p.title), ["Learn Japanese"]);
  assert.equal(m.projects.find((p) => p.title === "Kitchen renovation")!.status, "done");
  // tasks of done and someday projects never show as next/waiting
  assert.ok(![...m.next, ...m.waiting].some((t) => /Kitchen|Learn Japanese/.test(t.path)));
  assert.equal(m.nextByContext[0].context, "@computer");
  assert.equal(m.waiting[0].waitingFor, undefined);
});

test("rules: next, waiting, someday, due buckets", () => {
  const idx = indexOf({
    "GTD/Inbox.md": "# Inbox\n- [ ] raw @phone\n- [x] done one\n",
    "Daily/2026-12-01.md": "- [ ] loose todo\n- [ ] email Bob @computer 📅 2026-11-28\n- [ ] ship it #next [due:: 2026-12-01]\n- [ ] ask Ann #waiting [waiting:: Ann] [since:: 2026-11-21]\n- [ ] learn juggling #someday\n- [ ] soon thing @home 📅 2026-12-05\n- [ ] far thing @home 📅 2027-03-05\n- [x] finished @home\n- [ ] link task @errands [[Alpha]]\n",
    "Projects/Alpha.md": "---\nstatus: active\n---\n# Alpha\n- [ ] plain project task\n",
    "Notes/Beta.md": "---\ntype: project\n---\n# Beta\n",
    "Projects/Reviews-skip.md": "# skip\n",
    "GTD/Reviews/2026-11-24.md": "- [ ] ignored @home\n",
  });
  const m = buildModel(idx, GTD_DEFAULTS, { today: TODAY });
  assert.deepEqual(m.inbox.map((t) => t.title), ["raw"]);
  assert.ok(!m.next.some((t) => t.title === "raw"), "inbox tasks are not next actions");
  assert.ok(!m.next.some((t) => t.title === "loose todo"));
  assert.ok(!m.next.some((t) => t.path.includes("Reviews")));
  const titles = m.next.map((t) => t.title);
  assert.ok(titles.includes("email Bob") && titles.includes("ship it") && titles.includes("plain project task"));
  assert.equal(m.waiting[0].ageDays, 10);
  assert.equal(m.waiting[0].waitingFor, "Ann");
  assert.deepEqual(m.someday.map((t) => t.title), ["learn juggling"]);
  assert.deepEqual(m.due.overdue.map((t) => t.title), ["email Bob"]);
  assert.deepEqual(m.due.today.map((t) => t.title), ["ship it"]);
  assert.deepEqual(m.due.soon.map((t) => t.title), ["soon thing"]);
  const link = m.next.find((t) => t.title === "link task Alpha")!;
  assert.equal(link.project, "Projects/Alpha.md");
  const alpha = m.projects.find((p) => p.title === "Alpha")!;
  assert.equal(alpha.nextCount, 2);
  const beta = m.projects.find((p) => p.title === "Beta")!;
  assert.equal(beta.stalled, true, "type: project outside the folder counts");
  // filters
  assert.equal(filterTasks(m.next, { context: "@home" }).length, 2);
  assert.equal(filterTasks(m.next, { project: "Projects/Alpha.md" }).length, 2);
});

test("parseQuerySource", () => {
  assert.deepEqual(parseQuerySource("list: waiting").query, { list: "waiting" });
  const q = parseQuerySource("list: next\ncontext: phone\nproject: [[Build a treehouse]]").query;
  assert.deepEqual(q, { list: "next", context: "@phone", project: "Build a treehouse" });
  assert.ok(parseQuerySource("list: nope").error);
});

test("removeLine checks the text; noteNameFor; projectNoteContent", () => {
  assert.equal(removeLine("a\n- [ ] b\nc", 1, "b"), "a\nc");
  assert.equal(removeLine("a\n- [ ] b\nc", 1, "zzz"), null);
  assert.equal(removeLine("a", 5, "a"), null);
  assert.equal(noteNameFor("Idea: podcast/about gardening @home #next"), "Idea podcast about gardening");
  assert.match(projectNoteContent("X", undefined, TODAY), /type: project[\s\S]*# X/);
  assert.equal(projectNoteContent("X", "# {{title}} {{date}}", TODAY), "# X 2026-12-01");
});

test("buildReviewNote", () => {
  const note = buildReviewNote({
    date: TODAY, inboxStart: 3, inboxEnd: 0, next: 4, waiting: 2, someday: 1, projectsActive: 3, stalled: ["Write a novel"],
    captured: ["buy milk"], touched: [{ project: "Write a novel", action: "Outline chapter 1 @computer" }], ideas: "a game", notes: "",
  });
  assert.match(note, /^---\ntype: weekly-review\ndate: 2026-12-01\n---\n# Weekly review 2026-12-01/);
  assert.match(note, /Inbox: 3 at start, 0 at finish/);
  assert.match(note, /\[\[Write a novel\]\]: Outline chapter 1 @computer/);
  assert.ok(!/- \[ \]/.test(note), "review notes contain no tasks");
});
