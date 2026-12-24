// The first program in the export's sandbox (local/apart.mjs, which runs it).
// npm and Cargo take a proxy only at an address, and the way out is a socket
// file, so this listens on the sandbox's own localhost and passes it on. Then
// it runs the export and ends as it does. Nothing trusts it: whatever it lets
// through, the proxy outside decides.

import { spawn } from 'node:child_process'
import { connect, createServer } from 'node:net'

const server = createServer(socket => {
  const out = connect('/apart/proxy')
  for (const [one, other] of [[socket, out], [out, socket]]) one.on('error', () => other.destroy()).once('close', () => other.destroy())
  socket.pipe(out).pipe(socket)
})
server.listen(0, '127.0.0.1', () => {
  const proxy = `http://127.0.0.1:${server.address().port}`
  const child = spawn(process.execPath, process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy } })
  child.once('exit', (code, signal) => { if (signal) console.error(`ended by ${signal}`); process.exit(code ?? 1) })
})
