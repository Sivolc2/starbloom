// Reading-view renderer: markdown-it + Obsidian-flavoured extensions, sanitised with DOMPurify.
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import DOMPurify from "dompurify";
import katex from "katex";
import hljs from "highlight.js/lib/common";
import type { Disposable } from "../plugin-api.ts";
import type { AppInternal } from "../ui/internal.ts";
import { splitFrontmatter, splitWikiInner, headingKey, basename } from "../../core/parse.ts";
import { extOf, stripMd } from "../ui/dom.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface RenderCtx {
  app: AppInternal;
  /** Path of the note the Markdown belongs to (for resolving links). */
  path: string;
  depth?: number;
  visited?: Set<string>;
  /** Strip YAML frontmatter first (and offset task line numbers). */
  stripFrontmatter?: boolean;
}

interface Env {
  app: AppInternal;
  path: string;
  lineOffset: number;
  blocks: { lang: string; src: string }[];
  [k: string]: unknown;
}

const md = new MarkdownIt({ html: true, linkify: true, breaks: false });
md.use(footnote);
const esc = md.utils.escapeHtml;

// ---- [[wikilinks]] and ![[embeds]] ----
md.inline.ruler.before("link", "wikilink", (state, silent) => {
  const src = state.src;
  let pos = state.pos;
  let embed = false;
  if (src.charCodeAt(pos) === 0x21) { embed = true; pos++; }
  if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false;
  const end = src.indexOf("]]", pos + 2);
  if (end < 0) return false;
  const inner = src.slice(pos + 2, end);
  if (inner.includes("\n") || inner.includes("[") || !inner.trim()) return false;
  if (!silent) {
    const { target, subpath, display } = splitWikiInner(inner);
    const t = state.push("wikilink", "", 0);
    t.meta = { target, subpath, display, embed };
  }
  state.pos = end + 2;
  return true;
});

md.renderer.rules.wikilink = (tokens, idx, _o, env: any) => {
  const { target, subpath, display, embed } = tokens[idx].meta as { target: string; subpath: string; display: string; embed: boolean };
  if (embed) {
    return `<span class="embed" data-target="${esc(target)}" data-subpath="${esc(subpath)}" data-display="${esc(display)}"></span>`;
  }
  const resolved = env.app.index.resolve(target, env.path);
  const label = display || ((target ? stripMd(target.split("/").pop() ?? target) : basename(env.path)) + (subpath ? " > " + subpath : ""));
  return `<a class="wikilink${resolved ? "" : " unresolved"}" href="#" data-target="${esc(target)}" data-subpath="${esc(subpath)}">${esc(label)}</a>`;
};

