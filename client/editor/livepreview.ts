// Live preview: hide Markdown syntax on lines without the cursor and show rendered widgets instead.
// - an inline ViewPlugin decorates the viewport (marks, hidden syntax, chips, checkboxes, inline math)
// - a StateField supplies block widgets (images, embeds, tables, rules, display math, code-block renderers, frontmatter)
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate, type PluginValue, WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Range, type Extension } from "@codemirror/state";
import { TAG_RE, WIKILINK_RE, splitWikiInner } from "../../core/parse.ts";
import { starbloomCtx, refreshEffect } from "./context.ts";
import { structureField, inRanges } from "./structure.ts";
import {
  WikiChip, FieldChip, TaskBox, Bullet, CalloutLabel, MathInline, InlineEmbed, RenderedBlock, CodeWidget, FrontmatterFold,
} from "./widgets.ts";

const hideDeco = Decoration.replace({});
const lineCache = new Map<string, Decoration>();
const lineDeco = (cls: string) => {
  let d = lineCache.get(cls);
  if (!d) { d = Decoration.line({ class: cls }); lineCache.set(cls, d); }
  return d;
};
const mark = (cls: string, attributes?: Record<string, string>) => Decoration.mark({ class: cls, attributes });
const replaceWith = (widget: WidgetType) => Decoration.replace({ widget });

const FIELD_RE = /[\[(]([\p{L}_][\p{L}\p{N}_ \-]{0,40}?)::[ \t]*([^\])\n]{0,500})[\])]/gu;
const HL_RE = /==(?=\S)([^=\n]+?)(?<=\S)==/g;
const MATH_RE = /(?<![\\$])\$(?!\s|\$)([^$\n]+?)(?<!\s)\$(?![\d$])/g;
const CALLOUT_RE = /^(\s*(?:>\s*)+)\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/;

