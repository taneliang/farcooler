// What the workflows around an app update let run, read from their jobs: who can
// reach the update key, and which TestFlight builds are recorded (ov-2159, ov-2166).
// A landing check runs this file for a change to any of them
// (scripts/landing_policy.py, WORKFLOW_TEST_READS), so it needs no package.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildRecord } from '../../native/local/github-update.mjs'
import { needsOf, readWorkflow, runOf, stepsWith } from './workflow.mjs'

const [update, testflight, native] = ['native-update.yml', 'testflight.yml', 'native.yml'].map(readWorkflow)
const owners = { ref: 'refs/heads/main', actor: 'owner', repository_owner: 'owner', triggering_actor: 'owner' }
const strangers = [{ ref: 'refs/heads/other' }, { actor: 'other' }, { triggering_actor: 'other' }]
const ran = results => Object.keys(results).filter(name => results[name] !== 'skipped')
/// A copy of the workflow with one thing changed.
const but = (workflow, change) => { const copy = structuredClone(workflow); change(copy.jobs, copy); return copy }

/// Every job before `sign` has to pass, and only the owner starts any.
function checksComeFirst(workflow) {
  const all = Object.keys(workflow.jobs)
  assert.deepEqual(ran(runOf(workflow, { github: owners })), all)
  for (const other of strangers) assert.deepEqual(ran(runOf(workflow, { github: { ...owners, ...other } })), [])
  for (const name of all.filter(name => name !== 'sign')) assert.equal(runOf(workflow, { github: owners, ends: { [name]: { fails: true } } }).sign, 'skipped', name)
  assert.ok(!JSON.stringify(workflow).includes('"continue-on-error"'))
}

test("the commit and main's signer pass every check native.yml has, before the export and the approval", () => {
  // Each `run` with the folder it runs in, npm's own flags and retries aside.
  const checks = job => job.steps.flatMap(step => {
    const folder = step['working-directory'] ?? job.defaults?.run?.['working-directory']
    return (step.run ?? '').split('\n').map(line => line.trim()).filter(line => /^(npx tsc|npm test|node .*--check)/.test(line)).map(line => `${folder}: ${line}`)
  })
  const { jobs } = update
  const wanted = checks(native.jobs.fingerprint)
  assert.equal(wanted.length, 4)
  assert.deepEqual(checks(jobs.tests), wanted)
  assert.deepEqual(jobs.tests.strategy.matrix, { part: ['commit', 'main'] })
  assert.equal(jobs.tests.steps[0].with.ref, "${{ matrix.part == 'commit' && needs.commit.outputs.commit || github.sha }}")
  assert.deepEqual(Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, needsOf(job)])),
    { commit: [], tests: ['commit'], export: ['commit', 'tests'], check: ['commit', 'tests', 'export'], sign: ['commit', 'check'] })
  checksComeFirst(update)
  for (const change of [
    jobs => { jobs.sign.needs = ['commit'] },
    jobs => { jobs.sign.if = '${{ always() }}' },
    jobs => { jobs.tests['continue-on-error'] = true },
    jobs => { delete jobs.commit.if },
  ]) assert.throws(() => checksComeFirst(but(update, change)), assert.AssertionError)
})

/// The key is in one step of `sign`, which waits for its environment's approval.
function keyIsInSign(workflow) {
  const { jobs, ...top } = workflow
  assert.doesNotMatch(JSON.stringify(top), /secrets/i)
  for (const [name, job] of Object.entries(jobs)) {
    // Any use of them: by name, by index, the whole context, or handed to a called workflow.
    assert.equal(/secrets/i.test(JSON.stringify(job)), name === 'sign', name)
    assert.equal((job.environment?.name ?? job.environment) === 'update-signing', name === 'sign', name)
  }
  const { steps, ...rest } = jobs.sign
  assert.doesNotMatch(JSON.stringify(rest), /secrets/i)
  const reads = steps.filter(step => /secrets/i.test(JSON.stringify(step))).map(step => [step.run, JSON.stringify(step).match(/secrets[^ }]*/gi)])
  assert.deepEqual(reads, [
    ['node services/native/local/github-update.mjs sign', ['secrets.APP_UPDATE_KEY']],
    ['node services/native/local/github-update.mjs upload', ['ACCOUNT_ID', 'KEY_ID', 'SECRET'].map(name => `secrets.APP_UPDATE_R2_${name}`)],
  ])
}

