// Weekly review: a guided checklist (Get clear, Get current, Get creative) that ends in a dated review note.
import type { StarbloomApp, ViewHandle } from "../../client/plugin-api.ts";
import { buildReviewNote, splitCapture, type GtdModel, type GtdProject } from "./model.ts";
import { h, liveRegion, modelOf, onVaultChange, reportError, settingsOf, taskRow, taskSig, chip, shortDate } from "./ui.ts";
import { addProjectAction, capture } from "./actions.ts";

export function mountReview(el: HTMLElement, _state: Record<string, unknown>, app: StarbloomApp): ViewHandle {
  const root = h("div", { class: "gtd gtd-review" });
  el.append(root);

  const start = modelOf(app);
  const captured: string[] = [];
  const touched: { project: string; action: string }[] = [];
  const inboxStart = start.inbox.length;
  let model: GtdModel = start;

  const step = (title: string, hint: string, ...body: (Node | null)[]) => {
    const box = h("input", { type: "checkbox", class: "gtd-check", "aria-label": title });
    const wrap = h("section", { class: "gtd-step" },
      h("div", { class: "gtd-step-head" }, box, h("div", {}, h("div", { class: "gtd-step-title", text: title }), h("div", { class: "gtd-hint", text: hint }))),
      ...body);
    box.addEventListener("change", () => wrap.classList.toggle("gtd-step-ok", box.checked));
    return { wrap, box };
  };
  const phase = (t: string) => h("h3", { class: "gtd-label gtd-phase", text: t });

  // --- Get clear
  const loose = step("Collect loose papers and materials", "Gather anything physical or digital that is still lying around into the inbox.");
  const inboxCount = h("span", { class: "gtd-big gtd-big-sm", text: String(model.inbox.length) });
  const inboxStep = step("Process your inbox to zero", "Clarify every item: trash it, park it, or turn it into a next action.",
    h("div", { class: "gtd-inline" }, inboxCount, h("span", { class: "gtd-hint", text: "in the inbox now" }), h("span", { class: "gtd-spacer" }),
      h("button", { class: "gtd-btn gtd-btn-primary", type: "button", text: "Process inbox", onclick: () => app.workspace.openView("gtd-process") })));
  const dump = h("input", { class: "gtd-input", type: "text", placeholder: "Anything on your mind? Type it, press Enter" }) as HTMLInputElement;
  const dumped = h("ul", { class: "gtd-dumped" });
  dump.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" || !dump.value.trim()) return;
    const v = dump.value.trim(); dump.value = "";
    try { await capture(app, v); for (const one of splitCapture(v)) { captured.push(one); dumped.append(h("li", { text: one })); } } catch (err) { reportError(app, err); dump.value = v; }
  });
  const head = step("Empty your head", "Get every open loop out of your mind and into the inbox. Each one goes straight to your inbox.", dump, dumped);

  // --- Get current
  const nextHost = h("div", {});
  const nextStep = step("Review next actions", "Mark off what is done, delete what is stale, and check each one is still the right next step.", nextHost);
  const past = step("Review past calendar", "Look back a couple of weeks for follow-ups, thank-yous and loose ends.",
    h("button", { class: "gtd-link", type: "button", text: "Open today's daily note", onclick: () => void app.workspace.openDaily() }));
  const upcoming = step("Review upcoming calendar", "Look ahead a few weeks for things to prepare. Capture anything missing.");
  const waitHost = h("div", {});
  const waitStep = step("Review waiting for", "Anything to chase? Anything that arrived and can be ticked off?", waitHost);
  const projHost = h("div", {});
  const projStep = step("Review projects", "Every active project needs a next action. Stalled projects are marked below: add one right here.", projHost);
  const sdHost = h("div", {});
  const sdStep = step("Review someday / maybe", "Promote anything you now want to do, drop what no longer excites you.", sdHost);

  // --- Get creative
  const ideas = h("textarea", { class: "gtd-input gtd-textarea", rows: "3", placeholder: "New ideas, projects, things to try" }) as HTMLTextAreaElement;
  const creative = step("Be creative", "What would be wonderful to do or try? Note it here, or capture anything actionable.", ideas);
  const notes = h("textarea", { class: "gtd-input gtd-textarea", rows: "3", placeholder: "Notes for this review" }) as HTMLTextAreaElement;

  const finish = h("button", { class: "gtd-btn gtd-btn-primary", type: "button", text: "Finish review" });
  finish.addEventListener("click", async () => {
    finish.disabled = true;
    const s = settingsOf(app);
    const m = modelOf(app);
    const stalled = m.projects.filter((p) => p.stalled).map((p) => p.title);
    const note = buildReviewNote({
      date: m.today, inboxStart, inboxEnd: m.inbox.length, next: m.next.length, waiting: m.waiting.length, someday: m.someday.length + m.somedayProjects.length,
      projectsActive: m.projects.filter((p) => p.status === "active").length, stalled, captured, touched, ideas: ideas.value, notes: notes.value,
    });
    const path = `${s.reviewFolder.replace(/\/+$/, "")}/${m.today}.md`;
    try {
      if (app.index.files.has(path)) await app.api.append(path, `\n\n${note.replace(/^---[\s\S]*?---\n/, "")}`);
      else await app.api.create(path, note);
      app.ui.notify(`Review saved to ${path}`, "success");
      await app.workspace.openNote(path);
    } catch (e) {
      try { await app.api.append(path, note); app.ui.notify(`Review saved to ${path}`, "success"); } catch { reportError(app, e); }
      finish.disabled = false;
    }
  });

  root.append(
    h("header", { class: "gtd-head" }, h("h2", { class: "gtd-title", text: "Weekly review" }), h("span", { class: "gtd-spacer" }),
      h("button", { class: "gtd-btn", type: "button", text: "Dashboard", onclick: () => app.workspace.openView("gtd") })),
    phase("1 · Get clear"), loose.wrap, inboxStep.wrap, head.wrap,
    phase("2 · Get current"), nextStep.wrap, past.wrap, upcoming.wrap, waitStep.wrap, projStep.wrap, sdStep.wrap,
    phase("3 · Get creative"), creative.wrap,
    h("section", { class: "gtd-step" }, h("div", { class: "gtd-step-title", text: "Review notes" }), notes),
    h("div", { class: "gtd-actions" }, finish, h("span", { class: "gtd-hint", text: `Writes ${settingsOf(app).reviewFolder}/${model.today}.md` })),
  );

  // --- live regions
  const onDone = () => undefined;
  const rowOpts = () => ({ today: model.today, onDone });
  const stalledInput = (p: GtdProject) => {
    const s = settingsOf(app);
    const input = h("input", { class: "gtd-input", type: "text", placeholder: "Next action…", "aria-label": `Next action for ${p.title}` }) as HTMLInputElement;
    const ctx = h("select", { class: "gtd-select", "aria-label": "Context" }, h("option", { value: "", text: "no context" }),
      ...s.contexts.map((c) => h("option", { value: c, text: c }))) as HTMLSelectElement;
    const add = async () => {
      if (!input.value.trim()) return;
      const text = input.value;
      try {
        const line = await addProjectAction(app, p.path, text, ctx.value || undefined);
        touched.push({ project: p.title, action: line.replace(/^- \[ \] /, "") });
        input.value = "";
      } catch (e) { reportError(app, e); }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") void add(); });
    return h("div", { class: "gtd-inline gtd-add-action" }, input, ctx, h("button", { class: "gtd-btn", type: "button", text: "Add", onclick: () => void add() }));
  };

  const regions = [
    () => { inboxCount.textContent = String(model.inbox.length); inboxStep.wrap.classList.toggle("gtd-step-zero", model.inbox.length === 0); },
    liveRegion(nextHost, () => taskSig(model.next), (host) => {
      host.append(model.next.length ? h("div", {}, ...model.next.map((t) => taskRow(app, t, rowOpts()))) : h("p", { class: "gtd-empty", text: "No next actions yet." }));
    }),
    liveRegion(waitHost, () => taskSig(model.waiting), (host) => {
      host.append(model.waiting.length ? h("div", {}, ...model.waiting.map((t) => taskRow(app, t, rowOpts()))) : h("p", { class: "gtd-empty", text: "Not waiting on anyone." }));
    }),
    liveRegion(projHost, () => model.projects.map((p) => `${p.path}|${p.status}|${p.nextCount}|${p.waitingCount}`).join("\n"), (host) => {
      const active = model.projects.filter((p) => p.status === "active");
      if (!active.length) host.append(h("p", { class: "gtd-empty", text: "No active projects." }));
      for (const p of active) {
        const row = h("div", { class: `gtd-project-block${p.stalled ? " gtd-stalled" : ""}` });
        const name = h("button", { class: "gtd-text", type: "button", text: p.title, onclick: () => void app.workspace.openNote(p.path) });
        row.append(h("div", { class: "gtd-row gtd-project" }, name, h("span", { class: "gtd-meta" },
          p.stalled ? chip("stalled: no next action", "gtd-chip-late") : chip(`${p.nextCount} next`),
          p.due ? chip(shortDate(p.due), p.overdue ? "gtd-chip-late" : "") : null)));
        if (p.stalled) row.append(stalledInput(p));
        host.append(row);
      }
    }),
    liveRegion(sdHost, () => taskSig(model.someday) + "|" + model.somedayProjects.map((p) => p.path).join(","), (host) => {
      const any = model.someday.length + model.somedayProjects.length;
      if (!any) host.append(h("p", { class: "gtd-empty", text: "Nothing parked." }));
      for (const p of model.somedayProjects) host.append(h("div", { class: "gtd-row" }, h("button", { class: "gtd-text", type: "button", text: p.title, onclick: () => void app.workspace.openNote(p.path) }), h("span", { class: "gtd-meta" }, chip(`project · ${p.statusText}`))));
      for (const t of model.someday) host.append(taskRow(app, t, { ...rowOpts(), note: true }));
    }),
  ];
  const refresh = () => { model = modelOf(app); for (const r of regions) r(); };
  refresh();
  const off = onVaultChange(app, refresh);
  return { destroy: off };
}
