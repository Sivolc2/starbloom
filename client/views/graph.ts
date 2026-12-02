// Graph view: canvas + d3-force. Global graph, local graph (centre + depth), ```graph embeds, "Local graph" panel.
import { forceSimulation, forceLink, forceManyBody, forceX, forceY, forceCollide } from "d3-force";
import type { Simulation, SimulationNodeDatum, SimulationLinkDatum } from "d3-force";
import type { StarbloomApp, StarbloomPlugin, ViewHandle, Disposable } from "../plugin-api.ts";
import type { GraphNode, GraphEdge } from "../../core/vault-index.ts";
import {
  type GraphState, type ColorGroup, adjacency, radiusFor, SpatialIndex, parseGraphBlock,
} from "./graph-core.ts";
import { makeMatcher, matchingPaths } from "./graph-filter.ts";
import "./graph.css";

interface SimNode extends SimulationNodeDatum, GraphNode { r: number; color?: string }
interface SimLink extends SimulationLinkDatum<SimNode> { kind: GraphEdge["kind"]; relation?: string }

interface ForceSettings { center: number; repel: number; linkDistance: number; linkStrength: number; [k: string]: unknown }
const FORCE_DEFAULTS: ForceSettings = { center: 0.06, repel: 90, linkDistance: 40, linkStrength: 0.5 };

interface MountOpts { embedded?: boolean; height?: number; sourcePath?: string; compact?: boolean }

const cssVar = (el: HTMLElement, name: string) => getComputedStyle(el).getPropertyValue(name).trim() || "#888";

