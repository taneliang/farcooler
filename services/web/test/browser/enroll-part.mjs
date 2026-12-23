// Enrolling this browser with a passkey, and signing it out, against a real
// sshd in front of the fake daemon (ov-764, ov-767), on one Chromium profile:
//
// - boot (the wasm module), Make Passkey, the enrollment screen with the
//   passkey's sk-ecdsa line in the code, and no unsigned camera fallback;
// - a stored code past the ceremony's window is replaced, another account's
//   passkey and runners are discarded, and a slice-1 device (a WebCrypto
//   Ed25519 key) is asked for a passkey and a new enrollment;
// - an unsigned teammate reply is refused; a signed reply verifies the device
//   and runner authority and asks before it joins; Connect opens a terminal
//   through sshd, whose Key A line is the offer's sk-ecdsa key and whose forced
//   command is the fake daemon; the runner gets the keystrokes and sshd logs
//   ECDSA-SK;
// - eight reconnects cost one touch each, a refused prompt offers Use Passkey,
//   and the runner with its pin altered is refused without a touch;
// - on an authenticator with PRF (ov-779): a sealed copy reaches the relay;
//   after the site's storage is cleared, Use Passkey brings the runners back
//   at one touch and no ceremony. Every step before it runs on an
//   authenticator without PRF, which is the browser that keeps working as
//   before;
// - a pin statement the relay made up, naming a host of its own that logs in
//   anybody with no signature, gets no session and no work screen (ov-2036);
// - the passkey can't be used from the parent domain's other child
//   (canary.farcooler.com for canary): Chromium refuses it (ov-767
//   acceptance 2);
// - Sign Out deletes the passkey's id, the runners and the passkey's sealed
//   copy at the relay.
//
//   node test/browser/walk-device.mjs daemon --part enroll --fake-daemon BINARY

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { HOST, LIVE, SIBLING, appWalk, authenticator, built, clearSite, connect, credential, device, edit, enrolling, failures, fakeDaemon, holdAccount, makePasskey, me, origin, relaunchWithPrf, reports, runner, session, shoot, statusSays, touches, watch } from './app-host.mjs'
import { unsignedSshd } from './unsigned-sshd.mjs'
import { signsInAlone } from './walk-parts.mjs'

/// The relay makes up a pin statement for the account's passkey that names a
/// host of its own, which logs in anybody and asks for no signature
/// (unsigned-sshd.mjs), and Use a Passkey From Another Device dials that
/// (ov-2036). Nothing may run there or reach the screen, not even once that
/// host lets the connection drop, which had the page show its work screen again.
async function forgedHost(page, credential, keyA, honest) {
  const attacker = await unsignedSshd(`'${fakeDaemon}' '${join(runner.dir, 'attacker-typed')}' studio`)
  const blob = Buffer.from(keyA.split(/\s+/)[1], 'base64')
  // The key line's uncompressed point, after the two names before it.
  const point = blob.subarray(blob.indexOf(Buffer.from([0, 0, 0, 65, 4])) + 4).subarray(0, 65)
  const spki = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), point])
  const statement = JSON.stringify({ v: 'farcooler-pin-v1', rp: HOST, account: 'acct-test', credential, spki: spki.toString('base64url'), issued: Date.now(), runners: [{ id: 'r1', label: 'studio', user: me, host_key: attacker.hostKey, at: Date.now() }] })
  const nothing = Buffer.alloc(37).toString('base64url')
  const back = runner.detour(attacker.port)
  reports.pins = [{ id: createHash('sha256').update(statement).digest('base64url'), credential, statement, authenticatorData: nothing, clientDataJSON: nothing, signature: nothing }]
  try {
    await page.reload()
    await statusSays(page, 'can’t tell whether this browser already has your passkey')
    await page.evaluate(() => {
      const page = document.querySelector('.page')
      const atWork = () => page.dataset.screen === 'work'
      window.__workShown = atWork()
      new MutationObserver(() => (window.__workShown ||= atWork())).observe(page, { attributes: true })
    })
    await page.click('#status-cancel')
    const deadline = Date.now() + 60_000
    while (!attacker.saw.logins && !attacker.saw.errors.length && Date.now() < deadline) await page.waitForTimeout(100)
    // Where it goes on to: the runners brought back with the touch alone, or
    // the ask for it, when that click is too old to prompt from.
    await page.waitForFunction(() => window.__workShown || (!document.getElementById('status').hidden && /Connect to studio|couldn’t connect to your runner/.test(document.getElementById('status').textContent)), null, { timeout: 60_000 }).catch(() => failures.push('a login nobody signed left the page on neither screen'))
    attacker.close()
    await page.waitForTimeout(3_000)
    const { logins, signatures, execs, errors } = attacker.saw
    if (!logins) failures.push(`the made-up host logged nobody in, so this proves nothing: ${JSON.stringify(errors)}`)
    if (signatures) failures.push('the made-up host was given a signature')
    if (execs) failures.push(`the page started ${execs} sessions on a host nothing vouched for`)
    if (await page.evaluate(() => window.__workShown)) failures.push('the work screen opened on a host nothing vouched for')
    const kept = await device(page)
    if (kept?.runners?.some(r => r.host_key !== honest)) failures.push(`a made-up host key was kept: ${JSON.stringify(kept.runners)}`)
    await shoot(page, 'forged-host')
    console.log(`a made-up host took ${logins} logins with no signature, and got no session and no screen`)
  } finally {
    attacker.close()
    runner.detour(back)
    reports.pins = []
  }
}

