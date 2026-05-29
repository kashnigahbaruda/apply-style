---
name: apply-style
description: Apply a copydesigner Bundle (DESIGN.md + theme.css + shadcn.css) to a project — shadcn-aware but shadcn-optional. In a shadcn project (has components.json), two modes: (a) UI-component mode rewrites className strings on installed shadcn primitives (Button/Card/Badge etc.) so radius, shadow, and signature flourishes match the Style; (b) Interpretive mode reviews a target page/layout file against DESIGN.md's narrative guidance (imagery, layout, do's/don'ts) and proposes Edit-tool changes. In a non-shadcn project (no components.json), it falls back to an interpretive, agent-driven pass that uses DESIGN.md + theme.css as a guide — no automated className rewriting. Works for shadcn React, shadcn-svelte, shadcn-solid, and plain Tailwind / other projects. Reads the Bundle path from CLAUDE.md (`<!-- apply-style:bundle=… -->` marker) so the user doesn't need to re-specify it. Can also fetch a Bundle straight from a running copydesigner instance: pass a copydesigner Style URL (e.g. `http://localhost:3000/style/<slug>`) and the skill downloads the Bundle into `design/<slug>/` before applying it. Use when the user runs `/apply-style`, says "apply the design", "restyle shadcn components", "review this page against the Style", passes a copydesigner URL, or after `npx shadcn add <thing>` to style a newly installed primitive.
---

# apply-style

`discover.mjs` reports a **`projectKind`**: `shadcn` (a `components.json` with a resolvable `aliases.ui`) or `universal` (anything else). Branch on it before picking a mode.

## shadcn projects — two modes

| Invocation | Mode | What it does |
|---|---|---|
| `/apply-style` | **UI pass** | Deterministic regex edits to installed shadcn primitives in `aliases.ui` directory |
| `/apply-style @src/routes/page.tsx` | **Interpretive review** | Reads DESIGN.md narrative sections + the target file, proposes alignment edits (imagery, layout, component usage) via the Edit tool |
| `/apply-style ./styles/foo/` | **UI pass with explicit bundle** | Same as UI pass but uses the given Bundle path instead of probing |
| `/apply-style http://localhost:3000/style/foo` | **Fetch then UI pass** | Downloads the Bundle from a copydesigner URL into `design/foo/`, then runs the UI pass |

## non-shadcn projects — one mode