export function mountGraph(host: HTMLElement, initial: GraphState, app: StarbloomApp, opts: MountOpts = {}): ViewHandle {
  let state: GraphState = { showOrphans: true, ...initial };
  const forces: ForceSettings = opts.embedded ? { ...FORCE_DEFAULTS } : app.settings("graph", FORCE_DEFAULTS);
  const root = document.createElement("div");
  root.className = "cg-graph" + (opts.embedded ? " cg-embed" : "");
  if (opts.height) root.style.height = opts.height + "px";
  const canvas = document.createElement("canvas");
  const tip = document.createElement("div"); tip.className = "cg-tip"; tip.hidden = true;
  const count = document.createElement("div"); count.className = "cg-count";
  const empty = document.createElement("div"); empty.className = "cg-empty"; empty.hidden = true; empty.textContent = "Nothing to show";
  root.append(canvas, tip, count, empty);
  host.appendChild(root);
  const ctx = canvas.getContext("2d")!;

  let nodes: SimNode[] = [];
  let links: SimLink[] = [];
  let relLinks: SimLink[] = [];
  let adj = new Map<string, Set<string>>();
  let byId = new Map<string, SimNode>();
  let sim: Simulation<SimNode, SimLink> | null = null;
  const spatial = new SpatialIndex<SimNode>(40);
  let spatialDirty = true;
  const pos = new Map<string, { x: number; y: number }>();
  let tx = 0, ty = 0, k = 1;
  let userMoved = false;
  let hover: SimNode | null = null, hoverEdge: SimLink | null = null;
  let activePath = app.workspace.activePath();
  let signature = "";
  let raf = 0;
  let colors = { ink: "", ink2: "", muted: "", rule: "", accent: "", link: "", unresolved: "", bg: "" };
  let destroyed = false;

  // ---- data ----
  function resolveCenter(): string | undefined {
    let c = state.center;
    if (!c) return undefined;
    if (c === "this") return opts.sourcePath ?? app.workspace.activePath() ?? undefined;
    if (app.index.notes.has(c)) return c;
    return app.index.resolve(c, opts.sourcePath ?? "") ?? c;
  }

  function rebuild(force = false) {
    if (destroyed) return;
    const center = resolveCenter();
    const include = state.query?.trim() ? matchingPaths(state.query, app.index) : undefined;
    const g = app.index.graph({
      include, center, depth: state.depth ?? 2,
      showTags: !!state.showTags, showAttachments: !!state.showAttachments,
      showUnresolved: !!state.showUnresolved, showOrphans: state.showOrphans !== false,
    });
    // colour groups: first match wins
    const colorOf = new Map<string, string>();
    for (const grp of state.colorGroups ?? []) {
      const m = makeMatcher(grp.query, app.index);
      for (const n of app.index.notes.values()) if (!colorOf.has(n.path) && m(n)) colorOf.set(n.path, grp.color);
    }
    const sig = g.nodes.map((n) => n.id).sort().join("|") + "#" + g.edges.length + "#" + (center ?? "");
    const changed = sig !== signature;
    signature = sig;

    for (const n of nodes) if (n.x != null && n.y != null) pos.set(n.id, { x: n.x, y: n.y });
    const nextNodes: SimNode[] = g.nodes.map((n) => {
      const sn: SimNode = { ...n, r: radiusFor(n.degree), color: colorOf.get(n.id) };
      const p = pos.get(n.id);
      if (p) { sn.x = p.x; sn.y = p.y; }
      return sn;
    });
    const nextById = new Map(nextNodes.map((n) => [n.id, n]));
    // place new nodes near a neighbour already positioned
    for (const e of g.edges) {
      const a = nextById.get(e.source)!, b = nextById.get(e.target)!;
      if (a.x == null && b.x != null) { a.x = b.x + (Math.random() - .5) * 20; a.y = b.y! + (Math.random() - .5) * 20; }
      if (b.x == null && a.x != null) { b.x = a.x + (Math.random() - .5) * 20; b.y = a.y! + (Math.random() - .5) * 20; }
    }
    nodes = nextNodes; byId = nextById;
    links = g.edges.map((e) => ({ source: e.source, target: e.target, kind: e.kind, relation: e.relation }));
    adj = adjacency(g.edges);
    count.textContent = `${nodes.length} nodes · ${links.length} links`;
    empty.hidden = nodes.length > 0;
    hover = null; hoverEdge = null; tip.hidden = true;

    sim?.stop();
    sim = forceSimulation<SimNode>(nodes)
      .alphaDecay(0.035).velocityDecay(0.35)
      .force("link", forceLink<SimNode, SimLink>(links).id((d) => d.id).distance(forces.linkDistance).strength(forces.linkStrength))
      .force("charge", forceManyBody<SimNode>().strength(-forces.repel).distanceMax(450).theta(0.9))
      .force("x", forceX<SimNode>(0).strength(forces.center))
      .force("y", forceY<SimNode>(0).strength(forces.center))
      .force("collide", forceCollide<SimNode>((d) => d.r + 2))
      .on("tick", () => { spatialDirty = true; requestDraw(); })
      .on("end", () => { if (!userMoved) fit(); requestDraw(); });
    // After forceLink resolved ids, the link endpoints are node objects.
    relLinks = links.filter((l) => l.kind === "relation");
    if (!changed && !force) sim.alpha(0.05); // same shape: barely reheat
    else if (pos.size && !force) sim.alpha(0.4);
    else {
      sim.alpha(1);
      if (nodes.length > 150) { sim.stop(); for (let i = 0; i < Math.min(120, 30 + nodes.length / 20); i++) sim.tick(); sim.restart(); }
    }
    if (changed && !userMoved) fit();
    spatialDirty = true;
    requestDraw();
  }

  // ---- view transform ----
  function size() { return { w: canvas.clientWidth || 300, h: canvas.clientHeight || 200 }; }
  function fit() {
    const { w, h } = size();
    if (!nodes.length || nodes.some((n) => n.x == null)) { tx = w / 2; ty = h / 2; k = 1; return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) { x0 = Math.min(x0, n.x!); x1 = Math.max(x1, n.x!); y0 = Math.min(y0, n.y!); y1 = Math.max(y1, n.y!); }
    const pad = 40;
    k = Math.max(0.1, Math.min(2.2, Math.min((w - pad * 2) / Math.max(1, x1 - x0), (h - pad * 2) / Math.max(1, y1 - y0))));
    tx = w / 2 - ((x0 + x1) / 2) * k; ty = h / 2 - ((y0 + y1) / 2) * k;
  }
  const toWorld = (px: number, py: number) => ({ x: (px - tx) / k, y: (py - ty) / k });

  // ---- drawing ----
  function requestDraw() { if (!raf && !destroyed) raf = requestAnimationFrame(draw); }

  function nodeColor(n: SimNode): string {
    if (n.color) return n.color;
    if (n.kind === "tag") return colors.link;
    if (n.kind === "unresolved") return colors.unresolved;
    if (n.kind === "attachment") return colors.muted;
    return colors.ink2;
  }

  function draw() {
    raf = 0;
    if (destroyed) return;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = size();
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    colors = {
      ink: cssVar(root, "--ink"), ink2: cssVar(root, "--ink-2"), muted: cssVar(root, "--muted"), rule: cssVar(root, "--rule"),
      accent: cssVar(root, "--accent"), link: cssVar(root, "--link"), unresolved: cssVar(root, "--unresolved"), bg: cssVar(root, "--bg"),
    };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);
    const vx0 = -tx / k - 30, vy0 = -ty / k - 30, vx1 = (w - tx) / k + 30, vy1 = (h - ty) / k + 30;
    const hood = hover ? adj.get(hover.id) : undefined;
    const centerId = resolveCenter();
    const dim = !!hover;
    const inHood = (id: string) => !hover || id === hover.id || !!hood?.has(id);

    // edges: normal, then relation (dashed), faded unless touching hover
    const drawEdges = (dashed: boolean, faded: boolean) => {
      ctx.beginPath();
      for (const l of links) {
        if ((l.kind === "relation") !== dashed) continue;
        const a = l.source as SimNode, b = l.target as SimNode;
        if (typeof a !== "object" || a.x == null || b.x == null) continue;
        const touches = !hover || a === hover || b === hover;
        if (touches === faded) continue;
        if ((a.x < vx0 && b.x < vx0) || (a.x > vx1 && b.x > vx1) || (a.y! < vy0 && b.y! < vy0) || (a.y! > vy1 && b.y! > vy1)) continue;
        ctx.moveTo(a.x, a.y!); ctx.lineTo(b.x, b.y!);
      }
      ctx.setLineDash(dashed ? [5 / k, 3 / k] : []);
      ctx.lineWidth = (faded ? 1 : hover ? 1.6 : 1) / k;
      ctx.strokeStyle = faded ? colors.rule : hover ? colors.ink2 : colors.rule;
      ctx.globalAlpha = faded ? (dim ? 0.25 : 1) : 1;
      ctx.stroke();
    };
    if (dim) { drawEdges(false, true); drawEdges(true, true); }
    drawEdges(false, false); drawEdges(true, false);
    ctx.globalAlpha = 1; ctx.setLineDash([]);
    if (hoverEdge) {
      const a = hoverEdge.source as SimNode, b = hoverEdge.target as SimNode;
      ctx.beginPath(); ctx.moveTo(a.x!, a.y!); ctx.lineTo(b.x!, b.y!); ctx.strokeStyle = colors.accent; ctx.lineWidth = 1.8 / k; ctx.setLineDash([5 / k, 3 / k]); ctx.stroke(); ctx.setLineDash([]);
    }

    // nodes
    for (const n of nodes) {
      if (n.x == null || n.x < vx0 || n.x > vx1 || n.y! < vy0 || n.y! > vy1) continue;
      ctx.globalAlpha = inHood(n.id) ? 1 : 0.15;
      ctx.beginPath();
      const isActive = n.id === activePath || n.id === centerId;
      if (n.kind === "tag") { const r = n.r; ctx.rect(n.x - r * .8, n.y! - r * .8, r * 1.6, r * 1.6); }
      else ctx.arc(n.x, n.y!, n.r, 0, Math.PI * 2);
      ctx.fillStyle = isActive ? colors.accent : nodeColor(n);
      ctx.fill();
      if (n.kind === "unresolved") { ctx.strokeStyle = colors.unresolved; ctx.lineWidth = 1 / k; ctx.stroke(); }
      if (n === hover) { ctx.strokeStyle = colors.accent; ctx.lineWidth = 2 / k; ctx.stroke(); }
    }
    ctx.globalAlpha = 1;

    // labels
    const fs = 11 / k;
    ctx.font = `${fs}px ${cssVar(root, "--font-ui")}`;
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const labelAll = k >= 2.2, labelMajor = k >= 1.1;
    let drawn = 0;
    for (const n of nodes) {
      if (n.x == null || n.x < vx0 || n.x > vx1 || n.y! < vy0 || n.y! > vy1) continue;
      const related = !hover || inHood(n.id);
      const show = (hover && related) || n.id === activePath || n.id === centerId || labelAll || (labelMajor && n.degree >= 4) || (nodes.length <= 40 && k >= 0.7);
      if (!show) continue;
      if (++drawn > 400) break;
      ctx.globalAlpha = related ? 1 : 0.15;
      ctx.fillStyle = colors.ink;
      ctx.fillText(n.label.length > 40 ? n.label.slice(0, 39) + "…" : n.label, n.x, n.y! + n.r + 2 / k);
    }
    ctx.globalAlpha = 1;

    // relation names for hovered node / edge
    ctx.textBaseline = "middle";
    const relLabel = (l: SimLink) => {
      const a = l.source as SimNode, b = l.target as SimNode;
      if (!l.relation || a.x == null || b.x == null) return;
      const mx = (a.x + b.x) / 2, my = (a.y! + b.y!) / 2;
      const wtxt = ctx.measureText(l.relation).width;
      ctx.fillStyle = colors.bg; ctx.globalAlpha = 0.9; ctx.fillRect(mx - wtxt / 2 - 3 / k, my - fs * .7, wtxt + 6 / k, fs * 1.4);
      ctx.globalAlpha = 1; ctx.fillStyle = colors.accent; ctx.fillText(l.relation, mx, my);
    };
    if (hoverEdge) relLabel(hoverEdge);
    else if (hover) for (const l of relLinks) { if ((l.source as SimNode) === hover || (l.target as SimNode) === hover) relLabel(l); }
  }

  // ---- interaction ----
  function hit(px: number, py: number): SimNode | null {
    if (spatialDirty) { spatial.build(nodes); spatialDirty = false; }
    const w = toWorld(px, py);
    return spatial.find(w.x, w.y, (n) => n.r + 3 / k, 30 / Math.min(k, 1) + 20);
  }
  function edgeHit(px: number, py: number): SimLink | null {
    if (!relLinks.length) return null;
    const w = toWorld(px, py), tol = 5 / k;
    for (const l of relLinks) {
      const a = l.source as SimNode, b = l.target as SimNode;
      if (a.x == null || b.x == null) continue;
      const dx = b.x - a.x, dy = b.y! - a.y!, len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((w.x - a.x) * dx + (w.y - a.y!) * dy) / len2));
      if (Math.hypot(a.x + t * dx - w.x, a.y! + t * dy - w.y) < tol) return l;
    }
    return null;
  }

  let drag: { node: SimNode | null; sx: number; sy: number; moved: boolean; ox: number; oy: number } | null = null;
  const local = (e: PointerEvent | WheelEvent | MouseEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const p = local(e);
    const node = hit(p.x, p.y);
    drag = { node, sx: p.x, sy: p.y, moved: false, ox: tx, oy: ty };
    canvas.setPointerCapture(e.pointerId);
    if (!node) canvas.classList.add("cg-panning");
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = local(e);
    if (drag) {
      if (Math.hypot(p.x - drag.sx, p.y - drag.sy) > 3) drag.moved = true;
      if (drag.node && drag.moved) {
        const w = toWorld(p.x, p.y);
        drag.node.fx = w.x; drag.node.fy = w.y;
        sim?.alphaTarget(0.25).restart();
        userMoved = true;
      } else if (!drag.node && drag.moved) {
        tx = drag.ox + (p.x - drag.sx); ty = drag.oy + (p.y - drag.sy); userMoved = true; requestDraw();
      }
      return;
    }
    const n = hit(p.x, p.y);
    const ed = n ? null : edgeHit(p.x, p.y);
    if (n !== hover || ed !== hoverEdge) {
      hover = n; hoverEdge = ed;
      canvas.classList.toggle("cg-over", !!n);
      if (n) { tip.textContent = n.kind === "note" ? n.id.replace(/\.md$/i, "") : n.label; tip.hidden = false; }
      else if (ed) { tip.textContent = ed.relation ?? ""; tip.hidden = !ed.relation; }
      else tip.hidden = true;
      requestDraw();
    }
    if (!tip.hidden) { tip.style.left = Math.min(p.x + 12, size().w - 120) + "px"; tip.style.top = p.y + 14 + "px"; }
  });
  canvas.addEventListener("pointerleave", () => { if (!drag && (hover || hoverEdge)) { hover = null; hoverEdge = null; tip.hidden = true; canvas.classList.remove("cg-over"); requestDraw(); } });
  const endDrag = (e: PointerEvent) => {
    if (!drag) return;
    const d = drag; drag = null;
    canvas.classList.remove("cg-panning");
    if (d.node) { d.node.fx = null; d.node.fy = null; sim?.alphaTarget(0); }
    if (!d.moved && d.node) activate(d.node, e.metaKey || e.ctrlKey);
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("dblclick", (e) => { const p = local(e); if (!hit(p.x, p.y)) { userMoved = false; fit(); requestDraw(); } });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = local(e);
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const nk = Math.max(0.05, Math.min(8, k * f));
    tx = p.x - (p.x - tx) * (nk / k); ty = p.y - (p.y - ty) * (nk / k); k = nk; userMoved = true;
    requestDraw();
  }, { passive: false });

  function activate(n: SimNode, split: boolean) {
    if (n.kind === "note") void app.workspace.openNote(n.id, split ? { split: true } : undefined);
    else if (n.kind === "unresolved") void app.workspace.followLink(n.label, opts.sourcePath ?? "", split ? { split: true } : undefined);
    else if (n.kind === "tag") { setState({ query: "tag:" + n.label.replace(/^#/, "") }); syncPanel(); }
  }

  const ro = new ResizeObserver(() => { if (!userMoved) fit(); requestDraw(); });
  ro.observe(root);

  // ---- filter panel ----
  let panel: HTMLElement | null = null;
  let gear: HTMLButtonElement | null = null;
  function setState(patch: Partial<GraphState>) { state = { ...state, ...patch }; userMoved = false; rebuild(); }
  let saveTimer = 0;
  function setForce(patch: Partial<ForceSettings>) {
    Object.assign(forces, patch);
    if (sim) {
      (sim.force("link") as any).distance(forces.linkDistance).strength(forces.linkStrength);
      (sim.force("charge") as any).strength(-forces.repel);
      (sim.force("x") as any).strength(forces.center); (sim.force("y") as any).strength(forces.center);
      sim.alpha(0.6).restart();
    }
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { void app.saveSettings("graph", { ...forces }); }, 500);
  }
  function syncPanel() { if (panel) buildPanel(); }

  function buildPanel() {
    if (!panel) return;
    panel.textContent = "";
    const h = (t: string) => { const e = document.createElement("h4"); e.textContent = t; panel!.appendChild(e); };
    const search = document.createElement("input"); search.type = "text"; search.placeholder = "Filter notes: tag:project path:Work/"; search.value = state.query ?? "";
    let t = 0;
    search.addEventListener("input", () => { clearTimeout(t); t = window.setTimeout(() => { state = { ...state, query: search.value }; userMoved = false; rebuild(); }, 250); });
    h("Filter"); panel.appendChild(search);
    const toggle = (label: string, key: "showTags" | "showOrphans" | "showUnresolved" | "showAttachments", dflt: boolean) => {
      const row = document.createElement("label"); row.className = "cg-row";
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = state[key] ?? dflt;
      cb.addEventListener("change", () => setState({ [key]: cb.checked }));
      row.append(label, cb); panel!.appendChild(row);
    };
    toggle("Tags", "showTags", false); toggle("Orphans", "showOrphans", true);
    toggle("Unresolved links", "showUnresolved", false); toggle("Attachments", "showAttachments", false);
    const center = resolveCenter();
    h("Local graph");
    if (center) {
      const row = document.createElement("label"); row.className = "cg-row";
      const val = document.createElement("span"); val.textContent = String(state.depth ?? 2);
      const r = document.createElement("input"); r.type = "range"; r.min = "0"; r.max = "6"; r.step = "1"; r.value = String(state.depth ?? 2);
      r.addEventListener("input", () => { val.textContent = r.value; setState({ depth: Number(r.value) }); });
      row.append("Depth ", val, r); panel.appendChild(row);
      const clear = document.createElement("button"); clear.className = "cg-add"; clear.textContent = "Show whole vault";
      clear.addEventListener("click", () => { setState({ center: undefined }); syncPanel(); });
      panel.appendChild(clear);
    } else {
      const b = document.createElement("button"); b.className = "cg-add"; b.textContent = "Centre on active note";
      b.addEventListener("click", () => { const a = app.workspace.activePath(); if (a) { setState({ center: a, depth: state.depth ?? 2 }); syncPanel(); } else app.ui.notify("Open a note first"); });
      panel.appendChild(b);
    }
    h("Colour groups");
    (state.colorGroups ?? []).forEach((g, i) => panel!.appendChild(groupRow(g, i)));
    const add = document.createElement("button"); add.className = "cg-add"; add.textContent = "+ group";
    add.addEventListener("click", () => { state = { ...state, colorGroups: [...(state.colorGroups ?? []), { query: "", color: cssToHex(colors.accent) }] }; buildPanel(); });
    panel.appendChild(add);
    h("Forces");
    const slider = (label: string, key: keyof ForceSettings, min: number, max: number, step: number) => {
      const row = document.createElement("label"); row.className = "cg-row";
      const r = document.createElement("input"); r.type = "range"; r.min = String(min); r.max = String(max); r.step = String(step); r.value = String(forces[key]);
      r.addEventListener("input", () => setForce({ [key]: Number(r.value) }));
      row.append(label, r); panel!.appendChild(row);
    };
    slider("Centre", "center", 0, 0.3, 0.01); slider("Repel", "repel", 5, 400, 5);
    slider("Link distance", "linkDistance", 10, 200, 5); slider("Link strength", "linkStrength", 0, 1, 0.05);
  }
  function groupRow(g: ColorGroup, i: number): HTMLElement {
    const row = document.createElement("div"); row.className = "cg-group";
    const q = document.createElement("input"); q.type = "text"; q.placeholder = "tag:project"; q.value = g.query;
    const c = document.createElement("input"); c.type = "color"; c.value = cssToHex(g.color);
    const x = document.createElement("button"); x.textContent = "×"; x.title = "Remove group";
    const commit = () => { const gs = [...(state.colorGroups ?? [])]; gs[i] = { query: q.value, color: c.value }; state = { ...state, colorGroups: gs }; rebuild(); };
    q.addEventListener("input", commit); c.addEventListener("input", commit);
    x.addEventListener("click", () => { const gs = [...(state.colorGroups ?? [])]; gs.splice(i, 1); state = { ...state, colorGroups: gs }; rebuild(); buildPanel(); });
    row.append(c, q, x);
    return row;
  }
  function cssToHex(c: string): string {
    if (/^#[0-9a-f]{6}$/i.test(c)) return c;
    const cv = document.createElement("canvas").getContext("2d")!; cv.fillStyle = "#888"; cv.fillStyle = c;
    const v = cv.fillStyle as string;
    return /^#[0-9a-f]{6}$/i.test(v) ? v : "#888888";
  }

  if (!opts.embedded && !opts.compact) {
    gear = document.createElement("button"); gear.className = "cg-gear"; gear.textContent = "Filters"; gear.setAttribute("aria-expanded", "false");
    panel = document.createElement("div"); panel.className = "cg-panel"; panel.hidden = true;
    gear.addEventListener("click", () => {
      const open = panel!.hidden; panel!.hidden = !open; gear!.setAttribute("aria-expanded", String(open));
      if (open) buildPanel();
    });
    root.append(gear, panel);
  }

  // ---- live updates ----
  let changeTimer = 0;
  const offChange = app.onChange(() => { clearTimeout(changeTimer); changeTimer = window.setTimeout(() => rebuild(), 250); });
  const offActive = app.onActiveChange((p) => { activePath = p; requestDraw(); });
  const themeMq = window.matchMedia?.("(prefers-color-scheme: dark)");
  const onTheme = () => requestDraw();
  themeMq?.addEventListener?.("change", onTheme);

  rebuild(true);

  return {
    update(next) {
      const s = next as GraphState;
      // Replace state wholesale when the view is re-opened with new state; keep it if nothing meaningful came in.
      if (s && Object.keys(s).length) { state = { showOrphans: true, ...s }; userMoved = false; rebuild(); syncPanel(); }
      else rebuild();
    },
    destroy() {
      destroyed = true; sim?.stop(); ro.disconnect(); offChange(); offActive(); clearTimeout(changeTimer); clearTimeout(saveTimer);
      themeMq?.removeEventListener?.("change", onTheme);
      if (raf) cancelAnimationFrame(raf);
      root.remove();
    },
  };
}

export const graphPlugin: StarbloomPlugin = {
  id: "graph",
  name: "Graph",
  description: "Interactive graph of notes and links, local graph, and embeddable ```graph blocks.",
  load(app) {
    app.registerView({
      type: "graph",
      title: (s) => {
        const c = (s as GraphState).center;
        if (!c) return "Graph";
        const n = app.index.notes.get(c) ?? app.index.notes.get(app.index.resolve(c, "") ?? "");
        return "Graph: " + (n?.title ?? c);
      },
      icon: "◎",
      mount(el, state) {
        el.style.padding = "0";
        el.style.height = "100%";
        return mountGraph(el, state as GraphState, app);
      },
    });

    app.registerCommand({ id: "graph:open", name: "Open graph", hotkey: "Mod-g", run: (a) => a.workspace.openView("graph", {}) });
    app.registerCommand({
      id: "graph:open-local", name: "Open local graph",
      run: (a) => {
        const p = a.workspace.activePath();
        if (!p) { a.ui.notify("Open a note first", "error"); return; }
        a.workspace.openView("graph", { center: p, depth: 2 });
      },
    });

    app.registerPanel({
      id: "local-graph", title: "Local graph", side: "right", icon: "◎",
      mount(el, a) {
        const wrap = document.createElement("div"); wrap.className = "cg-local"; el.appendChild(wrap);
        let handle: ViewHandle | null = null;
        const show = (path: string | null) => {
          const st: GraphState = { center: path ?? undefined, depth: 2, showOrphans: true };
          if (!path) { handle?.destroy?.(); handle = null; wrap.textContent = ""; const m = document.createElement("div"); m.className = "cg-empty"; m.style.position = "static"; m.style.padding = "24px 0"; m.textContent = "No note open"; wrap.appendChild(m); return; }
          if (handle && wrap.querySelector("canvas")) handle.update?.({ ...st });
          else { wrap.textContent = ""; handle = mountGraph(wrap, st, a, { compact: true }); }
        };
        show(a.workspace.activePath());
        return { refresh: show, destroy() { handle?.destroy?.(); } };
      },
    });

    app.registerCodeBlock("graph", (source, el, ctx): Disposable => {
      const { state, height } = parseGraphBlock(source);
      if (state.center === "this") state.center = ctx.path;
      const h = mountGraph(el, state, ctx.app, { embedded: true, height, sourcePath: ctx.path });
      return { destroy: () => h.destroy?.() };
    });
  },
};
