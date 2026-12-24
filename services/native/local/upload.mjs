#!/usr/bin/env node
// Give a signed update to updates.farcooler.com (ov-2106), after local/sign.mjs
// made it:
//
//   node local/upload.mjs <signed update's folder> --account <Cloudflare account ID>
//
// It asks for the access key of an R2 token that can write to this one bucket,
// and keeps it nowhere. It uploads only an update an app would take: signed for
// certs/certificate.pem, each file as its signed hash says. The files go first
// and the manifest last, so no phone is offered an update that isn't all there.
// Then it asks the host what a phone would, and checks the answer.
//
// The key that signs is not needed here, and is never asked for.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { PLATFORMS, readMultipart, runtimeName, storePath } from './protocol.mjs'
import { askTerminal } from './sign.mjs'
import { sha256 } from './server.mjs'
import { updateFor } from './signing.mjs'

export const BUCKET = 'farcooler-native-updates'

/// What to upload for the update in `dir`, in order: every file its signed
/// manifests name, then each signature and manifest. Throws if an app that pins
/// `certificatePem` would refuse any of it.
export function plan(dir, certificatePem) {
  const root = resolve(dir)
  const [name, runtime] = [basename(root), basename(dirname(root))]
  if (!runtimeName(runtime) || !runtimeName(name)) throw new Error(`${root} is not local/store/<runtime>/<update>`)
  const files = new Map()
  const manifests = []
  const last = []
  for (const platform of PLATFORMS) {
    const [json, sig] = ['json', 'sig'].map(end => join(root, `manifest-${platform}.${end}`))
    if (!existsSync(json)) continue
    const body = readFileSync(json, 'utf8')
    const manifest = updateFor({ runtime, body, signature: existsSync(sig) ? readFileSync(sig, 'utf8').trim() : null, certificatePem })
    const { origin } = new URL(manifest.launchAsset.url)
    const base = `${origin}${storePath(runtime, name)}`
    for (const asset of [manifest.launchAsset, ...manifest.assets]) {
      const path = asset.url.slice(base.length)
      if (!asset.url.startsWith(base) || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) || path.split('/').includes('..')) throw new Error(`the manifest names a file outside its folder: ${asset.url}`)
      if (sha256(readFileSync(join(root, path))).toString('base64url') !== asset.hash) throw new Error(`${path} is not the file that was signed`)
      files.set(path, { path, type: asset.contentType })
    }
    last.push({ path: basename(sig), type: 'text/plain' }, { path: basename(json), type: 'application/json' })
    manifests.push({ platform, origin, id: manifest.id })
  }
  if (!manifests.length) throw new Error(`${root} has no manifest: is it the folder local/sign.mjs named?`)
  return { root, runtime, prefix: `${runtime}/${name}/`, puts: [...files.values(), ...last], manifests }
}

/// One file to R2's S3 API, signed by curl, which is told the key on its standard
/// input: an argument would show it to every process. `--disable`, which must come
/// first, leaves out ~/.curlrc: its `verbose` would put the request in the error.
function put(url, file, type, { id, secret }) {
  return new Promise((done, fail) => {
    const child = spawn('curl', ['--disable', '--config', '-', '--silent', '--show-error', '--fail', '--retry', '3', '--aws-sigv4', 'aws:amz:auto:s3', '--header', `content-type: ${type}`, '--upload-file', file, url], { stdio: ['pipe', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.on('data', text => { said += text })
    child.once('error', fail)
    child.once('close', code => (code === 0 ? done() : fail(new Error(`${url}: ${said.trim() || `curl ended with ${code}`}`))))
    child.stdin.on('error', () => {}) // curl ended first: its exit says why.
    child.stdin.end(`user = "${id}:${secret}"\n`)
  })
}

export async function upload({ dir, certificatePem, endpoint, key, say = console.error }) {
  for (const part of [key.id, key.secret]) if (!/^[A-Za-z0-9]+$/.test(part)) throw new Error('that is not an R2 access key: both parts are letters and digits')
  const { root, runtime, prefix, puts, manifests } = plan(dir, certificatePem)
  for (const [i, { path, type }] of puts.entries()) {
    say(`${i + 1}/${puts.length} ${path}`)
    await put(`${endpoint}/${BUCKET}/${prefix}${path}`, join(root, path), type, key)
  }
  for (const { platform, origin, id } of manifests) {
    const answer = await fetch(`${origin}/native/manifest`, { headers: { 'expo-protocol-version': '1', 'expo-platform': platform, 'expo-runtime-version': runtime } })
    if (answer.status !== 200) throw new Error(`uploaded, but ${origin} answers ${answer.status} for ${platform}`)
    const served = updateFor({ runtime, ...readMultipart(await answer.text()), certificatePem })
    if (served.id !== id) throw new Error(`uploaded, but ${origin} serves another update for ${platform}: ${served.id}, from ${served.createdAt}`)
    say(`${origin} now serves this update to ${platform} builds with the runtime ${runtime}`)
  }
}

if (process.argv[1] === import.meta.filename) {
  const dir = process.argv[2]
  const at = process.argv.indexOf('--account')
  const account = at > 0 ? process.argv[at + 1] : ''
  if (!dir || dir.startsWith('--') || !/^[0-9a-f]{32}$/.test(account ?? '')) {
    console.error('usage: node local/upload.mjs <signed update\'s folder> --account <Cloudflare account ID, 32 letters and digits>')
    process.exit(2)
  }
  try {
    const certificatePem = readFileSync(resolve(import.meta.dirname, '../certs/certificate.pem'), 'utf8')
    plan(dir, certificatePem) // Before asking for anything.
    if (!process.stdin.isTTY) throw new Error('it asks for the access key, so it needs a terminal')
    const id = (await askTerminal('R2 Access Key ID: ')).trim()
    const secret = (await askTerminal('R2 Secret Access Key: ', { hidden: true })).trim()
    await upload({ dir, certificatePem, endpoint: `https://${account}.r2.cloudflarestorage.com`, key: { id, secret } })
  } catch (error) {
    console.error(`upload.mjs: ${error.message}`)
    process.exitCode = 1
  }
}
