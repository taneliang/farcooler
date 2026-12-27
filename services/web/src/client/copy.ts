/// Every sentence the page shows for a failure, by the stable word the wasm
/// modules give (crates/web's WebError::word, the ceremony's
/// CeremonyError::code, the dial's word from tunnel.ts and runner-dial.ts). No
/// Rust or browser string reaches the screen: an unknown word gets the general sentence.

/// A step a can't-connect screen offers (ov-1719).
export type Fix = 'add_again' | 'let_in' | 'sign_out' | 'reload' | 'retry'

/// Each step's button, as the failure sentences below name it.
export function fixLabel(fix: Fix): string {
  switch (fix) {
    case 'add_again':
      return 'Add Again'
    case 'let_in':
      return 'Let This Browser In'
    case 'sign_out':
      return 'Sign Out'
    case 'reload':
      return 'Reload'
    case 'retry':
      return 'Try Again'
  }
}

/// The step that fixes a failed connect, then the one worth offering beside
/// it (ov-1719): every can't-connect screen offers the fix its sentence names,
/// never only Connect. When trying again is the fix, Let This Browser In is
/// beside it, for a runner that was installed again or never let it in.
export function connectSteps(word: string): [Fix, Fix] {
  switch (word) {
    case 'host_key_changed':
    case 'host_key_unknown':
      return ['add_again', 'retry']
    case 'key_rejected':
    case 'not_enrolled':
      return ['let_in', 'retry']
    case 'device_unlisted':
      return ['sign_out', 'let_in']
    case 'signed_out':
      return ['reload', 'let_in']
    default:
      return ['retry', 'let_in']
  }
}

/// Beside the passkey prompt that follows one the runner didn't wait for.
export const askedAgain = (runner: string) => `${runner} stopped waiting before your passkey answered. Use it once more to sign in.` // platform copy: this browser's passkey prompt

/// Why connecting to `runner` failed.
export function connectFailure(word: string, runner: string): string {
  switch (word) {
    case 'host_key_changed':
      return `${runner}’s host key has changed since this browser was added, so Far Cooler won’t connect. If you reinstalled it, add this browser again.`
    case 'host_key_unknown':
      return `This browser has no host key for ${runner}, so Far Cooler won’t connect to it. Add this browser again.`
    case 'key_rejected':
      return `${runner} doesn’t recognize this browser’s key. To get back in, select Let This Browser In and run its command on ${runner}.`
    case 'no_answer':
      return `${runner} didn’t answer. Check that it’s on and online, then try again.`
    case 'core_offline':
      return `Far Cooler isn’t serving ${runner} on this page anymore. Run farcooler web on ${runner} to open it again.` // platform copy: the local bridge (ov-1471)
    case 'runner_offline':
      return `${runner} isn’t connected to your account right now. Check that it’s on and online and that Far Cooler is running on it, then try again.`
    case 'signaling':
      return 'Far Cooler’s server didn’t respond. Check your connection, then try again.' // platform copy: this page's own request to the relay failed
    case 'signed_out':
      return 'Your sign-in has ended. Reload the page to sign in again.' // platform copy: the web sign-in
    case 'busy':
      return `${runner} has had too many connection attempts at once. Wait a minute, then try again.`
    case 'no_path':
      return `This browser and ${runner} couldn’t reach each other over this network, directly or through a relay. Check both connections, or try another network.` // platform copy: this browser's network path
    case 'no_relay':
      return `This browser and ${runner} couldn’t reach each other directly, and no relay is available right now. Try another network, or try again in a few minutes.` // platform copy: this browser's network path
    case 'no_sshd':
      return `${runner} couldn’t reach its own SSH server. On ${runner}, turn on SSH (Remote Login on a Mac), then try again.`
    case 'not_enrolled':
      return `${runner} doesn’t list this browser yet. If you just added it, wait a minute, then try again. Otherwise select Let This Browser In and run its command on ${runner}.`
    case 'device_unlisted':
      return `This browser isn’t one of your account’s devices, so it can’t reach ${runner}. Sign out, then add this browser again.` // platform copy: this browser's enrollment
    case 'runner_too_old':
      return `${runner} needs a newer Far Cooler to show terminals here. Update it, then try again.`
    case 'still_attaching':
      return `${runner} hasn’t opened this terminal yet, so that much typing couldn’t be held for it. Wait for the terminal, then type again.`
    case 'bad_key':
      return "This browser’s passkey couldn’t sign in. Reload the page and try again."
    case 'passkey_switched':
      return `Your device answered with another of your Far Cooler passkeys, so it didn’t connect to ${runner}. Far Cooler uses that one now. Connect again.` // platform copy: this browser's passkey prompt
    case 'passkey_declined':
      return `Far Cooler didn’t get your passkey, so it didn’t connect to ${runner}. Try again, then touch your passkey when your browser asks.`
    case 'passkey_late':
      return `${runner} stopped waiting before your passkey answered. Try again, and use your passkey as soon as your browser asks. If this keeps happening, raise LoginGraceTime in ${runner}’s SSH server settings.` // platform copy: this browser's passkey prompt
    case 'io':
      return `The connection to ${runner} broke while it was opening. Check that Far Cooler is running on ${runner}, then try again.`
    case 'handshake_failed':
      return `${runner} dropped the connection while Far Cooler was signing in. Try again.`
    case 'exec_failed':
      return `${runner} couldn’t open a channel for this terminal. Wait a moment, then try again.`
    case 'protocol':
      return `${runner} sent an answer this browser couldn’t read. Update Far Cooler on ${runner}, then reload this page.`
    case 'timed_out':
      return `${runner} took too long to answer. Try again.`
    case 'refused':
      return `${runner} refused the request. Update Far Cooler on ${runner}, then try again.`
    case 'closed':
      return `The connection to ${runner} closed. Select Connect to open it again.`
    default:
      return `The connection to ${runner} didn’t work. Try again.`
  }
}

