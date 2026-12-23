import { describe, expect, it } from 'vitest'

import native from '../../native/app.json'
import list from '../src/apple-apps.json'
import { appleAssociation, TEAM } from '../src/apple-association'
import { envWith, get, HOST, relay, SESSION } from './helpers'

// Which iPhone apps may use the app host's passkeys (ov-2053). The runner
// can't tell such an app from this host's page, so this file is the only gate.

const PATH = '/.well-known/apple-app-site-association'
const MINE = 'ABCDE12345'
// The app TestFlight gets (ov-2067), and its test build.
const APP = native.expo.ios.bundleIdentifier
const TEST = 'dev.farcooler.spike.test'

describe('apple-app-site-association', () => {
  it('is served as JSON to anyone when it names an app, and is a 404 when it names none', async () => {
    relay()
    const expected = appleAssociation(HOST)
    for (const [env, init] of [[envWith(), {}], [envWith(), { headers: { cookie: SESSION } }], [envWith({ WEB_CLIENT: '' }), {}]] as const) {
      const res = await get(PATH, env, init)
      expect(res.status).toBe(expected ? 200 : 404)
      if (!expected) continue
      expect(res.headers.get('content-type')).toBe('application/json')
      expect(await res.json()).toEqual(expected)
    }
    expect((await get(PATH, envWith(), { method: 'POST' })).status).toBe(404)
  })

  it("hands a listed app this host's passkeys, under the one team, and no links", () => {
    expect(appleAssociation(HOST, { hosts: { [HOST]: [APP] } }, MINE)).toEqual({ webcredentials: { apps: [`${MINE}.${APP}`] } })
    expect(appleAssociation(HOST, { hosts: { [HOST]: [APP, TEST] } }, MINE)).toEqual({ webcredentials: { apps: [`${MINE}.${APP}`, `${MINE}.${TEST}`] } })
    // Another host's app is not this host's.
    expect(appleAssociation(HOST, { hosts: { 'app.farcooler.com': [APP] } }, MINE)).toBeNull()
    expect(appleAssociation(HOST, { hosts: { [HOST]: [] } }, MINE)).toBeNull()
  })

  it('serves nothing without a team', () => {
    for (const team of [null, '', 'abcde12345', 'ABCDE1234', '*', `${MINE}\n`]) expect(appleAssociation(HOST, { hosts: { [HOST]: [APP] } }, team), String(team)).toBeNull()
  })

  it("serves nothing when any entry is malformed, another team's or not one of ours", () => {
    for (const bad of ['', '*', `EVILTEAM12.${APP}`, 'dev.farcooler', 'dev.farcooler.*', 'com.example.app', 'dev.farcoolerx.app', 'com.farcooler', 'com.farcooler.*', 'com.farcoolerx.app', 'net.farcooler.app', `${APP}\n`]) {
      expect(appleAssociation(HOST, { hosts: { [HOST]: [APP], 'app.farcooler.com': [bad] } }, MINE), bad).toBeNull()
    }
  })

  it('the shipped list and team read', () => {
    const hosts: Record<string, string[]> = list.hosts
    expect(Object.keys(hosts).sort()).toEqual(['app.canary.farcooler.com', 'app.farcooler.com'])
    for (const app of Object.values(hosts).flat()) expect(appleAssociation('x', { hosts: { x: [app] } }, MINE)).not.toBeNull()
    expect(TEAM).toMatch(/^[A-Z0-9]{10}$/)
  })

  // Spelled out, not read from app.json: a change to who may use the owner's
  // passkeys has to change this too (ov-2076).
  it("canary names the owner's iPhone app and nothing else, and production names none", () => {
    expect(appleAssociation('app.canary.farcooler.com')).toEqual({ webcredentials: { apps: ['H6A2TRW47J.com.farcooler.ios.canary'] } })
    expect(appleAssociation('app.farcooler.com')).toBeNull()
  })
})
