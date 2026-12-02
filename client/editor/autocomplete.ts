// [[wikilink]], [[Note#heading]] and #tag completion.
import { autocompletion, type CompletionContext, type CompletionResult, type Completion } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { starbloomCtx } from "./context.ts";
import { stripMd, nameOf, lower } from "../ui/dom.ts";

function wikiSource(cx: CompletionContext): CompletionResult | null {
  const m = cx.matchBefore(/\[\[[^\[\]\n]*$/);
  if (!m) return null;
  const { app, path } = cx.state.facet(starbloomCtx);
  const typed = m.text.slice(2);
  const from = m.from + 2;
  const after = cx.state.doc.sliceString(cx.pos, cx.pos + 2);
  const close = after === "]]" ? "" : "]]";
  const bar = typed.indexOf("|");
  if (bar >= 0) return null; // display text: nothing to complete

  const hash = typed.indexOf("#");
  if (hash >= 0) {
    const noteTarget = typed.slice(0, hash);
    const resolved = noteTarget ? app.index.resolve(noteTarget, path) : path;
    const note = resolved ? app.index.notes.get(resolved) : null;
    if (!note) return null;
    const sub = typed.slice(hash + 1);
    const options: Completion[] = [];
    if (sub.startsWith("^")) {
      for (const b of note.blocks) options.push({ label: "^" + b, type: "keyword", apply: "^" + b + close });
    } else {
      for (const h of note.headings) options.push({ label: h.text, detail: "H" + h.level, type: "text", apply: h.text + close });
    }
    return { from: from + hash + 1, options, validFor: /^[^\]\n|]*$/ };
  }

  const options: Completion[] = [];
  const seenTitles = new Map<string, number>();
  for (const n of app.index.notes.values()) seenTitles.set(lower(nameOf(n.path)), (seenTitles.get(lower(nameOf(n.path))) ?? 0) + 1);
  for (const n of app.index.notes.values()) {
    const base = stripMd(nameOf(n.path));
    const dup = (seenTitles.get(lower(nameOf(n.path))) ?? 0) > 1;
    const text = dup ? app.index.linkTextFor(n.path) : base;
    options.push({ label: text, detail: dup || n.path.includes("/") ? stripMd(n.path) : undefined, type: "text", apply: text + close, boost: 0 });
    for (const a of n.aliases) {
      options.push({ label: a, detail: "alias of " + base, type: "variable", apply: (dup ? text : base) + "|" + a + close, boost: -1 });
    }
  }
  return { from, options, validFor: /^[^\]\n#|]*$/ };
}

function tagSource(cx: CompletionContext): CompletionResult | null {
  const m = cx.matchBefore(/#[\p{L}\p{N}_\-/]*/u);
  if (!m) return null;
  const before = m.from === 0 ? " " : cx.state.doc.sliceString(m.from - 1, m.from);
  if (!/[\s(\[{,;]/.test(before)) return null;
  // Not a heading marker or the start of a wikilink anchor.
  const line = cx.state.doc.lineAt(m.from);
  if (/^#{1,6}$/.test(line.text.slice(0, m.to - line.from)) && m.text.length <= 7 && m.from === line.from && cx.state.doc.sliceString(m.to, m.to + 1) === " ") return null;
  if (!m.text.slice(1) && !cx.explicit) return null;
  const { app } = cx.state.facet(starbloomCtx);
  const options: Completion[] = [...app.index.tagCounts().entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t, n]) => ({ label: "#" + t, detail: String(n), type: "keyword" }));
  return { from: m.from, options, validFor: /^#[\p{L}\p{N}_\-/]*$/u };
}

export const starbloomAutocomplete: Extension = autocompletion({
  override: [wikiSource, tagSource],
  icons: false,
  maxRenderedOptions: 60,
  defaultKeymap: true,
});
