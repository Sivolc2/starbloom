# Design throughline

**Drafting paper.** Taken from one image in the mood board (a HeronAI landing page): warm off-white
paper, ink-black type, hairline rules with small tick marks, small uppercase monospace labels, and a
single vermilion accent used sparingly (active item, primary action, link hover, the graph's focus
node). Calm and general-purpose; the notes are the colour. Dark mode is the same drawing on graphite.

## Tokens (client/styles/tokens.css — every module uses these variables, never raw colours)

| Variable | Light | Dark | Use |
|---|---|---|---|
| --bg | #f4f1ea | #1a1a18 | paper |
| --bg-2 | #ebe7dd | #222220 | sidebars, code, inputs |
| --bg-3 | #e2ddd1 | #2b2b28 | hover, selection rows |
| --ink | #1d1d1b | #ece8df | body text |
| --ink-2 | #4a4945 | #b9b5ab | secondary text |
| --muted | #8a877e | #7c7a73 | labels, metadata |
| --rule | rgba(29,29,27,.14) | rgba(236,232,223,.14) | hairlines (1px) |
| --accent | #e8462a | #ff6a4d | the one accent |
| --accent-ink | #ffffff | #1a1a18 | text on accent |
| --link | #2f5d8a | #8db4dc | wikilinks |
| --unresolved | #a0522d | #d08a5c | links to missing notes (dashed underline) |
| --hl | rgba(232,70,42,.16) | rgba(255,106,77,.22) | ==highlight==, search hits |
| --font-ui | "Inter", system-ui, -apple-system, "Segoe UI", sans-serif | | UI |
| --font-text | same as UI by default, user-switchable to a serif | | note text |
| --font-mono | "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace | | labels, code |
| --radius | 3px | | corners: nearly square |

Rules: labels/section headers are `--font-mono`, 10.5–11px, uppercase, letter-spacing .08em, `--muted`.
Borders are 1px `--rule`; no drop shadows except popovers (`0 8px 24px rgba(0,0,0,.12)`).
Max note width 760px, line-height 1.65, 16px text. Motion ≤150ms. Focus rings use `--accent`.
