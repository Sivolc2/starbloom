// The GTD dashboard view: inbox, next actions by context, waiting for, projects, someday, due.
import type { StarbloomApp, ViewHandle } from "../../client/plugin-api.ts";
import type { GtdModel, GtdProject } from "./model.ts";
import { h, modelOf, onVaultChange, taskRow, chip, shortDate, settingsOf, reportError } from "./ui.ts";
import { addProjectAction, capture, clearCompleted, promptCapture } from "./actions.ts";

export function mountDashboard(el: HTMLElement, state: Record<string, unknown>, app: StarbloomApp): ViewHandle {
  let context = typeof state.context === "string" ? state.context : "";
  const root = h("div", { class: "gtd gtd-dash" });
  el.append(root);

  function section(title: string, count: number | string, ...kids: (Node | null | false)[]) {
    return h("section", { class: "gtd-section" },
      h("h3", { class: "gtd-label" }, title, h("span", { class: "gtd-count", text: String(count) })), ...kids.filter((k): k is Node => !!k));
  }
  const empty = (msg: string) => h("p", { class: "gtd-empty", text: msg });

  function projectRow(p: GtdProject, today: string) {
    const row = h("div", { class: `gtd-row gtd-project${p.stalled ? " gtd-stalled" : ""}` });
    const name = h("button", { class: "gtd-text", type: "button", text: p.title });
    name.addEventListener("click", () => { void app.workspace.openNote(p.path); });
    const meta = h("span", { class: "gtd-meta" });
    if (p.stalled) meta.append(chip("stalled: no next action", "gtd-chip-late"));
    else if (p.status !== "active") meta.append(chip(`status: ${p.statusText}`, "gtd-chip-ctx"));
    else if (p.status === "active") { meta.append(chip(`${p.nextCount} next`)); if (p.waitingCount) meta.append(chip(`${p.waitingCount} waiting`)); }
    if (p.due) meta.append(chip(shortDate(p.due), p.overdue ? "gtd-chip-late" : p.due === today ? "gtd-chip-today" : ""));
    row.append(name, meta);
    if (p.status === "active") {
      const add = h("button", { class: "gtd-link", type: "button", text: "+ action", title: "Add a next action to this project" });
      add.addEventListener("click", async () => {
        const text = await app.ui.prompt({ title: `Next action for ${p.title}`, placeholder: "e.g. Draft chapter 1 @computer" });
        if (!text?.trim()) return;
        try { await addProjectAction(app, p.path, text); } catch (e) { reportError(app, e); }
      });
      row.append(add);
    }
    return row;
  }

  function render() {
    const m: GtdModel = modelOf(app);
    const s = settingsOf(app);
    const scroll = el.scrollTop;
    root.textContent = "";
    const opts = { today: m.today };

    const head = h("header", { class: "gtd-head" },
      h("h2", { class: "gtd-title", text: "Getting Things Done" }),
      h("span", { class: "gtd-spacer" }),
      h("button", { class: "gtd-btn", type: "button", text: "Capture", onclick: () => void promptCapture(app) }),
      h("button", { class: "gtd-btn", type: "button", text: "Weekly review", onclick: () => app.workspace.openView("gtd-review") }),
    );
    root.append(head);

    // Inbox
    const inboxCard = h("div", { class: `gtd-inbox${m.inbox.length ? "" : " gtd-zero"}` },
      h("span", { class: "gtd-big", text: String(m.inbox.length) }),
      h("span", { class: "gtd-inbox-label", text: m.inbox.length ? (m.inbox.length === 1 ? "item in your inbox" : "items in your inbox") : "Inbox zero" }),
      h("span", { class: "gtd-spacer" }),
      m.inboxDone.length ? h("button", {
        class: "gtd-btn", type: "button", text: `Clear completed (${m.inboxDone.length})`,
        title: `Move the ticked items out of ${s.inbox} into ${s.doneFile}, under today's date`,
        onclick: async (ev: Event) => {
          const b = ev.currentTarget as HTMLButtonElement; b.disabled = true;
          const r = await clearCompleted(app, m.inboxDone);
          if (r.failed) app.ui.notify(`Moved ${r.moved}, ${r.failed} failed${r.firstError ? ": " + r.firstError : ""}`, "error");
          else app.ui.notify(`Moved ${r.moved} completed item${r.moved === 1 ? "" : "s"} to ${s.doneFile}`, "success");
          render();
        },
      }) : null,
      m.inbox.length ? h("button", { class: "gtd-btn gtd-btn-primary", type: "button", text: "Process", onclick: () => app.workspace.openView("gtd-process") }) : null,
    );
    const quick = h("input", { class: "gtd-input", type: "text", placeholder: `Capture to ${s.inbox}, then Enter (separate several with " ;; ")` }) as HTMLInputElement;
    quick.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter" || !quick.value.trim()) return;
      const v = quick.value; quick.value = "";
      try { const n = await capture(app, v); if (n > 1) app.ui.notify(`Captured ${n} items`, "success"); } catch (err) { reportError(app, err); quick.value = v; }
    });
    root.append(h("section", { class: "gtd-section" }, inboxCard, quick));

    // Next actions with context chips
    const chips = h("div", { class: "gtd-chips" });
    const mkChip = (value: string, label: string, n: number) => {
      const b = h("button", { class: `gtd-filter${context === value ? " on" : ""}`, type: "button", text: n ? `${label} ${n}` : label });
      b.addEventListener("click", () => { context = value; render(); });
      return b;
    };
    chips.append(mkChip("", "All", m.next.length));
    for (const c of m.contexts) chips.append(mkChip(c, c, m.next.filter((t) => t.contexts.includes(c)).length));
    const nextBody = h("div", { class: "gtd-groups" });
    const shown = context ? m.next.filter((t) => t.contexts.includes(context)) : m.next;
    if (context) nextBody.append(h("div", { class: "gtd-group" }, ...shown.map((t) => taskRow(app, t, opts))));
    else for (const g of m.nextByContext) {
      nextBody.append(h("div", { class: "gtd-group" },
        h("div", { class: "gtd-sublabel", text: g.context || "No context" }),
        ...g.tasks.map((t) => taskRow(app, t, opts))));
    }
    const nextShown = shown.length;
    root.append(section("Next actions", nextShown, chips, nextShown ? nextBody : empty("Nothing here. Add a @context to a task, or process your inbox.")));

    // Due
    const dueAll = [...m.due.overdue, ...m.due.today, ...m.due.soon];
    const dueBody = h("div", {});
    const dueGroup = (label: string, ts: typeof dueAll) => ts.length
      ? dueBody.append(h("div", { class: "gtd-group" }, h("div", { class: "gtd-sublabel", text: label }), ...ts.map((t) => taskRow(app, t, opts)))) : null;
    dueGroup("Overdue", m.due.overdue); dueGroup("Today", m.due.today); dueGroup("Next 7 days", m.due.soon);
    root.append(section("Due", dueAll.length, dueAll.length ? dueBody : empty("Nothing due this week.")));

    // Waiting
    root.append(section("Waiting for", m.waiting.length, m.waiting.length
      ? h("div", {}, ...m.waiting.map((t) => taskRow(app, t, opts))) : empty("You are not waiting on anyone.")));

    // Projects
    const live = m.projects.filter((p) => p.status === "active");
    const stalled = live.filter((p) => p.stalled).length;
    root.append(section("Projects", stalled ? `${live.length}, ${stalled} stalled` : live.length, live.length
      ? h("div", {}, ...live.map((p) => projectRow(p, m.today))) : empty("No active projects. A project is a note with type: project.")));

    // Someday
    const sd = m.someday.length + m.somedayProjects.length;
    root.append(section("Someday / maybe", sd, sd
      ? h("div", {}, ...m.somedayProjects.map((p) => projectRow(p, m.today)), ...m.someday.map((t) => taskRow(app, t, { ...opts, note: true })))
      : empty("Park ideas here with #someday.")));

    el.scrollTop = scroll;
  }

  render();
  const off = onVaultChange(app, render);
  return { destroy: off, update: (st) => { if (typeof st.context === "string") { context = st.context; render(); } } };
}
