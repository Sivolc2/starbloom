// Everything the GTD views write to the vault. Each function uses only the public StarbloomApp api.
import type { StarbloomApp } from "../../client/plugin-api.ts";
import {
  buildActionLine, noteNameFor, projectNoteContent, removeLine, isoDate, splitCapture, doneHeading, type GtdSettings, type GtdTask,
} from "./model.ts";
import { settingsOf } from "./ui.ts";

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();

/** Append `- [ ] text` to the inbox; text with ` ;; ` becomes several items. Returns how many were captured. */
export async function capture(app: StarbloomApp, text: string): Promise<number> {
  const items = splitCapture(text);
  if (!items.length) return 0;
  await app.api.append(settingsOf(app).inbox, items.map((t) => `- [ ] ${t}`).join("\n"));
  return items.length;
}

/** Create a note if the index does not know it yet (an existing note is left alone). */
export async function ensureNote(app: StarbloomApp, path: string, initial: string): Promise<void> {
  if (app.index.files.has(path)) return;
  try { await app.api.create(path, initial); } catch { /* already exists, or the write below will report the real problem */ }
}

export async function createProject(app: StarbloomApp, name: string): Promise<string> {
  const s = settingsOf(app);
  const title = noteNameFor(name);
  const path = `${s.projectsFolder.replace(/\/+$/, "")}/${title}.md`;
  if (app.index.files.has(path)) return path;
  let template: string | undefined;
  const tpl = `${app.config().templatesFolder}/Project.md`;
  if (app.index.files.has(tpl)) {
    try { template = (await app.api.read(tpl)).content; } catch { /* use the built-in template */ }
  }
  await app.api.create(path, projectNoteContent(title, template, isoDate(new Date())));
  return path;
}

export async function addProjectAction(app: StarbloomApp, projectPath: string, text: string, context?: string): Promise<string> {
  const line = buildActionLine({ text: oneLine(text), contexts: context ? [context] : [] });
  await app.api.append(projectPath, line);
  return line;
}

/** Remove a task line (used for trash and reference). Verified against the live file so a stale index cannot delete the wrong line. */
export async function removeTaskLine(app: StarbloomApp, t: GtdTask): Promise<void> {
  const { content, mtime } = await app.api.read(t.path);
  const next = removeLine(content, t.line, t.text);
  if (next === null) throw new Error("409: the line changed");
  await app.api.write(t.path, next, mtime);
}

/** File one ticked line away: into the done file under today's `## YYYY-MM-DD` heading. */
async function fileDone(app: StarbloomApp, path: string, line: number, text: string, replaceWith?: string): Promise<void> {
  const s = settingsOf(app);
  await app.api.moveLine(path, line, text, s.doneFile, { heading: doneHeading(isoDate(new Date())), ...(replaceWith ? { replaceWith } : {}) });
}

/** "Do it now": the task is done and, when it came from the inbox, filed in the done file instead of left ticked in the inbox. */
export async function doNow(app: StarbloomApp, t: GtdTask): Promise<void> {
  if (t.path === settingsOf(app).inbox) await fileDone(app, t.path, t.line, t.text, `- [x] ${t.text}`);
  else await app.api.setTask(t.path, t.line, t.text, true);
}

/** Move every ticked inbox line to the done file, top to bottom (so they keep their order there); each move shifts later lines up by one. */
export async function clearCompleted(app: StarbloomApp, items: { path: string; line: number; text: string }[]): Promise<{ moved: number; failed: number; firstError?: string }> {
  const r = { moved: 0, failed: 0, firstError: undefined as string | undefined };
  for (const it of [...items].sort((a, b) => a.line - b.line)) {
    try { await fileDone(app, it.path, it.line - r.moved, it.text); r.moved++; }
    catch (e) { r.failed++; r.firstError ??= e instanceof Error ? e.message : String(e); }
  }
  return r;
}

export async function trash(app: StarbloomApp, t: GtdTask): Promise<void> {
  await removeTaskLine(app, t);
}

export async function toSomeday(app: StarbloomApp, t: GtdTask): Promise<string> {
  const s = settingsOf(app);
  await ensureNote(app, s.somedayFile, "# Someday / Maybe\n\n");
  await app.api.moveLine(t.path, t.line, t.text, s.somedayFile, { replaceWith: buildActionLine({ text: t.text, tags: [s.somedayTag] }, s) });
  return s.somedayFile;
}

export async function toReference(app: StarbloomApp, t: GtdTask): Promise<string> {
  const s = settingsOf(app);
  const name = noteNameFor(t.text);
  const dir = s.referenceFolder.replace(/\/+$/, "");
  let path = `${dir}/${name}.md`;
  for (let n = 2; app.index.files.has(path); n++) path = `${dir}/${name} ${n}.md`;
  await app.api.create(path, `# ${name}\n\n${t.title}\n`);
  await removeTaskLine(app, t);
  return path;
}

export interface Clarified {
  title: string;
  contexts: string[];
  due?: string;
  waitingFor?: string;
  /** Existing project note path, or a name to create. */
  project?: { path: string } | { create: string };
}

/** Move an inbox item to its project (or the Next Actions note), rewritten as a clarified action. */
export async function commitAction(app: StarbloomApp, t: GtdTask, c: Clarified, today: string): Promise<{ dest: string; line: string }> {
  const s: GtdSettings = settingsOf(app);
  const delegated = !!c.waitingFor;
  const line = buildActionLine({
    text: c.title, contexts: delegated ? [] : c.contexts, tags: delegated ? [s.waitingTag] : [],
    due: c.due, waitingFor: c.waitingFor, since: delegated ? today : undefined,
  }, s);
  let dest = s.nextActionsFile;
  if (c.project) dest = "path" in c.project ? c.project.path : await createProject(app, c.project.create);
  else await ensureNote(app, dest, "# Next Actions\n\n");
  await app.api.moveLine(t.path, t.line, t.text, dest, { replaceWith: line });
  return { dest, line };
}

/** "GTD: Capture to inbox": one prompt, Enter, done. Works from anywhere. */
export async function promptCapture(app: StarbloomApp): Promise<void> {
  const text = await app.ui.prompt({ title: "Capture to inbox", placeholder: "What has your attention?" });
  if (!text?.trim()) return;
  try {
    const n = await capture(app, text);
    app.ui.notify(n > 1 ? `Captured ${n} items to inbox` : "Captured to inbox", "success");
  } catch (e) {
    app.ui.notify(`Could not capture: ${e instanceof Error ? e.message : String(e)}`, "error");
  }
}
