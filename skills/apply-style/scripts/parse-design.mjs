#!/usr/bin/env node
// Parse a DESIGN.md file (as produced by copydesigner's render.ts) and emit
// a JSON array of Component entries to stdout. Usage:
//   node parse-design.mjs <path/to/DESIGN.md>
//
// Output shape (one entry per ### heading under ## Components):
//   {
//     name: string,
//     role: string,
//     mapsTo: { shadcnPrimitive: string|null, variant: string|null, custom: boolean },
//     anatomy: { [slot]: { raw: string, primaryVarRef: string|null } },
//     states: { hover: string|null, focusVisible: string|null, active: string|null, disabled: string|null },
//     signatureFlourish: { prose: string, css: string, className: string|null } | null,
//     whereSeen: string|null,
//     narrative: string|null,
//   }

import { readFileSync } from 'node:fs'

function die(msg) {
  process.stderr.write(`parse-design.mjs: ${msg}\n`)
  process.exit(1)
}

const args = process.argv.slice(2)
if (args.length !== 1) die('expected exactly one arg: <DESIGN.md path>')
const designPath = args[0]

let raw
try {
  raw = readFileSync(designPath, 'utf8')
} catch (err) {
  die(`cannot read ${designPath}: ${err.message}`)
}

// Locate the "## Components" section and slice until the next H2.
const componentsHeader = raw.indexOf('\n## Components')
if (componentsHeader === -1) {
  // Try without the leading newline (file might start with it)
  const altIdx = raw.indexOf('## Components')
  if (altIdx === -1) die('no "## Components" section found')
  process.stdout.write('[]\n')
  process.exit(0)
}
const startOfSection = componentsHeader + 1
const remainder = raw.slice(startOfSection)
const nextH2 = remainder.slice(2).search(/\n## /) // skip the current header's "##"
const sectionEnd = nextH2 === -1 ? raw.length : startOfSection + 2 + nextH2
const componentsSection = raw.slice(startOfSection, sectionEnd)

// Split on ### headings within the section.
const headingPattern = /^### (.+)$/gm
const matches = [...componentsSection.matchAll(headingPattern)]
if (matches.length === 0) {
  process.stdout.write('[]\n')
  process.exit(0)
}

const entries = []
for (let i = 0; i < matches.length; i++) {
  const m = matches[i]
  const name = m[1].trim()
  const blockStart = m.index + m[0].length
  const blockEnd = i + 1 < matches.length ? matches[i + 1].index : componentsSection.length
  const body = componentsSection.slice(blockStart, blockEnd).trim()
  entries.push(parseEntry(name, body))
}

process.stdout.write(JSON.stringify(entries, null, 2) + '\n')

// ─── Parsers ────────────────────────────────────────────────────────

function parseEntry(name, body) {
  return {
    name,
    role: extractField(body, 'Role') ?? '',
    mapsTo: parseMapsTo(extractField(body, 'Maps to') ?? ''),
    anatomy: parseAnatomy(extractBlock(body, 'Anatomy')),
    states: parseStates(extractBlock(body, 'States')),
    signatureFlourish: parseSignature(body),
    whereSeen: extractField(body, 'Where seen'),
    narrative: extractField(body, 'Narrative'),
  }
}

// Extract a single-line **Field:** value (everything up to the next **Field:** or blank-line break).
function extractField(body, label) {
  // Match `**Label:**` followed by anything, then stop at `**` (next field) or `\n\n` (blank line).
  const re = new RegExp(`\\*\\*${escapeRegExp(label)}:\\*\\*\\s*([^\\n]*(?:\\n(?!\\*\\*|\\n)[^\\n]*)*)`, 'i')
  const match = body.match(re)
  if (!match) return null
  return cleanInline(match[1].trim())
}

// Extract a **Label:** block — everything up to the next **OtherLabel:** at column 0
// or the end of the body. Used for Anatomy / States blocks of bullet lists.
function extractBlock(body, label) {
  const startRe = new RegExp(`^\\*\\*${escapeRegExp(label)}:\\*\\*\\s*$`, 'm')
  const startMatch = startRe.exec(body)
  if (!startMatch) return ''
  const start = startMatch.index + startMatch[0].length
  const rest = body.slice(start)
  // Stop at the next **Field:** that's the start of a new section (preceded by blank line OR at start).
  const stopRe = /\n\*\*[A-Z][^*]*?:\*\*/
  const stopMatch = stopRe.exec(rest)
  const end = stopMatch ? stopMatch.index : rest.length
  return rest.slice(0, end).trim()
}

function parseMapsTo(value) {
  if (!value) return { shadcnPrimitive: null, variant: null, custom: false }
  // `Custom` — short form
  if (/^`?Custom`?/i.test(value)) {
    return { shadcnPrimitive: null, variant: null, custom: true }
  }
  // `shadcn \`<Button>\`` or `shadcn \`<Button variant="outline">\``
  const m = value.match(/<([A-Za-z][A-Za-z0-9]*)(?:\s+variant=["']([^"']+)["'])?>/)
  if (!m) return { shadcnPrimitive: null, variant: null, custom: false }
  return { shadcnPrimitive: m[1], variant: m[2] ?? null, custom: false }
}

function parseAnatomy(block) {
  const out = {}
  if (!block) return out
  // Each bullet starts with `- \`slot\`:` then the value
  const bulletRe = /^- `([a-zA-Z][\w-]*)`:\s*(.+?)(?=\n- `|\n*$)/gms
  for (const m of block.matchAll(bulletRe)) {
    const slot = m[1].trim()
    const valueRaw = m[2].trim()
    out[slot] = {
      raw: valueRaw,
      primaryVarRef: firstVarRef(valueRaw),
    }
  }
  return out
}

function parseStates(block) {
  const out = { hover: null, focusVisible: null, active: null, disabled: null }
  if (!block) return out
  const bulletRe = /^- `([a-zA-Z][\w-]*)`:\s*(.+?)(?=\n- `|\n*$)/gms
  for (const m of block.matchAll(bulletRe)) {
    const key = m[1].trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    if (key in out) out[key] = m[2].trim()
  }
  return out
}

function parseSignature(body) {
  const headerRe = /\*\*Signature flourish:\*\*\s*\n([\s\S]+?)```css\s*\n([\s\S]+?)```/
  const m = body.match(headerRe)
  if (!m) return null
  const prose = m[1].trim()
  const css = m[2].trim()
  return {
    prose,
    css,
    className: firstCssClassName(css),
  }
}

// ─── Helpers ────────────────────────────────────────────────────────

function firstVarRef(text) {
  const m = text.match(/var\((--[a-zA-Z][\w-]*)\)/)
  return m ? m[1] : null
}

function firstCssClassName(css) {
  // Strip @rules and comments so we don't match @keyframes / @media names.
  const stripped = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@[\w-]+\s+[^{]*\{/g, '')
  const m = stripped.match(/\.([a-zA-Z][\w-]*)/)
  return m ? m[1] : null
}

function cleanInline(s) {
  // Strip trailing markdown (e.g. trailing two-space line-break marker, surrounding backticks if the whole thing is one code span).
  return s.replace(/\s+$/, '').replace(/^`(.+)`$/, '$1')
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
