# Getting Things Done for Starbloom

A built-in, optional plugin (`gtdPlugin`, id `gtd`; switch it off with `disabledPlugins: ["gtd"]`).
It uses only the public `StarbloomApp` API, so a third-party plugin could do the same. Everything it
reads and writes is plain Markdown, so the notes stay readable in Obsidian or any editor.

## What you get

| Where | What |
|---|---|
| Command **GTD: Capture to inbox** (`Mod-Shift-i`) | One prompt, Enter, and `- [ ] text` is appended to the inbox. Works from anywhere. |
| Command **GTD: Open dashboard** (`Mod-Alt-g`), view `gtd` | Inbox count, next actions by context (filter chips), due, waiting for (with age), projects (stalled first, highlighted), someday/maybe. Checkboxes complete tasks; clicking text opens the note at the line. Live. |
| Command **GTD: Process inbox**, view `gtd-process` | One item at a time. `Y`/`N` actionable. Not actionable: `T` trash, `S` someday, `R` reference. Actionable: `D` do it now (under 2 minutes), `W` delegate, `F` defer. Then `1-9` context, `P` project (or create one), `U` due date, `E` edit text, `Enter` to file it, `Esc` to go back, `K` to skip. |
| Command **GTD: Weekly review**, view `gtd-review` | Get clear, get current, get creative. Stalled projects get an inline "next action" box. Finishing writes `GTD/Reviews/YYYY-MM-DD.md`. |
| ```` ```gtd ```` code block | A live list inside any note (see below). |
| Right panel **Next actions** | Actions of the active project note, or all contexts when the active note is not a project. |

## Conventions

Settings (`config.plugins.gtd`, defaults shown):

```json
{ "inbox": "GTD/Inbox.md", "nextActionsTag": "next", "waitingTag": "waiting", "somedayTag": "someday",
  "projectsFolder": "Projects", "referenceFolder": "Reference", "reviewFolder": "GTD/Reviews",
  "contexts": ["@home", "@computer", "@phone", "@errands", "@office", "@anywhere"],
  "nextActionsFile": "GTD/Next Actions.md", "somedayFile": "GTD/Someday.md", "doneFile": "GTD/Done.md" }
```

Rules:

- **Inbox**: every open task in the inbox note. It is not scanned for next actions until processed.
- **Next action**: an open task anywhere that has a `@context`, or `#next`, or lives in a project note (or in `nextActionsFile`).
- **Waiting for**: a task with `#waiting`, optionally `[waiting:: Person]` and `[since:: 2026-11-20]` (the age shown on the dashboard).
- **Someday/maybe**: a task with `#someday`, or a project with `status: someday`.
- **Dates**: `📅 2026-12-01` or `[due:: 2026-12-01]`. The dashboard shows overdue, today and the next 7 days.
- **Project**: a note with `type: project` in its frontmatter, or any note under `projectsFolder`.
  `status` is `active` (default), `someday` or `done`. A task elsewhere that links `[[Project]]` belongs to that project.
- **Stalled**: an active project with no next action and nothing waiting on someone. (Tasks of someday and done projects never appear as actions.)
- **Done**: ticked inbox items ("Do it now", or ticked by hand) are filed in `doneFile` (`GTD/Done.md`) under a `## YYYY-MM-DD` heading; the dashboard's **Clear completed** button files the ones already ticked.
- **Capture** accepts several items at once, separated by ` ;; `.
- Tasks in `reviewFolder`, the templates folder and `.trash` are ignored.

Processing rewrites the line as `- [ ] text @context #waiting [waiting:: Who] [since:: date] 📅 date`
and moves it into the chosen project note, or `nextActionsFile`. Someday items go to `somedayFile`
with `#someday`; reference items become `Reference/<name>.md`. New projects use `Templates/Project.md`
(`{{title}}`, `{{date}}`) when it exists, else a built-in template.

## The `gtd` code block

````
```gtd
list: next        # next | waiting | projects | inbox | someday | due
context: @phone   # optional
project: [[Build a treehouse]]   # optional
```
````

## Layout

`model.ts` is pure (index in, lists out; unit tests in `test/gtd/`). `actions.ts` holds every vault
write. `dashboard.ts`, `process.ts`, `review.ts`, `embed.ts` are the views; `ui.ts` has shared DOM helpers.
