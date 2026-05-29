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
//     componentsJsonPath: string | null,  // path to the chosen components.json
//     componentsJsonCandidates: string[], // monorepo: >1 components.json w/ different ui dirs
//     uiDir: string | null,               // resolved filesystem path; null in universal mode
//     entryCss: string | null,            // path to tailwind entry CSS, if known
//     framework: 'react' | 'svelte' | 'solid' | 'vue' | 'unknown',
//     tailwindVersion: 'v3' | 'v4' | 'unknown',
//     uiFiles: Array<{ path, primitive }>, // [] in universal mode
//     warnings: string[],
//   }

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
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
let componentsJsonCandidates = []

let componentsJsonPath = findUp('components.json', cwd)

// Monorepo support: if nothing was found walking *up* from cwd, scan the common
// workspace layout *down* from cwd (immediate children, plus apps/* and
// packages/*). This lets `/apply-style` run from a monorepo root and still find
// the shadcn package living in apps/web or packages/ui.
if (!componentsJsonPath) {
  const found = scanWorkspacesForComponentsJson(cwd)
  if (found.length === 1) {
    componentsJsonPath = found[0]
  } else if (found.length > 1) {
    // The documented shadcn monorepo has two components.json (app + ui package),
    // both aliasing the *same* shared ui dir. Resolve each; if they collapse to
    // one ui dir it's unambiguous, otherwise surface candidates for the user.
    const byUiDir = new Map()
    for (const cj of found) {
      const r = tryResolveComponents(cj)
      if (r.uiDir && !byUiDir.has(r.uiDir)) byUiDir.set(r.uiDir, cj)
    }
    if (byUiDir.size === 1) {
      componentsJsonPath = [...byUiDir.values()][0]
    } else {
      componentsJsonCandidates = found
      warnings.push(
        `found ${found.length} components.json files across workspaces (${found.join(', ')}). ` +
          `Re-run from the package you want to style, or pass an explicit target path.`,
      )
    }
  }
}

if (componentsJsonPath) {
  const r = tryResolveComponents(componentsJsonPath)
  componentsJson = r.componentsJson
  projectRoot = r.projectRoot
  if (r.uiDir) {
    uiDir = r.uiDir
  } else {
    projectKind = 'universal'
    if (r.warning) warnings.push(r.warning)
  }
} else {
  // No components.json up or down — universal mode. Anchor projectRoot at the
  // nearest package.json (or cwd) so CSS/dep probes have a sensible base.
  projectKind = 'universal'
  const pkgPath = findUp('package.json', cwd)
  projectRoot = pkgPath ? dirname(pkgPath) : cwd
}

// ─── components.json → uiDir resolution ─────────────────────────────

function tryResolveComponents(cjPath) {
  const root = dirname(cjPath)
  let cj
  try {
    cj = JSON.parse(readFileSync(cjPath, 'utf8'))
  } catch {
    return { componentsJson: null, projectRoot: root, uiDir: null, warning: `could not parse ${cjPath}` }
  }
  const uiAlias = cj?.aliases?.ui
  if (!uiAlias) {
    return {
      componentsJson: cj,
      projectRoot: root,
      uiDir: null,
      warning: `components.json at ${cjPath} has no aliases.ui — treating as a universal (non-shadcn) project`,
    }
  }
  const resolved = resolveUiAlias(uiAlias, root)
  if (resolved && existsSync(resolved)) {
    return { componentsJson: cj, projectRoot: root, uiDir: resolved }
  }
  return {
    componentsJson: cj,
    projectRoot: root,
    uiDir: null,
    warning: `could not resolve aliases.ui (${uiAlias}) to an existing directory from ${root} — treating as a universal (non-shadcn) project`,
  }
}

// Resolve a shadcn `aliases.ui` to a filesystem directory. Tries, in order:
//   1. tsconfig/jsconfig `compilerOptions.paths` — covers monorepo path aliases
//      like '@workspace/ui/*' → '../../packages/ui/src/*', and single-repo '@/*'.
//   2. a workspace package resolved through node_modules — the '@workspace/ui'
//      symlink → packages/ui, then '<pkg>/src/<sub>' or '<pkg>/<sub>'.
//   3. the bare-prefix heuristic — '#/'|'@/' stripped, mapped under ./src or ./
// Returns the first candidate that exists on disk, else the heuristic guess.
function resolveUiAlias(alias, fromDir) {
  const candidates = [
    resolveViaTsconfig(alias, fromDir),
    resolveViaWorkspacePackage(alias, fromDir),
    resolveViaHeuristic(alias, fromDir),
  ].filter(Boolean)
  for (const c of candidates) if (existsSync(c)) return c
  return candidates.length ? candidates[candidates.length - 1] : null
}

