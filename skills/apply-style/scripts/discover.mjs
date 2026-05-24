#!/usr/bin/env node
// Locate the Bundle directory, the consumer's components.json, and the
// installed UI components. Emits a JSON summary to stdout.
//
// Usage:
//   node discover.mjs [BUNDLE_DIR]   # explicit bundle path
//   node discover.mjs                # probe common locations
//
// Output:
//   {
//     projectKind:  'shadcn' | 'universal', // universal = no components.json/aliases.ui
//     bundle:       { dir, designMd, themeCss, shadcnCss } | null,
//     bundleCandidates: string[],         // populated if multiple candidates found
//     componentsJson: object | null,      // null in universal mode
//     uiDir: string | null,               // resolved filesystem path; null in universal mode
//     entryCss: string | null,            // path to tailwind entry CSS, if known
//     framework: 'react' | 'svelte' | 'solid' | 'vue' | 'unknown',
//     tailwindVersion: 'v3' | 'v4' | 'unknown',
//     uiFiles: Array<{ path, primitive }>, // [] in universal mode
//     warnings: string[],
//   }

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve, basename, dirname, extname, join } from 'node:path'

const warnings = []
const cwd = process.cwd()
const arg = process.argv[2] ?? null

function die(msg) {
  process.stderr.write(`discover.mjs: ${msg}\n`)
  process.exit(1)
}

// ─── Bundle discovery ───────────────────────────────────────────────

function isBundleDir(dir) {
  return (
    existsSync(join(dir, 'DESIGN.md')) &&
    existsSync(join(dir, 'theme.css')) &&
    existsSync(join(dir, 'shadcn.css'))
  )
}

function singleSubdirBundle(parent) {
  if (!existsSync(parent)) return null
  let entries
  try {
    entries = readdirSync(parent, { withFileTypes: true })
  } catch {
    return null
  }
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => join(parent, e.name))
  const bundleDirs = dirs.filter(isBundleDir)
  if (bundleDirs.length === 1) return { kind: 'single', dir: bundleDirs[0] }
  if (bundleDirs.length > 1) return { kind: 'multiple', dirs: bundleDirs }
  return null
}

let bundle = null
let bundleCandidates = []

let bundleSource = 'none' // 'arg' | 'claude-md' | 'probe' | 'none'

if (arg) {
  const explicit = resolve(cwd, arg)
  if (!existsSync(explicit)) die(`bundle path not found: ${explicit}`)
  const st = statSync(explicit)
  if (!st.isDirectory()) die(`bundle path is not a directory: ${explicit}`)
  if (isBundleDir(explicit)) {
    bundle = explicit
    bundleSource = 'arg'
  } else {
    // Maybe it's a parent that holds one Bundle subdir
    const probe = singleSubdirBundle(explicit)
    if (probe?.kind === 'single') {
      bundle = probe.dir
      bundleSource = 'arg'
    } else if (probe?.kind === 'multiple') {
      bundleCandidates = probe.dirs
    } else {
      die(`directory does not contain a Bundle (DESIGN.md + theme.css + shadcn.css): ${explicit}`)
    }
  }
} else {
  // (1) CLAUDE.md marker — the durable, project-level pointer
  const fromConfig = readClaudeMdMarker(cwd)
  if (fromConfig && isBundleDir(fromConfig)) {
    bundle = fromConfig
    bundleSource = 'claude-md'
  } else if (fromConfig) {
    warnings.push(
      `CLAUDE.md points at ${fromConfig} but that directory is not a valid Bundle (DESIGN.md + theme.css + shadcn.css missing). Falling back to probe.`,
    )
  }

  if (!bundle) {
    // (2) Probe common locations
    const probes = [resolve(cwd, 'design'), resolve(cwd, 'styles'), resolve(cwd, 'public/styles')]
    for (const p of probes) {
      if (!existsSync(p)) continue
      if (isBundleDir(p)) {
        bundle = p
        bundleSource = 'probe'
        break
      }
      const sub = singleSubdirBundle(p)
      if (sub?.kind === 'single') {
        bundle = sub.dir
        bundleSource = 'probe'
        break
      }
      if (sub?.kind === 'multiple') {
        bundleCandidates = sub.dirs
        break
      }
    }
  }
}

function readClaudeMdMarker(startDir) {
  const claudeMdPath = findUp('CLAUDE.md', startDir)
  if (!claudeMdPath) return null
  const text = readFileSync(claudeMdPath, 'utf8')
  const m = text.match(/<!--\s*apply-style:bundle=([^\s>]+)\s*-->/)
  if (!m) return null
  return resolve(dirname(claudeMdPath), m[1].trim())
}

// ─── Project kind: shadcn vs universal ──────────────────────────────
//
// shadcn    → components.json present with a resolvable aliases.ui; the UI pass
//             can rewrite className strings on installed primitives.
// universal → no components.json (or no aliases.ui / missing ui dir). The skill
//             falls back to an interpretive, agent-driven pass that uses
//             DESIGN.md + theme.css as a guide; no automated className
//             rewriting. See docs/adr/0007-apply-style-universal-fallback.md.

function findUp(filename, startDir) {
  let dir = startDir
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, filename)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

let projectKind = 'shadcn'
let componentsJson = null
let projectRoot = cwd
let uiDir = null

