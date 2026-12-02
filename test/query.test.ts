import test from "node:test";
import assert from "node:assert/strict";
import { parseQuery, runQuery } from "../core/query.ts";
import { buildVault } from "./helpers.ts";

const NOW = new Date(2026, 10, 28, 9, 0);
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();

const { index } = buildVault({
  "Projects/Treehouse.md": "---\ntags: [project]\nstatus: active\ndue: 2026-12-15\nowner: \"[[People/Ada]]\"\npriority: 2\n---\n- [ ] Draft the plan @computer\n- [ ] Call supplier #waiting\n- [x] Buy wood\n",
  "Projects/Novel.md": "---\ntags: [project]\nstatus: someday\ndue: 2026-11-01\npriority: 10\n---\n- [ ] Outline\n",
  "Projects/Kitchen.md": "---\ntags: [project, home]\nstatus: active\ndue: 2027-01-20\npriority: 1\n---\nrating:: 5\n",
  "People/Ada.md": "---\ntags: [person]\n---\nLinked from [[Projects/Treehouse]].\n",
  "Loose.md": "No properties.\n",
}, { "Projects/Treehouse.md": day(2026, 11, 27), "Projects/Novel.md": day(2026, 9, 1), "Projects/Kitchen.md": day(2026, 11, 28) });

const run = (src: string) => runQuery(parseQuery(src), index, NOW);
const paths = (src: string) => run(src).rows.map((r) => r.path);

test("query: parses keys, views and rejects bad input without throwing", () => {
  const spec = parseQuery("from: tag:project\nwhere: status = active\nsort: due desc\ngroup: status\nview: board\nfields: status, due\nlimit: 5");
  assert.equal(spec.error, undefined);
  assert.equal(spec.view, "board");
  assert.deepEqual(spec.fields, ["status", "due"]);
  assert.deepEqual(spec.sort, [{ field: "due", dir: "desc" }]);
  assert.equal(spec.limit, 5);
  for (const bad of ["bogus: 1", "view: spreadsheet", "where: status", "where: a = ", "where: (a = 1", "limit: many", "sort: due sideways", "no colon here", 'where: a = "open']) {
    const r = run(bad);
    assert.ok(r.error, `expected error for: ${bad}`);
    assert.deepEqual(r.rows, []);
  }
});

test("query: from uses search meta filters", () => {
  assert.deepEqual(paths("from: tag:project").sort(), ["Projects/Kitchen.md", "Projects/Novel.md", "Projects/Treehouse.md"]);
  assert.deepEqual(paths("from: path:Projects/ -tag:home").sort(), ["Projects/Novel.md", "Projects/Treehouse.md"]);
  assert.equal(paths("").length, 5);
});

test("query: where operators", () => {
  const q = (w: string) => paths("from: tag:project\nwhere: " + w + "\nsort: file.name").map((p) => p.split("/")[1].replace(".md", ""));
  assert.deepEqual(q("status = active"), ["Kitchen", "Treehouse"]);
  assert.deepEqual(q("status != active"), ["Novel"]);
  assert.deepEqual(q("priority > 1"), ["Novel", "Treehouse"]);
  assert.deepEqual(q("priority >= 2 and status = active"), ["Treehouse"]);
  assert.deepEqual(q("priority < 2 or status = someday"), ["Kitchen", "Novel"]);
  assert.deepEqual(q('status contains "act"'), ["Kitchen", "Treehouse"]);
  assert.deepEqual(q("owner exists"), ["Treehouse"]);
  assert.deepEqual(q("owner !exists"), ["Kitchen", "Novel"]);
  assert.deepEqual(q("owner = Ada"), ["Treehouse"]); // link equals its note name
  assert.deepEqual(q("file.tags contains home"), ["Kitchen"]);
  assert.deepEqual(q("priority = 10"), ["Novel"]);
  assert.deepEqual(q("(status = active or status = someday) and priority <= 2"), ["Kitchen", "Treehouse"]);
  assert.deepEqual(q("rating = 5"), ["Kitchen"]); // inline field
});

