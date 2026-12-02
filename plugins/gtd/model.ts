// GTD model: pure functions that turn the vault index into Getting Things Done lists.
// No DOM, no network. Everything here is unit-tested in test/gtd/.
import { TAG_RE } from "../../core/parse.ts";
import type { IndexedNote } from "../../core/types.ts";

// ---------------------------------------------------------------- settings

export interface GtdSettings {
  inbox: string;
  nextActionsTag: string;
  waitingTag: string;
  somedayTag: string;
  projectsFolder: string;
  referenceFolder: string;
  reviewFolder: string;
  contexts: string[];
  /** Where processed next actions without a project go. */
  nextActionsFile: string;
  /** Where "someday" items from the inbox go. */
  somedayFile: string;
  /** Where completed inbox items are filed, under a `## YYYY-MM-DD` heading. */
  doneFile: string;
  [key: string]: unknown;
}

export const GTD_DEFAULTS: GtdSettings = {
  inbox: "GTD/Inbox.md",
  nextActionsTag: "next",
  waitingTag: "waiting",
  somedayTag: "someday",
  projectsFolder: "Projects",
  referenceFolder: "Reference",
  reviewFolder: "GTD/Reviews",
  contexts: ["@home", "@computer", "@phone", "@errands", "@office", "@anywhere"],
  nextActionsFile: "GTD/Next Actions.md",
  somedayFile: "GTD/Someday.md",
  doneFile: "GTD/Done.md",
};

