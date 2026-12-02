// Process the inbox one item at a time (David Allen's "clarify" flow), driven from the keyboard.
//
//   triage   Is it actionable?            Y / N        (K skips, keeps it in the inbox)
//   reject   Not actionable               T trash, S someday/maybe, R reference
//   act      Actionable                   D do it now (< 2 min), W delegate, F defer
//   details  Context, project, due        1-9 context, P project, U due date, E edit text, Enter commit
// Escape goes back one step.
import type { StarbloomApp, ViewHandle } from "../../client/plugin-api.ts";
import { parseDueInput, addDays, type GtdTask } from "./model.ts";
import { h, modelOf, onVaultChange, reportError, settingsOf } from "./ui.ts";
import { commitAction, doNow, toReference, toSomeday, trash, type Clarified } from "./actions.ts";

type Stage = "triage" | "reject" | "act" | "details";
type ProjectChoice = { path: string; title: string } | { create: string } | null;

const kbd = (k: string) => h("kbd", { class: "gtd-kbd", text: k });
const key = (k: string, label: string, onclick: () => void, cls = "") =>
  h("button", { class: `gtd-choice ${cls}`.trim(), type: "button", onclick }, kbd(k), h("span", { text: label }));

export function mountProcess(el: HTMLElement, _state: Record<string, unknown>, app: StarbloomApp): ViewHandle {
  const root = h("div", { class: "gtd gtd-process", tabindex: "-1" });
  const progress = h("div", { class: "gtd-label" });
  const card = h("div", { class: "gtd-card" });
  root.append(progress, card);
  el.append(root);

  let items: GtdTask[] = modelOf(app).inbox;
  let today = modelOf(app).today;
  let offset = 0;
  let stage: Stage = "triage";
  let busy = false;
  // details state
  let mode: "defer" | "delegate" = "defer";
  let title = "", person = "", dueText = "";
  let contexts = new Set<string>();
  let project: ProjectChoice = null;

  const current = () => items[offset] ?? items[0];
  const focusRoot = () => root.focus({ preventScroll: true });

  function go(next: Stage) { stage = next; render(); }
  function resetDetails(t: GtdTask) {
    title = t.title; person = ""; dueText = ""; contexts = new Set(); project = null; mode = "defer";
  }

  /** After the inbox file lost line `line`, items below it moved up one. */
  function dropLocal(t: GtdTask, removedLine: boolean) {
    items = items.filter((x) => x !== t);
    if (removedLine) items = items.map((x) => (x.path === t.path && x.line > t.line ? { ...x, line: x.line - 1, id: `${x.path}:${x.line - 1}` } : x));
    if (offset >= items.length) offset = 0;
    stage = "triage";
  }

  async function run(label: string, removedLine: boolean, fn: (t: GtdTask) => Promise<string | void>) {
    const t = current();
    if (!t || busy) return;
    busy = true;
    try {
      const where = await fn(t);
      app.ui.notify(where ? `${label} (${where})` : label, "success");
      dropLocal(t, removedLine);
    } catch (e) {
      reportError(app, e);
      refreshFromIndex(true);
    } finally {
      busy = false;
      render();
    }
  }

  const doTrash = () => run("Trashed", true, async (t) => { await trash(app, t); });
  const doSomeday = () => run("Moved to someday/maybe", true, (t) => toSomeday(app, t));
  const doReference = () => run("Saved as reference", true, (t) => toReference(app, t));
  const doDoNow = () => run("Done", false, async (t) => { await doNow(app, t); });
  const skip = () => { if (items.length > 1) { offset = (offset + 1) % items.length; stage = "triage"; render(); } };

  function enterDetails(m: "defer" | "delegate") {
    const t = current();
    if (!t) return;
    resetDetails(t);
    mode = m;
    stage = "details";
    render();
    if (m === "delegate") root.querySelector<HTMLInputElement>("#gtd-person")?.focus();
  }

  async function pickProject() {
    const m = modelOf(app);
    type Opt = { label: string; value: ProjectChoice };
    const opts: Opt[] = [
      { label: "No project (Next Actions list)", value: null },
      { label: "New project…", value: { create: "" } },
      ...m.projects.filter((p) => p.status !== "done").map((p) => ({ label: p.title, value: { path: p.path, title: p.title } })),
    ];
    const r = await app.ui.pick({ title: "Project", items: opts, label: (o) => o.label, detail: (o) => (o.value && "path" in o.value ? o.value.path : "") });
    if (r) {
      if (r.value && "create" in r.value) {
        const name = await app.ui.prompt({ title: "New project name", placeholder: "e.g. Plan the garden" });
        project = name?.trim() ? { create: name.trim() } : project;
      } else project = r.value;
    }
    render();
    focusRoot();
  }

  async function commit() {
    const t = current();
    if (!t || busy) return;
    const finalTitle = title.trim() || t.title;
    const waitingFor = mode === "delegate" ? person.trim() : undefined;
    if (mode === "delegate" && !waitingFor) { root.querySelector<HTMLInputElement>("#gtd-person")?.focus(); return; }
    const due = dueText.trim() ? parseDueInput(dueText, today) : null;
    if (dueText.trim() && !due) { app.ui.notify(`Could not read the date "${dueText}". Try 2026-12-01, tomorrow, +3d or fri.`, "error"); return; }
    const c: Clarified = {
      title: finalTitle, contexts: [...contexts], due: due ?? undefined, waitingFor,
      project: project ? ("path" in project ? { path: project.path } : { create: project.create }) : undefined,
    };
    await run(mode === "delegate" ? `Waiting for ${waitingFor}` : "Next action added", true, async (item) => (await commitAction(app, item, c, today)).dest);
  }

  function refreshFromIndex(force = false) {
    const m = modelOf(app);
    today = m.today;
    const sig = (xs: GtdTask[]) => xs.map((x) => `${x.id}|${x.text}`).join("\n");
    if (!force && sig(m.inbox) === sig(items)) return;
    const cur = current();
    items = m.inbox;
    const at = cur ? items.findIndex((x) => x.text === cur.text) : -1;
    if (at >= 0) { offset = at; renderProgress(); return; }
    offset = 0; stage = "triage"; render();
  }

  function renderProgress() {
    progress.textContent = items.length ? `Inbox: item ${Math.min(offset + 1, items.length)} of ${items.length}` : "Inbox";
  }

  function render() {
    renderProgress();
    card.textContent = "";
    const t = current();
    if (!t) {
      card.append(
        h("div", { class: "gtd-zero-msg" }, h("span", { class: "gtd-big", text: "0" }), h("p", { text: "Inbox zero. Everything has a place." })),
        h("div", { class: "gtd-actions" },
          h("button", { class: "gtd-btn", type: "button", text: "Dashboard", onclick: () => app.workspace.openView("gtd") }),
          h("button", { class: "gtd-btn", type: "button", text: "Weekly review", onclick: () => app.workspace.openView("gtd-review") })));
      return;
    }
    if (stage !== "details") card.append(h("p", { class: "gtd-item", text: t.title }));
    const s = settingsOf(app);

    if (stage === "triage") {
      card.append(
        h("p", { class: "gtd-question", text: "Is it actionable?" }),
        h("div", { class: "gtd-choices" },
          key("Y", "Yes, there is something to do", () => go("act"), "gtd-choice-main"),
          key("N", "No", () => go("reject")),
          items.length > 1 ? key("K", "Skip for now", skip) : null));
    } else if (stage === "reject") {
      card.append(
        h("p", { class: "gtd-question", text: "Not actionable. What is it?" }),
        h("div", { class: "gtd-choices" },
          key("T", "Trash it (removes the line)", () => void doTrash()),
          key("S", `Someday / maybe (moves to ${s.somedayFile})`, () => void doSomeday()),
          key("R", `Reference (new note in ${s.referenceFolder}/)`, () => void doReference()),
          key("Esc", "Back", () => go("triage"))));
    } else if (stage === "act") {
      card.append(
        h("p", { class: "gtd-question", text: "Will it take less than two minutes?" }),
        h("div", { class: "gtd-choices" },
          key("D", "Do it now (marks it done)", () => void doDoNow(), "gtd-choice-main"),
          key("W", "Delegate: waiting for someone", () => enterDetails("delegate")),
          key("F", "Defer: do it myself later", () => enterDetails("defer")),
          key("Esc", "Back", () => go("triage"))));
    } else {
      const titleIn = h("input", { class: "gtd-input", type: "text", id: "gtd-title", value: title, "aria-label": "Action text" }) as HTMLInputElement;
      titleIn.addEventListener("input", () => { title = titleIn.value; });
      card.append(h("label", { class: "gtd-field" }, h("span", { class: "gtd-label", text: "Next action" }), titleIn));
      if (mode === "delegate") {
        const who = h("input", { class: "gtd-input", type: "text", id: "gtd-person", value: person, placeholder: "Who? (required)" }) as HTMLInputElement;
        who.addEventListener("input", () => { person = who.value; });
        card.append(h("label", { class: "gtd-field" }, h("span", { class: "gtd-label", text: "Waiting for" }), who));
      } else {
        const chips = h("div", { class: "gtd-chips" });
        s.contexts.slice(0, 9).forEach((c, i) => {
          const on = contexts.has(c.toLowerCase());
          chips.append(h("button", {
            class: `gtd-filter${on ? " on" : ""}`, type: "button",
            onclick: () => { toggleContext(i); },
          }, kbd(String(i + 1)), c));
        });
        card.append(h("div", { class: "gtd-field" }, h("span", { class: "gtd-label", text: "Context" }), chips));
      }
      const pName = project ? ("path" in project ? project.title : `${project.create} (new)`) : "None";
      card.append(h("div", { class: "gtd-field" }, h("span", { class: "gtd-label", text: "Project" }),
        h("button", { class: "gtd-filter on", type: "button", onclick: () => void pickProject() }, kbd("P"), pName)));
      const due = h("input", { class: "gtd-input gtd-input-narrow", type: "text", id: "gtd-due", value: dueText, placeholder: "tomorrow, +3d, fri, 2026-12-01" }) as HTMLInputElement;
      due.addEventListener("input", () => { dueText = due.value; });
      const quick = (label: string, v: string) => h("button", { class: "gtd-link", type: "button", text: label, onclick: () => { dueText = v; due.value = v; } });
      card.append(h("div", { class: "gtd-field" }, h("span", { class: "gtd-label" }, "Due ", kbd("U")),
        h("div", { class: "gtd-inline" }, due, quick("today", "today"), quick("tomorrow", "tomorrow"), quick("+1w", addDays(today, 7)))));
      card.append(h("div", { class: "gtd-actions" },
        h("button", { class: "gtd-btn gtd-btn-primary", type: "button", onclick: () => void commit() }, mode === "delegate" ? "Delegate " : "Add ", kbd("Enter")),
        h("button", { class: "gtd-btn", type: "button", onclick: () => go("act") }, "Back ", kbd("Esc"))));
    }
    card.append(h("p", { class: "gtd-hint", text: `${items.length - 1 > 0 ? `${items.length - 1} more after this. ` : ""}Keys work anywhere in this view.` }));
    if (!root.contains(document.activeElement)) focusRoot();
  }

  function toggleContext(i: number) {
    const c = settingsOf(app).contexts[i]?.toLowerCase();
    if (!c) return;
    if (contexts.has(c)) contexts.delete(c); else contexts = new Set([c]);
    render();
  }

  root.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement;
    const inField = target instanceof HTMLInputElement;
    if (inField) {
      if (e.key === "Enter" && stage === "details") { e.preventDefault(); void commit(); }
      else if (e.key === "Escape") { e.preventDefault(); target.blur(); focusRoot(); }
      return;
    }
    if (target instanceof HTMLButtonElement && (e.key === "Enter" || e.key === " ")) return; // let the focused button act
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const hit = (fn: () => void) => { e.preventDefault(); fn(); };
    if (!current()) return;
    if (stage === "triage") { if (k === "y") hit(() => go("act")); else if (k === "n") hit(() => go("reject")); else if (k === "k") hit(skip); }
    else if (stage === "reject") {
      if (k === "t") hit(() => void doTrash()); else if (k === "s") hit(() => void doSomeday());
      else if (k === "r") hit(() => void doReference()); else if (k === "Escape") hit(() => go("triage"));
    } else if (stage === "act") {
      if (k === "d") hit(() => void doDoNow()); else if (k === "w") hit(() => enterDetails("delegate"));
      else if (k === "f") hit(() => enterDetails("defer")); else if (k === "Escape") hit(() => go("triage"));
    } else {
      if (/^[1-9]$/.test(k) && mode === "defer") hit(() => toggleContext(Number(k) - 1));
      else if (k === "p") hit(() => void pickProject());
      else if (k === "u") hit(() => root.querySelector<HTMLInputElement>("#gtd-due")?.focus());
      else if (k === "e") hit(() => root.querySelector<HTMLInputElement>("#gtd-title")?.focus());
      else if (k === "w" && mode === "delegate") hit(() => root.querySelector<HTMLInputElement>("#gtd-person")?.focus());
      else if (k === "Enter") hit(() => void commit());
      else if (k === "Escape") hit(() => go("act"));
    }
  });

  render();
  focusRoot();
  const off = onVaultChange(app, () => { if (!busy) refreshFromIndex(); });
  return { destroy: off };
}