// ---- #tags ----
md.inline.ruler.before("emphasis", "hashtag", (state, silent) => {
  const src = state.src, pos = state.pos;
  if (src.charCodeAt(pos) !== 0x23) return false;
  if (pos > 0 && !/[\s(\[{,;]/.test(src[pos - 1])) return false;
  const m = /^#((?=[\p{L}\p{N}_\-/]*[\p{L}_\-])[\p{L}\p{N}_\-/]+)/u.exec(src.slice(pos, pos + 200));
  if (!m) return false;
  if (!silent) { const t = state.push("hashtag", "", 0); t.content = m[1].replace(/\/+$/, ""); }
  state.pos += 1 + m[1].length;
  return true;
});
md.renderer.rules.hashtag = (tokens, idx) => `<a class="tag" href="#" data-tag="${esc(tokens[idx].content)}">#${esc(tokens[idx].content)}</a>`;

// ---- inline fields: [key:: value] and (key:: value) ----
md.inline.ruler.before("link", "inline_field", (state, silent) => {
  const src = state.src, pos = state.pos;
  const c = src.charCodeAt(pos);
  if (c !== 0x5b && c !== 0x28) return false;
  const m = /^[\[(]([\p{L}_][\p{L}\p{N}_ \-]{0,40}?)::[ \t]*([^\])\n]{0,500})[\])]/u.exec(src.slice(pos, pos + 600));
  if (!m) return false;
  if (!silent) { const t = state.push("inline_field", "", 0); t.meta = { key: m[1].trim(), value: m[2].trim() }; }
  state.pos += m[0].length;
  return true;
});
md.renderer.rules.inline_field = (tokens, idx) => {
  const { key, value } = tokens[idx].meta as { key: string; value: string };
  return `<span class="field-chip"><span class="field-key">${esc(key)}</span>${esc(value)}</span>`;
};

// ---- ==highlight== ----
md.inline.ruler.before("emphasis", "highlight", (state, silent) => {
  const src = state.src, start = state.pos;
  if (src.charCodeAt(start) !== 0x3d || src.charCodeAt(start + 1) !== 0x3d) return false;
  if (/\s/.test(src[start + 2] ?? " ")) return false;
  const end = src.indexOf("==", start + 2);
  if (end < 0 || /\s/.test(src[end - 1]) || src.slice(start + 2, end).includes("\n")) return false;
  if (!silent) {
    state.push("mark_open", "mark", 1);
    const oldMax = state.posMax;
    state.pos = start + 2; state.posMax = end;
    state.md.inline.tokenize(state);
    state.pos = end + 2; state.posMax = oldMax;
    state.push("mark_close", "mark", -1);
  }
  state.pos = end + 2;
  return true;
});

// ---- math ----
md.inline.ruler.before("escape", "math_inline", (state, silent) => {
  const src = state.src, start = state.pos;
  if (src.charCodeAt(start) !== 0x24 || src.charCodeAt(start + 1) === 0x24) return false;
  if (/\s/.test(src[start + 1] ?? " ")) return false;
  let end = start + 1;
  for (;;) {
    end = src.indexOf("$", end);
    if (end < 0) return false;
    if (src[end - 1] === "\\") { end++; continue; }
    break;
  }
  const body = src.slice(start + 1, end);
  if (!body || body.includes("\n") || /\s$/.test(body) || /\d/.test(src[end + 1] ?? "")) return false;
  if (!silent) { const t = state.push("math_inline", "", 0); t.content = body; }
  state.pos = end + 1;
  return true;
});
md.renderer.rules.math_inline = (tokens, idx) => `<span class="math-inline" data-tex="${esc(tokens[idx].content)}">${esc(tokens[idx].content)}</span>`;

md.block.ruler.before("fence", "math_block", (state, start, end, silent) => {
  const pos = state.bMarks[start] + state.tShift[start], max = state.eMarks[start];
  if (state.sCount[start] - state.blkIndent >= 4) return false;
  if (state.src.slice(pos, pos + 2) !== "$$") return false;
  const first = state.src.slice(pos + 2, max);
  let content = ""; let next = start; let found = false;
  if (first.trim().length > 2 && first.trimEnd().endsWith("$$")) { content = first.trimEnd().slice(0, -2); found = true; }
  else {
    content = first + "\n";
    for (next = start + 1; next < end; next++) {
      const line = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]);
      if (line.trimEnd().endsWith("$$")) { content += line.trimEnd().slice(0, -2); found = true; break; }
      content += line + "\n";
    }
  }
  if (!found) return false;
  if (silent) return true;
  state.line = next + 1;
  const t = state.push("math_block", "div", 0);
  t.block = true; t.content = content; t.map = [start, next + 1];
  return true;
}, { alt: ["paragraph", "reference", "blockquote", "list"] });
md.renderer.rules.math_block = (tokens, idx, _o, env: any) =>
  `<div class="math-block" data-line="${(tokens[idx].map?.[0] ?? 0) + env.lineOffset}" data-tex="${esc(tokens[idx].content)}">${esc(tokens[idx].content)}</div>`;

