#!/usr/bin/env node
// One lap of the iOS job's clock (.github/workflows/native.yml): the seconds
// since the last lap, under `name`, in $RUNNER_TEMP/timing.json.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const name = process.argv[2]
const file = `${process.env.RUNNER_TEMP}/timing.json`
const now = Math.round(Date.now() / 1000)
const timing = JSON.parse(readFileSync(file, 'utf8'))
timing[name] = now - Number(process.env.LAST)
writeFileSync(file, JSON.stringify(timing, null, 2))
appendFileSync(process.env.GITHUB_ENV, `LAST=${now}\n`)
console.log(`${name}: ${timing[name]} s`)
