// The options' screens (ov-1901), in the client's own markup and classes: its
// tokens, components.css and app.css do the drawing (build.mjs inlines them).
// `carson` is in the account already; `studio` is a computer Far Cooler has
// never run on. One filled button a screen, as the client keeps it (ov-1510).

const button = (label, kind = '') => `<button type="button" class="ui-button" data-ui ${kind ? `data-variant="${kind}"` : ''}>${label}</button>`
const primary = label => button(label, 'primary')
const ghost = label => button(label, 'ghost')
const KEY = 'SHA256:0f8XqPj2cR8m3Y1n6Lw0Vb4tKz9Hs5Ue7Ga2Di3Fo4'
const CODE = '7KQ4XM'
const JOIN = `farcooler join ${'eyJ2IjoxLCJvZmZlciI6IntcInZcIjoyLFwia2luZFwiOlwib2ZmZXJcIixcIm5hbWVcIjpcIlNhZmFyaSBvbiBNYWNcIixcImNoYW5uZWxcIjpcInN0YWJsZVwiLFwiYWNjb3VudFwiOlwidXNlcl8wMUo'.repeat(6).slice(0, 900)}`

const page = body => `<section class="enroll">${body}</section>`
const center = body => `<section class="empty">${body}</section>`
const row = (name, detail, action, ok = false) => `<li><strong>${name}</strong><span ${ok ? 'data-answer="yes"' : ''}>${detail}</span>${action}</li>`
const list = (title, rows) => `<div class="runner-choice flat"><div class="unenrolled"><h2>${title}</h2><ul>${rows.join('')}</ul></div></div>`
const command = text => `<pre class="command"><code>${text}</code></pre>`
const actions = (...all) => `<div class="actions">${all.join('')}</div>`
const term = (who, text) => `<div class="mock-term"><p>${who}</p><pre>${text}</pre></div>`
const typed = text => `<b>${text}</b>`

const match = (runner, extra = '') => center(`
  <h1>Does ${runner}’s terminal show this code?</h1>
  <p>${runner} is ready to let this browser in. Check that its terminal shows the same code.</p>
  <p class="compare-code">${CODE}</p>
  <p>Selecting They Match also asks for your passkey.</p>${extra}
  <div class="actions centered">${primary('They Match')}${button('They Don’t Match')}</div>`)
const opened = (runner, words) => center(`
  <h1>${words}</h1>
  <p>Touch your passkey to open its terminals and workspaces. You won’t need to do the earlier steps again in this browser.</p>
  <div class="actions centered">${primary(`Connect to ${runner}`)}${ghost('All Runners')}</div>`)

/// The one command: what to run, what to check, and what happens next.
const commandSteps = (where, does) => `
  <ol class="steps join-steps">
    <li><p>In a terminal on ${where}, run this command. ${does}</p>${command(JOIN)}${primary('Copy Command')}</li>
    <li><p>The terminal shows this browser’s passkey. Check that it matches, then type yes.</p><p class="fingerprint">${KEY}</p></li>
    <li><p role="status">Waiting for ${where === 'that computer' ? 'the computer' : where}. A code appears here to check.</p></li>
  </ol>`

const newRunner = page(`
  <h1>Add a New Runner</h1>
  <p class="lead">For a computer that isn’t in your account yet. You do this once for each computer.</p>
  <div class="note mock-guard"><p><strong>Already in your account:</strong> carson, attic-mini. Don’t add them again. To use one here, open it in this browser.</p>${button('Open a Runner I Have')}</div>
  <h2>1. Install Far Cooler on It</h2>
  <p>Follow the steps for <a href="#">Mac</a> or <a href="#">Linux</a>, and turn on SSH. Already installed? Go on to step 2.</p>
  <h2>2. Add It and Open It Here</h2>
  ${commandSteps('that computer', 'It adds the computer to your account and lets this browser in, both at once.')}
  <p class="hint">A command works for two minutes, and a new one appears here when it expires.</p>
  ${actions(ghost('Back to Your Runners'))}`)