/// The eviction walk's passkey, as the relay keys its copy: Sign Out must
/// delete that copy.
let walkCredential = null

async function evictionWalk() {
  const { page } = await relaunchWithPrf()
  await page.goto(`${origin}/version.json`)
  await clearSite(session.context, page)
  reports.vaults?.clear()
  // And the earlier walks' pin statements (ov-1597), whose passkey this
  // browser doesn't hold: either would offer Use a Passkey From Another Device too.
  reports.pins = []
  await page.goto(origin)
  await makePasskey(page)
  const fresh = await device(page)
  const offer = JSON.parse(fresh.offer)
  // The phone's reply, taken: the runner admits the offer's key, and the
  // device keeps the runner and no offer.
  runner.enroll(offer.key_a)
  await edit(page, { offer: null, offerShownAt: null, runners: [{ id: 'r1', label: 'studio', user: me, host_key: runner.hostKey, token: '', why: '' }] })
  const before = (await device(page)).vaulted
  // Each touch here is what saves a copy, so each load signs in.
  await signsInAlone(page)
  await page.reload()
  await connect(page)
  let enrolled = await device(page)
  const id = enrolled.passkey.id.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  // The copy is saved after the login, not during it: wait for the one with
  // the runner in it.
  const saved = Date.now()
  while (enrolled.vaulted === before && Date.now() - saved < 10_000) enrolled = await device(page)
  if (enrolled.vaulted === before) failures.push('the sealed copy was not saved again once the device had its runner')
  const copy = reports.vaults?.get(id)
  if (!copy) failures.push('no sealed copy reached the relay')
  else {
    const clear = Buffer.from(copy.sealed, 'base64url').toString('latin1')
    if (['studio', runner.hostKey, '"runners"'].some(s => clear.includes(s))) failures.push('the sealed copy holds a runner or host key in the clear')
  }
  console.log(`a passkey with PRF sealed its copy, which reached the relay (${reports.vaultSaves} saves)`)

  // A full account refuses the copy: the page says so, and the next touch
  // after there's room saves it again (ov-779 review M1, L2).
  reports.vaults.delete(id)
  reports.vaultFull = true
  await page.reload()
  await connect(page)
  const note = page.locator('.ui-toast[data-notice="copy"]')
  await note.waitFor({ state: 'attached', timeout: 10_000 }).catch(() => failures.push('a refused copy wasn’t shown'))
  const said = await note.textContent()
  if (!/Sign out of a browser you no longer use/.test(said ?? '')) failures.push(`a full account’s refusal said “${said}”`)
  await shoot(page, 'copy-refused')
  reports.vaultFull = false
  await page.reload()
  await connect(page)
  const healing = Date.now()
  while (!reports.vaults.has(id) && Date.now() - healing < 10_000) await page.waitForTimeout(100)
  if (!reports.vaults.has(id)) failures.push('the copy a full account refused wasn’t saved again at the next touch')
  else console.log('a full account’s refusal was shown, and the next touch saved the copy again')
  walkCredential = id

  await clearSite(session.context, page)
  await forgedHost(page, id, offer.key_a, runner.hostKey)

  // The site's storage is cleared: one touch brings the runners back.
  const registrations = reports.registered
  await clearSite(session.context, page)
  if (await device(page)) failures.push('clearing the site left the device behind')
  await page.reload()
  await statusSays(page, 'can’t tell whether this browser already has your passkey')
  await shoot(page, 'restore')
  const at = touches
  await page.click('#status-cancel')
  await statusSays(page, 'Connect to studio')
  const restoring = touches - at
  const restored = await device(page)
  if (restoring !== 1) failures.push(`restoring cost ${restoring} touches, not 1`)
  if (restored.offer || reports.registered !== registrations || !(await page.isHidden('#enroll'))) failures.push('restoring went through a ceremony')
  if (restored.passkey?.id !== enrolled.passkey.id || !restored.registered) failures.push('the restored device has another passkey, or is not registered')
  await connect(page)
  // The sibling-domain step after this asks for this passkey.
  await session.passkeys.held(enrolled.passkey.id)
  console.log(`after the site's storage was cleared, Use a Passkey From Another Device cost ${restoring} touch and no ceremony, and Connect opened the terminal at ${touches - at - restoring} more`)
}

