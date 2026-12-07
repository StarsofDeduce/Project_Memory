---
name: memory-cross-project
description: >-
  Retrieve targeted cross-project working memory slices via `memory_link` without
  reading entire external MEMORY.md files. Use when aligning contracts, interfaces,
  or shared conventions across linked repositories.
---

# Memory Cross-Project — Progressive Section Slicing

Never call `read_file` on an entire linked project's `MEMORY.md` unless explicitly asked to inspect the full file. Instead:

1. Check the **Linked Projects** index (`## 6. Linked Projects`) or call `memory_link(action="list")` to see known sibling/linked workspaces and their 1-line fingerprints.
2. Identify the exact 1–2 sections you actually need:
   - `focus`: current milestone, status, blockers
   - `decisions`: architectural contracts, rules, pitfalls
   - `map`: compact directory layout and tech stack
   - `next`: upcoming roadmap items
   - `sessions`: recent 1-line session changes
3. Fetch ONLY those sections with `memory_link(action="fetch_section", target="<project>", sections=["decisions", "map"])` (default cap <= 350 tokens).
4. If two projects should stay linked permanently, bind them once via `memory_link(action="add", target="<path-or-name>")`.