/// Why a scanned reply was refused.
export function replyRefusal(word: string): string {
  switch (word) {
    case 'version':
      return 'That code is from a newer Far Cooler. Reload this page, then scan it again.'
    case 'channel':
      return 'That code is from a different edition of Far Cooler. Use the same edition on both sides.'
    case 'wrong_ceremony':
    case 'wrong_target':
      return 'That reply answers a different code. Use the reply to the code on this page.'
    case 'wrong_account':
      return 'That reply belongs to a different account. Sign in on the other device with the account this browser uses.'
    case 'stale':
      return 'That reply came after this browser’s code expired. Here’s a new one: use it, and finish within two minutes.'
    case 'already_taken':
      return 'This browser already took a reply for this code. Select Start Over to add it again.'
    case 'no_tunnel':
      return "That reply names a runner this browser can’t reach. Try again with a new code."
    default:
      return "That isn’t a Far Cooler reply. Copy the whole reply, then try again."
  }
}

/// Why a granted runner can't be opened here.
///
/// `cause` is the approving device's reason for a pending runner (crates/web's
/// `enroll::CAUSES`), or empty from one that didn't say. Only
/// `no_passkeys`, which it reads off the runner's own capabilities,
/// names OpenSSH: an empty cause is not a guess about the runner (ov-828).
export function unreachable(why: string, runner: string, cause = ''): string {
  if (why !== 'pending')
    return `${runner} is only reachable at an address, and a browser can only reach runners through Far Cooler’s tunnel. Turn on the tunnel for ${runner}, then add this browser again.`
  switch (cause) {
    case 'no_passkeys':
      return `${runner}’s OpenSSH is too old for passkeys, so this browser couldn’t be added to it. Update OpenSSH on ${runner} to 8.4 or later, then add this browser again.`
    case 'too_old':
      return `Far Cooler on ${runner} is too old to add devices. Update it, then add this browser again.`
    case 'not_allowed':
      return `${runner} didn’t let the other device add this browser. Update Far Cooler on ${runner}, or let this browser in with a command run on ${runner}.`
    case 'not_owner':
      return `Only ${runner}’s owner can add devices to it. Ask them to add this browser.`
    case 'read_only':
      return `The other device can only view ${runner}, so it can’t add this browser there. Let this browser in with a command run on ${runner}.`
    case 'not_connected':
      return `The other device wasn’t connected to ${runner}. Connect it to ${runner} there, then add this browser again.`
    case 'failed':
      return `${runner} didn’t take this browser’s passkey. Add this browser again.`
    default:
      return `The other device couldn’t add this browser to ${runner}. Add this browser again while that device is connected to ${runner}.`
  }
}

