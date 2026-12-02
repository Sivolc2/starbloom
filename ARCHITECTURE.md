# Starbloom architecture

Starbloom is a local web app: a small Node server that owns one vault folder, and a browser client.
Notes are plain Markdown files on disk; nothing else is required. Starbloom's own settings live in
`<vault>/.starbloom/` (config.json, cache/, plugins/). `.obsidian/` is left untouched, so an Obsidian
vault opens as-is and can still be opened in Obsidian.

```
core/      pure TypeScript shared by server and client (no DOM, no fs)
  parse.ts         note -> NoteMeta (frontmatter, links, tags, headings, tasks, blocks)
  types.ts         shared types: THE CONTRACT
  vault-index.ts   VaultIndex: link resolution, backlinks, tags, graph data
  search.ts        search query language + scoring
  query.ts         ```query blocks: parse + run against the index
  rename.ts        plan link rewrites for moves/renames
  frontmatter-edit.ts  set/unset YAML keys preserving comments and order
  segments.ts      split notes into passages (heading/paragraph/daily) for threads, clustering, retrieval
server/    Node >= 23.6, runs .ts directly (type stripping): only erasable TS syntax — no enums,
           namespaces or parameter properties; imports use explicit .ts extensions.
  cli.ts           `starbloom [vault] [--port N] [--host 127.0.0.1] [--open]`
  server.ts        HTTP routes, static client, SSE
  vault.ts         fs access, path safety, watcher, in-memory content cache
  ai/              TF-IDF, optional embeddings, clustering, retrieval
client/    Vite + vanilla TS + CodeMirror 6. No framework.
  api.ts           typed HTTP client (contract with server)
  plugin-api.ts    StarbloomApp / StarbloomPlugin (contract with plugins)
  main.ts, app.ts  app shell implementing StarbloomApp
  editor/          live-preview editor
  render/          reading view renderer (markdown-it)
  ui/              file tree, tabs/splits, palette, switcher, sidebars
  views/           graph, query, thread, clusters — each a StarbloomPlugin
  plugins.ts       list of built-in plugins
plugins/gtd/       Getting Things Done, a StarbloomPlugin
```

## HTTP API (server must implement exactly; client/api.ts is the reference)

All paths are vault-relative with forward slashes. The server rejects absolute paths, `..`
segments, NUL bytes and anything resolving outside the vault (also via symlinks) with 400.
Writes to `.obsidian/`, `.git/`, `.trash/` are rejected (403). Binds 127.0.0.1 by default.

| Method | Route | Body / query | Response |
|---|---|---|---|
| GET | /api/vault | | `VaultSnapshot` |
| GET | /api/file?path= | | text body, header `x-mtime` |
| PUT | /api/file?path= | text; optional header `x-base-mtime` | `{mtime, note?}`; 409 `{mtime, content}` if disk mtime ≠ base |
| POST | /api/create | `{path, content}` | `{path, mtime}`; 409 if exists; creates parent folders |
| POST | /api/rename | `{from, to, updateLinks}` | `{moved[], updated[]}` (file or folder); 409 if target exists |
| POST | /api/delete | `{path}` | `{trashedTo}` (moved into `.trash/`, never unlinked) |
| POST | /api/mkdir | `{path}` | `{path}` |
| POST | /api/append | `{path, text}` | `{mtime}` (creates file + folders if missing) |
| POST | /api/frontmatter | `{path, set, unset}` | `{mtime}` |
| POST | /api/task | `{path, line, text, done}` | `{mtime}`; 409 if line's task text ≠ text |
| POST | /api/move-line | `{from, line, text, to, heading?, replaceWith?}` | `{ok}`; 409 if line text mismatch |
| GET | /api/search?q=&limit= | | `{results: SearchResult[]}` |
| GET | /api/mentions?path= | | `{mentions: Mention[]}` unlinked mentions of the note's title/aliases |
| POST | /api/config | partial `StarbloomConfig` | full config (written to .starbloom/config.json) |
| GET | /api/raw/<path> | | file bytes, correct content-type, `x-content-type-options: nosniff`; svg/html served as attachment-safe (CSP sandbox) |
| GET | /api/events | | SSE stream of `ChangeEvent` (`data:` JSON lines) |
| GET | /api/ai/status | | `{embeddings, chat, segments, ready}` |
| GET | /api/ai/segments?q= | | `{segments: Segment[]}` |
| POST | /api/ai/cluster | `{query?, k?, name?, granularity?: "passages"\|"notes", headings?: boolean}` | `{clusters: Cluster[], method}`; notes mode: one segment per note (id `note:<path>`); `headings` (default: on when the scope is mostly the daily folder) adds the heading trail as a weak TF-IDF feature |
| POST | /api/ai/summarize | `{query?}` or `{blockIds?: ["path#id"]}` | `{summary, method}`; sends at most ~6k characters of excerpts (even sample over time) to `ai.chat` with a 45 s timeout; 400 if chat is not configured, 404 if nothing matches, 502 if the model fails |
| GET | /api/ai/entries?q=&limit= | | `{entries: DatedEntry[]}`: dated entries (day markers such as `### Nov 22`, `2026-11-22`, `11/22`, `22 Nov`) inside notes in scope, sorted by date; `{path, date, startLine, endLine (exclusive), heading, preview}` |
| GET | /api/ai/related?path=&limit= | | `{hits: RelatedHit[]}` |
| GET | /api/ai/retrieve?q=&limit= | | `{hits: RelatedHit[], method}` |

