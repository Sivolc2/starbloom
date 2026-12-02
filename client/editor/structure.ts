// Document structure the live preview needs: frontmatter extent, code ranges and block-widget candidates.
// Recomputed only when the document (or its parse) changes, not on cursor moves.
import { StateField, type EditorState } from "@codemirror/state";
import { syntaxTree, ensureSyntaxTree } from "@codemirror/language";
import { splitFrontmatter } from "../../core/parse.ts";

export type BlockKind = "table" | "rule" | "embed" | "math" | "code" | "frontmatter";
export interface BlockCand { from: number; to: number; kind: BlockKind; src: string; lang?: string; count?: number }
export interface Structure {
  /** End of the frontmatter block including its closing fence line (0 = none). */
  fmTo: number;
  codeRanges: [number, number][];
  mathRanges: [number, number][];
  blocks: BlockCand[];
}

const FENCE_RE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;
const EMBED_WIKI = /^!\[\[[^\[\]\n]+\]\]$/;
const EMBED_MD = /^!\[[^\]\n]*\]\((?:<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\)$/;

function compute(state: EditorState): Structure {
  const doc = state.doc;
  const out: Structure = { fmTo: 0, codeRanges: [], mathRanges: [], blocks: [] };
  const head = doc.sliceString(0, Math.min(doc.length, 200_000));
  const fm = splitFrontmatter(head);
  if (fm.yaml != null) {
    let to = fm.bodyStart;
    while (to > 0 && (head[to - 1] === "\n" || head[to - 1] === "\r")) to--;
    out.fmTo = to;
    const count = fm.yaml.split("\n").filter((l) => /^[^\s#][^:]*:/.test(l)).length;
    out.blocks.push({ from: 0, to, kind: "frontmatter", src: fm.yaml, count });
  }
  const tree = ensureSyntaxTree(state, doc.length, 40) ?? syntaxTree(state);
  tree.iterate({
    enter(node) {
      const name = node.name;
      if (name === "Document") return;
      if (node.from < out.fmTo) return false;
      const top = node.node.parent?.name === "Document";
      if (name === "FencedCode" || name === "CodeBlock") {
        out.codeRanges.push([node.from, node.to]);
        if (name === "FencedCode" && top) {
          const first = doc.lineAt(node.from), last = doc.lineAt(node.to);
          const fm2 = FENCE_RE.exec(first.text);
          const closing = last.number > first.number && fm2 && new RegExp("^\\s*" + fm2[1][0] + "{" + fm2[1].length + ",}\\s*$").test(last.text);
          const bodyEnd = closing ? last.from - 1 : last.to;
          const src = first.number + 1 <= (closing ? last.number - 1 : last.number) ? doc.sliceString(first.to + 1, Math.max(first.to + 1, bodyEnd)) : "";
          out.blocks.push({ from: first.from, to: last.to, kind: "code", src, lang: (fm2?.[2] ?? "").toLowerCase() });
        }
        return false;
      }
      if (name === "Table" && top) {
        const a = doc.lineAt(node.from), b = doc.lineAt(node.to);
        out.blocks.push({ from: a.from, to: b.to, kind: "table", src: doc.sliceString(a.from, b.to) });
        return false;
      }
      if (name === "HorizontalRule" && top) {
        const a = doc.lineAt(node.from);
        out.blocks.push({ from: a.from, to: a.to, kind: "rule", src: "---" });
        return false;
      }
      return undefined;
    },
  });
  out.codeRanges.sort((a, b) => a[0] - b[0]);

  // Line scan for $$ math and standalone embeds/images.
  let ci = 0;
  const startLine = out.fmTo ? doc.lineAt(out.fmTo).number + 1 : 1;
  for (let n = startLine; n <= doc.lines; n++) {
    const line = doc.line(n);
    const t = line.text.trim();
    if (!t || (t[0] !== "$" && t[0] !== "!")) continue;
    while (ci < out.codeRanges.length && out.codeRanges[ci][1] < line.from) ci++;
    if (ci < out.codeRanges.length && out.codeRanges[ci][0] <= line.to && out.codeRanges[ci][1] >= line.from) continue;
    if (t.startsWith("$$")) {
      if (t.length > 4 && t.endsWith("$$")) {
        out.blocks.push({ from: line.from, to: line.to, kind: "math", src: t.slice(2, -2) });
        out.mathRanges.push([line.from, line.to]);
        continue;
      }
      let end = -1;
      for (let m = n + 1; m <= Math.min(doc.lines, n + 400); m++) if (doc.line(m).text.trim().endsWith("$$")) { end = m; break; }
      if (end > 0) {
        const last = doc.line(end);
        const body = doc.sliceString(line.from, last.to).trim().replace(/^\$\$/, "").replace(/\$\$$/, "");
        out.blocks.push({ from: line.from, to: last.to, kind: "math", src: body });
        out.mathRanges.push([line.from, last.to]);
        n = end;
      }
    } else if (EMBED_WIKI.test(t) || EMBED_MD.test(t)) {
      out.blocks.push({ from: line.from, to: line.to, kind: "embed", src: t });
    }
  }
  out.blocks.sort((a, b) => a.from - b.from);
  return out;
}

export const structureField = StateField.define<Structure>({
  create: (state) => compute(state),
  update(value, tr) {
    if (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return compute(tr.state);
    return value;
  },
});

export function inRanges(ranges: [number, number][], pos: number): boolean {
  let lo = 0, hi = ranges.length - 1;
  // ranges are sorted by start; nested/overlapping ranges are rare, so fall back to a short linear check.
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid][0] > pos) hi = mid - 1; else lo = mid + 1;
  }
  for (let i = Math.max(0, hi - 2); i <= hi; i++) if (ranges[i][0] <= pos && pos <= ranges[i][1]) return true;
  return false;
}
