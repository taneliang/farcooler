#!/usr/bin/env node
// The app's own web export on this report's sample data, for now.mjs. It edits two files of services/native, exports, and
// puts them back:
//
// - fixture.ts takes its four reads from sample.mjs;
// - theme.web.ts can have the Mac's own sizes (theme-apple.ts's `mac`), with localStorage's fc.look = mac.
//
//   node reports/ov-2318/src/now-build.mjs DIR        needs services/native's packages and its core module (npm run core)
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expoExport } from '../../../services/native/scripts/one-export.mjs'

const app = resolve(import.meta.dirname, '../../../services/native/src'), sample = join(app, 'ov-2318-sample.js')
const was = new Map(['fixture.ts', 'shared/theme.web.ts'].map(name => [join(app, name), readFileSync(join(app, name), 'utf8')]))
const swap = (text, from, to) => { if (text.split(from).length !== 2) throw new Error(`now-build: "${from}" isn't there once`); return text.replace(from, () => to) }
try {
  for (const [path, text] of was) writeFileSync(path, path.endsWith('fixture.ts')
    ? ['needsList', 'boardRead', 'landingsRead'].reduce((now, name) => swap(now, `export function ${name}(`, `function old_${name}(`), text) + "\nexport { boardRead, landingsRead, needsList } from './ov-2318-sample.js'\n"
    : swap(swap(swap(text, "import { apple } from './theme-apple'", "import { apple, mac } from './theme-apple'"), "...apple(true, 'monospace'),", "...(asMac() ? mac('monospace') : apple(true, 'monospace')),"),
      '// Kept as made:', "const asMac = (): boolean => localStorage.getItem('fc.look') === 'mac'\n// Kept as made:"))
  copyFileSync(join(import.meta.dirname, 'sample.mjs'), sample)
  await expoExport(['export', '--platform', 'web'], resolve(process.argv[2]))
} finally {
  for (const [path, text] of was) writeFileSync(path, text)
  rmSync(sample, { force: true })
}