No `components.json` ⇒ **universal mode**: an interpretive, agent-driven pass only — no className rewriting, no `propose-edits.mjs`. See [Universal mode](#universal-mode).

## Quick start

```
/apply-style                                  # UI pass; bundle path from CLAUDE.md or probe
/apply-style @src/routes/index.tsx            # interpretive review of the landing page
/apply-style http://localhost:3000/style/foo  # fetch the Bundle from copydesigner, then UI pass
```

## Workflow

0. **Fetch from a URL first (only if the arg is an `http(s)` URL).** Run `node "$CLAUDE_SKILL_DIR/scripts/fetch-bundle.mjs" <url>`. It accepts either the browser URL (`…/style/<slug>`) or the API URL (`…/api/styles/<slug>/bundle`), downloads the Bundle, and writes it to `<projectRoot>/design/<slug>/`. It prints `{ bundleDir, slug, title, written, overwrote }`. Use that `bundleDir` as the `BUNDLE_ARG` for `discover.mjs` in step 1, and the `title` for `save-config.mjs`. The Bundle lands at the recommended `design/<slug>/` location, so skip the relocation offer in step 1 — just persist the marker once the run succeeds. If `overwrote` is `true`, mention that an existing `design/<slug>/` was refreshed.

1. **Resolve the Bundle.** Run `node "$CLAUDE_SKILL_DIR/scripts/discover.mjs" [BUNDLE_ARG]`. It returns `{ projectKind, bundle, bundleSource, uiDir, uiFiles, tailwindVersion, entryCss, componentsJsonPath, componentsJsonCandidates, ... }`. `projectKind` is `shadcn` or `universal`; `bundleSource` is one of `arg` / `claude-md` / `probe` / `none`. (In universal mode `uiDir` is `null` and `uiFiles` is `[]`.)
   - If `none`: ask the user where the Bundle is, then re-run with the path.
   - **Monorepos:** `discover.mjs` finds `components.json` even when it lives in a sibling workspace — it scans `apps/*` and `packages/*` down from cwd, and resolves `aliases.ui` across package boundaries (via tsconfig `paths` like `@workspace/ui/*`, or the `node_modules` workspace symlink). So the shadcn `ui` dir in `packages/ui` is found whether you run from the monorepo root or from `apps/web`. If `componentsJsonCandidates` is non-empty, the repo has multiple shadcn packages resolving to **different** ui dirs — show them and ask the user which package to style (or have them re-run from inside it) before proceeding.
   - **Recommended Bundle location** is `<projectRoot>/design/<style-title-slug>/` (slug = title lowercased, non-alphanumerics collapsed to `-`, e.g. `"Quiet Ledger"` → `quiet-ledger`). Read the Style title from the `# <Title>` heading at the top of the Bundle's `DESIGN.md`.
   - If `arg` or `probe` and the bundle is NOT at the recommended location (e.g. it's under `tmp/`, or named after the source URL like `chatbase-co-2`): once the run succeeds, **offer to relocate** before persisting. Surface the exact two-step (don't run silently):
     1. `mv <current-bundle-dir> design/<slug>` (create `design/` first if needed).
     2. `node "$CLAUDE_SKILL_DIR/scripts/save-config.mjs" ./design/<slug> "<Style Title>"`.
   - If `arg` or `probe` and the bundle is already at `design/<slug>/` (or the user declines relocation), just persist via `node "$CLAUDE_SKILL_DIR/scripts/save-config.mjs" <BUNDLE_PATH> <STYLE_TITLE>`. The script's JSON output includes `isAtRecommendedLocation` so you can confirm the check.
   - **When `projectKind` is `universal`, append `--universal`** to the `save-config.mjs` call (e.g. `… save-config.mjs ./design/<slug> "<Style Title>" --universal`) so the CLAUDE.md prose describes the interpretive pass instead of the shadcn UI pass.

2. **Merge the Style's tokens into your entry stylesheet.** (shadcn only — universal mode wires tokens in its own step.) Don't `@import` the Bundle's CSS from `design/<slug>/` — that vendors a copy and leaves the project's real tokens elsewhere. Instead **merge the token definitions into the project's own entry stylesheet** (`discover.entryCss` — its name varies: `styles.css`, `globals.css`, `app.css`, `index.css`, …). The `design/<slug>/` Bundle stays as the source-of-truth reference artifact; nothing imports it at build time.

   This is an interpretive Edit (block-merging is a judgement call), so **show the full diff and apply only on the user's accept** — there's no script for it. Steps:
   - Read the Bundle's `theme.css` and `shadcn.css`, and the project's entry CSS.
   - **`@theme`**: merge the body of `theme.css`'s `@theme { … }` into the project's existing `@theme { … }` block. If the project has none, create one immediately after `@import "tailwindcss";`. On token-name conflicts the Style's value wins; **preserve** project-only tokens the Style doesn't mention. Carry over the `@custom-variant dark (…)` line (if present) above the block.
   - **shadcn `:root` / `.dark`**: merge `shadcn.css`'s `:root { … }` variable mappings (and its `.dark { … }` block, if present) into the project's `:root` / `.dark`. Same conflict rule — Style wins, project-only vars preserved.
   - **Clean up**: remove any now-redundant `@import ".../design/<slug>/theme.css"` / `shadcn.css` lines the merge replaces. Leave unrelated imports (fonts, `signatures.css`, plugins) untouched.
   - **Tailwind v3 consumers**: the `@theme` block is inert. Translate the token *values* into the project's `tailwind.config.*` / `:root` instead (same as universal-mode v3 wiring below).

3. **Pick the mode.** First branch on `discover.projectKind`:
   - `universal` → **[Universal mode](#universal-mode)** (interpretive only — there is no `uiDir`). Skip the arg-based UI-pass routing below.
   - `shadcn` → route by the user's arg:
     - No arg, or arg is the bundle dir → **UI pass**.
     - Arg is a path or `@path` to a file or dir under `uiDir` → **UI pass scoped to that subset**.
     - Arg is a path or `@path` to anything else (a route, layout, page) → **Interpretive review**.

## UI pass

4. **Parse the Component entries** with `node "$CLAUDE_SKILL_DIR/scripts/parse-design.mjs" <DESIGN.md>` → array of `{ name, mapsTo: { shadcnPrimitive, variant }, anatomy, states, signatureFlourish, … }`. Keys by `shadcnPrimitive.toLowerCase()`.

5. **For each `*.tsx | *.ts | *.svelte` file in scope:**
   - Filename without extension matches a primitive (case-insensitive). Collect **all** entries that match (e.g. Button can have `default` + `outline`).
   - No matching entries → skip silently.
   - Write the matching entries to a temp JSON file (an array) and call `node "$CLAUDE_SKILL_DIR/scripts/propose-edits.mjs" <file> <entries-json>` **once**. The script aggregates per primitive and emits each edit ready to apply: scope edits come first, then file-wide `replaceAll: true` edits, then any `manual: true` items.
   - Show the diff. Apply each edit via the Edit tool, **in the order returned**, using the `replaceAll` field to drive `replace_all`. The script merges all operations targeting the same variant scope (shadow + signature + …) into one literal swap, so don't try to combine or split edits yourself.

6. **Signature CSS.** If any matched entry has a `signatureFlourish.css`, write or append to `signatures.css` next to the entry CSS, and ensure the entry CSS imports it (surface the `@import "./signatures.css";` line for the user to confirm — don't auto-edit the entry CSS).

## Interpretive review

7. **Read the relevant DESIGN.md sections.** Use the Read tool on the parsed DESIGN.md path. Focus on `## Images`, `### Layout`, `## Do's and Don'ts`, `## Tier 3 — Component slots`, and any Component entries whose `whereSeen` mentions a context that matches the target (hero, pricing, etc.). Also consult the non-shadcn universals — `## Navigation` (desktop + mobile), `## Footer`, and `## Links` — whenever the target file contains a header, footer, hamburger, body link, or "Read more →" pattern. These cover surfaces that aren't shadcn primitives, so a coding agent has to bring them in by hand.

8. **Read the target file(s).** With the Read tool.

9. **Propose edits.** For each kind of mismatch, use Edit:
   - **Imagery / Images**: if the page uses `<img>` or stock-photo-shaped sources that contradict DESIGN.md's `## Images` block (aspect ratio, widthMode, radius, treatment) or the prose `## Imagery` description, suggest replacements or `alt`/wrapper changes that bring imagery in line.
   - **Navigation**: if the page has a header, compare against `## Navigation` (desktop layout, logo placement, active-state treatment, hamburger style). Propose changes to header background, padding, link colors, and the mobile drawer.
   - **Footer**: if the page has a footer, compare against `## Footer`. Flag missing footer altogether; propose layout, background, and link-color edits when the structured table has concrete values.
   - **Links**: for body, header-nav, footer, and "Read more →" inline-CTA links, compare against `## Links`. Bring underline behavior, hover, focus, and weight in line.
   - **Layout**: if the page uses container widths or section gaps that contradict the Bundle's `--container-max` / `--section-gutter-y`, propose class changes.
   - **Component usage**: if the page uses raw HTML where a styled shadcn primitive would match the Style better (e.g. `<button>` instead of `<Button>`), propose substitution.
   - **Do's/Don'ts**: if the file violates an explicit Don't from DESIGN.md (e.g. "Don't use heavy gradients"), flag it.

   Don't apply mechanically — these are interpretive. Show the user each proposal and reason; let them accept or reject.

## Universal mode

Triggered when `discover.projectKind === 'universal'` (no `components.json`, so there are no installed shadcn primitives to rewrite). This pass is **interpretive and agent-driven** — you read the Bundle and apply it by hand via the Edit tool. **Never call `propose-edits.mjs`** here: there is no `uiDir` and no deterministic className contract to lean on. (Rationale recorded in copydesigner's ADR-0007, apply-style universal fallback.)

The goal that overrides everything: **make the result match the source site the Style was captured from.** DESIGN.md is your proxy for that site — use *all* of it, not just the narrative sections.

10. **Wire the tokens in.** Look at `discover.tailwindVersion`:
    - **`v4`** → **merge** the body of `theme.css`'s `@theme { … }` block into the project's own entry stylesheet (`discover.entryCss`), into its existing `@theme { … }` (or a new one right after `@import "tailwindcss";`). Don't `@import` the Bundle — merge so the Style's palette / spacing / radii live in the project's canonical stylesheet and light up as utilities. Style wins on conflicts; preserve project-only tokens; carry over `@custom-variant dark` + any `.dark {}`. The `design/<slug>/` Bundle stays a reference artifact.
    - **`v3` / `unknown` / no entry CSS** → theme.css's `@theme` block is inert here. Instead, translate the token *values* from `theme.css` (and the token tables in DESIGN.md) into whatever the project actually uses — its `tailwind.config.*`, `:root` CSS variables, or hand-written CSS. Adapt; don't assume utilities exist.
    - `shadcn.css` is **not** used in universal mode — it only remaps shadcn variable names.
    - Token wiring is a normal interpretive Edit: show the proposed change and let the user accept before applying.

11. **Pick the surface(s) to align.**
    - `/apply-style @<file>` → align that file.
    - bare `/apply-style` → after wiring tokens, **ask the user which file(s) / area to align** (e.g. `@src/routes/index.tsx`). Don't auto-fan across the whole project.

12. **Align each file against the whole Bundle.** Read the target file and consult *all* relevant DESIGN.md content — the narrative sections (`## Images`, `### Layout`, `## Navigation`, `## Footer`, `## Links`, `## Do's and Don'ts`) **and** the token tables / Component anatomy (colors, typography, spacing, radii, shadows). No script consumes the Component anatomy here, so you apply it yourself: bring each component's radius / shadow / color / type into line using the project's own styling mechanism (utility classes if Tailwind, otherwise CSS). Propose each edit with reasoning; let the user accept or reject. The interpretive table in REFERENCE.md ("DESIGN.md sections by target type") still applies.

## Report

After any mode, print:
- Bundle: which one + how it was resolved (arg / CLAUDE.md / probe), and `projectKind`.
- UI pass: components matched, components skipped (no entry), files edited, files left alone (already applied), Style components that aren't installed in this project (so user knows what's available to install).
- Interpretive: target file, sections of DESIGN.md consulted, edits proposed / applied.
- Universal: Tailwind version detected, how tokens were wired (theme.css `@import` vs adapted values), target file(s), edits proposed / applied.

## Idempotency

The skill is safe to re-run. UI-pass edits detect already-applied state by looking for the named utility (`rounded-button`, `shadow-soft-lift`, the signature class) — `propose-edits.mjs` skips any target the file already contains. Interpretive edits are shown to the user before applying, so re-runs don't accidentally double-edit.

## Scripts

All `.mjs`, Node 18+, no deps:

- `scripts/fetch-bundle.mjs <URL>` — download a Bundle from a running copydesigner instance (accepts a `…/style/<slug>` or `…/api/styles/<slug>/bundle` URL) and write it to `design/<slug>/`. Prints `{ bundleDir, slug, title, written, overwrote }`. Run before `discover.mjs` when the arg is an http(s) URL.
- `scripts/discover.mjs [BUNDLE_DIR]` — locate Bundle (via arg, CLAUDE.md marker, or probe), detect `projectKind`, read components.json (shadcn), list UI files, sniff Tailwind version + entry CSS. Monorepo-aware: scans `apps/*` / `packages/*` for components.json and resolves `aliases.ui` across workspaces (tsconfig `paths` or `node_modules` symlink).
- `scripts/read-config.mjs` — extract the CLAUDE.md marker (`<!-- apply-style:bundle=PATH -->`). Used by discover.
- `scripts/save-config.mjs <BUNDLE_PATH> [TITLE] [--universal]` — write/update the CLAUDE.md `## Applied design Style` section. Pass `--universal` for non-shadcn projects so the prose matches the interpretive pass.
- `scripts/parse-design.mjs <DESIGN.md>` — parse Component entries to JSON.
- `scripts/propose-edits.mjs <FILE> <ENTRIES_JSON>` — compute className edits for one file given **all** matching entries (an array). Aggregates per primitive: file-wide edits when entries agree, variant-scoped edits when they don't.

## Edit rules

See **[REFERENCE.md](REFERENCE.md)** for the full mapping table (anatomy → className edits, signature CSS handling, cva-variant-aware editing, framework quirks, interpretive-mode guidance).
