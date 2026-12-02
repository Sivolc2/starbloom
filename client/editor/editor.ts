// CodeMirror 6 editor factory: Markdown + live preview, source mode, autocomplete, link following.
import { EditorState, Compartment, Transaction, Annotation, Prec, EditorSelection, type Extension } from "@codemirror/state";
import {
  EditorView, keymap, drawSelection, dropCursor, highlightSpecialChars,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { syntaxHighlighting, HighlightStyle, indentOnInput } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { searchKeymap, search } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";
import { splitFrontmatter, splitWikiInner, WIKILINK_RE } from "../../core/parse.ts";
import type { AppInternal } from "../ui/internal.ts";
import { starbloomCtx, refreshEffect } from "./context.ts";
import { structureField } from "./structure.ts";
import { livePreview, sourceMode } from "./livepreview.ts";
import { starbloomAutocomplete } from "./autocomplete.ts";

export type EditMode = "live" | "source";

export interface EditorOptions {
  parent: HTMLElement;
  doc: string;
  app: AppInternal;
  path: string;
  mode: EditMode;
  onChange?(doc: string): void;
  onSelection?(): void;
  /** Compact style for embedded editors (threads). */
  minimal?: boolean;
}

export interface EditorHandle {
  view: EditorView;
  setMode(mode: EditMode): void;
  getDoc(): string;
  /** Replace the document with text from disk, keeping cursor and scroll where possible. */
  setExternal(text: string): void;
  focus(): void;
  revealLine(line0: number): void;
  insert(text: string): void;
  refresh(): void;
  destroy(): void;
}

const external = Annotation.define<boolean>();

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.9em", fontWeight: "700", lineHeight: "1.25" },
  { tag: t.heading2, fontSize: "1.5em", fontWeight: "700", lineHeight: "1.3" },
  { tag: t.heading3, fontSize: "1.25em", fontWeight: "650" },
  { tag: t.heading4, fontSize: "1.1em", fontWeight: "650" },
  { tag: [t.heading5, t.heading6], fontWeight: "650", color: "var(--ink-2)" },
  { tag: t.strong, fontWeight: "650" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through", color: "var(--muted)" },
  { tag: t.link, color: "var(--link)" },
  { tag: t.url, color: "var(--muted)" },
  { tag: t.quote, color: "var(--ink-2)" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--muted)" },
  { tag: t.monospace, fontFamily: "var(--font-mono)", fontSize: "0.9em" },
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: "var(--accent)" },
  { tag: [t.string, t.regexp, t.special(t.string)], color: "var(--link)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--unresolved)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--muted)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.definition(t.variableName), t.className, t.typeName], color: "var(--ink)", fontWeight: "600" },
  { tag: [t.propertyName, t.attributeName], color: "var(--link)" },
  { tag: t.invalid, color: "var(--accent)" },
]);

/** Find the link under (or around) a position and follow it. */
export function followLinkAt(view: EditorView, pos: number, newTab: boolean): boolean {
  const ctx = view.state.facet(starbloomCtx);
  const line = view.state.doc.lineAt(pos);
  const re = new RegExp(WIKILINK_RE.source, WIKILINK_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(line.text))) {
    const from = line.from + m.index, to = from + m[0].length;
    if (pos >= from && pos <= to) {
      const { target, subpath } = splitWikiInner(m[2]);
      void ctx.app.workspace.followLink(target + (subpath ? "#" + subpath : ""), ctx.path, { newTab });
      return true;
    }
  }
  const md = /\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)[^)\n]*\)/g;
  while ((m = md.exec(line.text))) {
    const from = line.from + m.index, to = from + m[0].length;
    if (pos >= from && pos <= to) { openHref(ctx.app, ctx.path, m[1].replace(/^<|>$/g, ""), newTab); return true; }
  }
  return false;
}

export function openHref(app: AppInternal, fromPath: string, href: string, newTab: boolean) {
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) { window.open(href, "_blank", "noopener,noreferrer"); return; }
  let dec = href;
  try { dec = decodeURIComponent(href); } catch { /* keep */ }
  const hash = dec.indexOf("#");
  const target = hash >= 0 ? dec.slice(0, hash) : dec;
  const sub = hash >= 0 ? dec.slice(hash + 1) : "";
  const r = app.index.resolve(target, fromPath, "md");
  if (r && app.index.notes.has(r)) void app.workspace.openNote(r, { newTab, heading: sub || undefined });
  else if (r) window.open(app.api.rawUrl(r), "_blank", "noopener");
  else void app.workspace.followLink(dec, fromPath, { newTab });
}

function wrapSelection(mark: string) {
  return (view: EditorView) => {
    const changes = view.state.changeByRange((r) => {
      const doc = view.state.doc;
      const before = doc.sliceString(Math.max(0, r.from - mark.length), r.from);
      const after = doc.sliceString(r.to, r.to + mark.length);
      if (before === mark && after === mark) {
        return { changes: [{ from: r.from - mark.length, to: r.from }, { from: r.to, to: r.to + mark.length }], range: EditorSelection.range(r.from - mark.length, r.to - mark.length) };
      }
      return { changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }], range: EditorSelection.range(r.from + mark.length, r.to + mark.length) };
    });
    view.dispatch(changes, { userEvent: "input" });
    return true;
  };
}