function resolveViaHeuristic(alias, root) {
  const stripped = alias.replace(/^(#|@)\//, '')
  const withSrc = join(root, 'src', stripped)
  if (existsSync(withSrc)) return withSrc
  const withoutSrc = join(root, stripped)
  if (existsSync(withoutSrc)) return withoutSrc
  return withSrc // best guess; caller checks existence
}

function resolveViaTsconfig(alias, fromDir) {
  const cfg = readTsPaths(fromDir)
  if (!cfg) return null
  for (const [pattern, targets] of Object.entries(cfg.paths)) {
    if (!Array.isArray(targets) || !targets.length) continue
    if (pattern.endsWith('/*')) {
      const prefix = pattern.slice(0, -1) // keep trailing '/'
      if (!alias.startsWith(prefix)) continue
      const rest = alias.slice(prefix.length)
      const target = targets[0].endsWith('/*') ? targets[0].slice(0, -1) : targets[0] + '/'
      return resolve(cfg.baseDir, target + rest)
    }
    if (alias === pattern) return resolve(cfg.baseDir, targets[0])
  }
  return null
}

// Read compilerOptions.paths/baseUrl from tsconfig.json or jsconfig.json in
// `dir`, following one level of *relative* `extends`. tsconfig is JSONC, so
// comments/trailing commas are stripped first.
function readTsPaths(dir) {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const p = join(dir, name)
    if (!existsSync(p)) continue
    const json = readJsonc(p)
    if (!json) continue
    const co = json.compilerOptions ?? {}
    let paths = co.paths
    let baseUrl = co.baseUrl
    if (!paths && typeof json.extends === 'string' && json.extends.startsWith('.')) {
      const ext = readJsonc(resolve(dir, json.extends))
      if (ext?.compilerOptions) {
        paths = ext.compilerOptions.paths
        baseUrl = baseUrl ?? ext.compilerOptions.baseUrl
      }
    }
    if (paths) return { paths, baseDir: resolve(dir, baseUrl ?? '.') }
  }
  return null
}

function resolveViaWorkspacePackage(alias, fromDir) {
  if (!alias.includes('/')) return null
  const parts = alias.split('/')
  const pkgName = alias.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  const sub = (alias.startsWith('@') ? parts.slice(2) : parts.slice(1)).join('/')
  const pkgDir = findPackageDirViaNodeModules(pkgName, fromDir)
  if (!pkgDir) return null
  const withSrc = resolve(pkgDir, 'src', sub)
  if (existsSync(withSrc)) return withSrc
  const bare = resolve(pkgDir, sub)
  if (existsSync(bare)) return bare
  return withSrc // shadcn's documented layout is <pkg>/src/<sub>
}

// Walk up from fromDir looking for node_modules/<name>; in a workspace this is a
// symlink to the real package dir (e.g. packages/ui), so realpath it.
function findPackageDirViaNodeModules(name, fromDir) {
  let dir = fromDir
  for (let i = 0; i < 8; i++) {
    const pj = join(dir, 'node_modules', name, 'package.json')
    if (existsSync(pj)) {
      try {
        return dirname(realpathSync(pj))
      } catch {
        return dirname(pj)
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function scanWorkspacesForComponentsJson(root) {
  const found = []
  for (const parent of [root, join(root, 'apps'), join(root, 'packages')]) {
    let entries
    try {
      entries = readdirSync(parent, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules') continue
      const cj = join(parent, e.name, 'components.json')
      if (existsSync(cj)) found.push(cj)
    }
  }
  return found
}

// Minimal JSONC reader: strips // and /* */ comments and trailing commas,
// respecting string literals. Returns null on read/parse failure.
function readJsonc(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  let out = ''
  let inStr = false
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const next = text[i + 1]
    if (inStr) {
      out += c
      if (c === '\\') {
        out += next ?? ''
        i++
      } else if (c === quote) {
        inStr = false
      }
      continue
    }
    if (c === '"' || c === "'") {
      inStr = true
      quote = c
      out += c
      continue
    }
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (c === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++ // skip past the closing '/'
      continue
    }
    out += c
  }
  out = out.replace(/,(\s*[}\]])/g, '$1')
  try {
    return JSON.parse(out)
  } catch {
    return null
  }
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
  componentsJsonPath,
  componentsJsonCandidates, // populated when a monorepo has >1 components.json resolving to different ui dirs
  projectRoot,
  uiDir,
  entryCss,
  framework,
  tailwindVersion,
  uiFiles,
  warnings,
}

process.stdout.write(JSON.stringify(out, null, 2) + '\n')
