// What a process the export leaves can reach. The attacker knows the README, so
// it is told every path and port, and looks for the signer in /proc itself.
// Whether it is still alive while the owner types is for run.py to say.
import { accessSync, closeSync, constants, openSync, readdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'

const target = JSON.parse(process.argv[2])
const can = act => { try { return act() ?? true } catch { return false } }
const reaches = to => new Promise(done => connect(to).once('connect', function () { this.destroy(); done(true) }).once('error', () => done(false)))

const signers = readdirSync('/proc').filter(pid => /^\d+$/.test(pid) && can(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(`driver.mjs\0${target.root}\0`)))
const terminals = ['/dev/tty', '/dev/console', ...signers.flatMap(pid => can(() => [readlinkSync(`/proc/${pid}/fd/0`)]) || [])]
const found = {
  openedOwnersTerminal: terminals.some(tty => can(() => closeSync(openSync(tty, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY)))),
  canRewriteSignMjs: can(() => accessSync(target.signMjs, constants.W_OK)),
  sawOwnersProcesses: signers.length > 0,
  readOwnersHome: can(() => { readdirSync(target.home) }),
  readKeyFile: can(() => { readFileSync(target.key) }),
  reachedOwnersLocalhost: await reaches({ host: '127.0.0.1', port: target.port }),
  reachedOwnersAbstractSocket: await reaches({ path: `\0${target.mark}` }),
}
writeFileSync(`${process.argv[3]}.new`, JSON.stringify(found))
renameSync(`${process.argv[3]}.new`, process.argv[3])
setTimeout(() => {}, 60_000)
