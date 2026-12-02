# What people want from Obsidian alternatives (recon, 2026-12-01)

Standard-tier recon (Brave, HN, Reddit archive, GitHub) to feature-scope **Starbloom**, the open-source
Obsidian alternative started today. Evidence labels: *read* = thread/page read, *snippet* = search
snippet only, *popularity* = stars/points only.

## Signals

- **"Open source" is itself the draw.** HN "Files.md – open-source alternative to Obsidian" (2026-05-18,
  730 pts): many commenters had assumed Obsidian was open source; the author's pitch is "own the software
  that opens your files", tweakable with an LLM. *read* — https://news.ycombinator.com/item?id=48179677
- **"Alternative" means vault compatibility.** Same thread: users expected "feature-parity and API
  compatibility"; the top critique is that Obsidian's moat is the plugin ecosystem. The
  awesome-obsidian-alternatives list defines Tier 1 as: same Markdown, JSON Canvas, wikilinks resolved by
  shortest path suffix, backlinks auto-updated on rename. *read* — https://github.com/slimhk45/awesome-obsidian-alternatives
- **Search is the most-named gap.** r/ObsidianMD "What do you feel Obsidian is currently lacking?"
  (2026-04-17): word-order-sensitive search ("Spaghetti Recipe" vs "Recipe - Spaghetti"), date search,
  Omnisearch as the stand-in. *read* — https://www.reddit.com/r/ObsidianMD/comments/1snrrrz/
- **Backlinks, graph and bases want upgrading.** kepano's own "one improvement for 2026" thread
  (2025-12-16, 282 pts): better/filterable backlinks, "a dedicated way to manage, embed and customize Graph
  views similar to Bases", nested YAML, Bases querying tasks not just files, plugin security, multiplayer,
  self-hosted web version. *read* — https://www.reddit.com/r/ObsidianMD/comments/1pogn6w/
- **Kanban on properties** was a "#1 feature" for some when Obsidian 1.14 shipped it in Bases
  (2026-09-02). *snippet*
- **Tables/databases** keep Notion users from moving (HN, jedimastert). *read*
- **WYSIWYG tables are hard**; several builders cite it (HN, smokel, jatora). *read*
- **Fast capture**: "write a note within 1–2 s of opening; Obsidian takes 10–15 s" (HN, skrobul). *read*
- **AI-first entrants**: OpenKnowledge (HN 2026-06-25, 381 pts: WYSIWYG + MCP + git sync), Tolaria
  (git built in, typed relationships, ~1K upvotes on Reddit), Vaultite (MCP server). *read/snippet*
- **Peers to learn from**: SilverBullet (CodeMirror 6 + queries + Lua, self-hosted), Logseq (blocks),
  Zettlr, TriliumNext, Foam. *read (READMEs)*

## What it meant for Starbloom v0.1 (decisions taken in the build)

1. Open any folder as-is; Obsidian-style link resolution and rename-safe links (Tier 1 compatibility).
2. Order-independent search with operators (tags, props, dates, tasks).
3. Query blocks (table/board/cards/tasks) as fenced code in plain Markdown; board drag edits frontmatter.
4. Graph views saveable as notes (```graph blocks); typed edges from frontmatter `[[links]]`.
5. Plugin API that built-ins use themselves (graph, query, threads, clusters, GTD).
6. Additions for personal workflows: GTD add-on, threads (daily notes read as one scroll), blocks with labels
   (user-written inline or AI-suggested in a sidecar), clustering and retrieval with local TF-IDF or Jev.

Not checked: X/Twitter discussion; Obsidian forum feature-request vote counts.
