# apply-style

A [Claude Code](https://claude.com/claude-code) plugin that applies a
**copydesigner Style Bundle** (`DESIGN.md` + `theme.css` + `shadcn.css`) to a
project. It's shadcn-aware but shadcn-optional.

## Install

```
/plugin marketplace add kashnigahbaruda/apply-style
/plugin install apply-style@copydesigner
```

## Use

1. Generate a Style with [copydesigner](https://github.com/) and download its
   Bundle artifacts (`DESIGN.md`, `theme.css`, `shadcn.css`).
2. Drop them into your project at `design/<style-slug>/`.
3. Run the skill:

```
/apply-style                          # style your installed shadcn components
/apply-style @src/routes/index.tsx    # review one page against the Style
```

## What it does

- **shadcn projects** (a `components.json` with a resolvable `aliases.ui`):
  - *UI pass* — deterministic className edits to installed shadcn primitives
    (Button, Card, Badge, …) so radius, shadow, and signature flourishes match
    the Style.
  - *Interpretive review* — point it at a page/layout file and it proposes
    alignment edits (imagery, layout, navigation, footer, links) from the
    Bundle's narrative guidance.
- **Any other project** (no `components.json`): an interpretive, agent-driven
  pass — it wires the Style's tokens in and aligns the files you point it at, by
  hand via the Edit tool. No automated className rewriting.

Works for shadcn React, shadcn-svelte, shadcn-solid, and plain Tailwind / other
projects.

---

The skill is developed and dogfooded inside the (private) copydesigner repo and
published here as a derived artifact. File issues against copydesigner.
