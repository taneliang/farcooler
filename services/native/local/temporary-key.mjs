#!/usr/bin/env node
// The owner's commands for the temporary update-signing key (ov-2159), one each:
//
//   node local/temporary-key.mjs environment   GitHub's `update-signing` environment:
//                                              main only, waits for the owner's approval
//   node local/temporary-key.mjs key           makes the key and its certificate
//   node local/temporary-key.mjs bucket        saves the R2 token that uploads updates
//   node local/temporary-key.mjs stop          deletes the key, and ends any run with it
//
// They work in a terminal in a phone's browser (GitHub Codespaces), and must not
// run where agents do: whoever can read this process can take the key. The key
// is made in memory and goes to GitHub, encrypted, over `gh`'s standard input. It
// is never shown and never in a file. reports/ov-2159/README.md has the steps.

import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'

import certificates from '../update-certificate.js'
import { describeCertificate } from './github-update.mjs'
import { askTerminal } from './sign.mjs'
import { BUCKET, reaches } from './upload.mjs'

export const ENVIRONMENT = 'update-signing'
export const WORKFLOW = 'native-update.yml'
/// Past Jan 6 with room to spare, and then phones refuse it whatever became of the key.
const DAYS = 30
/// The public bucket runners update from (docs/releasing.md), which this token must not reach.
const RUNNER_FEED = 'farcooler-updates'

/// `gh` as the owner. A codespace's own token can't set a secret, so it is left out.
function ghWith(env) {
  const { GITHUB_TOKEN: _, GH_TOKEN: __, ...rest } = env
  return (args, { input, show = false } = {}) => {
    const { status, stdout, stderr, error } = spawnSync('gh', args, { env: rest, input, encoding: 'utf8', stdio: show ? 'inherit' : ['pipe', 'pipe', 'pipe'] })
    if (error) throw new Error(`gh: ${error.message}`)
    return { ok: status === 0, out: stdout ?? '', why: (stderr ?? '').trim() }
  }
}

/// Makes the key in memory and has OpenSSL make its certificate. `cat` is there
/// because Node's pipe is a socket, which nothing can open as /dev/stdin.
export function makeKey(days = DAYS) {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
  const made = spawnSync('/bin/sh', ['-c', `cat | openssl req -x509 -new -sha256 -days ${Number(days)} -subj "$0" -addext keyUsage=critical,digitalSignature -addext extendedKeyUsage=critical,codeSigning -key /dev/stdin`, `/CN=${certificates.TEMPORARY}`], { input: key, encoding: 'utf8' })
  if (made.status !== 0 || !certificates.temporary(made.stdout)) throw new Error(`openssl made no certificate: ${made.stderr}`)
  return { key, certificate: made.stdout }
}

