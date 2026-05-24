#!/usr/bin/env node
// Locate CLAUDE.md (walking up from cwd) and extract the apply-style marker:
//   <!-- apply-style:bundle=PATH -->
// Prints JSON: { claudeMdPath, bundlePath } (either field may be null).
// Exits 0 even when nothing is found — absence is a normal state.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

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

const cwd = process.cwd()
const claudeMdPath = findUp('CLAUDE.md', cwd)

let bundlePath = null
if (claudeMdPath) {
  const text = readFileSync(claudeMdPath, 'utf8')
  // Strict marker — the line we own, easy to parse, safe to write.
  const m = text.match(/<!--\s*apply-style:bundle=([^\s>]+)\s*-->/)
  if (m) {
    const raw = m[1].trim()
    // Resolve relative paths against the directory containing CLAUDE.md, not cwd.
    const claudeMdDir = dirname(claudeMdPath)
    bundlePath = resolve(claudeMdDir, raw)
  }
}

process.stdout.write(JSON.stringify({ claudeMdPath, bundlePath }, null, 2) + '\n')
