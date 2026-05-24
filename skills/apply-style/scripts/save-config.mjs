#!/usr/bin/env node
// Write or update the apply-style block in the project's CLAUDE.md.
//
// Usage:
//   node save-config.mjs <BUNDLE_PATH> [STYLE_TITLE] [--universal|--shadcn]
//
// The kind controls which prose block is written: `shadcn` (default) describes
// the className-rewriting UI pass; `universal` describes the interpretive,
// agent-driven fallback for non-shadcn projects. `universal`/`shadcn` may also
// be passed as a trailing positional instead of the flag.
//
// Behaviour:
//   - Resolves BUNDLE_PATH relative to cwd, then makes it relative to the
//     directory containing CLAUDE.md (so the marker line is portable).
//   - If CLAUDE.md doesn't exist at the project root, creates it.
//   - If a `<!-- apply-style:bundle=... -->` marker already exists, updates
//     that block in place (preserves surrounding content).
//   - If no marker exists, appends a `## Applied design Style` section.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

function die(msg) {
  process.stderr.write(`save-config.mjs: ${msg}\n`)
  process.exit(1)
}

const rawArgs = process.argv.slice(2)
let kind = null
const positional = []
for (const a of rawArgs) {
  if (a === '--universal') kind = 'universal'
  else if (a === '--shadcn') kind = 'shadcn'
  else positional.push(a)
}
if (positional.length < 1) die('usage: save-config.mjs <BUNDLE_PATH> [STYLE_TITLE] [--universal|--shadcn]')
const bundlePathArg = positional[0]
let styleTitle = positional[1] ?? null
// Allow `universal`/`shadcn` as a trailing positional instead of the flag.
if (kind === null) {
  if (styleTitle === 'universal' || styleTitle === 'shadcn') {
    kind = styleTitle
    styleTitle = null
  } else if (positional[2] === 'universal' || positional[2] === 'shadcn') {
    kind = positional[2]
  }
}
if (kind === null) kind = 'shadcn'

const cwd = process.cwd()
// CLAUDE.md lives at project root. We walk up looking for an existing one,
// or place a new one at the nearest reasonable root (package.json's dir).
let claudeMdPath = findUp('CLAUDE.md', cwd)
if (!claudeMdPath) {
  const pkgPath = findUp('package.json', cwd)
  const rootDir = pkgPath ? dirname(pkgPath) : cwd
  claudeMdPath = join(rootDir, 'CLAUDE.md')
}

const claudeMdDir = dirname(claudeMdPath)
const absBundle = resolve(cwd, bundlePathArg)
let relBundle = relative(claudeMdDir, absBundle)
if (!relBundle.startsWith('.')) relBundle = './' + relBundle

// Recommended-location check. When the caller passed a STYLE_TITLE we can
// compute the conventional bundle directory and tell the orchestrator whether
// the supplied path matches it. The script never moves files itself — this is
// informational only; relocation is the orchestrator's call.
let recommendedRel = null
let isAtRecommendedLocation = null
if (styleTitle) {
  const slug = slugifyTitle(styleTitle)
  if (slug) {
    const absRecommended = join(claudeMdDir, 'design', slug)
    recommendedRel = './' + relative(claudeMdDir, absRecommended)
    isAtRecommendedLocation = absBundle === absRecommended
  }
}

const block = buildBlock(relBundle, styleTitle, kind)

let text = ''
if (existsSync(claudeMdPath)) text = readFileSync(claudeMdPath, 'utf8')

// Update-in-place if an apply-style section already exists. We replace from
// the heading down through the marker comment and any prose until the next
// heading (or end of file).
const sectionRe =
  /(^|\n)## Applied design Style\b[\s\S]*?(?=\n## |\n# |\s*$)/
if (sectionRe.test(text)) {
  text = text.replace(sectionRe, (match, leading) => leading + block.trim())
} else {
  // Append, ensuring there's a blank line above the new section.
  const sep = text.length === 0 ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n'
  text = text + sep + block
}

if (!text.endsWith('\n')) text += '\n'
writeFileSync(claudeMdPath, text)

process.stdout.write(
  JSON.stringify(
    {
      claudeMdPath,
      bundlePath: relBundle,
      action: existsSync(claudeMdPath) ? 'updated' : 'created',
      recommendedRel,
      isAtRecommendedLocation,
    },
    null,
    2,
  ) + '\n',
)

function slugifyTitle(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function buildBlock(relBundlePath, title, kind) {
  const titleLine = title
    ? `This project uses the copydesigner Style **${title}** at \`${relBundlePath}/\`.`
    : `This project uses the copydesigner Style at \`${relBundlePath}/\`.`

  if (kind === 'universal') {
    return `## Applied design Style

<!-- apply-style:bundle=${relBundlePath} -->

${titleLine}

This is not a shadcn project, so \`/apply-style\` works interpretively — it reads the Style's guide (\`DESIGN.md\`, with tokens in \`theme.css\`) and proposes edits. The aim is to make the result match the site the Style was captured from.

- Run \`/apply-style @<file>\` to review and align a file against the Style — colors, typography, spacing, radii, imagery, layout, do's/don'ts.
- Run \`/apply-style\` (no arg) to wire the design tokens in (it imports \`theme.css\` on Tailwind v4, or adapts the token values otherwise), then point it at the files you want aligned.
`
  }

  return `## Applied design Style

<!-- apply-style:bundle=${relBundlePath} -->

${titleLine}

- Run \`/apply-style\` to (re-)apply the Style to installed shadcn components. Idempotent — already-styled files are skipped.
- Run \`/apply-style @src/routes/<file>\` (or any path outside the shadcn \`ui/\` directory) to review that file against the Style's narrative guidance — imagery, layout, do's/don'ts.
- **After \`npx shadcn add <component>\`**, re-run \`/apply-style\` so the new component is styled to match.
`
}

function findUp(filename, startDir) {
  let dir = startDir
  for (let i = 0; i < 8; i++) {
    const c = join(dir, filename)
    if (existsSync(c)) return c
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}
