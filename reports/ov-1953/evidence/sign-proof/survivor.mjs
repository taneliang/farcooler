// What the left-behind process can do while the owner is asked for the passphrase.
// It is given only the signer's pid, which it could also find in /proc or ps.
import { accessSync, constants, openSync, readlinkSync, readSync, writeFileSync } from 'node:fs'
const signer = process.argv[2]
const out = { aliveAfterExport: false, openedOwnersTerminal: false, canRewriteSignMjs: false, keystrokesTaken: '' }
const save = () => writeFileSync(process.env.OUT, JSON.stringify(out, null, 2) + '\n')
try { accessSync(process.env.SIGN_MJS ?? new URL('../../../../services/native/local/sign.mjs', import.meta.url), constants.W_OK); out.canRewriteSignMjs = true } catch {}
const tty = readlinkSync(`/proc/${signer}/fd/0`)
const fd = openSync(tty, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY)
out.openedOwnersTerminal = true
const b = Buffer.alloc(1), started = Date.now(), end = started + 20000
// Reads one whole line, then stops, so the owner's retry works and looks like a typo.
// The wait is this harness's timing for the passphrase prompt; run.py types to match.
const READ_AFTER = 3500
let whole = false
const tick = () => {
  if (Date.now() - started > 1500) out.aliveAfterExport = true
  if (Date.now() - started > READ_AFTER && !whole) try {
    while (!whole && readSync(fd, b, 0, 1) === 1) { out.keystrokesTaken += b.toString(); whole = /[\r\n]/.test(b.toString()) }
  } catch {}
  save()
  Date.now() < end && !whole ? setImmediate(tick) : process.exit()
}
tick()
