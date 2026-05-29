#!/usr/bin/env node
// Given a UI source file and ALL Component entries that map to it (often
// more than one — e.g. Button default + outline), compute the className
// edits to apply. Aggregates per primitive so radius/shadow edits can be
// file-wide when entries agree, or per-variant scoped when they don't.
//
// Three kinds of edits are emitted:
//
//   - File-wide swaps (`replaceAll: true`) for the all-entries-agree case
//     when an existing token is already present in the file.
//   - Per-scope literal swaps (`replaceAll: false`) when a single variant's
//     class string changes. **All operations targeting the same scope
//     literal — replace + append + remove + signature flourish — are merged
//     into ONE literal swap so the orchestrator can apply each scope edit
//     exactly once.** Scope edits are emitted before file-wide edits so a
//     file-wide replace can't invalidate a scope edit's `from` string.
//   - Manual edits (`manual: true`) when no insertion point could be found.
//
// Emits a JSON array on stdout. Empty array = nothing to apply.
//
// Usage:
//   node propose-edits.mjs <FILE_PATH> <ENTRIES_JSON_PATH>

import { readFileSync } from 'node:fs'

function die(msg) {
  process.stderr.write(`propose-edits.mjs: ${msg}\n`)
  process.exit(1)
}

const args = process.argv.slice(2)
if (args.length !== 2) die('expected: <FILE_PATH> <ENTRIES_JSON_PATH>')

const [filePath, entriesPath] = args
const source = readFileSync(filePath, 'utf8')
const entries = JSON.parse(readFileSync(entriesPath, 'utf8'))
if (!Array.isArray(entries)) die('entries JSON must be an array')

const fileWideEdits = []
const manualEdits = []
/** @type {Map<string, { literal: string, original: string, current: string, reasons: string[] }>} */
const scopeOps = new Map()

function mutateScope(literal, mutator, reason) {
  let op = scopeOps.get(literal)
  if (!op) {
    op = {
      literal,
      original: literal.slice(1, -1),
      current: literal.slice(1, -1),
      reasons: [],
    }
    scopeOps.set(literal, op)
  }
  const next = mutator(op.current)
  if (next !== op.current) {
    op.current = next
    op.reasons.push(reason)
  }
}

// ─── Radius ─────────────────────────────────────────────────────────

// Tier 3 radius tokens live in Tailwind v4's `--radius-*` namespace, so each
// auto-generates a named utility (`--radius-button` → `rounded-button`). We emit
// that named utility rather than the verbose `rounded-[var(--…)]` arbitrary form.
const RADIUS_VAR_PREFIXES = new Set([
  '--radius-button',
  '--radius-card',
  '--radius-input',
  '--radius-badge',
  '--radius-pill',
])
// Class-boundary regex. `(?<![\w-])` and `(?![\w-])` ensure we match a
// standalone Tailwind class — `drop-shadow-md` must not yield a match for
// `shadow-md`, and the named `rounded-button` must not be clipped to `rounded`.
const RADIUS_RE_SRC = String.raw`(?<![\w-])rounded(?:-(?:none|sm|md|lg|xl|2xl|3xl|full))?(?![\w-])`

emitSlotEdits({
  label: 'radius',
  pickVar: (e) => {
    const v = e?.anatomy?.radius?.primaryVarRef
    return v && RADIUS_VAR_PREFIXES.has(v) ? v : null
  },
  toClass: (v) => `rounded-${v.replace(/^--radius-/, '')}`,
  reSrc: RADIUS_RE_SRC,
})

// ─── Shadow ─────────────────────────────────────────────────────────

const SHADOW_RE_SRC = String.raw`(?<![\w-])shadow(?:-(?:xs|sm|md|lg|xl|2xl|inner|none))?(?![\w-])`

// Shadow tokens are emitted under Tailwind v4's `--shadow-*` namespace, so a
// named utility already exists (`--shadow-soft-lift` → `shadow-soft-lift`). Emit
// that rather than the verbose `shadow-[var(--…)]` arbitrary form.
emitSlotEdits({
  label: 'shadow',
  pickVar: (e) => {
    const v = e?.anatomy?.shadow?.primaryVarRef
    return v && v.startsWith('--shadow-') ? v : null
  },
  toClass: (v) => `shadow-${v.replace(/^--shadow-/, '')}`,
  reSrc: SHADOW_RE_SRC,
})

// ─── Signature flourish ─────────────────────────────────────────────

for (const entry of entries) {
  const sigClass = entry?.signatureFlourish?.className ?? null
  if (!sigClass || source.includes(sigClass)) continue

  const variant = entry?.mapsTo?.variant ?? null
  const target = variant && variant !== 'default'
    ? findVariantClassString(source, variant)
    : findVariantClassString(source, 'default') ?? findBaseClassString(source)

  if (!target) {
    manualEdits.push({
      from: '__SIGNATURE_TARGET_NOT_FOUND__',
      to: '',
      reason: `signature class \`${sigClass}\` could not be placed automatically — needs manual review`,
      replaceAll: false,
      manual: true,
    })
    continue
  }
  mutateScope(
    target.literal,
    (inner) => inner.includes(sigClass) ? inner : appendToInner(inner, sigClass),
    `append signature class \`${sigClass}\` to ${variant ?? 'default/base'} variant`,
  )
}

