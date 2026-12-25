#!/usr/bin/env node
// Zero-dependency bundler emitting a classic-script IIFE for iOS JavaScriptCore
// and Android QuickJS runtimes that cannot load ES modules natively.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const order = ['url.mjs', 'normalize.mjs', 'html.mjs', 'mapping.mjs', 'templates.mjs', 'core.mjs', 'bridge.mjs']

function stripEsm(source) {
  return source
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^export\s+\{[^}]*\};?\s*$/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b)/gm, '')
}

// Prefix module-private helper names only when collisions exist across modules.
// Keep `resolveUrl` unique by renaming core's alias import.
const parts = order.map(file => {
  let code = stripEsm(readFileSync(resolve(root, file), 'utf8'))
  if (file === 'core.mjs') {
    code = code.replace(/\bdefaultResolveUrl\b/g, 'resolveUrl')
  }
  return `// --- ${file} ---\n${code}`
})

const bundle = `(function (globalScope) {\n'use strict';\n\n${parts.join('\n\n')}\n\nglobalScope.MangaEngine = {\n  resolveUrl,\n  isPrivateHost,\n  validateDefinition,\n  resolveDefinition,\n  createSource,\n  createBridge,\n  invokeSource,\n};\n})(typeof globalThis !== 'undefined' ? globalThis : this);\n`

const outFile = resolve(root, 'dist', 'manga-engine.iife.js')
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, bundle, 'utf8')
console.log(`Bundled ${outFile} (${bundle.length} bytes)`)