// ---- callouts: > [!type] Title ----
md.core.ruler.before("inline", "callout", (state) => {
  const t = state.tokens;
  for (let i = 0; i < t.length - 3; i++) {
    if (t[i].type !== "blockquote_open" || t[i + 1].type !== "paragraph_open" || t[i + 2].type !== "inline") continue;
    const m = /^\[!([\w-]+)\]([+-]?)[ \t]*([^\n]*)(?:\n|$)/.exec(t[i + 2].content);
    if (!m) continue;
    t[i].meta = { callout: { type: m[1].toLowerCase(), fold: m[2], title: m[3].trim() } };
    t[i + 2].content = t[i + 2].content.slice(m[0].length);
    if (!t[i + 2].content.trim()) { t[i + 1].hidden = true; t[i + 3].hidden = true; t[i + 2].content = ""; }
    for (let j = i + 1; j < t.length; j++) if (t[j].type === "blockquote_close" && t[j].level === t[i].level) { t[j].meta = { callout: true }; break; }
  }
});
md.renderer.rules.blockquote_open = (tokens, idx, o, env: any, self) => {
  const c = tokens[idx].meta?.callout as { type: string; fold: string; title: string } | undefined;
  const line = tokens[idx].map ? ` data-line="${tokens[idx].map![0] + env.lineOffset}"` : "";
  if (!c) return `<blockquote${line}>`;
  const title = c.title ? md.renderInline(c.title, { ...env, footnotes: undefined }) : esc(c.type.charAt(0).toUpperCase() + c.type.slice(1));
  const fold = c.fold ? ` data-fold="${c.fold}"${c.fold === "-" ? ' class="callout collapsed"' : ' class="callout"'}` : ' class="callout"';
  return `<blockquote${fold} data-callout="${esc(c.type)}"${line}><div class="callout-title"><span class="callout-icon"></span><span class="callout-title-text">${title}</span></div><div class="callout-body">`;
};
md.renderer.rules.blockquote_close = (tokens, idx) => (tokens[idx].meta?.callout ? "</div></blockquote>" : "</blockquote>");

// ---- block ids: a trailing ` ^id` is an anchor, not text ----
md.core.ruler.before("inline", "block_ids", (state) => {
  const t = state.tokens;
  for (let i = 0; i < t.length; i++) {
    if (t[i].type !== "inline") continue;
    const c = t[i].content;
    const m = /(?:^|[ \t])\^[A-Za-z0-9-]+[ \t]*$/.exec(c);
    if (!m) continue;
    t[i].content = c.slice(0, m.index);
    if (!t[i].content.trim() && t[i - 1]?.type === "paragraph_open" && t[i + 1]?.type === "paragraph_close") { t[i - 1].hidden = true; t[i + 1].hidden = true; }
  }
});

// ---- tasks and source line numbers ----
md.core.ruler.push("tasks_and_lines", (state) => {
  const env = state.env as unknown as Env;
  const t = state.tokens;
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (tok.map && tok.nesting === 1 && tok.type !== "blockquote_open") tok.attrSet("data-line", String(tok.map[0] + env.lineOffset));
    if (tok.type === "list_item_open") {
      // The first inline token inside the item holds "[ ] text".
      let j = i + 1;
      while (j < t.length && t[j].type !== "inline" && t[j].type !== "list_item_close") j++;
      const inl = t[j];
      if (!inl || inl.type !== "inline" || !inl.children?.length) continue;
      const first = inl.children[0];
      const m = first.type === "text" ? /^\[(.)\](?:[ \t]+|$)/.exec(first.content) : null;
      if (!m) continue;
      const rest = first.content.slice(m[0].length);
      const firstLine = inl.content.split("\n")[0].replace(/^\[.\][ \t]*/, "").trim();
      const srcLine = (tok.map?.[0] ?? 0) + env.lineOffset;
      const box = new state.Token("html_inline", "", 0);
      box.content = `<input type="checkbox" class="task-checkbox" data-line="${srcLine}" data-text="${esc(firstLine)}" data-status="${esc(m[1])}"${m[1] !== " " ? " checked" : ""}> `;
      first.content = rest;
      inl.children.unshift(box);
      tok.attrJoin("class", "task-list-item" + (m[1] !== " " ? " task-done" : ""));
    }
  }
});

// ---- code fences ----
md.renderer.rules.fence = (tokens, idx, _o, env: any) => {
  const tok = tokens[idx];
  const lang = (tok.info.trim().split(/\s+/)[0] || "").toLowerCase();
  const line = tok.map ? ` data-line="${tok.map[0] + env.lineOffset}"` : "";
  if (lang && env.app.codeBlocks.has(lang)) {
    const i = env.blocks.push({ lang, src: tok.content }) - 1;
    return `<div class="starbloom-codeblock" data-idx="${i}" data-lang="${esc(lang)}"${line}></div>`;
  }
  let body: string;
  if (lang && hljs.getLanguage(lang)) {
    try { body = hljs.highlight(tok.content, { language: lang, ignoreIllegals: true }).value; } catch { body = esc(tok.content); }
  } else body = esc(tok.content);
  return `<pre class="hljs"${line}><code${lang ? ` class="language-${esc(lang)}"` : ""}>${body}</code></pre>`;
};

