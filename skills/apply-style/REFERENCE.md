# apply-style — REFERENCE

Detailed rules for the className edits the skill performs, the parsing contract with DESIGN.md, and framework-specific quirks.

## Component entry format (parsing contract)

A Component entry in DESIGN.md looks like this (produced by `src/server/pipeline/render.ts::renderComponentEntry`):

```md
### Primary action button
**Maps to:** shadcn `<Button>`  (or `<Button variant="outline">`, or `Custom`)
**Role:** cta

**Anatomy:**
- `background`: `var(--color-primary)` → `var(--color-deep-black)` → `#09090b`
- `foreground`: `var(--color-primary-foreground)` → `var(--color-pure-canvas)` → `#ffffff`
- `border`: 1px solid `var(--color-border)` → `var(--color-hairline)` → `#ebebed`
- `radius`: `var(--radius-button)` → `8px`
- `padding`: `12px` × `24px`
- `font`: `14px` / weight `500`
- `shadow`: `var(--shadow-button-lift)`

**States:**
- `hover`: …
- `focus-visible`: …
- `active`: …
- `disabled`: …

**Signature flourish:**
Prose paragraph describing the flourish.

```css
.btn-primary-signature::after { … }
```

**Where seen:** …

**Narrative:** …
```

`parse-design.mjs` reads this back into a structured object. Anatomy values keep the **first** `var(--…)` reference per row — that's the canonical token name the skill targets for class rewrites.

## Anatomy → className edit table

| Anatomy slot | Canonical token detected | className edit |
|--------------|--------------------------|----------------|
| `radius` references `--radius-button` / `--radius-card` / `--radius-input` / `--radius-badge` / `--radius-pill` | the exact Tier 3 var | replace `rounded-{none,sm,md,lg,xl,2xl,3xl,full}` with the **named utility** `rounded-{button,card,input,badge,pill}` in the entry's scope; **append** the class if the scope has no `rounded-*` token; **remove** any `rounded-*` from a scope whose entry doesn't declare a radius (see "Absence policy" below) |
| `shadow` references `--shadow-*` | exact var name | replace `shadow-{xs,sm,md,lg,xl,2xl,inner,none}` with the **named utility** `shadow-<name>` (e.g. `--shadow-soft-lift` → `shadow-soft-lift`) in the entry's scope; **append** the class if the scope has no `shadow-*` token; **remove** any `shadow-*` from a scope whose entry doesn't declare a shadow |
| `padding` literal e.g. `12px × 24px` | n/a (don't edit) | leave as-is — Tier 2 spacing scale already handles via `p-N` utilities |
| `font` literal e.g. `14px / 500` | n/a | leave as-is — `--text-*` scale handles it |
| `background` / `foreground` / `border` | Tier 2 alias (`--color-primary`, `--color-foreground`, `--color-border`) | **no edit** — shadcn.css already maps `bg-primary`, `text-foreground`, `border-border` to the right Tier 2 alias |
| `background` / `foreground` resolves to a non-Tier-2 named palette token (e.g. `var(--color-pulse-pink)`) | named token | replace `bg-accent` / `text-accent` etc. only when the entry's anatomy is meaningfully different from shadcn's default mapping (rare; show diff and ask) |

The skill's default stance is **conservative**: only edit when the entry's anatomy clearly contradicts what shadcn's own classes would render. Most edits are radius + shadow + signature.

### Variant scoping for radius and shadow

When a primitive has more than one Component entry (e.g. Button `default` + `outline`), the radius/shadow rules above apply *per primitive*, not per entry:

- **All entries declare the same target** → one file-wide `replaceAll: true` edit per existing token occurrence. Matches the historical behaviour for monolithic Styles where every variant shares anatomy. If the file has no `slot-*` token anywhere, the target is **appended to the cva base string** (one `replaceAll: false` edit).
- **Entries disagree** (different targets, or some declare a target and others don't) → each entry is acted on inside its own variant class string (found via `findVariantClassString`). Three operations per `(entry, slot)`:
  - **replace**: scope has a different `slot-*` token → swap to the target.
  - **append**: entry declares a target but the scope has no `slot-*` token → append the target class to the scope's class list.
  - **remove**: entry does NOT declare a target but the scope still has a `slot-*` token → strip it (see Absence policy below).

### Absence policy

When a parsed entry omits an anatomy slot (the slot field is `undefined`), the skill treats it as **"Style observed no class there"** and removes any matching `slot-*` token from the entry's variant scope. The producer side (`render.ts`'s `renderAnatomy`) only emits an anatomy row when it has a value, so absence is a faithful read of what the Style captured. If the renderer missed a slot, the recovery is to re-generate the Bundle — the skill never invents data it doesn't have.

This applies to `radius` and `shadow` only. `background` / `foreground` / `border` flow through `shadcn.css`'s Tier 2 aliases and don't need class edits.

### Same-scope edit merging

When several operations target the same variant class string — e.g. a shadow append and a signature-flourish append both landing on the `default` variant — the script merges them into a single `replaceAll: false` literal swap whose `from` is the original literal and whose `to` reflects every accumulated change. The merged edit's `reason` joins each contributing reason with `;`. This prevents the orchestrator from trying to apply two edits with the same `from` string (the second would fail to match after the first runs).

Edit order in the output: scope edits first, then file-wide `replaceAll: true` edits, then any `manual: true` edits. A file-wide replace can change tokens that a scope edit's `from` literal contains, so scope edits must run first.

## Signature flourish

When an entry has `signatureFlourish.css`:

1. The CSS snippet is appended to `signatures.css` next to the consumer's Tailwind entry CSS (path from `components.json` → `tailwind.css`).
2. The skill detects the **class name(s)** the snippet exposes (heuristic: leading-most selector that starts with `.` — e.g. `.btn-primary-signature::after` → class `btn-primary-signature`).
3. The skill appends that class to the relevant variant's class string in the component file.

For shadcn's `cva` blocks, the skill targets the matching variant:

```ts
variants: {
  variant: {
    default: "bg-primary text-primary-foreground …",  // ← signature class appended here when entry.mapsTo.variant === 'default'
    outline: "border bg-background …",
  }
}
```

If `entry.mapsTo.variant` is `null` (no variant — e.g., `<Card>`), the skill appends the signature class to the base class string passed to `cn()` or the root element's `className`.

## cva variant awareness

The skill recognizes `cva(...)` blocks (class-variance-authority) by detecting the import + the literal `cva(` call. It parses the second argument's `variants.variant.<name>` keys and treats each as an addressable slot for per-variant edits.

For files NOT using `cva` (a simple `cn(...)` with one class string), the skill treats the whole file as one slot — edits apply globally to that class string.

## Framework quirks

- **React (`tsx: true` in components.json)**: edits target `className=` attributes and string literals in `cva()` / `cn()` calls.
- **shadcn-svelte (`.svelte` files in ui dir)**: edits target `class=` attributes. cva is also commonly used in shadcn-svelte; the parsing strategy carries over.
- **shadcn-solid (`.tsx` files but with `solid-js` imports)**: same as React (`class=` is also used in Solid; both `className` and `class` are handled when scanning).

The skill applies edits to **all** className-shaped string literals matched by the rules. It doesn't try to parse JSX/Svelte ASTs — class strings have unique enough surface patterns to find with regex safely.

## Idempotency markers

The skill considers a file "already styled" if it contains ANY of:

- `rounded-button`, `rounded-card`, `rounded-input`, `rounded-badge`, `rounded-pill` — the named Tier 3 radius utilities (auto-generated from the `--radius-*` tokens).
- `shadow-<name>` for a Style shadow (e.g. `shadow-soft-lift`) — the named utility auto-generated from a `--shadow-*` token.
- Any signature class previously stamped into the file (the skill keeps a soft contract: the signature class names always start with `signature-` or end with `-signature`).

(The script detects already-applied state structurally — `source.includes(target)` — so these markers are descriptive, not a separate code path.)

Force re-apply: the user removes one of these markers and re-runs.

## Bundle location convention

Recommended location: **`<projectRoot>/design/<style-title-slug>/`**.

- Slug rule: lowercase the Style title, collapse runs of non-alphanumerics to `-`, trim leading/trailing `-`. `"Quiet Ledger"` → `quiet-ledger`, `"Neon Canvas"` → `neon-canvas`.
- Stable across re-applies (doesn't change when the same Style is regenerated from a different source URL), checked into source control (`design/` is conventionally tracked, unlike `tmp/`), and grouped by Style identity rather than by source URL.
- `discover.mjs`'s probe order already prefers `./design/` first, so no code change is needed for the convention to "just work" once the bundle lives there.
- When a bundle is found elsewhere (under `tmp/`, named after the source URL, etc.), the skill's Step 1 offers to `mv` it into the conventional spot before persisting the CLAUDE.md marker. The user is always shown the proposed move and gets to accept or skip.

## Bundle discovery probe order

In order:
1. CLI arg (path, `@dir`, or `@file`).
2. `./design/` if it contains `DESIGN.md` + `theme.css` + `shadcn.css`.
3. `./styles/<single-subdir>/` — if exactly one subdir matches.
4. `./public/styles/<single-subdir>/` — same.
5. Ask the user.

If multiple Bundle candidates exist at any layer (e.g., `styles/chatbase-co/` AND `styles/linear/`), the skill asks which to apply.

## Tailwind v4 named utilities

This skill targets **Tailwind v4** specifically, and emits **named utilities** rather than the verbose arbitrary-value form. In v4, a token registered in `@theme {}` under a recognised namespace auto-generates a matching utility:

- `--radius-button: 24px` → `rounded-button` (the `--radius-*` namespace → `rounded-*`).
- `--shadow-soft-lift: …` → `shadow-soft-lift` (the `--shadow-*` namespace → `shadow-*`).

This is why the Bundle's Tier 3 radii are named `--radius-button` / `--radius-card` / etc. (not `--button-radius`) — the namespace prefix is what makes `rounded-button` exist. The skill relies on the Bundle's `theme.css` having merged those tokens into the project's `@theme` (see SKILL.md → "Merge the Style's tokens").

**Tailwind v3 fallback:** v3 does not auto-generate utilities from CSS variables. If the consumer is on v3, the named utilities won't exist — fall back to the arbitrary `var()` form (`rounded-[var(--radius-button)]`, `shadow-[var(--shadow-soft-lift)]`) and warn.

Detection: read the consumer's `tailwind.config.*` if present, OR look at the Tailwind entry CSS for `@import "tailwindcss"` (v4) vs `@tailwind base; @tailwind components; @tailwind utilities;` (v3).

## Interpretive mode — DESIGN.md sections by target type

When the skill is invoked with a path outside `aliases.ui` (a page, layout, marketing copy, app shell, etc.), it reads DESIGN.md narrative sections and uses Edit-tool calls to align the target. Which sections are relevant depends on what the target is.

| Target type | Read from DESIGN.md | Look for in the target file |
|---|---|---|
| Landing / marketing page (`routes/index.tsx`, `app/page.tsx`) | `## Imagery`, `### Layout`, `## Do's and Don'ts`, `## Components` entries with `Where seen: Hero …` | `<img>`/`<picture>`/image components — do they match the Imagery description?; section container widths — match `--container-max`?; vertical rhythm — match `--section-gutter-y`?; raw `<button>` or `<a class="…">` where a styled shadcn primitive would match the Style |
| Layout / app shell (`routes/__root.tsx`, `layout.tsx`) | `### Layout`, breakpoint list in `### Layout`, `## Components` entries with `Where seen: top nav …` | container max-widths, breakpoint usage (`md:`/`lg:`) — match the Style's breakpoints?; nav primitive usage; header/footer rhythm |
| Pricing / feature grids | `## Components` entries for Card / Badge, `## Do's and Don'ts`, `### Layout` responsive notes | Card usage (the Card entry's anatomy + signature should apply automatically once the UI pass has run; here check page-level layout — column counts, gutters, where the grid collapses) |
| Long-form content / docs page | `## Tokens — Typography`, `## Do's and Don'ts`, `### Layout` (especially `--container-max-prose` if present) | container width — match prose-container if available?; type scale usage; line length |
| Forms | `## Components` entries for Input / Checkbox / RadioGroup / Switch / Button | each form-control usage matches the right shadcn primitive |

The skill **does not** mechanically rewrite these files — interpretive edits are shown to the user with reasoning ("DESIGN.md says imagery should be 'clean product mockups, not stock photography'; this page uses two stock photos — propose replacing with vector-style mockups OR alt-text-only placeholders"). The user accepts or rejects each.

## Universal (non-shadcn) mode

When `discover.projectKind` is `universal` (no `components.json`), the deterministic UI pass is unavailable — there are no installed shadcn primitives and no `uiDir`. The skill applies the Style **interpretively only** (see SKILL.md → Universal mode); the rationale for not building a generic rewriter is recorded in copydesigner's ADR-0007 (apply-style universal fallback). Differences from the shadcn path:

- **No `propose-edits.mjs`.** Component anatomy (radius / shadow / color / type) is read straight from DESIGN.md's token tables + Component entries and applied by hand via the Edit tool, using the project's own styling mechanism (utility classes if Tailwind, otherwise CSS).
- **`shadcn.css` is unused** — it only remaps shadcn variable names. `theme.css` (the v4 `@theme {}` drop-in) and the DESIGN.md token tables are the guide.
- **Token wiring is a proposed Edit**, shown before applying. On Tailwind **v4**, **merge** `theme.css`'s `@theme {}` body into the project's own entry stylesheet (don't `@import` the Bundle — same merge convention as the shadcn path's Step 2); on v3 / non-Tailwind, translate the token *values* into the project's `tailwind.config.*` / `:root` / CSS.
- The interpretive table above (DESIGN.md sections by target type) applies unchanged.

## Edge cases

- **Component file uses a `cn(...)` import path other than `#/lib/utils`**: components.json's `aliases.utils` tells us. Don't touch the import; just edit the class strings.
- **Component is an export-star re-export** (e.g., `export * from './card'`): skip — there's no class string to edit at that level.
- **Multiple components in one file** (rare in shadcn but possible): scan all class strings; match each variant slot independently.
- **The Bundle has no entry for an installed component** (e.g., the user installed `accordion` but the Style didn't observe one): skip silently. The shadcn defaults inheriting from Tier 2 aliases are good enough.
- **The Bundle has an entry with `Maps to: Custom`**: surface in the report — "the Style has 1 custom component (Floating help launcher) you'll need to build manually; see DESIGN.md for the anatomy + signature CSS." Don't auto-generate a new file.
