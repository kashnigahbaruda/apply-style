#!/usr/bin/env node
// Fetch a copydesigner Bundle from a running copydesigner instance and write it
// into the consumer project at design/<slug>/. The orchestrator runs this when
// the /apply-style argument is an http(s) URL, then hands the resulting
// bundleDir to discover.mjs.
//
// Host-agnostic: the host/port comes verbatim from the URL you pass, so this
// works against localhost during dev or any hosted origin later.
//
// Usage:
//   node fetch-bundle.mjs <url>
//     <url>  either the browser URL   http(s)://host/style/<slug>
//            or the API URL           http(s)://host/api/styles/<slug>/bundle
//
// Output (stdout, JSON):
//   { bundleDir, slug, title, written: string[], overwrote: boolean }

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const cwd = process.cwd()
const arg = process.argv[2] ?? null

function die(msg) {
  process.stderr.write(`fetch-bundle.mjs: ${msg}\n`)
  process.exit(1)
}

if (!arg) die('missing URL argument (e.g. http://localhost:3000/style/quiet-ledger)')

// ─── Normalize the URL to the JSON bundle endpoint ──────────────────
//
// Accept either the human page URL (/style/<slug>) or the API URL
// (/api/styles/<slug>/bundle); always resolve to the JSON form.

let url
try {
  url = new URL(arg)
} catch {
  die(`not a valid URL: ${arg}`)
}
if (!/^https?:$/.test(url.protocol)) die(`URL must be http(s): ${arg}`)

let endpoint
const styleMatch = url.pathname.match(/^\/style\/([^/]+)\/?$/)
const apiMatch = url.pathname.match(/^\/api\/styles\/([^/]+)\/bundle\/?$/)
if (apiMatch) {
  endpoint = `${url.origin}/api/styles/${apiMatch[1]}/bundle`
} else if (styleMatch) {
  endpoint = `${url.origin}/api/styles/${styleMatch[1]}/bundle`
} else {
  die(
    `couldn't find a style slug in the URL path "${url.pathname}".\n` +
      `  Expected .../style/<slug> or .../api/styles/<slug>/bundle`,
  )
}

// ─── Fetch the bundle ───────────────────────────────────────────────

let payload
try {
  const res = await fetch(endpoint, { headers: { accept: 'application/json' } })
  if (res.status === 404) die(`no style found at ${endpoint} (404). Check the slug.`)
  if (!res.ok) die(`fetch failed: ${res.status} ${res.statusText} from ${endpoint}`)
  const ct = res.headers.get('content-type') ?? ''
  if (!ct.includes('application/json')) {
    die(`expected JSON from ${endpoint} but got "${ct}". Is the copydesigner dev server running at ${url.origin}?`)
  }
  payload = await res.json()
} catch (err) {
  if (err?.code === 'ECONNREFUSED' || /fetch failed/i.test(String(err?.message))) {
    die(`could not reach ${url.origin} — is the copydesigner server running there?`)
  }
  die(String(err?.message ?? err))
}

const { slug, title, files } = payload ?? {}
if (!slug || !files || typeof files !== 'object') {
  die(`unexpected response shape from ${endpoint} (missing slug/files)`)
}

// ─── Resolve destination: <projectRoot>/design/<slug>/ ──────────────

function findUp(filename, startDir) {
  let dir = startDir
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, filename))) return join(dir, filename)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

const pkgPath = findUp('package.json', cwd)
const projectRoot = pkgPath ? dirname(pkgPath) : cwd
const bundleDir = resolve(projectRoot, 'design', slug)

const overwrote = existsSync(bundleDir) && readdirSync(bundleDir).length > 0
mkdirSync(bundleDir, { recursive: true })

const written = []
for (const [name, content] of Object.entries(files)) {
  if (typeof content !== 'string') continue
  // Guard against path traversal in filenames from the response.
  if (name.includes('/') || name.includes('\\') || name.includes('..')) continue
  writeFileSync(join(bundleDir, name), content, 'utf8')
  written.push(name)
}

process.stdout.write(
  JSON.stringify({ bundleDir, slug, title: title ?? slug, written, overwrote }, null, 2) + '\n',
)
