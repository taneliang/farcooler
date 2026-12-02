// A browser offer as the page makes one, for a scripted join: a P-256 key in
// OpenSSH's sk-ecdsa form, a node key and an x25519 reply key. Prints
// {code, ticket, ceremony, offer} for `farcooler join`.
import { generateKeyPairSync, randomBytes } from 'node:crypto'
const [account, team, channel] = process.argv.slice(2)
const str = b => { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]) }
const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const jwk = publicKey.export({ format: 'jwk' })
const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
const type = 'sk-ecdsa-sha2-nistp256@openssh.com'
const blob = Buffer.concat([str(Buffer.from(type)), str(Buffer.from('nistp256')), str(point), str(Buffer.from('app.canary.farcooler.com'))])
const { publicKey: x } = generateKeyPairSync('x25519')
const reply = x.export({ format: 'jwk' }).x
const ceremony = randomBytes(16).toString('hex')
const offer = { v: 2, key_a: `${type} ${blob.toString('base64')} farcooler-web`, name: 'Bob’s Chrome', account, channel, ceremony, node_key: randomBytes(32).toString('base64url'), reply_key: reply }
const ticket = randomBytes(32).toString('hex')
const code = Buffer.from(JSON.stringify({ v: 2, offer: JSON.stringify(offer), ticket, team })).toString('base64url')
console.log(JSON.stringify({ code, ticket, ceremony, offer }))
