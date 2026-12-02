// ```gtd code block and the "Next actions" right panel.
import type { StarbloomApp, CodeBlockRenderer, PanelSpec } from "../../client/plugin-api.ts";
import { filterTasks, parseQuerySource, tasksForList, type GtdModel, type GtdTask } from "./model.ts";
import { chip, h, modelOf, onVaultChange, shortDate, taskRow } from "./ui.ts";

function renderProjects(app: StarbloomApp, m: GtdModel, host: HTMLElement) {
  if (!m.projects.length) host.append(h("p", { class: "gtd-empty", text: "No projects." }));
  for (const p of m.projects.filter((x) => x.status !== "done")) {
    host.append(h("div", { class: `gtd-row gtd-project${p.stalled ? " gtd-stalled" : ""}` },
      h("button", { class: "gtd-text", type: "button", text: p.title, onclick: () => void app.workspace.openNote(p.path) }),
      h("span", { class: "gtd-meta" },
        p.status === "someday" ? chip(`someday · ${p.statusText}`) : p.stalled ? chip("stalled", "gtd-chip-late") : chip(`${p.nextCount} next`),
        p.due ? chip(shortDate(p.due), p.overdue ? "gtd-chip-late" : "") : null)));
  }
}

export const gtdCodeBlock: CodeBlockRenderer = (source, el, ctx) => {
  const app = ctx.app;
  const { query, error } = parseQuerySource(source);
  const root = h("div", { class: "gtd gtd-embed" });
  el.append(root);
  if (error) { root.append(h("p", { class: "gtd-empty", text: error })); return; }

  const render = () => {
    const m = modelOf(app);
    root.textContent = "";
    root.append(h("div", { class: "gtd-label", text: [query.list, query.context, query.project && `[[${query.project}]]`].filter(Boolean).join(" · ") }));
    if (query.list === "projects") { renderProjects(app, m, root); return; }
    let projectPath: string | undefined;
    if (query.project) {
      projectPath = app.index.resolve(query.project, ctx.path) ?? undefined;
      if (!projectPath) { root.append(h("p", { class: "gtd-empty", text: `Project "${query.project}" not found.` })); return; }
    }
    const tasks = filterTasks(tasksForList(m, query.list), { context: query.context, project: projectPath });
    if (!tasks.length) root.append(h("p", { class: "gtd-empty", text: "Nothing here." }));
    for (const t of tasks) root.append(taskRow(app, t, { today: m.today, project: !projectPath, note: query.list === "someday" }));
  };
  render();
  return { destroy: onVaultChange(app, render) };
};

export const nextActionsPanel: PanelSpec = {
  id: "gtd-next",
  title: "Next actions",
  side: "right",
  icon: "☑",
  mount(el, app) {
    const root = h("div", { class: "gtd gtd-panel" });
    el.append(root);
    let active: string | null = app.workspace.activePath();
    const render = () => {
      const m = modelOf(app);
      root.textContent = "";
      const project = active ? m.projects.find((p) => p.path === active) : undefined;
      const opts = { today: m.today, project: false };
      if (project) {
        const tasks: GtdTask[] = [...m.next, ...m.waiting].filter((t) => t.project === project.path);
        root.append(h("div", { class: "gtd-label", text: project.title }));
        if (project.status !== "active") root.append(h("p", { class: "gtd-empty", text: project.status === "someday" ? `Parked (status: ${project.statusText}): its actions are not active. It is listed under Someday / maybe.` : `This project is ${project.statusText}.` }));
        else if (project.stalled) root.append(h("p", { class: "gtd-empty gtd-stalled-note", text: "Stalled: this project has no next action." }));
        else if (!tasks.length) root.append(h("p", { class: "gtd-empty", text: "No open actions." }));
        for (const t of tasks) root.append(taskRow(app, t, opts));
        return;
      }
      root.append(h("div", { class: "gtd-label", text: "All contexts" }));
      if (!m.next.length) root.append(h("p", { class: "gtd-empty", text: "No next actions." }));
      for (const g of m.nextByContext) {
        root.append(h("div", { class: "gtd-sublabel", text: g.context || "No context" }), ...g.tasks.map((t) => taskRow(app, t, { today: m.today })));
      }
    };
    render();
    const off = onVaultChange(app, render);
    return { destroy: off, refresh(path) { active = path; render(); } };
  },
};
