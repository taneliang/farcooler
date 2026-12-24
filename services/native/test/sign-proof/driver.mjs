// The signer: the real release() and askTerminal() of local/sign.mjs. With
// `control`, the export runs as sign.mjs ran it before ov-2145, in its own
// session but as the owner, so the test can show that the attack works there.
import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { askTerminal, release } from '../../local/sign.mjs'

const [root, how] = process.argv.slice(2)
const repo = join(root, 'repo')
if (how === 'control') {
  const native = join(repo, 'services/native')
  const child = spawn(process.execPath, [join(native, 'local/publish.mjs'), '--app', native, '--store', join(root, 'staged')], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] })
  await new Promise(done => child.once('exit', done))
  try { process.kill(-child.pid, 'SIGKILL') } catch { /* all gone */ }
  await askTerminal('Type "sign" to sign it, anything else to stop: ')
  await askTerminal("The key's passphrase: ", { hidden: true })
} else {
  const signed = await release({ repo, rev: 'HEAD', keyPath: join(root, 'keys/k.pem'), store: join(root, 'store'), origin: 'https://updates.example', platform: 'ios', ask: askTerminal })
  console.log('SIGNED', JSON.stringify(signed))
}