const strip = (s: string) => s.replace(/^#/, "").trim().toLowerCase();

// ---------------------------------------------------------------- dates

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseIso(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

export function addDays(iso: string, n: number): string {
  const d = parseIso(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((parseIso(toIso).getTime() - parseIso(fromIso).getTime()) / 86400000);
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Quick due-date entry: "", "today", "tomorrow", "+3d", "+2w", "fri", "2026-12-01". Returns null when not understood. */
export function parseDueInput(input: string, today: string): string | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (ISO.test(s)) return s;
  if (s === "today" || s === "tod") return today;
  if (s === "tomorrow" || s === "tom") return addDays(today, 1);
  const rel = /^\+(\d+)\s*([dw])$/.exec(s);
  if (rel) return addDays(today, Number(rel[1]) * (rel[2] === "w" ? 7 : 1));
  const wd = WEEKDAYS.indexOf(s.slice(0, 3));
  if (wd >= 0 && /^[a-z]+$/.test(s)) {
    const cur = parseIso(today).getDay();
    return addDays(today, ((wd - cur + 6) % 7) + 1);
  }
  return null;
}

// ---------------------------------------------------------------- capture / inbox housekeeping

/** Capture input may hold several items separated by ` ;; `. */
export function splitCapture(text: string): string[] {
  return text.split(/\s;;\s/).map((x) => x.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
}

/** Heading under which completed items are filed in the done file. */
export const doneHeading = (today: string) => `## ${today}`;

// ---------------------------------------------------------------- task text

export interface ParsedTaskText {
  /** Text with contexts, GTD tags, dates and inline fields removed, wikilinks reduced to their display text. */
  title: string;
  contexts: string[];
  /** Tags without '#', lower-case. */
  tags: string[];
  due?: string;
  scheduled?: string;
  waitingFor?: string;
  since?: string;
  /** Raw wikilink targets found in the text. */
  links: string[];
}

const CONTEXT_RE = /(^|[\s(])(@[\p{L}\p{N}_\-]+)/gu;
const FIELD_RE = /[\[(]([\p{L}_][\p{L}\p{N}_ \-]{0,40}?)::[ \t]*([^\])\n]*)[\])]/gu;
const DATE_EMOJI_RE = /([📅⏳🛫➕])️?\s*(\d{4}-\d{2}-\d{2})/gu;
const WIKI_RE = /\[\[([^\[\]\n]*?)\]\]/g;

export function parseTaskText(text: string, s: GtdSettings = GTD_DEFAULTS): ParsedTaskText {
  const gtdTags = new Set([strip(s.nextActionsTag), strip(s.waitingTag), strip(s.somedayTag)]);
  const contexts: string[] = [];
  const tags: string[] = [];
  const links: string[] = [];
  let due: string | undefined, scheduled: string | undefined, waitingFor: string | undefined, since: string | undefined;

  let m: RegExpExecArray | null;
  for (CONTEXT_RE.lastIndex = 0; (m = CONTEXT_RE.exec(text));) contexts.push(m[2].toLowerCase());
  for (TAG_RE.lastIndex = 0; (m = TAG_RE.exec(text));) tags.push(m[2].replace(/\/+$/, "").toLowerCase());
  for (WIKI_RE.lastIndex = 0; (m = WIKI_RE.exec(text));) {
    const inner = m[1].split("|")[0].split("#")[0].trim();
    if (inner) links.push(inner);
  }
  for (FIELD_RE.lastIndex = 0; (m = FIELD_RE.exec(text));) {
    const key = m[1].trim().toLowerCase(), val = m[2].trim();
    if (key === "due") due = val.slice(0, 10);
    else if (key === "scheduled") scheduled = val.slice(0, 10);
    else if (key === "waiting") waitingFor = val.replace(/^\[\[|\]\]$/g, "");
    else if (key === "since" || key === "created") since = val.slice(0, 10);
  }
  for (DATE_EMOJI_RE.lastIndex = 0; (m = DATE_EMOJI_RE.exec(text));) {
    if (m[1] === "📅") due = due ?? m[2];
    else if (m[1] === "⏳") scheduled = scheduled ?? m[2];
    else if (m[1] === "➕") since = since ?? m[2];
  }

  // Inline fields hold wikilinks too ([waiting:: [[Ada]]] is fine) so strip fields before wikilinks.
  let title = text
    .replace(FIELD_RE, "")
    .replace(DATE_EMOJI_RE, "")
    .replace(CONTEXT_RE, "$1")
    .replace(TAG_RE, (all, pre: string, tag: string) => (gtdTags.has(tag.toLowerCase()) ? pre : all))
    .replace(WIKI_RE, (_a, inner: string) => {
      const [target, alias] = inner.split("|");
      return (alias ?? target.split("#")[0]).trim();
    })
    .replace(/\s+/g, " ")
    .trim();
  if (title === "") title = text.trim();
  return { title, contexts: [...new Set(contexts)], tags: [...new Set(tags)], due, scheduled, waitingFor, since, links };
}

/** Remove GTD metadata from raw task text but keep everything else (links, other tags) verbatim. */
export function stripGtdMeta(text: string, s: GtdSettings = GTD_DEFAULTS): string {
  const gtdTags = new Set([strip(s.nextActionsTag), strip(s.waitingTag), strip(s.somedayTag)]);
  return text
    .replace(/[\[(](?:due|scheduled|waiting|since)::[ \t]*[^\])\n]*[\])]/giu, "")
    .replace(/(?:[📅⏳🛫➕])️?\s*\d{4}-\d{2}-\d{2}/gu, "")
    .replace(CONTEXT_RE, "$1")
    .replace(TAG_RE, (all, pre: string, tag: string) => (gtdTags.has(tag.toLowerCase()) ? pre : all))
    .replace(/\s+/g, " ")
    .trim();
}

export interface ActionLineInput {
  /** The text to base the line on (existing metadata is stripped and replaced). */
  text: string;
  contexts?: string[];
  tags?: string[];
  due?: string;
  waitingFor?: string;
  since?: string;
}

/** The full Markdown line for a clarified action: `- [ ] text @ctx #tags [waiting:: X] [since:: d] 📅 d`. */
export function buildActionLine(i: ActionLineInput, s: GtdSettings = GTD_DEFAULTS): string {
  const parts = [stripGtdMeta(i.text, s)];
  parts.push(...(i.contexts ?? []).map((c) => (c.startsWith("@") ? c : "@" + c)));
  parts.push(...(i.tags ?? []).map((t) => (t.startsWith("#") ? t : "#" + t)));
  if (i.waitingFor) parts.push(`[waiting:: ${i.waitingFor}]`);
  if (i.since) parts.push(`[since:: ${i.since}]`);
  if (i.due) parts.push(`📅 ${i.due}`);
  return "- [ ] " + parts.filter(Boolean).join(" ");
}

/** A safe file name stem for a reference note. */
export function noteNameFor(text: string): string {
  const t = stripGtdMeta(text).replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_a, a: string, b?: string) => b ?? a);
  const clean = t.replace(/[\\/:*?"<>|#^\[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return clean || "Untitled";
}

/** Return the content with line `line` removed, only when its task text still matches. */
export function removeLine(content: string, line: number, text: string): string | null {
  const lines = content.split("\n");
  const l = lines[line];
  if (l === undefined || !l.includes(text)) return null;
  lines.splice(line, 1);
  return lines.join("\n");
}

export function projectNoteContent(title: string, template?: string, today = isoDate(new Date())): string {
  if (template && template.trim()) {
    return template.replace(/\{\{\s*title\s*\}\}/g, title).replace(/\{\{\s*date\s*\}\}/g, today);
  }
  return `---\ntype: project\nstatus: active\ntags: [project]\n---\n# ${title}\n\nOutcome: \n\n`;
}

// ---------------------------------------------------------------- model

export interface GtdTask {
  /** `path:line`. Stable until the file changes. */
  id: string;
  path: string;
  line: number;
  /** Raw task text exactly as the index holds it; pass to api.setTask / moveLine. */
  text: string;
  title: string;
  noteTitle: string;
  contexts: string[];
  tags: string[];
  due?: string;
  scheduled?: string;
  waitingFor?: string;
  since?: string;
  /** Days since `since`, when known. */
  ageDays?: number;
  /** Path of the project note this task belongs to. */
  project?: string;
  projectTitle?: string;
}

export interface GtdProject {
  path: string;
  title: string;
  status: "active" | "someday" | "done";
  /** The status as written in the note ("on-hold", "paused", ...). */
  statusText: string;
  nextCount: number;
  waitingCount: number;
  /** Active with no next action and nothing being waited on. */
  stalled: boolean;
  due?: string;
  overdue: boolean;
}

export interface ContextGroup { context: string; tasks: GtdTask[] }

export interface GtdModel {
  today: string;
  inbox: GtdTask[];
  /** Ticked items still sitting in the inbox note (to be filed away with "Clear completed"). */
  inboxDone: { path: string; line: number; text: string }[];
  next: GtdTask[];
  nextByContext: ContextGroup[];
  waiting: GtdTask[];
  /** Someday tasks plus someday projects (as pseudo-tasks are not made: see somedayProjects). */
  someday: GtdTask[];
  somedayProjects: GtdProject[];
  projects: GtdProject[];
  due: { overdue: GtdTask[]; today: GtdTask[]; soon: GtdTask[] };
  /** All contexts seen, configured ones first. */
  contexts: string[];
}

/** The slice of VaultIndex the model needs (so tests and plugins can pass any index). */
export interface IndexLike {
  allNotes(): IndexedNote[];
  resolve(target: string, fromPath: string, kind?: "wiki" | "md" | "prop"): string | null;
}

export interface ModelOptions {
  today?: string;
  /** Folder prefixes whose notes are never scanned (templates, reviews, trash). */
  exclude?: string[];
}

const under = (path: string, folder: string) => !!folder && (path === folder || path.startsWith(folder.replace(/\/+$/, "") + "/"));

export function isProjectNote(note: IndexedNote, s: GtdSettings): boolean {
  const type = note.frontmatter.type;
  if (typeof type === "string" && type.trim().toLowerCase() === "project") return true;
  return under(note.path, s.projectsFolder);
}

export function projectStatus(note: IndexedNote): GtdProject["status"] {
  const v = String(note.frontmatter.status ?? "active").trim().toLowerCase();
  if (["someday", "maybe", "hold", "on-hold", "paused"].includes(v)) return "someday";
  if (["done", "complete", "completed", "archived", "dropped", "cancelled", "canceled"].includes(v)) return "done";
  return "active";
}

const byDueThenPlace = (a: GtdTask, b: GtdTask) =>
  (a.due ?? "9999") < (b.due ?? "9999") ? -1 : (a.due ?? "9999") > (b.due ?? "9999") ? 1
    : a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line;

export function buildModel(index: IndexLike, s: GtdSettings = GTD_DEFAULTS, opts: ModelOptions = {}): GtdModel {
  const today = opts.today ?? isoDate(new Date());
  const exclude = [...(opts.exclude ?? []), s.reviewFolder, ".trash"].filter(Boolean);
  const nextTag = strip(s.nextActionsTag), waitTag = strip(s.waitingTag), somedayTag = strip(s.somedayTag);

  const notes = index.allNotes().filter((n) => !exclude.some((f) => under(n.path, f)));
  const projectNotes = new Map<string, IndexedNote>();
  for (const n of notes) if (isProjectNote(n, s)) projectNotes.set(n.path, n);

  const inboxDone: GtdModel["inboxDone"] = [];
  const inbox: GtdTask[] = [], next: GtdTask[] = [], waiting: GtdTask[] = [], someday: GtdTask[] = [];
  const counts = new Map<string, { next: number; waiting: number }>();
  const bump = (p: string | undefined, k: "next" | "waiting") => {
    if (!p) return;
    const c = counts.get(p) ?? { next: 0, waiting: 0 };
    c[k]++;
    counts.set(p, c);
  };

  for (const note of notes) {
    const inThisProject = projectNotes.has(note.path);
    for (const t of note.tasks) {
      if (t.done) { if (note.path === s.inbox) inboxDone.push({ path: note.path, line: t.line, text: t.text }); continue; }
      const p = parseTaskText(t.text, s);
      let project: string | undefined = inThisProject ? note.path : undefined;
      for (const l of p.links) {
        const r = index.resolve(l, note.path);
        if (r && projectNotes.has(r) && r !== note.path) { project = r; break; }
      }
      const pn = project ? projectNotes.get(project) : undefined;
      const task: GtdTask = {
        id: `${note.path}:${t.line}`, path: note.path, line: t.line, text: t.text, title: p.title, noteTitle: note.title,
        contexts: p.contexts, tags: p.tags, due: p.due, scheduled: p.scheduled, waitingFor: p.waitingFor, since: p.since,
        ageDays: p.since ? daysBetween(p.since, today) : undefined,
        project, projectTitle: pn?.title,
      };
      if (note.path === s.inbox) { inbox.push(task); continue; }
      const status = pn ? projectStatus(pn) : "active";
      if (p.tags.includes(somedayTag)) { someday.push(task); continue; }
      if (status !== "active") continue; // tasks of someday/done projects are not actionable
      if (p.tags.includes(waitTag)) { waiting.push(task); bump(project, "waiting"); continue; }
      if (p.contexts.length || p.tags.includes(nextTag) || inThisProject || note.path === s.nextActionsFile) {
        next.push(task);
        bump(project, "next");
      }
    }
  }

  const projects: GtdProject[] = [];
  for (const [path, n] of projectNotes) {
    const status = projectStatus(n);
    const c = counts.get(path) ?? { next: 0, waiting: 0 };
    const due = typeof n.frontmatter.due === "string" ? n.frontmatter.due.slice(0, 10)
      : n.frontmatter.due instanceof Date ? isoDate(n.frontmatter.due) : undefined;
    projects.push({
      path, title: n.title, status, statusText: String(n.frontmatter.status ?? "active").trim() || "active", nextCount: c.next, waitingCount: c.waiting,
      stalled: status === "active" && c.next + c.waiting === 0,
      due, overdue: status === "active" && !!due && due < today,
    });
  }
  const rank = (p: GtdProject) => (p.status === "active" ? (p.stalled ? 0 : 1) : p.status === "someday" ? 2 : 3);
  projects.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));

  next.sort(byDueThenPlace);
  waiting.sort((a, b) => (b.ageDays ?? -1) - (a.ageDays ?? -1) || byDueThenPlace(a, b));
  someday.sort(byDueThenPlace);
  inbox.sort((a, b) => a.line - b.line);

  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const c of s.contexts.map((x) => x.toLowerCase())) if (!seen.has(c)) { seen.add(c); ordered.push(c); }
  const extra = new Set<string>();
  for (const t of next) for (const c of t.contexts) if (!seen.has(c)) extra.add(c);
  const contexts = [...ordered, ...[...extra].sort()];

  const groups = new Map<string, GtdTask[]>();
  for (const t of next) {
    const key = t.contexts[0] ?? "";
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(t);
  }
  const nextByContext: ContextGroup[] = [];
  for (const c of [...contexts, ""]) if (groups.has(c)) nextByContext.push({ context: c, tasks: groups.get(c)! });

  const soonEnd = addDays(today, 7);
  const dated = [...next, ...waiting].filter((t) => t.due).sort(byDueThenPlace);
  const due = {
    overdue: dated.filter((t) => t.due! < today),
    today: dated.filter((t) => t.due === today),
    soon: dated.filter((t) => t.due! > today && t.due! <= soonEnd),
  };

  return {
    today, inbox, inboxDone, next, nextByContext, waiting, someday,
    somedayProjects: projects.filter((p) => p.status === "someday"),
    projects, due, contexts,
  };
}

