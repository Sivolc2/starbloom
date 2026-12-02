// Widgets used by the live preview. Inline ones replace markup on lines without the cursor;
// block ones are provided by a StateField (see livepreview.ts).
import { WidgetType, type EditorView } from "@codemirror/view";
import katex from "katex";
import type { Disposable } from "../plugin-api.ts";
import { starbloomCtx } from "./context.ts";
import { renderInto } from "../render/markdown.ts";

type WithDispose = HTMLElement & { __dispose?: Disposable };

function destroyDom(dom: HTMLElement) {
  const d = (dom as WithDispose).__dispose;
  try { d?.destroy?.(); } catch { /* ignore */ }
}

export class WikiChip extends WidgetType {
  readonly target: string;
  readonly subpath: string;
  readonly display: string;
  readonly resolved: boolean;
  constructor(target: string, subpath: string, display: string, resolved: boolean) { super(); this.target = target; this.subpath = subpath; this.display = display; this.resolved = resolved; }
  eq(o: WikiChip) { return o.target === this.target && o.subpath === this.subpath && o.display === this.display && o.resolved === this.resolved; }
  toDOM(view: EditorView) {
    const a = document.createElement("span");
    a.className = "cm-chip cm-chip-link" + (this.resolved ? "" : " unresolved");
    a.textContent = this.display || (this.target || "this note") + (this.subpath ? " > " + this.subpath : "");
    a.title = this.resolved ? "Open (Mod-click: new tab)" : "Click to create this note";
    const ctx = view.state.facet(starbloomCtx);
    a.addEventListener("mousedown", (e) => e.preventDefault());
    a.addEventListener("click", (e) => {
      e.preventDefault();
      void ctx.app.workspace.followLink(this.target + (this.subpath ? "#" + this.subpath : ""), ctx.path, { newTab: e.metaKey || e.ctrlKey });
    });
    return a;
  }
  ignoreEvent() { return true; }
}

export class FieldChip extends WidgetType {
  readonly key: string;
  readonly value: string;
  constructor(key: string, value: string) { super(); this.key = key; this.value = value; }
  eq(o: FieldChip) { return o.key === this.key && o.value === this.value; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-chip cm-chip-field";
    const k = document.createElement("span"); k.className = "cm-chip-key"; k.textContent = this.key;
    s.append(k, this.value ? document.createTextNode(this.value) : "");
    return s;
  }
  ignoreEvent() { return false; }
}

export class TaskBox extends WidgetType {
  readonly checked: boolean;
  constructor(checked: boolean) { super(); this.checked = checked; }
  eq(o: TaskBox) { return o.checked === this.checked; }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox"; box.className = "cm-task-box"; box.checked = this.checked;
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(box);
      const ch = view.state.doc.sliceString(pos + 1, pos + 2);
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: ch === " " ? "x" : " " } });
    });
    return box;
  }
  ignoreEvent() { return true; }
}

export class Bullet extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement("span"); s.className = "cm-bullet"; s.textContent = "•"; return s; }
}

export class CalloutLabel extends WidgetType {
  readonly kind: string;
  readonly fold: string;
  constructor(kind: string, fold: string) { super(); this.kind = kind; this.fold = fold; }
  eq(o: CalloutLabel) { return o.kind === this.kind && o.fold === this.fold; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-callout-label";
    s.textContent = this.kind + (this.fold === "-" ? " ▸" : this.fold === "+" ? " ▾" : "");
    return s;
  }
}

export class MathInline extends WidgetType {
  readonly tex: string;
  constructor(tex: string) { super(); this.tex = tex; }
  eq(o: MathInline) { return o.tex === this.tex; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-math-inline";
    try { katex.render(this.tex, s, { throwOnError: false }); } catch { s.textContent = this.tex; }
    return s;
  }
}

