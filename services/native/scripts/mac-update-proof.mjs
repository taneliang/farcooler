#!/usr/bin/env node
// Does Sparkle update the Mac app? (ov-2264) On a Mac, with a throwaway key and nobody to press a button:
//
//   mac-update-proof.mjs <test build's .app> <output folder>
//
// It gives two copies of the app the updater, numbered 1 and 2, serves 2 on this computer, opens 1, closes it once it has
// fetched 2, and passes when the app on the disk is 2 and opens. Then the same with the update changed after it was
// signed, which must leave 1. Only the pressing is left out: the app here may install by itself, and the owner's may not.
// Both are signed for this computer alone (ad hoc), so what a Developer ID adds isn't shown.

import { execFileSync, spawnSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const here = import.meta.dirname
const SECONDS = { fetch: 60, install: 60, ...JSON.parse(process.env.FC_MAC_SECONDS ?? '{}') }
const sleep = seconds => new Promise(done => setTimeout(done, seconds * 1000))
async function until(seconds, look) {
  for (const end = Date.now() + seconds * 1000; ;) {
    const found = look()
    if (found || Date.now() >= end) return found
    await sleep(0.5)
  }
}

export const appcast = ({ url, build, length, signature }) => `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><title>Far Cooler</title><item>
<title>${build}</title><sparkle:version>${build}</sparkle:version><sparkle:shortVersionString>${build}</sparkle:shortVersionString>
<enclosure url="${url}" length="${length}" type="application/octet-stream" sparkle:edSignature="${signature}"/>
</item></channel></rss>
`

/// One try: whether the update was fetched, and which build is on the disk after.
async function run(given, work, name, spoil) {
  const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
  const dir = join(work, name)
  mkdirSync(dir)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')
  let zip = null, xml = '', fetched = false
  const server = createServer((request, answer) => {
    if (request.url === '/appcast.xml') return void answer.end(xml)
    fetched = true
    answer.end(zip)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const at = `http://127.0.0.1:${server.address().port}`
  const make = build => {
    const app = join(dir, String(build), 'FarCooler.app'), info = join(app, 'Contents/Info.plist')
    cpSync(given, app, { recursive: true, verbatimSymlinks: true })
    const set = (name, kind, value) => run('plutil', '-replace', name, kind, value, info)
    set('CFBundleVersion', '-string', String(build))
    set('CFBundleIdentifier', '-string', `dev.farcooler.update-proof.${name}`)
    set('SUFeedURL', '-string', `${at}/appcast.xml`)
    set('SUPublicEDKey', '-string', key)
    for (const on of ['SUEnableAutomaticChecks', 'SUAutomaticallyUpdate']) set(on, '-bool', 'YES')
    // An extension must be named under its app, and none is needed here.
    rmSync(join(app, 'Contents/PlugIns/FarCoolerNotify.appex'), { recursive: true, force: true })
    run(join(here, 'mac-updater.sh'), app)
    run(join(here, 'mac-sign-inside.sh'), app, '--force', '--sign', '-')
    run('codesign', '--force', '--sign', '-', app)
    return app
  }
  const program = join(dir, '1/FarCooler.app/Contents/MacOS')
  const running = () => spawnSync('pgrep', ['-f', program]).status === 0
  const build = app => run('plutil', '-extract', 'CFBundleVersion', 'raw', '-o', '-', '--', join(app, 'Contents/Info.plist')).trim()
  try {
    const old = make(1), next = make(2), file = join(dir, 'update.zip')
    run('ditto', '-c', '-k', '--keepParent', next, file)
    zip = readFileSync(file)
    xml = appcast({ url: `${at}/update.zip`, build: 2, length: zip.length, signature: sign(null, zip, privateKey).toString('base64') })
    if (spoil) { zip = Buffer.from(zip); zip[zip.length >> 1] ^= 1 }
    run('open', '-n', old)
    await until(SECONDS.fetch, () => fetched)
    // Sparkle checks and unpacks what it fetched, then waits for the app to end.
    if (fetched) await sleep(SECONDS.install / 4)
    spawnSync('pkill', ['-f', program])
    const now = await until(spoil ? SECONDS.install / 4 : SECONDS.install, () => { try { return build(old) === '2' ? '2' : null } catch { return null } }) ?? build(old)
    let opens = null
    if (now === '2') {
      spawnSync('pkill', ['-f', program])
      run('open', '-n', old)
      opens = await until(20, running)
    }
    return { fetched, now, opens }
  } finally {
    spawnSync('pkill', ['-f', program])
    server.close()
  }
}

/// What the two tries say, in one line each, and whether they prove it.
export function verdict(good, spoiled) {
  const lines = [
    [good.fetched, 'The app looked for an update and fetched it'],
    [good.now === '2', 'Closing the app installed it'],
    [good.opens === true, 'The new version opens'],
    [spoiled.fetched && spoiled.now === '1', 'An update changed after it was signed is not installed'],
  ]
  return { ok: lines.every(([ok]) => ok), text: ['### Does Sparkle update the Mac app?', '', '| | What |', '|---|---|', ...lines.map(([ok, what]) => `| ${ok ? '✅' : '❌'} | ${what} |`), ''].join('\n') }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [app, out] = process.argv.slice(2).map(path => resolve(path))
  const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'update-proof-'))
  try {
    const good = await run(app, work, 'good', false), spoiled = await run(app, work, 'spoiled', true)
    const { ok, text } = verdict(good, spoiled)
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'updates.md'), text)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
    console.log(text)
    process.exitCode = ok ? 0 : 1
  } finally { rmSync(work, { recursive: true, force: true }) }
}
