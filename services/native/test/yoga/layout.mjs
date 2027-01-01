/// React Native's own Yoga, compiled for a test (layout.cpp), which wants a C++ compiler.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before } from 'node:test'

const app = resolve(import.meta.dirname, '../..')
const yoga = join(app, 'node_modules/react-native/ReactCommon/yoga')

/// Builds it before the file's tests. Gives what lays lines of layout.cpp's out: each box's `{ top, height }`, in order,
/// to `pixels` to a point.
export function yogaLayout() {
  const out = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'yoga-'))
  const program = join(out, 'layout')
  after(() => rmSync(out, { recursive: true, force: true }))
  before(() => {
    const sources = readdirSync(join(yoga, 'yoga'), { recursive: true }).filter(name => name.endsWith('.cpp')).map(name => join(yoga, 'yoga', name))
    execFileSync(process.env.CXX ?? 'c++', ['-std=c++20', '-I', yoga, join(app, 'test/yoga/layout.cpp'), ...sources, '-o', program])
  })
  return (lines, pixels = 1) => execFileSync(program, [String(pixels)], { input: lines.join('\n'), encoding: 'utf8' }).trim().split('\n').map(line => {
    const [top, height] = line.split(' ').map(Number)
    return { top, height }
  })
}