/** An embed or image that sits inside a line of text. */
export class InlineEmbed extends WidgetType {
  readonly src: string;
  constructor(src: string) { super(); this.src = src; }
  eq(o: InlineEmbed) { return o.src === this.src; }
  toDOM(view: EditorView) {
    const s = document.createElement("span") as WithDispose;
    s.className = "cm-inline-embed reading";
    const ctx = view.state.facet(starbloomCtx);
    void renderInto(s, this.src, { app: ctx.app, path: ctx.path }).then((d) => { s.__dispose = d; view.requestMeasure(); });
    return s;
  }
  destroy(dom: HTMLElement) { destroyDom(dom); }
  ignoreEvent() { return false; }
}

function editButton(view: EditorView, dom: HTMLElement): HTMLElement {
  const b = document.createElement("button");
  b.type = "button"; b.className = "cm-widget-edit"; b.textContent = "edit"; b.title = "Edit source";
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    const pos = view.posAtDOM(dom);
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    view.focus();
  });
  return b;
}

const INTERACTIVE = "a,button,input,select,textarea,audio,video,iframe,summary,.starbloom-codeblock,.callout-title";

/** Rendered Markdown (image, embed, table, rule, display math) in place of its source lines. */
export class RenderedBlock extends WidgetType {
  readonly kind: string;
  readonly src: string;
  constructor(kind: string, src: string) { super(); this.kind = kind; this.src = src; }
  eq(o: RenderedBlock) { return o.kind === this.kind && o.src === this.src; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div") as WithDispose;
    wrap.className = "cm-block-widget cm-block-" + this.kind;
    const body = document.createElement("div");
    body.className = "cm-block-body reading";
    wrap.append(body, editButton(view, wrap));
    const ctx = view.state.facet(starbloomCtx);
    const src = this.kind === "math" ? "$$" + this.src + "$$" : this.src;
    let dead = false;
    void renderInto(body, src, { app: ctx.app, path: ctx.path }).then((d) => {
      if (dead) { d.destroy?.(); return; }
      wrap.__dispose = { destroy() { dead = true; d.destroy?.(); } };
      view.requestMeasure();
    });
    wrap.__dispose = { destroy() { dead = true; } };
    return wrap;
  }
  destroy(dom: HTMLElement) { destroyDom(dom); }
  ignoreEvent(e: Event) { return !!(e.target as HTMLElement | null)?.closest?.(INTERACTIVE); }
}

/** A fenced block rendered by a registered code-block renderer (query, graph, thread, gtd...). */
export class CodeWidget extends WidgetType {
  readonly lang: string;
  readonly src: string;
  constructor(lang: string, src: string) { super(); this.lang = lang; this.src = src; }
  eq(o: CodeWidget) { return o.lang === this.lang && o.src === this.src; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div") as WithDispose;
    wrap.className = "cm-block-widget cm-block-code";
    const body = document.createElement("div");
    body.className = "cm-block-body reading starbloom-codeblock";
    wrap.append(body, editButton(view, wrap));
    const ctx = view.state.facet(starbloomCtx);
    const renderer = ctx.app.codeBlocks.get(this.lang);
    try {
      const d = renderer?.(this.src, body, { path: ctx.path, app: ctx.app, inEditor: true });
      if (d) wrap.__dispose = d;
    } catch (e) {
      body.classList.add("render-error");
      body.textContent = `${this.lang} block failed: ${e instanceof Error ? e.message : e}`;
    }
    return wrap;
  }
  destroy(dom: HTMLElement) { destroyDom(dom); }
  ignoreEvent() { return true; }
}

export class FrontmatterFold extends WidgetType {
  readonly count: number;
  readonly keys: string;
  constructor(count: number, keys: string) { super(); this.count = count; this.keys = keys; }
  eq(o: FrontmatterFold) { return o.count === this.count && o.keys === this.keys; }
  toDOM(view: EditorView) {
    const d = document.createElement("div");
    d.className = "cm-fm-fold";
    const l = document.createElement("span"); l.className = "label"; l.textContent = `Properties · ${this.count}`;
    const k = document.createElement("span"); k.className = "cm-fm-keys"; k.textContent = this.keys;
    d.append(l, k);
    d.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: 0 } });
      view.focus();
    });
    d.title = "Click to edit frontmatter";
    return d;
  }
  ignoreEvent() { return true; }
}
