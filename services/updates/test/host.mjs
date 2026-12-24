// The update host as it is deployed, for the tests here: wrangler's own bundle of
// it in workerd, with a bucket of its own behind workerd's copy of R2's S3 API.
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'

import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

import { BUCKET } from '../../native/local/upload.mjs'

export const here = resolve(import.meta.dirname, '..')
export const KEY = { id: 'throwawayid', secret: 'throwawaysecret' }

export async function startHost(scratch) {
  execFileSync(process.execPath, [join(here, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', join(scratch, 'built')], { cwd: here, stdio: 'ignore', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, modulesRoot: join(scratch, 'built'), scriptPath: join(scratch, 'built/index.js'), compatibilityDate: '2026-01-15', host: '127.0.0.1', port: 0,
    r2Buckets: { UPDATES: { id: BUCKET, s3Credentials: { accessKeyId: KEY.id, secretAccessKey: KEY.secret } } },
  }))
  const host = (await mf.ready).origin
  return { mf, host, bucket: await mf.getR2Bucket('UPDATES'), endpoint: `${host}/cdn-cgi/local/r2/s3` }
}
