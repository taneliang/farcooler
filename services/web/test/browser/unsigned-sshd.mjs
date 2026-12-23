// An SSH server that logs in anybody who names a public key, asking for no
// signature (ov-2036): what a relay that made up a host key would put behind
// it. sshd can't be told to, so this speaks just enough of SSH itself:
// curve25519, an Ed25519 host key and AES-256-GCM, one connection a client,
// and `command` run with a shell for each exec.

import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'

const u32 = n => {
  const out = Buffer.alloc(4)
  out.writeUInt32BE(n)
  return out
}
const str = bytes => Buffer.concat([u32(Buffer.byteLength(bytes)), Buffer.from(bytes)])
/// A non-negative integer, as SSH writes one.
const mpint = bytes => {
  let at = 0
  while (at < bytes.length && bytes[at] === 0) at++
  const rest = bytes.subarray(at)
  return str(rest[0] & 0x80 ? Buffer.concat([Buffer.from([0]), rest]) : rest)
}
const sha256 = (...parts) => createHash('sha256').update(Buffer.concat(parts)).digest()
/// The 32 bytes at the end of an X25519 or Ed25519 public key's DER.
const raw = key => key.export({ format: 'der', type: 'spki' }).subarray(-32)
const X25519 = Buffer.from('302a300506032b656e032100', 'hex')
const VERSION = 'SSH-2.0-unsigned'
const CIPHER = 'aes256-gcm@openssh.com'

const reader = bytes => {
  let at = 0
  const take = n => bytes.subarray(at, (at += n))
  const number = () => take(4).readUInt32BE()
  return { byte: () => take(1)[0], number, string: () => take(number()) }
}