// ---- sanitiser ----
let hooked = false;
function ensureHooks() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName === "A" && node instanceof Element) {
      const href = node.getAttribute("href") ?? "";
      if (/^(https?:|mailto:)/i.test(href)) { node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer"); }
    }
  });
}
function sanitize(html: string): string {
  ensureHooks();
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "base", "meta", "link"],
    FORBID_ATTR: ["style", "srcdoc", "formaction"],
    ADD_ATTR: ["target"],
  });
}

// ---- embeds ----
const IMG = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "bmp", "ico"]);
const AUDIO = new Set(["mp3", "wav", "ogg", "m4a", "flac", "webm"]);
const VIDEO = new Set(["mp4", "mov", "mkv", "ogv"]);
const readCache = new Map<string, { mtime: number; text: string }>();

export async function readNoteText(app: AppInternal, path: string): Promise<string> {
  const mtime = app.index.files.get(path)?.mtime ?? -1;
  const hit = readCache.get(path);
  if (hit && hit.mtime === mtime) return hit.text;
  const { content } = await app.api.read(path);
  readCache.set(path, { mtime, text: content });
  return content;
}

export function stripFm(src: string): { body: string; lineOffset: number } {
  const { bodyStart } = splitFrontmatter(src);
  if (!bodyStart) return { body: src, lineOffset: 0 };
  const head = src.slice(0, bodyStart);
  return { body: src.slice(bodyStart), lineOffset: head.split("\n").length - 1 };
}

/** Extract `#Heading` or `#^block` from note text (frontmatter already stripped). */
export function extractSection(text: string, subpath: string): string | null {
  if (!subpath) return text;
  const lines = text.split("\n");
  if (subpath.startsWith("^")) {
    const id = subpath.slice(1);
    const re = new RegExp("\\s*\\^" + id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$");
    const at = lines.findIndex((l) => re.test(l));
    if (at < 0) return null;
    let from = at, to = at + 1;
    const li = /^(\s*)(?:[-*+]|\d+[.)])\s/.exec(lines[at]);
    if (li) {
      while (to < lines.length && lines[to].trim() && (/^\s*/.exec(lines[to])![0].length > li[1].length)) to++;
    } else {
      while (from > 0 && lines[from - 1].trim() && !/^#{1,6}[ \t]/.test(lines[from - 1]) && !/^\s*(```|~~~)/.test(lines[from - 1])) from--;
    }
    const out = lines.slice(from, to);
    out[at - from] = out[at - from].replace(re, "");
    return out.join("\n");
  }
  const want = headingKey(subpath.split("#").pop() ?? subpath);
  let inFence = false; let start = -1; let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/.exec(lines[i]);
    if (!m) continue;
    if (start < 0) { if (headingKey(m[2]) === want) { start = i; level = m[1].length; } }
    else if (m[1].length <= level) return lines.slice(start, i).join("\n");
  }
  return start < 0 ? null : lines.slice(start).join("\n");
}