function build(view: EditorView, live: boolean): DecorationSet {
  const state = view.state, doc = state.doc;
  const ctx = state.facet(starbloomCtx);
  const st = state.field(structureField);
  const out: Range<Decoration>[] = [];
  const active = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = doc.lineAt(r.from).number, b = doc.lineAt(r.to).number;
    for (let n = a; n <= b && n - a < 5000; n++) active.add(n);
  }
  const lineActive = (pos: number) => active.has(doc.lineAt(pos).number);
  const rangeActive = (from: number, to: number) => {
    const a = doc.lineAt(from).number, b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };
  const hide = (a: number, b: number) => { if (live && b > a) out.push(hideDeco.range(a, b)); };
  const inlineCode: [number, number][] = [];
  const inCode = (pos: number) => inRanges(st.codeRanges, pos) || inlineCode.some((r) => pos >= r[0] && pos < r[1]);
  const tree = syntaxTree(state);

  for (const vr of view.visibleRanges) {
    tree.iterate({
      from: vr.from, to: vr.to,
      enter: (node) => {
        const name = node.name;
        if (name === "Document") return;
        if (node.from < st.fmTo) return false;
        let m: RegExpExecArray | null;
        if ((m = /^ATXHeading(\d)$/.exec(name))) {
          const ln = doc.lineAt(node.from);
          out.push(lineDeco("cm-heading cm-h" + m[1]).range(ln.from));
          if (live && !active.has(ln.number)) {
            const hm = node.node.getChild("HeaderMark");
            if (hm) { let e = hm.to; if (doc.sliceString(e, e + 1) === " ") e++; hide(hm.from, e); }
          }
          return;
        }
        if (name === "SetextHeading1" || name === "SetextHeading2") {
          out.push(lineDeco("cm-heading cm-h" + name.slice(-1)).range(doc.lineAt(node.from).from));
          return;
        }
        switch (name) {
          case "Emphasis": case "StrongEmphasis": case "Strikethrough": {
            if (live && !rangeActive(node.from, node.to)) {
              for (let c = node.node.firstChild; c; c = c.nextSibling) {
                if (c.name === "EmphasisMark" || c.name === "StrikethroughMark") hide(c.from, c.to);
              }
            }
            return;
          }
          case "InlineCode": {
            inlineCode.push([node.from, node.to]);
            if (live && !rangeActive(node.from, node.to)) {
              for (let c = node.node.firstChild; c; c = c.nextSibling) if (c.name === "CodeMark") hide(c.from, c.to);
            }
            out.push(mark("cm-inline-code").range(node.from, node.to));
            return false;
          }
          case "Link": {
            const marks: { from: number; to: number }[] = [];
            let url = "";
            for (let c = node.node.firstChild; c; c = c.nextSibling) {
              if (c.name === "LinkMark") marks.push({ from: c.from, to: c.to });
              else if (c.name === "URL") url = doc.sliceString(c.from, c.to);
            }
            if (marks.length >= 2 && url) {
              out.push(mark("cm-md-link", { "data-href": url.replace(/^<|>$/g, "") }).range(marks[0].to, marks[1].from));
              if (live && !rangeActive(node.from, node.to) && doc.lineAt(node.from).number === doc.lineAt(node.to).number) {
                hide(marks[0].from, marks[0].to);
                hide(marks[1].from, node.to);
              }
            }
            return;
          }
          case "Image": {
            const ln = doc.lineAt(node.from);
            const text = doc.sliceString(node.from, node.to);
            if (live && !rangeActive(node.from, node.to) && ln.text.trim() !== text && ln.number === doc.lineAt(node.to).number) {
              out.push(replaceWith(new InlineEmbed(text)).range(node.from, node.to));
            }
            return false;
          }
          case "Blockquote": {
            const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
            const first = doc.line(a);
            const cm = CALLOUT_RE.exec(first.text);
            for (let n = a; n <= b; n++) out.push(lineDeco("cm-blockquote").range(doc.line(n).from));
            if (cm) {
              const kind = cm[2].toLowerCase();
              for (let n = a; n <= b; n++) out.push(lineDeco("cm-callout cm-callout-" + kind.replace(/[^a-z0-9-]/g, "")).range(doc.line(n).from));
              out.push(lineDeco("cm-callout-title").range(first.from));
              if (live && !active.has(first.number)) {
                const start = first.from + cm[1].length;
                hide(first.from + 0, start);
                out.push(replaceWith(new CalloutLabel(kind, cm[3])).range(start, start + 3 + cm[2].length + cm[3].length));
              }
            }
            return;
          }
          case "QuoteMark": {
            if (live && !lineActive(node.from)) {
              const txt = doc.sliceString(node.from, node.from + 20);
              // The callout title line is handled by its label widget.
              if (!CALLOUT_RE.test(doc.lineAt(node.from).text)) hide(node.from, node.to + (txt[node.to - node.from] === " " ? 1 : 0));
            }
            return;
          }
          case "ListMark": {
            const parent = node.node.parent?.parent;
            if (parent?.name === "BulletList" && live && !lineActive(node.from)) {
              const after = doc.sliceString(node.to, node.to + 5);
              if (/^ \[.\]( |$)/.test(after)) hide(node.from, node.to + 1);
              else out.push(replaceWith(new Bullet()).range(node.from, node.to));
            }
            return;
          }
          case "TaskMarker": {
            const txt = doc.sliceString(node.from, node.to);
            const checked = txt[1] !== " ";
            if (checked) out.push(lineDeco("cm-task-done").range(doc.lineAt(node.from).from));
            if (live && !lineActive(node.from)) out.push(replaceWith(new TaskBox(checked)).range(node.from, node.to));
            return;
          }
          case "FencedCode": case "CodeBlock": {
            const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
            for (let n = a; n <= b; n++) {
              out.push(lineDeco("cm-codeblock" + (n === a ? " cm-codeblock-first" : "") + (n === b ? " cm-codeblock-last" : "")).range(doc.line(n).from));
            }
            return false;
          }
          case "Table": {
            const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
            for (let n = a; n <= b; n++) out.push(lineDeco("cm-table-line").range(doc.line(n).from));
            return false;
          }
          default: return;
        }
      },
    });
  }

  // Frontmatter: muted raw lines when the cursor is inside it (otherwise the block field folds it).
  if (st.fmTo) {
    const last = doc.lineAt(st.fmTo).number;
    for (let n = 1; n <= last; n++) out.push(lineDeco("cm-frontmatter").range(doc.line(n).from));
  }

  const seen = new Set<number>();
  const tagRe = new RegExp(TAG_RE.source, TAG_RE.flags);
  const wikiRe = new RegExp(WIKILINK_RE.source, WIKILINK_RE.flags);
  const fieldRe = new RegExp(FIELD_RE.source, FIELD_RE.flags);
  const hlRe = new RegExp(HL_RE.source, HL_RE.flags);
  const mathRe = new RegExp(MATH_RE.source, MATH_RE.flags);
  for (const vr of view.visibleRanges) {
    let pos = vr.from;
    while (pos <= vr.to) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      if (seen.has(line.number)) continue;
      seen.add(line.number);
      if (st.fmTo && line.from < st.fmTo) continue;
      if (inRanges(st.codeRanges, line.from) || inRanges(st.mathRanges, line.from)) continue;
      const text = line.text;
      if (!text || !/[\[#=$]/.test(text)) continue;
      const here = !live || active.has(line.number);

      const wikis: [number, number][] = [];
      wikiRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = wikiRe.exec(text))) {
        const from = line.from + m.index, to = from + m[0].length;
        if (inCode(from)) continue;
        wikis.push([from, to]);
        const embed = m[1] === "!";
        const { target, subpath, display } = splitWikiInner(m[2]);
        const resolved = !target || ctx.app.index.resolve(target, ctx.path) !== null;
        if (!here) {
          if (embed) { if (text.trim() !== m[0]) out.push(replaceWith(new InlineEmbed(m[0])).range(from, to)); }
          else out.push(replaceWith(new WikiChip(target, subpath, display, resolved)).range(from, to));
        } else {
          out.push(mark("cm-wikilink" + (resolved ? "" : " cm-wikilink-unresolved"), { "data-target": target, "data-subpath": subpath }).range(from, to));
        }
      }
      tagRe.lastIndex = 0;
      while ((m = tagRe.exec(text))) {
        const from = line.from + m.index + m[1].length, to = from + 1 + m[2].length;
        if (inCode(from) || wikis.some((w) => from >= w[0] && from < w[1])) continue;
        out.push(mark("cm-tag", { "data-tag": m[2].replace(/\/+$/, "") }).range(from, to));
      }
      fieldRe.lastIndex = 0;
      while ((m = fieldRe.exec(text))) {
        const from = line.from + m.index, to = from + m[0].length;
        if (inCode(from) || wikis.some((w) => from >= w[0] && from < w[1])) continue;
        if (!here) out.push(replaceWith(new FieldChip(m[1].trim(), m[2].trim())).range(from, to));
        else out.push(mark("cm-field").range(from, to));
      }
      hlRe.lastIndex = 0;
      while ((m = hlRe.exec(text))) {
        const from = line.from + m.index, to = from + m[0].length;
        if (inCode(from)) continue;
        if (!here) { hide(from, from + 2); out.push(mark("cm-highlight").range(from + 2, to - 2)); hide(to - 2, to); }
        else out.push(mark("cm-highlight").range(from, to));
      }
      mathRe.lastIndex = 0;
      while ((m = mathRe.exec(text))) {
        const from = line.from + m.index, to = from + m[0].length;
        if (inCode(from)) continue;
        if (!here) out.push(replaceWith(new MathInline(m[1])).range(from, to));
        else out.push(mark("cm-math-src").range(from, to));
      }
    }
  }
  return Decoration.set(out, true);
}

