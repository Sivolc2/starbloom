# Starbloom

**An open-source, local-first home for your notes.** Starbloom opens any folder of Markdown files
(an existing Obsidian vault included) and gives you live-preview editing, wikilinks and backlinks,
a graph, query views, threads that read many notes as one, and optional AI that never leaves your
machine unless you ask it to.

Your notes stay plain `.md` files. Starbloom adds nothing you can't read in any other editor, and
its own settings live in a single `.starbloom/` folder you can delete at any time.

> Status: v0.1, early. Works well on a laptop vault; expect rough edges. MIT licensed.

## Why another one

People asked for these things in 2026 threads about Obsidian and its alternatives, and Starbloom
starts from them (sources in [docs/RESEARCH.md](docs/RESEARCH.md)):

- **Open source, open vault.** Same Markdown, same `[[wikilinks]]` resolved the same way (shortest
  path, same-folder first), links rewritten when you rename or move.
- **Search that finds things.** Word order doesn't matter (`spaghetti recipe` finds
  "Recipe - Spaghetti"), with operators for tags, properties, tasks and dates.
- **Views without a database.** A fenced ```` ```query ```` block turns notes into a table, a
  Kanban board (drag a card and the frontmatter changes), cards or a task list.
- **Graphs you can save.** A ```` ```graph ```` block is a saved graph view inside any note.
  Frontmatter links (`author: "[[Ada]]"`) become typed, labelled edges.
- **Threads.** Read a folder of daily notes as one continuous scroll with a timeline, pull the same
  section ("Evening reflection") out of every day, or follow a tag across months.
- **Blocks with labels.** Every paragraph is a block you can label inline
  (`[kind:: decision]`, Dataview-compatible). A classifier can suggest labels; suggestions live in a
  sidecar file until you accept them, so your prose stays clean.
- **Clusters and retrieval.** Find the themes running through your notes and the passages related to
  the one you're reading. Built-in TF-IDF works offline; plug in any OpenAI-compatible endpoint
  (Ollama, OpenRouter, your own model) for embeddings and naming.
- **Getting Things Done**, as an optional plugin: one-key capture, a guided inbox-processing flow,
  next actions by context, waiting-for, stalled-project detection and a weekly review. All plain
  Markdown tasks.
- **A plugin API the built-ins use themselves.** Graph, queries, threads, clusters and GTD are all
  plugins written against the same public API in [`client/plugin-api.ts`](client/plugin-api.ts).

## Quick start

Requires Node.js 23.6 or newer (Starbloom runs its TypeScript directly).

```bash
git clone https://github.com/Sivolc2/starbloom.git
cd starbloom
npm install
npm run build
node server/cli.ts ./demo-vault        # or the path to your own vault
```

Open http://127.0.0.1:4517. Try it on a copy of your vault first.

Development: `node server/cli.ts ./demo-vault --port 4517` in one terminal and
`npx vite` in another (it proxies `/api` to 4517), then open the Vite URL.

## Keys

| Keys | Action |
|---|---|
| Mod-O | Quick switcher (Enter on no match creates the note) |
| Mod-P | Command palette |
| Mod-Shift-F | Search |
| Mod-G | Graph |
| Mod-E / Mod-Shift-E | Source mode / reading mode |
| Mod-Shift-D | Today's daily note |
| Alt-[ / Alt-] | Previous / next note in thread |
| Mod-Shift-I | GTD: capture to inbox |
| Mod-Alt-G | GTD: dashboard |

Mod is Cmd on macOS and Ctrl elsewhere.

## Markdown

CommonMark + GFM (tables, task lists, strikethrough, footnotes) plus the Obsidian extensions people
rely on: `[[links]]`, `[[note#heading]]`, `[[note#^block]]`, `[[note|alias]]`, `![[embeds]]` of notes,
sections, blocks, images, PDFs, audio and video; `#nested/tags`; YAML frontmatter properties;
callouts (`> [!note]`); `==highlights==`; `$math$` and `$$math$$` (KaTeX); `%%comments%%`; inline
fields (`key:: value`, `[key:: value]`).

## Query blocks

````markdown
```query
from: tag:project -[status:done]
where: due < 2027-01-01 and owner exists
fields: status, due, owner
sort: due asc
group: status
view: board        # table | list | board | cards | tasks
```
````

`from:` uses the search language. `where:` supports `= != > < >= <= contains exists !exists`.
Fields include any frontmatter key or inline field and `file.name`, `file.folder`, `file.mtime`,
`file.ctime`, `file.size`, `file.tags`, `file.links`, `file.backlinks`, `file.words`.

## AI, privacy and Jev

By default nothing leaves your machine: clustering, related passages, retrieval and label
suggestions use a built-in TF-IDF model and a nearest-centroid classifier trained on the labels you
have already written. To use a model, set `ai.embeddings` and/or `ai.chat` in
`<vault>/.starbloom/config.json` to any OpenAI-compatible endpoint. The API key is read from the
environment variable you name in `apiKeyEnv` and is never written to disk:

```json
{
  "ai": {
    "chat": { "provider": "openai-compatible", "baseUrl": "https://openrouter.ai/api/v1", "model": "your/model", "apiKeyEnv": "OPENROUTER_API_KEY" },
    "embeddings": { "provider": "openai-compatible", "baseUrl": "http://127.0.0.1:11434/v1", "model": "nomic-embed-text" },
    "labels": { "kind": ["idea", "decision", "question", "insight", "feeling", "action"] }
  }
}
```

## Security model

The server binds to 127.0.0.1, rejects requests whose `Host` isn't local (DNS rebinding) and
cross-origin writes, refuses paths outside the vault (including via symlinks), never hard-deletes
(deleted notes go to `.trash/`), and serves attachments with `nosniff` and SVG/HTML sandboxed.
Note HTML is sanitized with DOMPurify. Vault plugins (`.starbloom/plugins/`) only load when you
start the server with `--allow-vault-plugins`, because a plugin runs with full access to your notes;
a vault's own config file can never switch them on, so opening a downloaded vault is safe.

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md). In short: `core/` is pure TypeScript shared by server and
client (parsing, link resolution, search, queries, rename planning, blocks); `server/` is a small
Node HTTP server with a file watcher; `client/` is vanilla TypeScript with CodeMirror 6; `plugins/`
holds optional feature packs. Tests: `npm test`.

## Roadmap

Desktop app (Tauri) · JSON Canvas · Mermaid · image paste into the vault · git sync · mobile layout
polish · plugin sandboxing · Obsidian plugin compatibility shims.

## Credits

Starbloom is a new codebase. It learns from the people who built and wrote about Obsidian, Logseq,
SilverBullet, Zettlr, Foam, Tolaria, Files.md and OpenKnowledge, and from the
[awesome-obsidian-alternatives](https://github.com/slimhk45/awesome-obsidian-alternatives) community.
Built on CodeMirror, markdown-it, KaTeX, DOMPurify, d3-force, highlight.js and yaml.

## License

MIT
