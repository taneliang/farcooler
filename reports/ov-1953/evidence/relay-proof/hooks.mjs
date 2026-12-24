import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
registerHooks({ resolve(s, c, n) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{}', shortCircuit: true }
  if (s.startsWith('.') && !/\.(ts|mjs|js|json)$/.test(s)) { const u = new URL(s + '.ts', c.parentURL); if (existsSync(fileURLToPath(u))) return { url: u.href, shortCircuit: true }
    const i = new URL(s + '/index.ts', c.parentURL); if (existsSync(fileURLToPath(i))) return { url: i.href, shortCircuit: true } }
  return n(s, c) } })
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const ts = createRequire(process.env.W + '/services/native/package.json')('typescript')
registerHooks({ load(url, c, n) { if (!url.startsWith('file:') || !url.endsWith('.ts')) return n(url, c)
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: 'ESNext', target: 'ES2022' } }).outputText } } })