// scripts/ci-secrets-lint.py and ci-lock-check.py hold the rest: the triggers, no cache.
test('the key is in one step of one job, which waits for its environment, and the export has no secret', () => {
  const { jobs } = update
  keyIsInSign(update)
  for (const [name, job] of Object.entries(jobs)) assert.equal(/npm|npx|rustup|publish\.mjs/.test(JSON.stringify(job)), ['tests', 'export'].includes(name), name)
  assert.deepEqual(update.permissions, { contents: 'read' })
  for (const job of [jobs.tests, jobs.export]) {
    assert.doesNotMatch(JSON.stringify(job), /github\.token/)
    assert.equal(job.permissions, undefined)
  }
  const key = { APP_UPDATE_KEY: '${{ secrets.APP_UPDATE_KEY }}' }
  for (const change of [
    jobs => { delete jobs.sign.environment },
    jobs => { jobs.sign.environment = 'release' },
    jobs => { jobs.check.steps.at(-1).env = key },
    jobs => { jobs.export.env = { ALL: '${{ toJSON(secrets) }}' } },
    jobs => { jobs.sign.env = key },
    jobs => { Object.assign(jobs.sign.steps.at(-1).env, key) },
    jobs => { jobs.other = { uses: './.github/workflows/other.yml', secrets: 'inherit' } },
    (_, workflow) => { workflow.env = key },
  ]) assert.throws(() => keyIsInSign(but(update, change)), assert.AssertionError)
})

/// The one job that records a build does so when a signing job uploaded it, and only then.
function onlyUploadsAreRecorded(workflow) {
  const { jobs } = workflow
  const uploads = Object.entries(jobs).flatMap(([name, job]) => (job.steps ?? []).filter(step => /upload-artifact@/.test(step.uses)).map(step => [name, step.with.name]))
  assert.deepEqual(uploads, [['core', 'testflight-core'], ['archive', 'testflight-archive'], ['record', buildRecord('${{ needs.archive.outputs.runtime }}')]])
  assert.ok(needsOf(jobs.record).includes('archive') && jobs.archive.outputs.runtime)

  const signers = Object.keys(jobs).filter(name => stepsWith(jobs[name], /testflight-sign\.sh/).length)
  assert.ok(signers.length)
  // Every way testflight-sign.sh ends. It can fail after Apple took the build.
  const ways = [{ out: { uploaded: 'true' } }, { out: { uploaded: 'true' }, fails: true }, { out: { refused: 'true' } }, { out: {}, fails: true }, { out: {} }]
  const mixes = signers.reduce((all, name) => all.flatMap(mix => ways.map(way => ({ ...mix, [name]: way }))), [{}])
  const used = new Set()
  const start = { github: owners, inputs: { action: 'upload' } }
  for (const mix of mixes) {
    const ends = Object.fromEntries(signers.map(name => [name, { fails: mix[name].fails, steps: { [stepsWith(jobs[name], /testflight-sign\.sh/)[0].id]: mix[name].out } }]))
    const went = ran(runOf(workflow, { ...start, ends }))
    const uploaded = signers.filter(name => went.includes(name) && mix[name].out.uploaded)
    signers.filter(name => went.includes(name)).forEach(name => used.add(name))
    assert.ok(uploaded.length <= 1, `one build, uploaded twice: ${JSON.stringify(mix)}`)
    assert.equal(went.includes('record'), uploaded.length === 1, JSON.stringify(mix))
    assert.ok(!ran(runOf(workflow, { ...start, ends, inputs: { action: 'check' } })).includes('record'))
    for (const other of strangers) assert.deepEqual(ran(runOf(workflow, { ...start, ends, github: { ...owners, ...other } })), [])
  }
  assert.deepEqual([...used].sort(), [...signers].sort(), 'each signing job has its turn')
  // Without an archive there is nothing to sign or record.
  const went = ran(runOf(workflow, { ...start, ends: { archive: { fails: true } } }))
  assert.deepEqual(went.filter(name => name === 'record' || signers.includes(name)), [])
}

test('a build is recorded after whichever job uploaded it, and only then', () => {
  assert.equal(buildRecord('x'), 'testflight-ios-x')
  onlyUploadsAreRecorded(testflight)
  for (const change of [
    // As ov-2159 had it, before there were two signing jobs.
    jobs => { jobs.record.needs = ['archive', 'sign'] },
    jobs => { jobs.record.if = jobs.sign.if },
    jobs => { jobs.record.if = jobs.record.if.replace('!cancelled() && ', '') },
    jobs => { jobs.record.if = '${{ always() }}' },
    jobs => { jobs.record.if = jobs.record.if.replace('sign.outputs.uploaded', 'sign.outputs.refused') },
    jobs => { jobs.sign.outputs.uploaded = 'true' },
    jobs => { delete jobs['sign-again'].outputs },
    jobs => { jobs['sign-again'].if = jobs.sign.if },
    jobs => { jobs.archive.steps.at(-1).with.name = 'testflight-ios-${{ steps.archive.outputs.runtime }}' },
  ]) assert.throws(() => onlyUploadsAreRecorded(but(testflight, change)), assert.AssertionError)
})