export async function main(verb, { env = process.env, ask = askTerminal, say = console.log, endpoint = account => `https://${account}.r2.cloudflarestorage.com` } = {}) {
  if (!['environment', 'key', 'bucket', 'stop'].includes(verb)) throw new Error('usage: node local/temporary-key.mjs environment | key | bucket | stop')
  // Deleting the key is right from anywhere.
  if (verb !== 'stop' && Object.keys(env).some(name => name.startsWith('FARCOOLER_'))) throw new Error('this is a Far Cooler session, where agents run. Use a computer or a codespace with none')
  const gh = ghWith(env)
  const must = (args, options) => { const did = gh(args, options); if (!did.ok) throw new Error(`gh ${args.slice(0, 3).join(' ')}: ${did.why}`); return did.out }
  const api = (path, ...args) => JSON.parse(must(['api', path, ...args]) || 'null')
  if (!gh(['auth', 'status', '--hostname', 'github.com']).ok) {
    say('Sign in to GitHub: open the address it shows, and type the code.')
    if (!gh(['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--scopes', 'repo'], { show: true }).ok) throw new Error('not signed in to GitHub')
  }
  const repo = must(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim()
  const me = api('user')
  if (me.login.toLowerCase() !== repo.split('/')[0].toLowerCase()) throw new Error(`${me.login} does not own ${repo}`)
  const at = `repos/${repo}/environments/${ENVIRONMENT}`
  const save = (name, value) => must(['secret', 'set', name, '--env', ENVIRONMENT, '--repo', repo], { input: value })

  /// Why the environment doesn't keep the key for the owner's approval, if it doesn't.
  const gaps = () => {
    const found = gh(['api', at])
    if (!found.ok) return ['it does not exist, or can\'t be read']
    const { protection_rules: rules = [], deployment_branch_policy: policy, can_admins_bypass: bypass } = JSON.parse(found.out)
    const reviewers = rules.find(rule => rule.type === 'required_reviewers')?.reviewers ?? []
    const branches = policy?.custom_branch_policies ? api(`${at}/deployment-branch-policies`).branch_policies : []
    return [
      ...(reviewers.length === 1 && reviewers[0].type === 'User' && reviewers[0].reviewer.id === me.id ? [] : [`its one required reviewer is not ${me.login}`]),
      ...(branches.length === 1 && branches[0].name === 'main' && (branches[0].type ?? 'branch') === 'branch' ? [] : ['it is not limited to the branch main']),
      ...(bypass === false ? [] : ['an administrator can skip the approval']),
    ]
  }
  const guarded = () => {
    const why = gaps()
    if (why.length) throw new Error(`the environment ${ENVIRONMENT} isn't ready: ${why.join('; ')}. Run \`environment\` first, or fix it under Settings, Environments`)
  }

  if (verb === 'environment') {
    must(['api', '--method', 'PUT', at, '--input', '-'], { input: JSON.stringify({ wait_timer: 0, prevent_self_review: false, can_admins_bypass: false, reviewers: [{ type: 'User', id: me.id }], deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }) })
    const { branch_policies: had } = api(`${at}/deployment-branch-policies`)
    const right = policy => policy.name === 'main' && (policy.type ?? 'branch') === 'branch'
    for (const policy of had.filter(p => !right(p))) must(['api', '--method', 'DELETE', `${at}/deployment-branch-policies/${policy.id}`])
    if (!had.some(right)) must(['api', '--method', 'POST', `${at}/deployment-branch-policies`, '-f', 'name=main', '-f', 'type=branch'])
    guarded()
    say(`${ENVIRONMENT} is ready: only main, and only after ${me.login} approves.`)
  } else if (verb === 'key') {
    guarded()
    const { secrets } = api(`${at}/secrets`)
    if (secrets.some(secret => secret.name === 'APP_UPDATE_KEY')) {
      say('There is a key already. A new one can\'t update builds made for the old certificate: they would need a new TestFlight build.')
      if ((await ask('Type "replace" to replace it, anything else to stop: ')).trim() !== 'replace') return say('nothing was changed')
    }
    const { key, certificate } = makeKey()
    save('APP_UPDATE_KEY', key)
    say(`The key is in GitHub's ${ENVIRONMENT} environment, and nowhere else.`)
    say('Its certificate is public. Send the orchestrator these lines, for services/native/certs/certificate.pem:\n')
    say(certificate)
    say(`Keep this line, to compare with the one on the TestFlight run's page before you install that build:\n${describeCertificate(certificate)}`)
  } else if (verb === 'bucket') {
    guarded()
    const account = (await ask('Cloudflare account ID: ')).trim()
    if (!/^[0-9a-f]{32}$/.test(account)) throw new Error('an account ID is 32 letters and digits')
    const id = (await ask('R2 Access Key ID: ')).trim()
    const secret = (await ask('R2 Secret Access Key: ', { hidden: true })).trim()
    const reach = bucket => reaches({ endpoint: endpoint(account), bucket, key: { id, secret } })
    if (!await reach(BUCKET)) throw new Error(`that token can't read the bucket ${BUCKET}; nothing was saved`)
    if (await reach(RUNNER_FEED)) throw new Error(`that token also reaches ${RUNNER_FEED}, which runners update from. Make one for ${BUCKET} alone; nothing was saved`)
    save('APP_UPDATE_R2_ACCOUNT_ID', account)
    save('APP_UPDATE_R2_KEY_ID', id)
    save('APP_UPDATE_R2_SECRET', secret)
    say(`The token is in GitHub's ${ENVIRONMENT} environment. It reaches ${BUCKET}, and not ${RUNNER_FEED}.`)
  } else {
    // The key first: a run that hasn't started its signing job then finds none.
    const deleted = gh(['secret', 'delete', 'APP_UPDATE_KEY', '--env', ENVIRONMENT, '--repo', repo])
    const { secrets } = api(`${at}/secrets`)
    if (secrets.some(secret => secret.name === 'APP_UPDATE_KEY')) throw new Error(`the key is still there: ${deleted.why}`)
    say('The key is deleted. GitHub can sign no more updates.')
    const { workflow_runs: runs } = api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?per_page=100`)
    for (const run of runs.filter(r => r.status !== 'completed')) {
      const ended = gh(['api', '--method', 'POST', `repos/${repo}/actions/runs/${run.id}/cancel`])
      say(ended.ok ? `Cancelled run ${run.id}.` : `Run ${run.id} would not cancel: ${ended.why}`)
    }
    say('Phones keep the update they have and take no new one. If someone may have a copy of the key, also do "If the key may be stolen" in reports/ov-2159/README.md.')
  }
}

if (process.argv[1] === import.meta.filename) {
  try {
    if (process.argv[2] !== 'stop' && process.argv[2] !== 'environment' && process.argv[2] && !process.stdin.isTTY) throw new Error('it may ask questions, so it needs a terminal')
    await main(process.argv[2])
  } catch (error) {
    console.error(`temporary-key.mjs: ${error.message}`)
    process.exitCode = 1
  }
}