// ---------------------------------------------------------------- filtering (dashboard chips, ```gtd blocks, panel)

export type GtdListName = "next" | "waiting" | "projects" | "inbox" | "someday" | "due";
export const LIST_NAMES: GtdListName[] = ["next", "waiting", "projects", "inbox", "someday", "due"];

export interface GtdQuery { list: GtdListName; context?: string; project?: string }

export function parseQuerySource(source: string): { query: GtdQuery; error?: string } {
  const q: GtdQuery = { list: "next" };
  let error: string | undefined;
  for (const raw of source.split("\n")) {
    const m = /^\s*([A-Za-z]+)\s*:\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2];
    if (key === "list") {
      const v = val.toLowerCase() as GtdListName;
      if (LIST_NAMES.includes(v)) q.list = v; else error = `Unknown list "${val}". Use one of: ${LIST_NAMES.join(", ")}.`;
    } else if (key === "context") q.context = (val.startsWith("@") ? val : "@" + val).toLowerCase();
    else if (key === "project") q.project = val.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
  }
  return { query: q, error };
}

export function filterTasks(tasks: GtdTask[], f: { context?: string; project?: string | null }): GtdTask[] {
  return tasks.filter((t) => (!f.context || t.contexts.includes(f.context.toLowerCase())) && (!f.project || t.project === f.project));
}

