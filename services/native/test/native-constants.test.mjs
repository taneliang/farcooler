// An update's JavaScript can be newer than the app's native code, so it draws a native view only where FcDevice has the
// constant that came with that view. A name used twice says yes on a build that has the older view alone (ov-2255).

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const module = resolve(import.meta.dirname, '../modules/fc-device')
const swift = readFileSync(join(module, 'ios/FcDeviceModule.swift'), 'utf8')
const constants = [...swift.matchAll(/Constant\("(\w+)"\)/g)].map(m => m[1])

test('every constant of the iPhone\'s module has its own name', () => {
  assert.deepEqual(constants, [...new Set(constants)])
})

test('each native view is asked for by a constant that no other view is', () => {
  const asked = readdirSync(module).filter(name => name.endsWith('.ts')).flatMap(name => {
    const source = readFileSync(join(module, name), 'utf8')
    return /requireNativeViewManager\(/.test(source) ? [[name, source.match(/\('FcDevice'\)\?\.(\w+)/)?.[1]]] : []
  })
  assert.ok(asked.some(([name]) => name === 'scroll-edge.ts'))
  for (const [name, constant] of asked) assert.ok(constants.includes(constant), `${name} asks for ${constant}`)
  assert.equal(new Set(asked.map(([, constant]) => constant)).size, asked.length, JSON.stringify(asked))
})