/// The headline for joining a teammate's runners, as the Mac words it
/// (TeammateJoinCopy.title): one runner by name, or several.
export function joinTitle(labels: string[]): string {
  return labels.length === 1 ? `Join Your Teammate’s Runner “${labels[0]}”?` : 'Join Your Teammate’s Runners?'
}

/// What joining means, under it (TeammateJoinCopy.detail).
export function joinDetail(from: string): string {
  return `This code says ${from} added this device to their runners. Work there runs on the Claude account signed in on each runner, so its usage and limits are shared. Join only if you were adding this device with them just now.`
}

/// The runner in front stopped answering, said on Needs you.
export function needsYouBehind(runner: string): string {
  return `${runner} didn’t answer, so this list may be behind. Far Cooler is reconnecting.`
}

/// A runner behind the one in front stopped answering (ov-861). Its
/// connection is made again from a click, since a passkey prompt wants one.
export function runnerStopped(runner: string): string {
  return `${runner} stopped answering, so its list may be behind. Select Reconnect, then touch your passkey when your browser asks.`
}

export function runnerDeferred(runner: string): string {
  return `${runner} is not connected yet. Select Connect, then touch your passkey when your browser asks.`
}

/// Why a sealed reply was not used, by the ceremony's word.
/// Said above the code while the wait goes on, except for `stale`.
export function sealedRefusal(word: string): string {
  switch (word) {
    case 'unopened':
    case 'malformed':
    case 'wrong_ceremony':
    case 'wrong_account':
    case 'wrong_target':
      return 'A reply arrived that this browser couldn’t open, so it was thrown away. If you didn’t send it, someone else posted it. Your reply can still arrive.'
    case 'stale':
      return replyRefusal('stale')
    case 'no_tunnel':
      return replyRefusal('no_tunnel')
    default:
      return 'A reply arrived that Far Cooler couldn’t use, so it was thrown away. Your reply can still arrive.'
  }
}

/// The comparison screen's question, about whose phone shows the code. A
/// teammate's reply (`grantedBy`, which the browser has checked is the
/// account that posted it, ov-778 R-113) was sent from the teammate's phone,
/// not this person's, so the screen names them and asks for the code to be
/// read off their screen.
export function compareWords(grantedBy: string | null, from: ReplyFrom = 'device', name = ''): { title: string; detail: string } {
  if (!grantedBy) {
    if (from === 'runner') {
      return { title: `Does ${name}’s terminal show this code?`, detail: `${name} is ready to let this browser in. Check that its terminal shows the same code. If it doesn’t, select They Don’t Match and nothing is added.` } // platform copy: the join check
    }
    if (from === 'cli') return { title: 'Does the runner’s terminal show this code?', detail: 'Check that this code matches the code printed by the runner CLI.' } // platform copy: the browser enrollment check
    return {
      title: 'Does your other device show this code?', // platform copy: the browser enrollment check, not runner data
      detail: 'Your other device sent its answer. Check that the code on its screen is the one below before you continue.', // platform copy: the browser enrollment check
    }
  }
  return {
    title: `Does ${grantedBy}’s phone show this code?`, // platform copy: the browser enrollment check
    detail: `${grantedBy} sent the answer from their phone. Look at the code on their screen, in person, and check that it’s the one below before you continue.`, // platform copy: the browser enrollment check
  }
}

/// A runner a reply granted and the browser left out. `listed` is whether the
/// account lists it, so the screen offers its Set Up; null when the list
/// couldn't be read.
export interface LeftOut {
  name: string
  listed: boolean | null
}