/** Tasks for one of the task-shaped lists (everything except `projects`). */
export function tasksForList(m: GtdModel, list: GtdListName): GtdTask[] {
  switch (list) {
    case "next": return m.next;
    case "waiting": return m.waiting;
    case "inbox": return m.inbox;
    case "someday": return m.someday;
    case "due": return [...m.due.overdue, ...m.due.today, ...m.due.soon];
    default: return [];
  }
}

// ---------------------------------------------------------------- weekly review note

export interface ReviewSummary {
  date: string;
  inboxStart: number;
  inboxEnd: number;
  next: number;
  waiting: number;
  someday: number;
  projectsActive: number;
  stalled: string[];
  captured: string[];
  touched: { project: string; action: string }[];
  ideas: string;
  notes: string;
}

export function buildReviewNote(r: ReviewSummary): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- none");
  return [
    "---",
    "type: weekly-review",
    `date: ${r.date}`,
    "---",
    `# Weekly review ${r.date}`,
    "",
    "## Summary",
    `- Inbox: ${r.inboxStart} at start, ${r.inboxEnd} at finish`,
    `- Next actions: ${r.next}`,
    `- Waiting for: ${r.waiting}`,
    `- Someday/maybe: ${r.someday}`,
    `- Active projects: ${r.projectsActive}, still stalled: ${r.stalled.length}`,
    r.stalled.length ? "- Stalled: " + r.stalled.map((p) => `[[${p}]]`).join(", ") : "",
    "",
    "## Captured during the review",
    list(r.captured),
    "",
    "## Projects touched",
    list(r.touched.map((t) => `[[${t.project}]]: ${t.action}`)),
    "",
    "## Get creative",
    r.ideas.trim() || "- nothing noted",
    "",
    "## Notes",
    r.notes.trim() || "- nothing noted",
    "",
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "" )).join("\n");
}