const componentsJsonPath = findUp('components.json', cwd)
if (componentsJsonPath) {
  projectRoot = dirname(componentsJsonPath)
  componentsJson = JSON.parse(readFileSync(componentsJsonPath, 'utf8'))
  const uiAlias = componentsJson?.aliases?.ui
  if (!uiAlias) {
    warnings.push(
      `components.json at ${componentsJsonPath} has no aliases.ui — treating as a universal (non-shadcn) project`,
    )
    projectKind = 'universal'
  } else {
    const resolvedUi = resolveAlias(uiAlias, projectRoot, componentsJson)
    if (existsSync(resolvedUi)) {
      uiDir = resolvedUi
    } else {
      warnings.push(
        `resolved ui dir does not exist (${resolvedUi}) — treating as a universal (non-shadcn) project`,
      )
      projectKind = 'universal'
    }
  }
} else {
  // No components.json anywhere upward — universal mode. Anchor projectRoot at
  // the nearest package.json (or cwd) so CSS/dep probes have a sensible base.
  projectKind = 'universal'
  const pkgPath = findUp('package.json', cwd)
  projectRoot = pkgPath ? dirname(pkgPath) : cwd
}

function resolveAlias(alias, root, json) {
  // Heuristic: aliases use bare imports like '#/components/ui' or '@/components/ui'.
  // We map the leading prefix to ./src/ (the dominant convention).
  // For projects with non-standard layouts, the user can re-run with an explicit path.
  const stripped = alias.replace(/^(#|@)\//, '')
  // Most shadcn projects have src/, some don't. Try src/ first, then root.
  const withSrc = join(root, 'src', stripped)
  if (existsSync(withSrc)) return withSrc
  const withoutSrc = join(root, stripped)
  if (existsSync(withoutSrc)) return withoutSrc
  // Fallback to with-src even if it doesn't exist — caller will see the warning.
  warnings.push(`could not resolve alias ${alias} — tried ${withSrc} and ${withoutSrc}`)
  return withSrc
}

// ─── Entry CSS path ─────────────────────────────────────────────────
//
// shadcn projects declare it in components.json (tailwind.css). Universal
// projects don't have components.json, so fall back to probing common entry
// stylesheet locations relative to projectRoot. (The probe is also a harmless
// safety net for shadcn projects whose declared path is missing.)

let entryCss = null
const cssDecl = componentsJson?.tailwind?.css
if (cssDecl) {
  const candidate = join(projectRoot, cssDecl)
  if (existsSync(candidate)) entryCss = candidate
  else warnings.push(`components.json declares tailwind.css = ${cssDecl} but file not found at ${candidate}`)
}
if (!entryCss) {
  const cssProbes = [
    'src/styles.css',
    'src/index.css',
    'src/app.css',
    'src/main.css',
    'src/global.css',
    'src/globals.css',
    'src/styles/globals.css',
    'app/globals.css',
    'styles/globals.css',
    'app.css',
    'globals.css',
  ]
  for (const rel of cssProbes) {
    const candidate = join(projectRoot, rel)
    if (existsSync(candidate)) {
      entryCss = candidate
      break
    }
  }
}

// ─── Framework + Tailwind version detection ─────────────────────────

let framework = 'unknown'
let uiEntries = []
if (uiDir) {
  uiEntries = readdirSync(uiDir)
  const hasSvelte = uiEntries.some((f) => f.endsWith('.svelte'))
  const hasTsx = uiEntries.some((f) => f.endsWith('.tsx'))
  const hasTs = uiEntries.some((f) => f.endsWith('.ts'))
  if (hasSvelte) framework = 'svelte'
  else if (hasTsx) {
    // React vs Solid disambiguation: look for solid-js imports in a sample file
    const sampleFiles = uiEntries.filter((f) => f.endsWith('.tsx')).slice(0, 3)
    let solidSignal = false
    for (const f of sampleFiles) {
      const content = readFileSync(join(uiDir, f), 'utf8').slice(0, 1000)
      if (/from\s+['"]solid-js['"]/.test(content)) {
        solidSignal = true
        break
      }
    }
    framework = solidSignal ? 'solid' : 'react'
  } else if (hasTs) {
    framework = 'unknown'
  }
} else {
  // Universal mode: no ui dir to sniff. Infer from package.json deps — a hint
  // for the agent, since the interpretive pass reads files directly anyway.
  framework = detectFrameworkFromPkg(projectRoot)
}

function detectFrameworkFromPkg(root) {
  const pkgPath = join(root, 'package.json')
  if (!existsSync(pkgPath)) return 'unknown'
  let pkg
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  } catch {
    return 'unknown'
  }
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
  if (deps.svelte || deps['@sveltejs/kit']) return 'svelte'
  if (deps['solid-js']) return 'solid'
  if (deps.vue) return 'vue'
  if (deps.react) return 'react'
  return 'unknown'
}

let tailwindVersion = 'unknown'
if (entryCss) {
  const css = readFileSync(entryCss, 'utf8')
  if (/@import\s+["']tailwindcss["']/.test(css)) tailwindVersion = 'v4'
  else if (/@tailwind\s+base/.test(css)) tailwindVersion = 'v3'
}

// ─── UI file inventory ──────────────────────────────────────────────

const validExts = new Set(['.tsx', '.svelte', '.ts'])
const uiFiles = uiDir
  ? uiEntries
      .filter((f) => validExts.has(extname(f)))
      .map((f) => ({
        path: join(uiDir, f),
        primitive: basename(f, extname(f)),
      }))
  : []

// ─── Output ─────────────────────────────────────────────────────────

const out = {
  projectKind,
  bundle: bundle
    ? {
        dir: bundle,
        designMd: join(bundle, 'DESIGN.md'),
        themeCss: join(bundle, 'theme.css'),
        shadcnCss: join(bundle, 'shadcn.css'),
      }
    : null,
  bundleSource, // 'arg' | 'claude-md' | 'probe' | 'none' — orchestrator uses this to decide whether to offer persisting via save-config.mjs
  bundleCandidates,
  componentsJson,
  projectRoot,
  uiDir,
  entryCss,
  framework,
  tailwindVersion,
  uiFiles,
  warnings,
}

process.stdout.write(JSON.stringify(out, null, 2) + '\n')