test("query: dates, today and file fields", () => {
  const q = (w: string) => paths("from: tag:project\nwhere: " + w).map((p) => p.split("/")[1].replace(".md", "")).sort();
  assert.deepEqual(q("due < today"), ["Novel"]);
  assert.deepEqual(q("due >= 2026-12-01"), ["Kitchen", "Treehouse"]);
  assert.deepEqual(q("due > 2026-12"), ["Kitchen"]);
  assert.deepEqual(q("file.mtime >= 2026-11-27"), ["Kitchen", "Treehouse"]);
  assert.deepEqual(q("file.mtime = 2026-11-28"), ["Kitchen"]);
  assert.deepEqual(q("file.mtime < today"), ["Novel", "Treehouse"]);
  assert.deepEqual(q("file.folder = Projects").length, 3);
  assert.deepEqual(q('file.name = "Novel"'), ["Novel"]);
  assert.deepEqual(paths("where: file.backlinks exists"), ["People/Ada.md", "Projects/Treehouse.md"]);
  assert.deepEqual(paths("where: file.links contains Ada"), ["Projects/Treehouse.md"]);
  assert.equal(run("where: file.words > 5").error, undefined);
});

test("query: sort, limit, missing values last, group", () => {
  const r = run("from: tag:project\nsort: due asc\nfields: due, status");
  assert.deepEqual(r.rows.map((x) => x.cells.due), ["2026-11-01", "2026-12-15", "2027-01-20"]);
  assert.deepEqual(r.columns, ["due", "status"]);
  assert.equal(r.rows[0].title, "Novel");
  assert.deepEqual(paths("from: tag:project\nsort: priority desc"), ["Projects/Novel.md", "Projects/Treehouse.md", "Projects/Kitchen.md"]);
  assert.deepEqual(paths("from: tag:project\nsort: priority asc\nlimit: 2"), ["Projects/Kitchen.md", "Projects/Treehouse.md"]);
  assert.equal(run("from: tag:project\nlimit: 1").total, 3);
  assert.deepEqual(paths("sort: due asc").slice(-2).sort(), ["Loose.md", "People/Ada.md"]);
  assert.deepEqual(paths("sort: due desc").slice(-2).sort(), ["Loose.md", "People/Ada.md"]);
  const g = run("from: tag:project\ngroup: status\nsort: file.name\nview: board");
  assert.deepEqual(g.groups!.map((x) => [x.key, x.rows.length]), [["active", 2], ["someday", 1]]);
  const g2 = run("group: status");
  assert.equal(g2.groups![g2.groups!.length - 1].key, "(none)");
});

test("query: default table columns and cell values", () => {
  const r = run("from: path:Projects/Novel");
  assert.deepEqual(r.columns, ["file.folder", "file.mtime"]);
  assert.equal(r.rows[0].cells["file.folder"], "Projects");
  assert.equal(r.rows[0].cells["file.mtime"], "2026-09-01 12:00");
});

test("query: tasks view", () => {
  const r = run("from: path:Projects/\nview: tasks\nwhere: task.done = false\nsort: file.name");
  assert.deepEqual(r.rows.map((x) => x.task!.text), ["Outline", "Draft the plan @computer", "Call supplier #waiting"]); // sorted by file name: Novel, then Treehouse
  assert.equal(r.rows.length, 3);
  assert.deepEqual(r.rows[0].task, { path: "Projects/Novel.md", line: 6, text: "Outline", done: false, status: " " });
  assert.equal(run("view: tasks\nwhere: task.done = true").rows.length, 1);
  assert.deepEqual(run("view: tasks\nwhere: task.tags contains waiting").rows.map((x) => x.task!.text), ["Call supplier #waiting"]);
  assert.deepEqual(run("view: tasks\nwhere: task.contexts contains computer").rows.map((x) => x.task!.line), [7]);
  assert.deepEqual(run('view: tasks\nwhere: task.text contains "wood" and status = active').rows.map((x) => x.task!.text), ["Buy wood"]);
  assert.equal(run("view: tasks\nlimit: 2").rows.length, 2);
  assert.equal(run("view: tasks\nlimit: 2").total, 4);
});