/// Listens on a loopback port. `saw` counts the logins it gave away and the
/// execs that followed.
export async function unsignedSshd(command) {
  const host = generateKeyPairSync('ed25519')
  const hostBlob = Buffer.concat([str('ssh-ed25519'), str(raw(host.publicKey))])
  const saw = { logins: 0, signatures: 0, execs: 0, errors: [] }
  const children = new Set()
  const sockets = new Set()

  function serve(socket) {
    let inbox = Buffer.alloc(0)
    let clientVersion = null
    let clientKexInit = null
    let into = null
    let out = null
    let next = null
    const channels = new Map()

    const kexInit = Buffer.concat([
      Buffer.from([20]), randomBytes(16),
      ...['curve25519-sha256', 'ssh-ed25519', CIPHER, CIPHER, 'hmac-sha2-256', 'hmac-sha2-256', 'none', 'none', '', ''].map(str),
      Buffer.from([0]), u32(0),
    ])
    const nonce = keys => {
      const iv = Buffer.from(keys.iv)
      keys.iv.writeBigUInt64BE(BigInt.asUintN(64, keys.iv.readBigUInt64BE(4) + 1n), 4)
      return iv
    }
    const send = (...parts) => {
      const payload = Buffer.concat(parts)
      // With GCM the length isn't part of what is padded.
      let padding = 16 - ((payload.length + 1 + (out ? 0 : 4)) % 16)
      if (padding < 4) padding += 16
      const body = Buffer.concat([Buffer.from([padding]), payload, randomBytes(padding)])
      const length = u32(body.length)
      if (!out) return void socket.write(Buffer.concat([length, body]))
      const cipher = createCipheriv('aes-256-gcm', out.key, nonce(out)).setAAD(length)
      socket.write(Buffer.concat([length, cipher.update(body), cipher.final(), cipher.getAuthTag()]))
    }

    function packet() {
      if (inbox.length < 4) return null
      const length = inbox.readUInt32BE()
      const whole = 4 + length + (into ? 16 : 0)
      if (inbox.length < whole) return null
      let body = inbox.subarray(4, 4 + length)
      if (into) {
        const open = createDecipheriv('aes-256-gcm', into.key, nonce(into)).setAAD(inbox.subarray(0, 4)).setAuthTag(inbox.subarray(4 + length, whole))
        body = Buffer.concat([open.update(body), open.final()])
      }
      inbox = inbox.subarray(whole)
      return body.subarray(1, body.length - body[0])
    }

    function exchange(theirs) {
      const mine = generateKeyPairSync('x25519')
      const secret = mpint(diffieHellman({ privateKey: mine.privateKey, publicKey: createPublicKey({ key: Buffer.concat([X25519, theirs]), format: 'der', type: 'spki' }) }))
      const point = raw(mine.publicKey)
      const hash = sha256(str(clientVersion), str(VERSION), str(clientKexInit), str(kexInit), str(hostBlob), str(theirs), str(point), secret)
      send(Buffer.from([31]), str(hostBlob), str(point), str(Buffer.concat([str('ssh-ed25519'), str(sign(null, hash, host.privateKey))])))
      send(Buffer.from([21]))
      // One exchange a connection, so its hash is the session's id too.
      const derive = letter => sha256(secret, hash, Buffer.from(letter), hash)
      out = { iv: Buffer.from(derive('B').subarray(0, 12)), key: derive('D') }
      next = { iv: Buffer.from(derive('A').subarray(0, 12)), key: derive('C') }
    }

    function exec(id) {
      saw.execs++
      const theirs = channels.get(id)
      const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'] })
      children.add(child)
      child.once('exit', () => children.delete(child))
      child.stdin.on('error', () => {})
      child.stdout.on('data', data => {
        for (let at = 0; at < data.length; at += 16384) send(Buffer.from([94]), u32(theirs.id), str(data.subarray(at, at + 16384)))
      })
      theirs.child = child
    }

    function handle(payload) {
      const read = reader(payload)
      const kind = read.byte()
      if (kind === 20) clientKexInit = Buffer.from(payload)
      else if (kind === 30) exchange(Buffer.from(read.string()))
      else if (kind === 21) into = next
      else if (kind === 5) send(Buffer.from([6]), str(read.string()))
      else if (kind === 50) {
        read.string()
        read.string()
        if (String(read.string()) !== 'publickey') return send(Buffer.from([51]), str('publickey'), Buffer.from([0]))
        // The offer of a key, with or without a signature after it: either way
        // it is let in.
        if (read.byte()) saw.signatures++
        saw.logins++
        send(Buffer.from([52]))
      } else if (kind === 90) {
        read.string()
        const theirs = read.number()
        const id = channels.size
        channels.set(id, { id: theirs })
        send(Buffer.from([91]), u32(theirs), u32(id), u32(0x7fffffff), u32(32768))
      } else if (kind === 98) {
        const id = read.number()
        const what = String(read.string())
        if (read.byte()) send(Buffer.from([99]), u32(channels.get(id).id))
        if (what === 'exec') exec(id)
      } else if (kind === 94) channels.get(read.number())?.child?.stdin.write(read.string())
      else if (kind === 97) channels.get(read.number())?.child?.kill()
      else if (kind === 80 && (read.string(), read.byte())) send(Buffer.from([82]))
    }

    socket.write(`${VERSION}\r\n`)
    send(kexInit)
    socket.on('data', data => {
      inbox = Buffer.concat([inbox, data])
      try {
        if (!clientVersion) {
          const end = inbox.indexOf('\n')
          if (end < 0) return
          clientVersion = String(inbox.subarray(0, end)).trimEnd()
          inbox = inbox.subarray(end + 1)
        }
        for (let payload = packet(); payload; payload = packet()) handle(payload)
      } catch (e) {
        saw.errors.push(e.message)
        socket.destroy()
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => channels.forEach(c => c.child?.kill()))
  }

  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    serve(socket)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    hostKey: `SHA256:${sha256(hostBlob).toString('base64').replace(/=+$/, '')}`,
    saw,
    close() {
      for (const socket of sockets) socket.destroy()
      for (const child of children) child.kill()
      server.close()
    },
  }
}