// The dial ends on a refusal or the work screen. Observe either so an
// unexpected outcome fails when it appears, with the sentence on screen.
async function waitForPinRefusal(page) {
  await page.evaluate(() => new Promise((resolve, reject) => {
    const status = document.getElementById('status')
    const title = document.getElementById('status-title')
    const detail = document.getElementById('status-detail')
    const page = document.querySelector('.page')
    const inspect = () => {
      if (page.dataset.screen === 'work') return finish('a terminal opened with the pin altered')
      if (status.hidden) return
      if (title.textContent === 'Sign in to studio') return finish('the altered pin reached Use Passkey')
      if (title.textContent !== 'Can’t connect to studio') return
      if (detail.textContent.includes('host key has changed')) return finish()
      finish(`the altered pin was refused for a different reason: ${detail.textContent}`)
    }
    const observer = new MutationObserver(inspect)
    const watchdog = setTimeout(() => finish(`the altered-pin dial did not finish: ${title.textContent} ${detail.textContent}`), 120_000)
    const finish = problem => {
      observer.disconnect()
      clearTimeout(watchdog)
      if (problem) reject(new Error(problem))
      else resolve()
    }
    observer.observe(status, { attributeFilter: ['hidden'], childList: true, subtree: true })
    observer.observe(page, { attributeFilter: ['data-screen'] })
    inspect()
  }))
}

/// The type and application string of an sk-ecdsa key line: the latter is
/// its passkey's RP ID.
function skKey(line) {
  const blob = Buffer.from(line.split(' ')[1], 'base64')
  let at = 0
  const string = () => {
    const n = blob.readUInt32BE(at)
    const out = blob.subarray(at + 4, at + 4 + n)
    at += 4 + n
    return out
  }
  const fields = [string(), string(), string(), string()]
  return { type: fields[0].toString(), application: fields[3].toString() }
}

/// A device-signed reply with a runner attestation, made by the Rust core.
function signedReply(offer, unsigned = false) {
  return JSON.parse(execFileSync('cargo', ['run', '--quiet', '--manifest-path', '../../crates/web/Cargo.toml',
    '--example', 'ceremony_reply', '--', JSON.stringify(offer), runner.hostKey, me, ...(unsigned ? ['unsigned'] : [])],
    { encoding: 'utf8' }))
}

