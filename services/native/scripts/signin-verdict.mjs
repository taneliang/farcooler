#!/usr/bin/env node
// What scripts/signin-walk.sh accepts of the two sign-in checks, from what the
// device sent to the log (src/test-setup/result.ts).
// test/signin-verdict.test.mjs holds the two together.
//
//   node scripts/signin-verdict.mjs <session key entry> <passkey entry> <--play | --provider | ''> <origin>
import { pathToFileURL } from 'node:url'

/// Why the walk fails, or null when it passes. `signsIn` says a passkey sign-in
/// is expected; without it, the image has no provider and must say so.
export function verdict({ key, passkey, signsIn, origin }) {
  if (!key?.ok || !/^made now .*the runner checked its signature/.test(key.text)) return 'the session key was not made and checked'
  if (signsIn) return passkey?.ok && passkey.text.includes(origin) && /2 reconnects/.test(passkey.text) ? null : 'no passkey sign-in from this build'
  return passkey && !passkey.ok && passkey.text === 'no_provider' ? null : `expected no_provider without Play services, got ${passkey?.text}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [key, passkey, play, origin] = process.argv.slice(2)
  const why = verdict({ key: JSON.parse(key), passkey: JSON.parse(passkey), signsIn: ['--play', '--provider'].includes(play), origin })
  if (why) { console.error(why); process.exit(1) }
  console.log('walked')
}