/// Said when a reply's `runners` weren't added, their host keys retired
/// (retired.ts, ov-2156), and this browser holds no newer key for them. A
/// runner the account lists is opened with its Set Up: Add a New Runner is
/// only for one it doesn't.
export function retiredNotice(runners: LeftOut[], from: ReplyFrom): string {
  const one = runners.length === 1
  const and = new Intl.ListFormat('en')
  const source = from === 'cli' ? 'the reply you pasted has' : 'the other device has'
  const listed = runners.filter(r => r.listed === true).map(r => r.name)
  const unlisted = runners.filter(r => r.listed === false).map(r => r.name)
  const next: string[] = []
  if (listed.length === 1) next.push(`Select Set Up beside ${listed[0]} and run its command there.`) // platform copy: a host key this browser saw replaced (ov-2156)
  else if (listed.length) next.push(`Select Set Up beside ${and.format(listed)}, one at a time, and run each command on its runner.`) // platform copy: a host key this browser saw replaced (ov-2156)
  if (unlisted.length) next.push(`Select Add a New Runner and run the command on ${unlisted.length > 1 && unlisted.length === runners.length ? 'each' : and.format(unlisted)}.`) // platform copy: a host key this browser saw replaced (ov-2156)
  // The list couldn't be read, so no control can be named.
  if (!next.length) next.push(`Set ${one ? 'it' : 'each'} up in this browser with a command run on ${one ? 'it' : 'that runner'}.`) // platform copy: a host key this browser saw replaced (ov-2156)
  return `${and.format(runners.map(r => r.name))} ${one ? 'wasn’t' : 'weren’t'} added: ${source} ${one ? 'an old host key for it' : 'old host keys for them'}. ${next.join(' ')}`
}

/// Who the reply being compared came from.
export type ReplyFrom = 'device' | 'runner' | 'cli'

/// What the page says when a joining runner’s code doesn’t match.
export const JOIN_MISMATCH =
  'The codes didn’t match, so nothing was added, here or on the computer that ran the command. Here’s a new command.'

/// Why approving or removing a device didn’t work on a runner.
export function approvalFailure(word: string, what: string, runner: string): string {
  if (word === 'passkey_declined') return `Your passkey didn’t verify you, so nothing changed on ${runner}. Try again, and use your fingerprint, face or PIN.`
  if (word === 'runner_too_old' || what === 'key_untrusted' || what === 'defensive_only') return `Far Cooler on ${runner} is too old to take this from a browser. Update it, then try again.`
  if (what === 'not_admin' || what === 'not_yours' || what === 'not_owners_device') return `Only ${runner}’s owner or an admin can do this there.`
  if (what === 'add_limit') return `This browser added as many devices to ${runner} as one may in a day. Try again tomorrow, or add it from ${runner}’s terminal.`
  if (what === 'device_taken') return `${runner} already has this device, or removed it. Make a new passkey on the new device, then approve it again.`
  if (what === 'no_tunnel') return `${runner} has no tunnel running, so a browser can’t reach it. Add it from ${runner}’s terminal first.`
  if (word === 'closed') return `The connection to ${runner} dropped. Reconnect, then try again.`
  return `${runner} didn’t make that change. Try again.`
}

/// What the page says when the codes don’t match.
export const MISMATCH =
  'The codes didn’t match, so Far Cooler kept nothing from that reply. If you didn’t just approve this browser, someone else may have posted it. Waiting for another reply…'

/// Why this browser couldn’t be put on the account’s device list.
export function registerFailure(word: string): string {
  switch (word) {
    case 'declined':
      return 'Far Cooler didn’t get your passkey. Select Register This Browser and follow your browser’s prompt.'
    case 'claimed':
      return 'This passkey is already registered to another Far Cooler account. Sign out, then sign in with that account.'
    case 'revoked':
      return 'This passkey was removed from your account, so it can’t be added again. Sign out and back in to make a new one.'
    case 'unreachable':
      return 'Far Cooler couldn’t reach its service. Check your connection, then try again.'
    default:
      return 'Far Cooler couldn’t add this browser to your account. Try again.'
  }
}