export const OPTIONS = [
  {
    id: 1,
    name: 'Two doors',
    recommended: true,
    line: 'The page starts from the runners you have. Opening one here and adding a new one are separate screens, with one command each.',
    screens: [
      { id: '1-a-runners', path: 'a', caption: 'First screen in a new browser when the account has runners. Today this is “Add a Runner”.', html: page(`
        <h1>Open Your Runners in This Browser</h1>
        <p class="lead">Your runners are in your account. Each one lets a browser in only once you say so, so choose the one to open here.</p>
        ${list('Your Runners', [row('carson', 'Online now', primary('Open in This Browser'), true), row('attic-mini', 'Last heard from 3 days ago', button('Open in This Browser'))])}
        <h2>A Computer That Isn’t Listed?</h2>
        <p>If Far Cooler has never been on it, add it as a new runner.</p>
        ${actions(button('Add a New Runner'))}`) },
      { id: '1-a-carson', path: 'a', caption: 'carson chosen. It says there is nothing to add, then gives the two ways in. On a phone the way with no command comes first.', html: page(`
        <h1>Let This Browser Into carson</h1>
        <p class="lead">carson is already in your account, so there’s nothing to add or connect again. It only has to let this browser in, once.</p>
        <div class="mock-ways">
          <div class="mock-way"><h2>From carson’s Terminal</h2>${commandSteps('carson', 'It lets this browser in and changes nothing else.')}</div>
          <div class="mock-way mock-nocmd"><h2>From a Browser That Opens carson</h2><p>No command needed. In that browser, select the runner’s name, then Devices, then paste this browser’s code.</p>${actions(button('Copy Code'), button('Show QR Code'))}</div>
        </div>
        ${actions(ghost('Back to Your Runners'))}`) },
      { id: '1-a-match', path: 'a', caption: 'The same check as today, now naming the runner.', html: match('carson') },
      { id: '1-a-done', path: 'a', caption: 'Let in.', html: opened('carson', 'carson opens in this browser now') },
      { id: '1-b-new', path: 'b', caption: 'A brand-new runner. One command: `join` already adds the runner to the account, so `runner connect` leaves the path.', html: newRunner },
      { id: '1-b-done', path: 'b', caption: 'Added and let in by the same command.', html: opened('studio', 'studio is in your account and opens here') },
      { id: '1-w-connect', path: 'w', caption: 'Wrong path: `runner connect` on carson, and its code typed at /connect.', html: page(`
        <h1>carson Is Already in Your Account</h1>
        <p class="lead">You don’t need to connect it again. Connecting doesn’t let a browser in, so it wouldn’t help this one open carson.</p>
        ${actions(primary('Open carson in This Browser'), button('Connect It Again Anyway'))}
        <p class="hint">Connect again only if carson stopped sending notifications. In carson’s terminal, press Control-C to stop the command you ran.</p>`) },
      { id: '1-w-other', path: 'w', caption: 'Wrong path: carson chosen, but the command ran on another computer.', html: center(`
        <h1>This is studio, not carson</h1>
        <p>You chose carson, but the command ran on studio, which isn’t in your account yet. To open carson, run the command on carson.</p>
        <div class="actions centered">${primary('Go Back to carson')}${button('Add studio Instead')}</div>`) },
      { id: '1-t-connect', path: 'w', caption: 'Wrong path, in carson’s terminal: it stops before it makes a code.', html: term('carson', `$ ${typed('farcooler runner connect')}
carson is already in alice@example.com's account, so there's nothing to connect.

To open it in another browser, go to https://app.farcooler.com in that browser
and choose carson. It shows one command to run here.

To connect it again anyway, run farcooler runner connect --again.`) },
      { id: '1-t-join', path: 'w', caption: 'Wrong path, in carson’s terminal: “Add a New Runner” used for carson. The command still does the right thing, and says so.', html: term('carson', `$ ${typed('farcooler join eyJ2IjoxLCJv…')}
This lets Safari on Mac open carson with Control: its terminals, and the work in them.
The browser's passkey: ${KEY}
Check that it matches the browser. Type yes to continue: ${typed('yes')}

Your browser now shows a code. Check that it's ${CODE}, then select They Match there.
Done. Safari on Mac can open carson now.
carson was already in your account, so nothing was added twice.`) },
    ],
  },
  {
    id: 2,
    name: 'One code',
    line: 'One command everywhere: run `farcooler runner connect` on the computer and type its 8 letters here. Far Cooler works out whether the runner is new.',
    screens: [
      { id: '2-start', path: 'ab', caption: 'The only first screen, for a new runner and for one you have.', html: page(`
        <h1>Open a Computer in This Browser</h1>
        <p class="lead">It’s the same for a computer you’ve used before and a new one. Far Cooler tells you which it is before anything changes.</p>
        <ol class="steps join-steps">
          <li><p>In a terminal on the computer, run <code class="inline">farcooler runner connect</code>.</p></li>
          <li><p>Type the code it shows.</p><div class="connect-row"><input value="WDJB-MJHT" aria-label="Code">${primary('Continue')}</div></li>
        </ol>
        <p class="hint">New computer? Install Far Cooler on it first, for <a href="#">Mac</a> or <a href="#">Linux</a>, and turn on SSH.</p>`) },
      { id: '2-a-confirm', path: 'a', caption: 'carson’s code. The wrong path is gone: connecting again is how a browser is let in.', html: page(`
        <h1>Let This Browser Into carson?</h1>
        <p class="lead">carson is already in your account. This only lets this browser open it.</p>
        <p class="connect-origin">Requested just now from Singapore, SG.</p>
        <p>carson’s terminal will show this passkey. Check that it matches before you type y.</p>
        <p class="fingerprint">${KEY}</p>
        ${actions(primary('Let This Browser In'), button('Cancel'))}`) },
      { id: '2-b-confirm', path: 'b', caption: 'studio’s code: the same screen says it is new.', html: page(`
        <h1>Add studio and Open It Here?</h1>
        <p class="lead">studio is new. This adds it to your account, lets it send you notifications and lets this browser open it.</p>
        <p class="connect-origin">Requested just now from Singapore, SG. Only add a computer you started connecting yourself, in the last few minutes.</p>
        <p>studio’s terminal will show this passkey. Check that it matches before you type y.</p>
        <p class="fingerprint">${KEY}</p>
        ${actions(primary('Add studio'), button('Cancel'))}`) },
      { id: '2-match', path: 'ab', caption: 'The code check, as today.', html: match('carson') },
      { id: '2-t-a', path: 'a', caption: 'carson’s terminal.', html: term('carson', `$ ${typed('farcooler runner connect')}
carson is already in your account. To let another browser open it, go to

    https://app.farcooler.com/connect

in that browser and type this code:

    WDJB-MJHT

alice@example.com wants to open carson from Safari on Mac.
Its passkey: ${KEY}
Check that it matches the browser. Let it in? [y/N] ${typed('y')}
Your browser now shows a code. Check that it's ${CODE}.
Done. Safari on Mac can open carson now.`) },
    ],
  },
  {
    id: 3,
    name: 'Ask and approve',
    line: 'The new browser asks. You say yes from a browser that already opens the runner, or at the runner. A new runner is added as in option 1.',
    screens: [
      { id: '3-a-runners', path: 'a', caption: 'First screen in a new browser.', html: page(`
        <h1>Open Your Runners in This Browser</h1>
        <p class="lead">Ask to open a runner, then say yes from a browser that already opens it, or in the runner’s terminal.</p>
        ${list('Your Runners', [row('carson', 'Online now', primary('Ask to Open'), true), row('attic-mini', 'Last heard from 3 days ago', button('Ask to Open'))])}
        <h2>A Computer That Isn’t Listed?</h2>
        <p>If Far Cooler has never been on it, add it as a new runner.</p>
        ${actions(button('Add a New Runner'))}`) },
      { id: '3-a-waiting', path: 'a', caption: 'Waiting for a yes.', html: center(`
        <h1>Waiting for a yes from carson</h1>
        <p>Say yes in a browser that already opens carson. Or run <code class="inline">farcooler browsers</code> in carson’s terminal. Check that the passkey there is this one.</p>
        <p class="fingerprint">${KEY}</p>
        <div class="actions centered">${button('Cancel the Request')}</div>`) },
      { id: '3-a-approve', path: 'a', caption: 'In the browser that already opens carson.', html: `<div class="mock-dialog"><div class="ui-dialog">
        <div class="ui-dialog-head"><h2 class="ui-dialog-title">Let Chrome on Android open carson?</h2></div>
        <div class="ui-dialog-body"><p>It asked just now from Singapore, SG, signed in as you. Say yes only if you’re holding it and it shows this passkey:</p><p class="fingerprint">${KEY}</p></div>
        <div class="ui-dialog-foot">${button('Not Me')}${primary('Let It In')}</div></div></div>` },
      { id: '3-a-match', path: 'a', caption: 'Back in the new browser.', html: match('carson').replace('’s terminal show', '’s other browser show').replace('its terminal shows the same code', 'your other browser shows the same code').replace('carson’s other browser show', 'your other browser show') },
      { id: '3-b-new', path: 'b', caption: 'A brand-new runner: the same screen as option 1. A runner that isn’t in the account has nobody to ask.', html: newRunner },
      { id: '3-t-connect', path: 'w', caption: 'Wrong path, in carson’s terminal: it offers the browser that is waiting.', html: term('carson', `$ ${typed('farcooler runner connect')}
carson is already in alice@example.com's account, so there's nothing to connect.

One browser is waiting to open it:
  Chrome on Android, asked 1 minute ago from Singapore, SG
  Its passkey: ${KEY}
Check that it matches the browser. Let it in? [y/N]`) },
    ],
  },
]
