---
aliases: [Home, Start here]
tags: [meta]
---
# Welcome to Starbloom

This is a demo vault. Everything here is a plain Markdown file — open the folder in any editor.

- Links: [[Gardening]], [[Coffee brewing]], [[Projects/Build a treehouse|the treehouse project]]
- Daily reflections live in [[Daily]] notes, e.g. [[2026-11-28]].
- People: [[People/Ada Lovelace]]
- An embed of a section: ![[Coffee brewing#Pour over]]

> [!tip] Try it
> Press **Mod+O** to switch notes, **Mod+P** for commands, **Mod+G** for the graph.

## A query view
```query
from: tag:project
fields: status, due, owner
sort: due asc
view: table
```

## Board of projects
```query
from: path:Projects/
group: status
view: board
```

Inline math $e^{i\pi}+1=0$ and display:

$$\int_0^1 x^2\,dx = \tfrac13$$

| Tool | Use |
|---|---|
| Graph | See connections |
| Threads | Read days as one scroll |

Footnote example.[^1]

[^1]: Footnotes work.