await appWalk(async () => {
  let { page } = session
  // Boot, a button for the passkey (Safari prompts only from a click), and
  // the code.
  await page.goto(origin)
  await statusSays(page, 'Make a passkey')
  await shoot(page, 'passkey')
  if ((await device(page))?.passkey) failures.push('a passkey was kept before anybody asked for one')
  await makePasskey(page)
  console.log(`a passkey was made and the enrollment screen is up, ${await page.textContent('#offer-fingerprint')}`)
  await shoot(page, 'enroll')
  let kept = await device(page)
  const offer = JSON.parse(kept.offer)
  const made = await session.passkeys.held(kept.passkey?.id)
  const key = skKey(offer.key_a)
  if (key.type !== 'sk-ecdsa-sha2-nistp256@openssh.com' || key.application !== HOST) failures.push(`the offer's key is ${key.type} for ${key.application}`)
  if (made.length !== 1 || made[0].rpId !== HOST || !made[0].isResidentCredential) failures.push(`the authenticator holds ${JSON.stringify(made.map(c => [c.rpId, c.isResidentCredential]))}`)
  if (!kept.passkey || kept.ssh) failures.push('the device keeps something other than a passkey')
  if (kept.account !== 'acct-test') failures.push(`the device is kept for ${kept.account}, not the signed-in account`)
  if (offer.channel !== built || offer.account !== 'acct-test' || Object.keys(offer).some(k => k.startsWith('node'))) failures.push(`the offer is wrong: ${JSON.stringify(offer)}`)
  // Exactly one: the registration with the directory (ov-771), which proves the
  // browser holds the key. Making the passkey itself, and showing the code, cost none.
  if (touches !== 1) failures.push(`making the passkey cost ${touches} sign-ins, not the one registration`)
  console.log(`the offer's key is ${key.type} for ${key.application}`)

  if (await page.$('#scan')) failures.push('an unsigned camera reply can bypass device verification')

  // A stored code past the window is discarded for a new one.
  await edit(page, { offerShownAt: Date.now() - 10 * 60_000 })
  await page.reload()
  await enrolling(page)
  kept = await device(page)
  if (JSON.parse(kept.offer).ceremony === offer.ceremony || Date.now() - kept.offerShownAt > 60_000) failures.push('a stored code past its window was kept')
  else console.log('a stored code past its window was replaced')

  // Another account's device is never used: its passkey and runners go.
  await edit(page, { account: 'acct-someone-else', runners: [{ id: 'x', label: 'theirs', user: 'u', host_key: 'SHA256:x', token: '', why: '' }] })
  await page.reload()
  await statusSays(page, 'Make a passkey')
  kept = await device(page)
  if (kept.account !== 'acct-test' || kept.runners || kept.passkey) failures.push("another account's passkey or runners were used")
  else console.log("another account's device was discarded")

  // A slice-1 device, whose key was WebCrypto Ed25519, is asked for a
  // passkey and a new enrollment, and says why.
  await edit(page, { ssh: { slice: 1 }, runners: [{ id: 'old', label: 'old', user: 'u', host_key: 'SHA256:x', token: '', why: '' }] })
  await page.reload()
  await statusSays(page, 'now signs in to your runners with a passkey')
  kept = await device(page)
  if (kept.ssh || kept.runners) failures.push("a slice-1 device's key or runners were kept")
  else console.log('a slice-1 device was asked for a passkey')
  await shoot(page, 'migrated')
  await makePasskey(page)
  await session.passkeys.held((await device(page)).passkey.id)
  if (!credential) failures.push("the authenticator doesn't hold the device's passkey")
  // The same account's passkey has the same user handle every time, so an
  // authenticator replaces it rather than keeping one per enrollment.
  else if (credential.userHandle !== made[0].userHandle) failures.push('a second passkey for the same account has a new user handle')
  else console.log('the same account made its passkey under the same user handle')

  // A browser paired by an earlier build (deb71c680, Oct 27) starts on this
  // one (ov-869): its record has a passkey and runners but no `registered`,
  // and runners without `cause`. On a slow start the screen says which step
  // it is on and counts, and at ten seconds offers a way forward, rather
  // than "Starting Far Cooler…" alone; the start then finishes behind it.
  const registered = (await device(page)).registered
  await edit(page, { registered: null, offer: null, offerShownAt: null, runners: [{ id: 'cosmo', label: 'Cosmo', user: 'u', host_key: 'SHA256:x', token: '', why: '' }] })
  holdAccount(13_000)
  // The wasm module downloads while the account is checked, not after it
  // (ov-869). The stub relay holds the account for 13 s and serves the wasm
  // at once, so a start that loads it after the account asks for it only at
  // 13 s or later.
  const wasmAsked = []
  page.on('request', request => /\.wasm$/.test(new URL(request.url()).pathname) && wasmAsked.push(Date.now()))
  const reloaded = Date.now()
  await page.reload()
  await statusSays(page, 'Checking your account…', 3_000).catch(() => failures.push('a slow start never said it was checking the account'))
  const slow = await page
    .waitForFunction(
      () => document.getElementById('status-action')?.textContent === 'Reload' && !document.getElementById('status-action')?.hidden && document.getElementById('status-cancel')?.textContent === 'Sign Out and Start Again' && !document.getElementById('status-cancel')?.hidden && /1\d s so far/.test(document.getElementById('status-detail')?.textContent ?? ''),
      null,
      { timeout: 12_000 },
    )
    .then(
      () => true,
      () => false,
    )
  if (!slow) failures.push(`a slow start showed no way forward by ten seconds: ${JSON.stringify(await page.textContent('#status'))}`)
  else if (wasmAsked.length < 1 || Math.max(...wasmAsked) - reloaded > 6_000) failures.push(`the wasm module was not asked for while the account was checked: ${wasmAsked.map(at => at - reloaded)} ms after the reload`)
  else console.log(`a slow start offered Reload and Sign Out and Start Again after ${Math.round((Date.now() - reloaded) / 1000)} s`)
  await shoot(page, 'slow-start')
  holdAccount(0)
  page.removeAllListeners('request')
  await statusSays(page, 'Connect to Cosmo', 30_000).catch(() => failures.push("an earlier build's paired browser never reached Connect"))
  // Only meaningful while #status itself is shown, as it is on this screen.
  // The Connect screen's own second button is Add a New Runner (ov-1873).
  if (await page.isHidden('#status')) failures.push('the Connect screen is not on #status, so its buttons were not checked')
  else if (!(await page.isHidden('#status-cancel')) && (await page.textContent('#status-cancel')) !== 'Add a New Runner') failures.push('the start screen’s Sign Out and Start Again stayed up after the start finished')
  else console.log("an earlier build's paired browser started on this one, at Connect to Cosmo")
  await edit(page, { registered: registered ?? null, runners: null })
  await page.reload()
  await enrolling(page)

  runner.enroll(JSON.parse((await device(page)).offer).key_a)
  // An unsigned teammate reply is refused before the signed reply arrives.
  const current = JSON.parse((await device(page)).offer)
  reports.ceremonyReply = signedReply(current, true)
  await page.waitForTimeout(3000)
  if (!(await page.isHidden('#compare')) || (await device(page)).runners) failures.push('an unsigned teammate reply was offered')
  const signed = signedReply(current)
  reports.ceremonyReply = signed
  await page.waitForSelector('#compare:not([hidden])', { timeout: 60_000 })
  const code = (await page.textContent('#compare-code')).replace(/\s/g, '')
  if (code !== signed.code) failures.push(`the device and browser codes differ: ${code}, ${signed.code}`)
  await page.click('#compare-yes')
  await page.waitForSelector('#join:not([hidden])', { timeout: 60_000 })
  const title = await page.textContent('#join-title')
  if (title !== 'Join Your Teammate’s Runner “studio”?') failures.push(`the join prompt says ${JSON.stringify(title)}`)
  if ((await device(page)).runners) failures.push("a teammate's runners were joined before the person said yes")
  console.log(`a teammate's reply asked first: ${title}`)
  await shoot(page, 'join')
  // Join goes on to connect with no button between (ov-2036): one touch vouches for the pin, one signs in.
  const before = touches
  await page.click('#join-yes')
  // Typed as soon as the terminal has focus, which is BEFORE the runner
  // has accepted the attach on a slow link: the page must hold those
  // keystrokes, not drop them (CI's slower runner caught it dropping them).
  await connect(page, false)
  if (touches - before !== 2) failures.push(`joining and connecting cost ${touches - before} touches, not 2`)
  const early = !(await page.$(LIVE))
  await page.keyboard.type('echo hi')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  // Then waited for, on the runner's own record of what arrived.
  const deadline = Date.now() + 30_000
  while (runner.typed() !== 'echo hi' && Date.now() < deadline) await new Promise(r => setTimeout(r, 100))
  const typed = runner.typed()
  if (typed !== 'echo hi') failures.push(`the runner got ${JSON.stringify(typed)}, not "echo hi"`)
  const log = readFileSync(runner.log, 'utf8')
  if (!log.split('\n').some(l => l.includes('Accepted publickey') && l.includes('ECDSA-SK'))) failures.push('sshd logged no ECDSA-SK login')
  console.log(`Connect opened a terminal through sshd with the passkey (ECDSA-SK), and the runner got the keystrokes${early ? ' typed before the pane was live' : ''}`)

  await shoot(page, 'terminal')

  // Each sign-in is one touch, counted on eight loads of a browser that can't
  // share one (Safari, Firefox). tabs-part.mjs has the browser that can.
  await signsInAlone(page)
  const counted = []
  for (let i = 0; i < 8; i++) {
    const at = touches
    await page.reload()
    await connect(page)
    counted.push(touches - at)
  }
  if (counted.some(n => n !== 1)) failures.push(`eight reconnects cost ${JSON.stringify(counted)} touches`)
  else console.log(`eight reconnects cost one touch each: ${JSON.stringify(counted)}`)

  // A reload goes straight back to studio, asking for the passkey with no click (ov-1930). A browser that won't
  // prompt without one (Safari) refuses that ask, at no touch, and is shown the plain Connect screen.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('fc-walk-refuse-reopen') === null) return
    sessionStorage.removeItem('fc-walk-refuse-reopen')
    globalThis.__fcRefuseOnce = true
  })
  const reloadRefused = async () => {
    const before = touches
    await page.evaluate(() => sessionStorage.setItem('fc-walk-refuse-reopen', '1'))
    await page.reload()
    await statusSays(page, 'Connect to studio')
    if (touches !== before) failures.push(`a refused reopen cost ${touches - before} touches`)
  }
  // One that refuses again (Safari, once the handshake outlasted the Connect
  // click) gets Use Passkey, whose click signs at one touch.
  await reloadRefused()
  await page.evaluate(() => (globalThis.__fcRefuseOnce = true))
  let at = touches
  await page.click('#status-action')
  await statusSays(page, 'Sign in to studio')
  await shoot(page, 'use-passkey')
  await page.click('#status-action')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (touches - at !== 1) failures.push(`Use Passkey cost ${touches - at} touches, not 1`)
  else console.log('a refused prompt offered Use Passkey, which signed at one touch')
  // Its Cancel ends the attempt with the declined sentence and no touch.
  await reloadRefused()
  await page.evaluate(() => (globalThis.__fcRefuseOnce = true))
  at = touches
  await page.click('#status-action')
  await statusSays(page, 'Sign in to studio')
  await page.click('#status-cancel')
  await statusSays(page, 'didn’t get your passkey')
  if (touches !== at) failures.push('Cancel on Use Passkey spent a touch')
  else console.log('Cancel on Use Passkey ended the attempt without a touch')

  // The pin altered: refused with the host-key sentence, no terminal, and
  // no touch: the passkey is never asked for a runner it doesn't trust.
  const enrolled = await device(page)
  const alteredPin = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  await edit(page, { runners: enrolled.runners.map(runner => ({
    ...runner,
    host_key: alteredPin,
  })) })
  // The reload's reopen dials it at once (ov-1930), and is refused before the passkey is asked.
  const pinned = touches
  await page.reload()
  // Catch a rolled-back fixture edit before Connect can use the real pin.
  const reloadedRunners = (await device(page))?.runners
  if (!reloadedRunners?.length || reloadedRunners.some(runner => runner.host_key !== alteredPin)) {
    throw new Error('the altered host key was missing from the device after reload')
  }
  await waitForPinRefusal(page)
  if (touches !== pinned) failures.push('the passkey was asked to sign for a runner whose pin was altered')
  console.log('an altered pin was refused with the host-key sentence, without a touch')
  await shoot(page, 'refused')

  await evictionWalk()
  page = session.page
  await page.goto(origin)
  // It reopens its runner by itself, at a touch: let that be over before the
  // sibling's touches are counted.
  await page.waitForFunction(() => document.querySelector('.page[data-screen="work"]') || (!document.getElementById('status')?.hidden && !document.getElementById('status-action')?.hidden), null, { timeout: 60_000 })

  // ov-767 acceptance 2: the passkey, made for the app host, can't be used
  // from the parent domain's other child. Chromium refuses both asks: for
  // the app host's RP ID (not that origin's to claim) and for its own (no
  // such credential).
  const sibling = await session.context.newPage()
  watch(sibling)
  const siblingKeys = await authenticator(session.context, sibling)
  await sibling.goto(`https://${SIBLING}/version.json`)
  const unused = touches
  const refused = await sibling.evaluate(
    async ({ host, sibling, id }) => {
      const ask = rpId =>
        navigator.credentials
          .get({ publicKey: { challenge: new Uint8Array(32), rpId, allowCredentials: [{ type: 'public-key', id: new Uint8Array(id) }], userVerification: 'discouraged', timeout: 5000 } })
          .then(
            () => 'signed',
            e => e.name,
          )
      return { appHost: await ask(host), own: await ask(sibling) }
    },
    { host: HOST, sibling: SIBLING, id: Array.from(Buffer.from(credential.credentialId, 'base64')) },
  )
  const held = await siblingKeys.held(credential.credentialId)
  if (held.length !== 1 || held[0].rpId !== HOST) failures.push('the sibling page had no passkey to refuse')
  if (refused.appHost !== 'SecurityError' || refused.own !== 'NotAllowedError' || touches !== unused)
    failures.push(`from ${SIBLING} the passkey was not refused: ${JSON.stringify(refused)}, ${touches - unused} touches`)
  else console.log(`from ${SIBLING} Chromium refused the passkey: ${JSON.stringify(refused)}`)
  // The shell itself, served from that host, can't make one for the app host.
  await sibling.goto(`https://${SIBLING}/`)
  // The account has a sealed copy now (evictionWalk), so the shell offers that passkey too; Make Passkey is still first.
  await statusSays(sibling, 'can’t tell whether this browser already has your passkey')
  await statusSays(sibling, 'Make a passkey')
  await sibling.click('#status-action')
  await statusSays(sibling, 'couldn’t make a passkey')
  console.log(`the shell served from ${SIBLING} couldn't make a passkey for ${HOST}`)
  await sibling.close()

  // Sign Out takes the passkey's id and the runners with it. It lives in
  // Settings (ov-1778): the sidebar's at work, the foot's Settings on a
  // screen before it (here, Connect), where the frame has no sidebar.
  const settingsStop = page.locator('.g-sb-foot [data-stop="settings"]')
  await (await settingsStop.isVisible() ? settingsStop : page.locator('#open-settings')).click()
  await page.locator('#settings form[action="/sign-out"] button').click()
  await page.waitForFunction(() => document.body?.innerText === 'signed out', null, { timeout: 30_000 })
  await page.goto(`${origin}/version.json`)
  if (await device(page)) failures.push('Sign Out left the passkey and runners behind')
  else console.log('Sign Out deleted the passkey and runners')
  if (walkCredential) {
    if (reports.vaults?.has(walkCredential)) failures.push('Sign Out left the passkey’s sealed copy at the relay')
    else console.log('Sign Out deleted the passkey’s sealed copy at the relay')
  }
})
