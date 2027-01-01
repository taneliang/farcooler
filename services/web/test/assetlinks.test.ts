import { describe, expect, it } from 'vitest'

import shipped from '../../../proto/android-apps.json'
import { assetLinks } from '../src/assetlinks'
import { envWith, get, HOST, relay, SESSION } from './helpers'

// The app host's one delegation of its passkeys (ov-1965): Android builds the
// owner signed, from proto/android-apps.json, the list a runner reads too.

const PRINT = Array.from({ length: 32 }, (_, i) => i.toString(16).toUpperCase().padStart(2, '0')).join(':')
const app = { package: 'dev.farcooler.app', sha256_cert_fingerprints: [PRINT] }

describe('assetlinks.json', () => {
  it('is served to anyone once the shipped list names an app for this host, and not before', async () => {
    relay()
    const links = assetLinks(HOST)
    expect(links === null).toBe(!shipped.hosts[HOST].length)
    for (const init of [{}, { headers: { cookie: SESSION } }]) {
      const res = await get('/.well-known/assetlinks.json', envWith(), init)
      expect(res.status).toBe(links ? 200 : 404)
      if (links) expect(await res.json()).toEqual(links)
    }
    expect(assetLinks(HOST, { hosts: { [HOST]: [] } })).toBeNull()
  })

  it("hands a listed app this host's passkeys and nothing else", () => {
    expect(assetLinks(HOST, { hosts: { [HOST]: [app] } })).toEqual([
      { relation: ['delegate_permission/common.get_login_creds'], target: { namespace: 'android_app', package_name: 'dev.farcooler.app', sha256_cert_fingerprints: [PRINT] } },
    ])
    // Another host's app is not this host's.
    expect(assetLinks(HOST, { hosts: { 'app.farcooler.com': [app] } })).toBeNull()
  })

  it('serves nothing when any entry is malformed, as the runner reads none of it', () => {
    for (const bad of [{ ...app, package: 'nodots' }, { ...app, sha256_cert_fingerprints: [] }, { ...app, sha256_cert_fingerprints: [PRINT.toLowerCase()] }, { ...app, sha256_cert_fingerprints: [PRINT.slice(3)] }]) {
      expect(assetLinks(HOST, { hosts: { [HOST]: [app], 'app.farcooler.com': [bad] } })).toBeNull()
    }
  })
})
