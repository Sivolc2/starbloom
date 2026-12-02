// Getting Things Done as a Starbloom plugin. Built on the public StarbloomApp api only; see README.md for the conventions.
import type { StarbloomPlugin } from "../../client/plugin-api.ts";
import { mountDashboard } from "./dashboard.ts";
import { mountProcess } from "./process.ts";
import { mountReview } from "./review.ts";
import { gtdCodeBlock, nextActionsPanel } from "./embed.ts";
import { promptCapture } from "./actions.ts";
import "./gtd.css";

export const gtdPlugin: StarbloomPlugin = {
  id: "gtd",
  name: "Getting Things Done",
  description: "Capture, clarify, organise, review and do: inbox processing, next actions by context, waiting for, projects, weekly review.",
  load(app) {
    app.registerView({ type: "gtd", title: () => "GTD", icon: "☑", mount: mountDashboard });
    app.registerView({ type: "gtd-process", title: () => "Process inbox", icon: "⇥", mount: mountProcess });
    app.registerView({ type: "gtd-review", title: () => "Weekly review", icon: "↻", mount: mountReview });

    app.registerCommand({ id: "gtd-capture", name: "GTD: Capture to inbox", hotkey: "Mod-Shift-i", run: promptCapture });
    app.registerCommand({ id: "gtd-dashboard", name: "GTD: Open dashboard", hotkey: "Mod-Alt-g", run: (a) => a.workspace.openView("gtd") });
    app.registerCommand({ id: "gtd-process", name: "GTD: Process inbox", run: (a) => a.workspace.openView("gtd-process") });
    app.registerCommand({ id: "gtd-review", name: "GTD: Weekly review", run: (a) => a.workspace.openView("gtd-review") });

    app.registerCodeBlock("gtd", gtdCodeBlock);
    app.registerPanel(nextActionsPanel);
  },
};