async function fillEmbed(el: HTMLElement, ctx: RenderCtx, disposables: Disposable[]) {
  const { app } = ctx;
  const target = el.dataset.target ?? "", subpath = el.dataset.subpath ?? "", display = el.dataset.display ?? "";
  const resolved = app.index.resolve(target, ctx.path);
  if (!resolved) {
    el.classList.add("embed-missing");
    el.textContent = `Not found: ${target || subpath}`;
    return;
  }
  const ext = extOf(resolved);
  const url = app.api.rawUrl(resolved);
  if (IMG.has(ext)) {
    const img = document.createElement("img");
    img.src = url; img.alt = display || resolved; img.loading = "lazy";
    const size = /^(\d+)(?:x(\d+))?$/.exec(display);
    if (size) { img.width = Number(size[1]); if (size[2]) img.height = Number(size[2]); img.alt = resolved; }
    el.append(img);
  } else if (ext === "pdf") {
    const f = document.createElement("iframe");
    f.src = url + (subpath.startsWith("page=") ? "#" + subpath : ""); f.className = "embed-pdf"; f.title = resolved;
    el.append(f);
  } else if (AUDIO.has(ext)) {
    const a = document.createElement("audio"); a.src = url; a.controls = true; el.append(a);
  } else if (VIDEO.has(ext)) {
    const v = document.createElement("video"); v.src = url; v.controls = true; el.append(v);
  } else if (ext === "md" || app.index.notes.has(resolved)) {
    const depth = ctx.depth ?? 0;
    const visited = ctx.visited ?? new Set([ctx.path]);
    if (depth >= 3 || visited.has(resolved)) {
      el.classList.add("embed-cycle");
      el.textContent = visited.has(resolved) ? `Circular embed: ${stripMd(resolved)}` : `Embed depth limit: ${stripMd(resolved)}`;
      return;
    }
    el.classList.add("embed-note");
    try {
      const raw = await readNoteText(app, resolved);
      const body = stripFm(raw).body;
      const section = extractSection(body, subpath);
      const head = document.createElement("a");
      head.className = "embed-title"; head.href = "#";
      head.textContent = stripMd(resolved.split("/").pop() ?? resolved) + (subpath ? " > " + subpath : "");
      head.addEventListener("click", (e) => { e.preventDefault(); void app.workspace.openNote(resolved, { newTab: e.metaKey || e.ctrlKey }); });
      const inner = document.createElement("div");
      inner.className = "embed-body";
      el.append(head, inner);
      if (section == null) { inner.textContent = `Section not found: ${subpath}`; return; }
      const d = await renderInto(inner, section, { app, path: resolved, depth: depth + 1, visited: new Set([...visited, resolved]) });
      disposables.push(d);
    } catch (e) {
      el.textContent = `Could not load ${resolved}: ${e instanceof Error ? e.message : e}`;
    }
  } else {
    const a = document.createElement("a");
    a.href = url; a.target = "_blank"; a.rel = "noopener"; a.textContent = resolved;
    el.append(a);
  }
}

/** Split an md-link href into path and subpath on the first literal '#', then decode each part. */
function splitHref(href: string): { target: string; subpath: string } {
  const i = href.indexOf("#");
  const dec = (x: string) => { try { return decodeURIComponent(x); } catch { return x; } };
  return i < 0 ? { target: dec(href), subpath: "" } : { target: dec(href.slice(0, i)), subpath: dec(href.slice(i + 1)) };
}

function resolveLocalSrc(app: AppInternal, path: string, src: string): string | null {
  if (!src || /^([a-z][a-z0-9+.-]*:|\/\/|\/api\/)/i.test(src)) return null;
  const r = app.index.resolve(splitHref(src).target, path, "md");
  return r ? app.api.rawUrl(r) : null;
}

function renderMath(el: HTMLElement, display: boolean) {
  try { katex.render(el.dataset.tex ?? "", el, { displayMode: display, throwOnError: false, output: "htmlAndMathml" }); }
  catch { el.classList.add("math-error"); }
}