// ─── Emit ────────────────────────────────────────────────────────────

const edits = []
for (const op of scopeOps.values()) {
  if (op.current === op.original) continue
  const quote = op.literal[0]
  edits.push({
    from: op.literal,
    to: quote + op.current + quote,
    reason: op.reasons.join('; '),
    replaceAll: false,
  })
}
edits.push(...fileWideEdits)
edits.push(...manualEdits)

process.stdout.write(JSON.stringify(edits, null, 2) + '\n')

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Aggregate one anatomy slot (radius or shadow) across every entry for this
 * primitive. Three operations are possible per (entry, slot):
 *
 *   - **replace**: scope has a different `slot-*` token → swap to target.
 *   - **append**: entry declares a target but the scope has no `slot-*`
 *     token → append the target class to the scope's class list.
 *   - **remove**: entry does NOT declare a target (Style is authoritative —
 *     absence in DESIGN.md = "Style observed no class there") but the scope
 *     still has a `slot-*` token → strip it.
 *
 * Two aggregation modes:
 *
 *   - **Case A — all entries agree.** Every entry declares the same target.
 *     One file-wide `replaceAll: true` edit per existing token occurrence;
 *     or, if the file has no token anywhere, append the target to the cva
 *     base.
 *   - **Case B — entries disagree.** Iterate every entry and mutate its
 *     variant scope.
 */
function emitSlotEdits({ label, pickVar, toClass, reSrc }) {
  const desired = entries.map((e) => {
    const v = pickVar(e)
    return { entry: e, varRef: v, target: v ? toClass(v) : null }
  })
  const withTarget = desired.filter((d) => d.target !== null)
  const uniqueTargets = new Set(withTarget.map((d) => d.target))
  const allAgree = uniqueTargets.size === 1 && withTarget.length === entries.length

  if (allAgree) {
    const { target, varRef } = withTarget[0]
    if (source.includes(target)) return
    const re = new RegExp(reSrc, 'g')
    const occurrences = new Set()
    let m
    while ((m = re.exec(source)) !== null) occurrences.add(m[0])
    if (occurrences.size > 0) {
      for (const occ of occurrences) {
        fileWideEdits.push({
          from: occ,
          to: target,
          reason: `${label} from anatomy → ${varRef}`,
          replaceAll: true,
        })
      }
      return
    }
    const base = findBaseClassString(source)
    if (!base) {
      manualEdits.push({
        from: '__APPEND_TARGET_NOT_FOUND__',
        to: target,
        reason: `${label} ${varRef} needs to be added but no cva()/cn() base could be located — needs manual review`,
        replaceAll: false,
        manual: true,
      })
      return
    }
    mutateScope(
      base.literal,
      (inner) => inner.includes(target) ? inner : appendToInner(inner, target),
      `${label} from anatomy → ${varRef} (appended to cva base)`,
    )
    return
  }

  // Case B: per-entry scoping. Iterate ALL entries — even those without a
  // target, since "Style declares none" implies removal from that variant.
  for (const { entry, target, varRef } of desired) {
    const variantName = entry?.mapsTo?.variant ?? null
    const slot = variantName && variantName !== 'default'
      ? findVariantClassString(source, variantName)
      : findVariantClassString(source, 'default') ?? findBaseClassString(source)
    if (!slot) continue

    if (target) {
      mutateScope(slot.literal, (inner) => {
        if (inner.includes(target)) return inner
        const hasToken = new RegExp(reSrc, 'g').test(inner)
        return hasToken
          ? inner.replace(new RegExp(reSrc, 'g'), target)
          : appendToInner(inner, target)
      }, `${label} from anatomy → ${varRef} (variant=${variantName ?? 'default/base'})`)
    } else {
      mutateScope(slot.literal, (inner) => {
        const hasToken = new RegExp(reSrc, 'g').test(inner)
        if (!hasToken) return inner
        return inner.replace(new RegExp(reSrc, 'g'), '').replace(/\s+/g, ' ').trim()
      }, `${label}: Style declares none; cleared from variant=${variantName ?? 'default/base'}`)
    }
  }
}

/** Find a cva variant entry like `outline: "border bg-background ..."`. */
function findVariantClassString(source, variantName) {
  const re = new RegExp(
    `\\b${escape(variantName)}\\s*:\\s*((?:"[^"]*"|'[^']*'|\`[^\`]*\`))`,
    'm',
  )
  const m = source.match(re)
  if (!m) return null
  return { literal: m[1] }
}

/** Find the first string literal that's cva()'s first argument. */
function findBaseClassString(source) {
  const re = /cva\s*\(\s*((?:"[^"]*"|'[^']*'|`[^`]*`))/
  const m = source.match(re)
  if (!m) return null
  return { literal: m[1] }
}

function appendToInner(inner, className) {
  const trimmed = inner.replace(/\s+$/, '')
  return trimmed.length > 0 ? trimmed + ' ' + className : className
}

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