/// What a plan change says when the runner didn't take it: by the runner's
/// code, in plain words, never the code itself. `what` is what the change was
/// to ("The Next line", "That ruling"). `not-yours` is the runner's gate
/// saying the call belongs to someone else (the owner's, on a member's
/// device).
export function planRefusal(failure: { word: string; code?: string; what?: string }, runner: string, what: string): string {
  if (failure.word !== 'refused') {
    return failure.word === 'closed' || failure.word === 'no_answer'
      ? `${runner} didn’t answer. ${what} may not have changed. Check the plan, then try again.`
      : `${what} may not have reached the runner. Try again.`
  }
  switch (failure.code) {
    case 'not-yours':
      return `${runner} says that one is the owner’s call. Ask the owner, or ask the orchestrator to change it.`
    case 'scope-denied':
      return `This browser can only look at ${runner}. Changing the plan needs control, which is granted from a device that already has it.`
    case 'capability-unsupported':
      return `Far Cooler on ${runner} is too old for this. Update it there, then try again.`
    case 'not-found':
      return 'It isn’t in the plan anymore. Something else removed it while this was open.'
    case 'resource-conflict':
      return 'Someone changed this first. The plan now shows their change.'
    default:
      return `${runner} didn’t take that change. Try again.`
  }
}

/// Why the runners saved for a passkey couldn't be brought back (vault.ts
/// `restore`), by its word. Each leaves Make a New Passkey on screen.
/// Why the relay didn't keep this browser's sealed copy (vault.ts `Saved`).
/// Each says what it costs, since nothing breaks until the storage goes.
export function saveFailure(word: string): string {
  const cost = 'If this browser clears this site’s data, you’ll need to add it again.'
  switch (word) {
    case 'full':
      return `Your account already keeps runners for as many passkeys as it can, so this browser’s aren’t kept. Sign out of a browser you no longer use to make room. ${cost}`
    case 'too_large':
      return `This browser has more runners than Far Cooler can keep for it. ${cost}`
    default:
      return `Far Cooler couldn’t keep this browser’s runners with your passkey. ${cost}`
  }
}

export function restoreFailure(word: string): string {
  switch (word) {
    case 'declined':
      return 'Far Cooler didn’t get your passkey. Select Use Passkey and follow your browser’s prompt.'
    case 'not_connected':
      return 'Far Cooler couldn’t connect to your runner. Select Use Passkey to bring your runners back to this browser anyway.' // platform copy: this browser's own passkey prompt (ov-2036)
    case 'no_prf':
      return 'This browser or passkey can’t unlock saved runners. Select Make a New Passkey, then add this browser again.'
    case 'other_account':
      return 'That passkey belongs to another Far Cooler account. Use the passkey for the account you’re signed in to, or make a new one.'
    case 'not_found':
      return 'Far Cooler has no runners saved for that passkey. Choose another passkey, or select Make a New Passkey.'
    case 'unopened':
      return 'Far Cooler couldn’t unlock the runners saved for that passkey. Select Make a New Passkey, then add this browser again.'
    case 'unverified':
      return 'Far Cooler couldn’t confirm that your passkey saved those runners, so it didn’t use them. Try again, or add this browser to your runners again.'
    case 'unreachable':
      return 'Far Cooler couldn’t reach its service. Check your connection, then try again.'
    default:
      return 'Far Cooler couldn’t use your passkey. Try again, or select Make a New Passkey.'
  }
}

/// A local core's name when the bridge gave none (local.ts, ov-1471).
export const THIS_COMPUTER = 'This Computer'  // platform copy: how this browser page reaches its own computer's core, `farcooler web` (ov-1471)

/// A local page opened with no launch link and no kept session.
export function localSignedOut(runner: string): { title: string; detail: string } {
  return { title: 'Open Far Cooler from your terminal', detail: `Run farcooler web on ${runner}. It opens Far Cooler in your browser.` }  // platform copy: how this browser page reaches its own computer's core, `farcooler web` (ov-1471)
}
