#!/usr/bin/env node
// Wait until the local test setup's log has an entry whose `what` is `--want`
// (ov-1945): the app launched and its first device check reached the runner.
//
//   node scripts/smoke.mjs --url http://localhost:8787/log --want 'device: sessionKey' [--seconds 240]

const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const url = flag('--url', 'http://localhost:8787/log')
const want = flag('--want', 'launched')
const until = Date.now() + Number(flag('--seconds', '240')) * 1000

while (Date.now() < until) {
  try {
    const log = await (await fetch(url)).json()
    const found = log.find(entry => entry.what === want)
    if (found) {
      console.log(JSON.stringify(log, null, 2))
      if (found.ok === false) { console.error(`${want} failed: ${found.text}`); process.exit(1) }
      process.exit(0)
    }
  } catch {}
  await new Promise(r => setTimeout(r, 2000))
}
console.error(`no "${want}" in ${url} in time`)
process.exit(1)