function inlinePlugin(live: boolean) {
  return ViewPlugin.fromClass(class implements PluginValue {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view, live); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged ||
          syntaxTree(u.state) !== syntaxTree(u.startState) ||
          u.transactions.some((t) => t.effects.some((e) => e.is(refreshEffect)))) this.decorations = build(u.view, live);
    }
  }, { decorations: (v) => v.decorations });
}

function buildBlocks(state: EditorState): DecorationSet {
  const st = state.field(structureField);
  const ctx = state.facet(starbloomCtx);
  const out: Range<Decoration>[] = [];
  const sel = state.selection.ranges;
  for (const b of st.blocks) {
    if (sel.some((r) => r.from <= b.to && r.to >= b.from)) continue;
    let w: WidgetType | null = null;
    switch (b.kind) {
      case "frontmatter": {
        const keys = b.src.split("\n").map((l) => /^([^\s#][^:]*):/.exec(l)?.[1]).filter(Boolean).slice(0, 6).join(" · ");
        w = new FrontmatterFold(b.count ?? 0, keys);
        break;
      }
      case "code": if (b.lang && ctx.app.codeBlocks.has(b.lang)) w = new CodeWidget(b.lang, b.src); break;
      default: w = new RenderedBlock(b.kind, b.src);
    }
    // Cover the line break after the block too, so the widget spans whole lines (CM's DOM reader needs that).
    if (w) out.push(Decoration.replace({ widget: w, block: true }).range(b.from, Math.min(state.doc.length, b.to + 1)));
  }
  return Decoration.set(out, true);
}

const blockField = StateField.define<DecorationSet>({
  create: (state) => buildBlocks(state),
  update(value, tr) {
    if (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(refreshEffect)) ||
        tr.state.field(structureField) !== tr.startState.field(structureField)) return buildBlocks(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Extensions for live-preview mode. */
export const livePreview: Extension = [blockField, inlinePlugin(true), EditorView.editorAttributes.of({ class: "cm-live" })];
/** Source mode: syntax stays visible; links and tags are still coloured. */
export const sourceMode: Extension = [inlinePlugin(false), EditorView.editorAttributes.of({ class: "cm-source" })];
