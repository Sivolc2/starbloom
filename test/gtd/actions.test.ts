import { test } from "node:test";
import assert from "node:assert/strict";
import { parseNote } from "../../core/parse.ts";
import { VaultIndex } from "../../core/vault-index.ts";
import type { IndexedNote } from "../../core/types.ts";
import { buildModel, splitCapture, doneHeading, GTD_DEFAULTS, isoDate } from "../../plugins/gtd/model.ts";
import { capture, clearCompleted, doNow } from "../../plugins/gtd/actions.ts";

function indexOf(files: Record<string, string>): VaultIndex {
  const idx = new VaultIndex();
  const notes: IndexedNote[] = Object.entries(files).map(([path, src]) => ({ ...parseNote(path, src), mtime: 0, ctime: 0, size: src.length }));
  idx.load(notes, notes.map((n) => ({ path: n.path, kind: "note" as const, size: n.size, mtime: 0 })));
  return idx;
}

function fakeApp() {
  const calls: { fn: string; args: any[] }[] = [];
  const api = {
    append: async (...args: any[]) => { calls.push({ fn: "append", args }); return { mtime: 1 }; },
    moveLine: async (...args: any[]) => { calls.push({ fn: "moveLine", args }); if (args[2] === "boom") throw new Error("409 that line has changed"); return { ok: true }; },
    setTask: async (...args: any[]) => { calls.push({ fn: "setTask", args }); return { mtime: 1 }; },
  };
  return { app: { api, settings: (_: string, d: unknown) => d, index: { files: new Set<string>() } } as any, calls };
}

test("splitCapture: ' ;; ' separates items; single and empty input", () => {
  assert.deepEqual(splitCapture("buy milk ;; call Ada @phone ;;  ;; email Sam"), ["buy milk", "call Ada @phone", "email Sam"]);
  assert.deepEqual(splitCapture("a;;b is one item"), ["a;;b is one item"]);
  assert.deepEqual(splitCapture("  one thing  "), ["one thing"]);
  assert.deepEqual(splitCapture("   "), []);
});

test("capture appends one inbox line per item in a single write", async () => {
  const { app, calls } = fakeApp();
  assert.equal(await capture(app, "buy milk ;; call Ada"), 2);
  assert.deepEqual(calls, [{ fn: "append", args: ["GTD/Inbox.md", "- [ ] buy milk\n- [ ] call Ada"] }]);
  assert.equal(await capture(app, "  "), 0);
  assert.equal(calls.length, 1);
});

test("model: ticked inbox lines are reported as inboxDone, not as inbox items", () => {
  const m = buildModel(indexOf({ "GTD/Inbox.md": "# Inbox\n- [ ] open\n- [x] finished\n- [X] also finished\n", "Other.md": "- [x] elsewhere\n" }), GTD_DEFAULTS, { today: "2026-12-01" });
  assert.deepEqual(m.inbox.map((t) => t.title), ["open"]);
  assert.deepEqual(m.inboxDone.map((d) => [d.line, d.text]), [[2, "finished"], [3, "also finished"]]);
});

test("doNow on an inbox item files it under today's heading in GTD/Done.md; elsewhere it just ticks", async () => {
  const { app, calls } = fakeApp();
  await doNow(app, { path: "GTD/Inbox.md", line: 4, text: "call the bank" } as any);
  assert.equal(calls[0].fn, "moveLine");
  assert.deepEqual(calls[0].args, ["GTD/Inbox.md", 4, "call the bank", "GTD/Done.md", { heading: doneHeading(isoDate(new Date())), replaceWith: "- [x] call the bank" }]);
  await doNow(app, { path: "Projects/A.md", line: 2, text: "x" } as any);
  assert.equal(calls[1].fn, "setTask");
});

test("clearCompleted moves top-down in order, adjusting line numbers for lines already moved, and counts failures", async () => {
  const { app, calls } = fakeApp();
  const r = await clearCompleted(app, [{ path: "GTD/Inbox.md", line: 1, text: "a" }, { path: "GTD/Inbox.md", line: 5, text: "boom" }, { path: "GTD/Inbox.md", line: 3, text: "c" }]);
  assert.deepEqual(calls.map((c) => c.args[1]), [1, 3 - 1, 5 - 2], "later lines shift up by the lines already moved (a failed move shifts nothing)");
  assert.deepEqual(r, { moved: 2, failed: 1, firstError: "409 that line has changed" });
  assert.equal(calls[1].args[4].heading, doneHeading(isoDate(new Date())));
  assert.equal(calls[1].args[4].replaceWith, undefined, "the line moves as it is");
});

test("someday projects carry their status text and are never stalled", () => {
  const m = buildModel(indexOf({
    "Projects/Learn.md": "---\ntype: project\nstatus: on-hold\n---\n# Learn\n- [ ] step one\n",
    "Projects/Active.md": "---\ntype: project\n---\n# Active\n",
  }), GTD_DEFAULTS, { today: "2026-12-01" });
  const p = m.somedayProjects[0];
  assert.deepEqual([p.title, p.status, p.statusText, p.stalled], ["Learn", "someday", "on-hold", false]);
  assert.equal(m.projects.find((x) => x.title === "Active")!.statusText, "active");
  assert.equal(m.projects.filter((x) => x.stalled).length, 1);
  assert.equal(m.next.length, 0, "a someday project's actions are not next actions");
});