Unknown `/api/*` → 404 JSON `{error}`. Errors are JSON `{error: string}`.
Any non-API GET serves the built client (`dist/`), falling back to `index.html`.

## Search language (core/search.ts) — used by search pane, graph filters, query `from:`, thread scope

Space-separated terms are ANDed and order-independent (`spaghetti recipe` matches "Recipe - Spaghetti").
`"exact phrase"`, `-term` (negate any term/filter), `OR` between two terms,
`tag:project` (also matches nested `project/x`; `#project` is shorthand), `path:Work/` , `file:name`,
`title:x`, `[status:done]` or `prop:status=done` (`prop:status` = has key), `has:tasks`, `task:todo` / `task:done`,
`links:Note` (links to), `from:Note` (linked from Note), `modified:>2026-01-01`, `created:<2026-02`, `line:(a b)` both on one line.
Meta-only filters run on the client; content terms need the server.

## Live state
The server watches the vault (fs.watch recursive, debounced) and pushes `ChangeEvent`s; the client
index applies them. The client autosaves 400 ms after typing, sending `x-base-mtime`; on 409 it
shows a conflict banner (keep mine / take disk / open diff) instead of overwriting.

## Blocks and labels
Notes stay plain Markdown. `core/blocks.ts` splits a note into `Block`s (paragraph, list item, task,
quote, callout, code, table, heading). A block's user labels are its inline `#tags` and inline fields
(`[kind:: decision]`, Dataview-compatible). Classifier suggestions are stored in the sidecar
`.starbloom/labels.json` keyed by block id and shown as faint chips until accepted; accepting writes
`[field:: value]` into the text, dismissing records the dismissal so it is not suggested again.
Label accept/remove re-reads the note from disk (inside the per-note lock, realpath-checked against the vault root) so an edit the watcher has not indexed yet is never overwritten. Classifiers: `local` (nearest-centroid TF-IDF trained on the labels you already wrote, fully offline)
or the configured OpenAI-compatible chat model (OpenRouter/Jev, Ollama, ...). Nothing leaves the
machine unless `ai.chat` / `ai.embeddings` are configured.

| Method | Route | Body | Response |
|---|---|---|---|
| POST | /api/blocks | `{query, fields}` | `{blocks: Block[]}` |
| POST | /api/blocks/classify | `{query?, field?, useChat?, limit?}` | `{suggested, method}` |
| POST | /api/blocks/label | `{path, blockId, field, value, action}` | `{mtime?}` |

### Day markers
Journals are often long running notes, not one note per day. `core/blocks.ts` treats a heading or a standalone line
(optionally bold, optionally ending `:`/`-`) that is only a date as a day marker: `Nov 22`, `Tuesday, November 4th, 2026`,
`22 Nov`, `2026-11-22`, `11/22` (US order; `NUMERIC_DATE_ORDER`). A marker dates every following block until the next
marker or a non-date heading of the same or higher level. Markers in code fences and dates mid-sentence are ignored.
A marker without a year takes, in order: the file name's year, frontmatter `date`/`created`, the nearest earlier marker
with a year, the file mtime's year (rolled back one year if that day would be after mtime). A daily-note file name
still wins; frontmatter is the fallback for blocks before any marker. `noteEntries(path, src, {mtime})` lists a note's
entries; the `entries` thread mode reads them across all notes.

## Server AI module
`server/ai/index.ts` exports `createAiRoutes(host: AiHost)` returning
`(req, res, url) => Promise<boolean>` (true if it handled the request). The server calls it for every
`/api/ai/*` and `/api/blocks*` request before its own 404. `AiHost` is defined in `server/ai/host.ts`.
