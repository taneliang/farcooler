#!/usr/bin/env node
// Where to tap on an Android screen (ov-2043): reads `uiautomator dump`'s XML
// on stdin and prints the middle of the first node that matches, as "x y".
// Exits 1 when nothing does.
//
//   adb exec-out cat /sdcard/ui.xml | node scripts/adb-ui.mjs --id pane-box
//   ... | node scripts/adb-ui.mjs --text Continue --package com.android.credentialmanager
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const KEYS = { '--id': 'resource-id', '--text': 'text', '--package': 'package' }

export function middleOf(xml, want) {
  for (const [, body] of xml.matchAll(/<node\s([^>]*)>/g)) {
    const node = Object.fromEntries([...body.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]))
    if (!Object.entries(want).every(([key, value]) => node[key] === value)) continue
    const at = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(node.bounds ?? '')
    if (!at) continue
    const [x1, y1, x2, y2] = at.slice(1).map(Number)
    if (x2 > x1 && y2 > y1) return `${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`
  }
  return null
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const want = {}
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = KEYS[process.argv[i]]
    if (!key || process.argv[i + 1] === undefined) { console.error('usage: adb-ui.mjs [--id ID] [--text TEXT] [--package PACKAGE]'); process.exit(2) }
    want[key] = process.argv[i + 1]
  }
  const at = middleOf(readFileSync(0, 'utf8'), want)
  if (!at) process.exit(1)
  console.log(at)
}