export function createEditor(opts: EditorOptions): EditorHandle {
  const { app, path } = opts;
  const modeComp = new Compartment();
  const modeExt = (m: EditMode): Extension => (m === "live" ? livePreview : sourceMode);

  const notifyImages = (files: FileList | null | undefined) => {
    if (files && [...files].some((f) => f.type.startsWith("image/"))) {
      app.ui.notify("Image paste/drop isn't supported yet — put images in the vault's attachments folder and embed with ![[name.png]].", "info");
      return true;
    }
    return false;
  };

  const state = EditorState.create({
    doc: opts.doc,
    selection: { anchor: Math.min(opts.doc.length, splitFrontmatter(opts.doc).bodyStart) },
    extensions: [
      starbloomCtx.of({ app, path }),
      structureField,
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      indentOnInput(),
      closeBrackets(),
      starbloomAutocomplete,
      search({ top: true }),
      markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true }),
      syntaxHighlighting(highlight),
      EditorView.lineWrapping,
      EditorState.allowMultipleSelections.of(true),
      EditorView.contentAttributes.of({ spellcheck: "true", "aria-label": "Note editor" }),
      opts.minimal ? EditorView.editorAttributes.of({ class: "cm-minimal" }) : [],
      Prec.high(keymap.of([
        { key: "Enter", run: (view) => {
          // Enter inside a [[wikilink]] follows it.
          const sel = view.state.selection.main;
          if (!sel.empty) return false;
          const line = view.state.doc.lineAt(sel.head);
          const re = new RegExp(WIKILINK_RE.source, WIKILINK_RE.flags);
          let m: RegExpExecArray | null;
          while ((m = re.exec(line.text))) {
            const from = line.from + m.index + 2 + (m[1] ? 1 : 0), to = line.from + m.index + m[0].length - 2;
            if (sel.head > from - (m[1] ? 1 : 0) && sel.head < to) return followLinkAt(view, sel.head, false);
          }
          return false;
        } },
        { key: "Mod-Enter", run: (view) => followLinkAt(view, view.state.selection.main.head, false) },
        { key: "Mod-b", run: wrapSelection("**") },
        { key: "Mod-i", run: wrapSelection("*") },
      ])),
      keymap.of([...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
      EditorView.domEventHandlers({
        mousedown(e, view) {
          if (!(e.metaKey || e.ctrlKey) || e.button !== 0) return false;
          const el = (e.target as HTMLElement).closest?.(".cm-wikilink,.cm-md-link,.cm-tag") as HTMLElement | null;
          if (!el) return false;
          e.preventDefault();
          if (el.classList.contains("cm-tag")) { app.openSearch("tag:" + (el.dataset.tag ?? "")); return true; }
          if (el.classList.contains("cm-md-link")) { openHref(app, path, el.dataset.href ?? "", true); return true; }
          void app.workspace.followLink((el.dataset.target ?? "") + (el.dataset.subpath ? "#" + el.dataset.subpath : ""), path, { newTab: true });
          return true;
        },
        paste(e) { if (notifyImages(e.clipboardData?.files)) { e.preventDefault(); return true; } return false; },
        drop(e) { if (notifyImages(e.dataTransfer?.files)) { e.preventDefault(); return true; } return false; },
      }),
      modeComp.of(modeExt(opts.mode)),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !u.transactions.every((tr) => tr.annotation(external))) opts.onChange?.(u.state.doc.toString());
        if (u.selectionSet || u.docChanged) opts.onSelection?.();
      }),
    ],
  });

  const view = new EditorView({ state, parent: opts.parent });

  return {
    view,
    setMode(m) { view.dispatch({ effects: modeComp.reconfigure(modeExt(m)) }); },
    getDoc: () => view.state.doc.toString(),
    setExternal(text) {
      const cur = view.state.doc.toString();
      if (cur === text) return;
      let a = 0;
      const max = Math.min(cur.length, text.length);
      while (a < max && cur.charCodeAt(a) === text.charCodeAt(a)) a++;
      let b = 0;
      while (b < max - a && cur.charCodeAt(cur.length - 1 - b) === text.charCodeAt(text.length - 1 - b)) b++;
      view.dispatch({
        changes: { from: a, to: cur.length - b, insert: text.slice(a, text.length - b) },
        annotations: [external.of(true), Transaction.addToHistory.of(false)],
      });
    },
    focus: () => view.focus(),
    revealLine(line0) {
      const n = Math.max(1, Math.min(view.state.doc.lines, line0 + 1));
      const pos = view.state.doc.line(n).from;
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 60 }) });
    },
    insert(text) {
      view.dispatch(view.state.replaceSelection(text), { userEvent: "input", scrollIntoView: true });
      view.focus();
    },
    refresh() { view.dispatch({ effects: refreshEffect.of(null) }); },
    destroy() { view.destroy(); },
  };
}
