// Built-in plugins, loaded in this order. Each one uses only the public plugin API (plugin-api.ts).
import type { StarbloomPlugin } from "./plugin-api.ts";
import { graphPlugin } from "./views/graph.ts";
import { queryPlugin } from "./views/query-view.ts";
import { threadPlugin } from "./views/thread.ts";
import { clustersPlugin } from "./views/clusters.ts";
import { gtdPlugin } from "../plugins/gtd/index.ts";

export const builtinPlugins: StarbloomPlugin[] = [graphPlugin, queryPlugin, threadPlugin, clustersPlugin, gtdPlugin];
