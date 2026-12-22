#!/usr/bin/env node
// One lap of a device job's clock (.github/workflows/native.yml): the seconds
// since the last lap, under `name`, in $RUNNER_TEMP/timing.json. Given `seconds`,
// it writes those instead and leaves the clock: work that ran beside the laps.
//
//   node scripts/lap.mjs <name> [seconds]
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const name = process.argv[2]
const file = `${process.env.RUNNER_TEMP}/timing.json`
const now = Math.round(Date.now() / 1000)
const timing = JSON.parse(readFileSync(file, 'utf8'))
const beside = process.argv[3]
timing[name] = beside === undefined ? now - Number(process.env.LAST) : Number(beside)
writeFileSync(file, JSON.stringify(timing, null, 2))
if (beside === undefined) appendFileSync(process.env.GITHUB_ENV, `LAST=${now}\n`)
console.log(`${name}: ${timing[name]} s`)
