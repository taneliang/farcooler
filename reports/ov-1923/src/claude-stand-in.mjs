// The workday runner's orchestrator, for the walk's Talk to the orchestrator
// (ov-2034): the real `claude` against a stand-in model on this machine, as
// crates/daemon/src/watch/answer_wake/compose_live_tests.rs runs it. The
// runner proves claude's TUI and types into it as it would for the owner, so
// a message that gets past the lease reaches the orchestrator and its model.
// Nothing is paid for: claude gets a scratch config, a scratch HOME, a
// made-up key, and ANTHROPIC_BASE_URL pointing here.
//
// The runner is told through FARCOOLER_STAND_IN_AGENT, the daemon's own
// switch for a fixture that opens real agent panes (`service::agent_program`):
// every agent launch runs `standIn` with the agent's name first. claude runs
// the real one; any other agent gets the test stub's wait, as before.
//
// The runner reads claude's sessions from its own CLAUDE_CONFIG_DIR, so it is
// given `config`, the directory this claude writes them to; else the thread
// would look for them under the owner's ~/.claude and show no row.
//
// `heard(text)` says whether a turn's request to the model held `text` in a
// user message: the message reached the orchestrator, not only its box.
// `texts` are all of them, and `pictures` the images' bytes in them (ov-2112).

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const KEY = 'sk-ant-farcooler-stand-in-0123456789abcdefghij'

// Each answer its own id, as the API's are: claude and the runner's thread both key a reply by it.
let answers = 0
const message = content => ({ id: `msg_stand_in_${++answers}`, type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content,
  stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } })

/// One short turn, streamed: "ok".
const events = () => {
  const start = { ...message([]), stop_reason: null }
  return [
    ['message_start', { type: 'message_start', message: start }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('')
}

/// The user texts of a turn's own request (one with tools: claude also asks for a session title).
const userTexts = body => (body.tools?.length ? body.messages ?? [] : [])
  .filter(m => m.role === 'user')
  .flatMap(m => typeof m.content === 'string' ? [m.content] : (m.content ?? []).map(b => b.text).filter(Boolean))

/// The images of the same messages, as the bytes the API is given.
const userPictures = body => (body.tools?.length ? body.messages ?? [] : [])
  .filter(m => m.role === 'user' && Array.isArray(m.content))
  .flatMap(m => m.content.filter(b => b.type === 'image' && b.source?.type === 'base64').map(b => Buffer.from(b.source.data, 'base64')))

export async function claudeStandIn(claudeFlag) {
  const claude = claudeFlag ?? execFileSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim()
  if (!claude) throw new Error('the orchestrator needs claude installed, or --claude PATH')
  const asked = []
  const pictures = []
  const model = createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch {}
      const messages = req.method === 'POST' && req.url.startsWith('/v1/messages') && !req.url.startsWith('/v1/messages/count_tokens')
      if (messages) asked.push(...userTexts(body))
      if (messages) pictures.push(...userPictures(body))
      if (messages && body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(events())
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ...message([{ type: 'text', text: 'ok' }]), input_tokens: 1 }))
      }
    })
  })
  await new Promise(done => model.listen(0, '127.0.0.1', done))
  // The walk ends when its browsers and runners do; this server doesn't keep it.
  model.unref()
  const port = model.address().port

  // mkdtemp's names are letters and digits, so the path is one the daemon takes as given (`stand_in_program`).
  const dir = mkdtempSync(join(tmpdir(), 'fc-claude-'))
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'config')
  const home = join(dir, 'home')
  mkdirSync(config)
  mkdirSync(home)
  // Named claude: the runner finds a pane's agent by the program its launch names (`foreground`), and this
  // script becomes claude, so under any other name it would take the login shell for the agent.
  const standIn = join(dir, 'claude')
  // claude trusts the folder it starts in and each --add-dir, written as it starts, since the pane's
  // folder is the runner's to choose. The paths are the runner's own, which hold no quote or backslash.
  writeFileSync(standIn, `#!/bin/sh
agent=$1
shift
[ "$agent" = claude ] || exec /bin/sleep 600
projects="\\"$(pwd -P)\\":{\\"hasTrustDialogAccepted\\":true,\\"hasCompletedProjectOnboarding\\":true}"
next=
for a in "$@"; do
  [ -n "$next" ] && projects="$projects,\\"$a\\":{\\"hasTrustDialogAccepted\\":true,\\"hasCompletedProjectOnboarding\\":true}"
  next=
  [ "$a" = --add-dir ] && next=1
done
[ -f '${config}/.claude.json' ] || printf '{"hasCompletedOnboarding":true,"theme":"dark","customApiKeyResponses":{"approved":["${KEY.slice(-20)}"],"rejected":[]},"projects":{%s}}' "$projects" > '${config}/.claude.json'
exec env -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN -u CLAUDE_CODE_USE_BEDROCK -u CLAUDE_CODE_USE_VERTEX \\
  HOME='${home}' CLAUDE_CONFIG_DIR='${config}' ANTHROPIC_BASE_URL=http://127.0.0.1:${port} ANTHROPIC_API_KEY=${KEY} \\
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 '${claude}' "$@"
`, { mode: 0o700 })
  return {
    standIn,
    config,
    heard: text => asked.some(t => t.includes(text)),
    texts: asked,
    pictures,
  }
}