/** Render Markdown into `el`. Returns a Disposable that tears down code-block renderers and listeners. */
export async function renderInto(el: HTMLElement, src: string, ctx: RenderCtx): Promise<Disposable> {
  const { app } = ctx;
  let text = src; let lineOffset = 0;
  if (ctx.stripFrontmatter) { const s = stripFm(src); text = s.body; lineOffset = s.lineOffset; }
  const env: Env = { app, path: ctx.path, lineOffset, blocks: [] };
  let html: string;
  try { html = sanitize(md.render(text, env as unknown as never)); }
  catch (e) { html = `<pre class="render-error">${esc(String(e))}</pre>`; }
  el.innerHTML = html;
  const disposables: Disposable[] = [];
  let dead = false;

  el.querySelectorAll<HTMLElement>(".math-inline").forEach((m) => renderMath(m, false));
  el.querySelectorAll<HTMLElement>(".math-block").forEach((m) => renderMath(m, true));

  el.querySelectorAll<HTMLElement>(".starbloom-codeblock").forEach((div) => {
    const b = env.blocks[Number(div.dataset.idx)];
    const renderer = b && app.codeBlocks.get(b.lang);
    if (!renderer) return;
    try {
      const d = renderer(b.src, div, { path: ctx.path, app, inEditor: false });
      if (d) disposables.push(d);
    } catch (e) {
      div.className = "starbloom-codeblock render-error";
      div.textContent = `${b.lang} block failed: ${e instanceof Error ? e.message : e}`;
    }
  });

  el.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
    const raw = img.getAttribute("src") ?? "";
    const r = resolveLocalSrc(app, ctx.path, raw);
    if (r) img.setAttribute("src", r);
    img.loading = "lazy";
  });
  el.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
    const href = a.getAttribute("href") ?? "";
    if (a.classList.contains("wikilink") || a.classList.contains("tag") || href === "#" || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return;
    if (href.startsWith("#")) return; // footnotes / in-page anchors
    const { target, subpath } = splitHref(href);
    const r = app.index.resolve(target, ctx.path, "md");
    a.classList.add("internal-link");
    if (r) { a.dataset.path = r; a.dataset.subpath = subpath; } else a.classList.add("unresolved");
    a.setAttribute("href", "#");
  });

  if ((ctx.depth ?? 0) > 0) el.querySelectorAll<HTMLInputElement>(".task-checkbox").forEach((b) => { b.disabled = true; });
  const embeds = [...el.querySelectorAll<HTMLElement>(".embed[data-target]")];
  await Promise.all(embeds.map((e) => fillEmbed(e, ctx, disposables)));

  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented) return; // an inner (embedded) renderer already handled it
    const target = e.target as HTMLElement;
    const newTab = e.metaKey || e.ctrlKey;
    const wl = target.closest<HTMLAnchorElement>("a.wikilink");
    if (wl && el.contains(wl)) {
      e.preventDefault();
      void app.workspace.followLink(wl.dataset.target + (wl.dataset.subpath ? "#" + wl.dataset.subpath : ""), ctx.path, { newTab });
      return;
    }
    const tag = target.closest<HTMLElement>("a.tag");
    if (tag && el.contains(tag)) { e.preventDefault(); app.openSearch("tag:" + tag.dataset.tag); return; }
    const il = target.closest<HTMLAnchorElement>("a.internal-link");
    if (il && el.contains(il)) {
      e.preventDefault();
      if (il.dataset.path) void app.workspace.openNote(il.dataset.path, { newTab, heading: il.dataset.subpath || undefined });
      else app.ui.notify("Link target not found", "error");
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (anchor && el.contains(anchor) && anchor.getAttribute("href") !== "#") {
      e.preventDefault();
      const id = decodeURIComponent(anchor.getAttribute("href")!.slice(1));
      el.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
      return;
    }
    const title = target.closest<HTMLElement>(".callout-title");
    if (title && el.contains(title)) {
      const bq = title.parentElement!;
      if (bq.dataset.fold) bq.classList.toggle("collapsed");
      return;
    }
  };
  const onChange = (e: Event) => {
    const box = e.target as HTMLInputElement;
    if (!box.classList?.contains("task-checkbox")) return;
    const line = Number(box.dataset.line);
    const nested = box.closest(".embed-body");
    if (nested && nested !== el) return;
    app.api.setTask(ctx.path, line, box.dataset.text ?? "", box.checked).catch((err) => {
      box.checked = !box.checked;
      app.ui.notify("Could not toggle task: " + (err instanceof Error ? err.message : err), "error");
    });
  };
  el.addEventListener("click", onClick);
  el.addEventListener("change", onChange);
  return {
    destroy() {
      if (dead) return;
      dead = true;
      el.removeEventListener("click", onClick);
      el.removeEventListener("change", onChange);
      for (const d of disposables) { try { d.destroy?.(); } catch { /* ignore */ } }
    },
  };
}

/** Synchronous sanitised HTML for a snippet (no post-processing); used for editor table widgets. */
export function renderMarkdownLite(src: string, app: AppInternal, path: string): string {
  const env: Env = { app, path, lineOffset: 0, blocks: [] };
  return sanitize(md.render(src, env as never));
}
