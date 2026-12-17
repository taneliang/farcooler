# ov-1901: one clear path to add a browser, and one to add a runner

**For the owner:** pick option 1, 2 or 3. I recommend **option 1, Two doors**.
Open [options.html](options.html) in a browser to see every screen at 1280 and
phone width, light and dark.

## Short answer

You had it right the second time: `runner connect` is only for a runner, and it
never lets a browser in. The app told you otherwise.

- **A new browser's first screen is called "Add a Runner"**, even when carson is
  already in your account. Its step 1 is `farcooler runner connect`.
- **Running it again looks like it worked.** On a runner already in the account,
  the second connect prints the same words as the first, ending "Connected.
  carson is in … account now" ([both transcripts](today/runner-connect-twice.txt)).
- **A brand-new runner doesn't need it either.** `farcooler join`, step 2's
  command, adds the runner to the account and lets the browser in. So the page
  asks for two commands where one does both jobs.

Option 1 gives each job its own screen and its own single command, and takes
`runner connect` out of both. It keeps today's security rules and needs the
least new code.

| From sign-in to a terminal | (a) New browser, runner you have | (b) New runner |
|---|---|---|
| Today, following the page | 14 steps, 4 touches, **2 commands** | 13 steps, 2 touches, **2 commands** |
| **Option 1: Two doors** | 9 steps, 4 touches, **1 command** | 7 steps, 2 touches, **1 command** |
| Option 2: One code | 9 steps, 4 touches, **1 command** | 8 steps, 2 touches, **1 command** |
| Option 3: Ask and approve | 7 steps, 5 touches, **0 commands** | 7 steps, 2 touches, **1 command** |

[Counts](#counts) lists every step, and the other ways through (a). Installing Far Cooler on a
new runner isn't counted: it's the same in all of them.

## Today

I ran the built client, the real CLI, a real runner and a real sshd in headless
Chromium, with a stub relay. There the runner is called `studio`; read it as
carson. `runner connect` itself ran against the real relay code, locally.
Wording is from this branch's base, c38ba4ba5.

### (a) A new browser, for a runner already in the account

There are two cases. Which one you get depends on whether this browser's
password manager holds your Far Cooler passkey.

**The passkey is there (synced).** Two touches and no command. This path is fine.

| # | Screen | Misleads? |
|---|---|---|
| 1 | "Reconnect with your passkey": Use Passkey. [1280](today/a-reconnect-1280.png) · [phone](today/a-reconnect-phone.png) | No |
| 2 | "Connect to studio": Connect. [1280](today/a-synced-connect-1280.png) · [phone](today/a-synced-connect-phone.png) | Slightly. "Connect" here means open a session, not `runner connect`. |
| 3 | The terminal. [1280](today/a-synced-open-1280.png) · [phone](today/a-synced-open-phone.png) | No |

**It isn't there (another password manager or browser).** This fits what you describe.

| # | Screen or command | Misleads? |
|---|---|---|
| 1 | "Reconnect with your passkey": Make a New Passkey. [1280](today/a-reconnect-1280.png) · [phone](today/a-reconnect-phone.png) | **M1.** The main button can't work here, and nothing says so. |
| 2 | "Make a passkey for this browser": Make New Passkey. [1280](today/a-passkey-1280.png) · [phone](today/a-passkey-phone.png) | **M2.** It warns that other browsers may stop connecting "until you add them again", and leaves you to know whether that applies. |
| 3 | "Add this browser to your account": Register This Browser. [1280](today/a-register-1280.png) · [phone](today/a-register-phone.png) | **M3.** It sounds like the whole job. The last sentence says each runner still decides. |
| 4 | **"Add a Runner"**. [1280](today/a-add-runner-1280.png) · [phone](today/a-add-runner-phone.png) · whole page: [1280](today/a-add-runner-whole-1280.png), [phone](today/a-add-runner-whole-phone.png) | **M4, the main one.** You came to add a browser. The title and first sentence say you're adding a runner, in two steps. studio is listed as "Not Set Up in This Browser", with no button. |
| 5 | Step 1 there: run `farcooler runner connect`, then Enter a Code. | **M5.** It has the first command and the first button. "Already connected? Go on to step 2" ends a paragraph, after the command. |
| 6 | "Connect a Runner": type the code, Connect Runner. [Empty](today/b-connect-empty-1280.png) · [asking](today/b-connect-asking-1280.png) · phone: [empty](today/b-connect-empty-phone.png), [asking](today/b-connect-asking-phone.png) | **M6.** It asks "Connect studio?" as if studio were new. The relay doesn't tell the page that it's already yours. |
| 7 | The terminal: `y`, then "Connected. carson is in … account now". [Transcript](today/runner-connect-twice.txt) | **M7.** The same words as the first time. It then says to "choose Add Runner" to add a browser. |
| 8 | "Now answer y on studio": Add This Browser. [1280](today/b-connect-done-1280.png) · [phone](today/b-connect-done-phone.png) | **M8.** The button opens "Add a Runner" again, with `runner connect` as step 1 again. [1280](today/b-add-runner-again-1280.png) · [phone](today/b-add-runner-again-phone.png) |
| 9 | Step 2 there: copy `farcooler join …`, run it on the runner, type `yes`. | **M9.** This is the only command (a) needs. It's 790 characters, so a phone can't practically get it to a terminal. |
| 10 | "Does your runner's terminal show this code?": They Match. [1280](today/a-compare-1280.png) · [phone](today/a-compare-phone.png) | **M10.** "Your runner is waiting to be added", for one you already have. It doesn't name the runner. |
| 11 | "studio is added": Connect. [1280](today/a-added-1280.png) · [phone](today/a-added-phone.png) | **M11.** What was added is this browser. |
| 12 | The terminal. [1280](today/a-open-1280.png) · [phone](today/a-open-phone.png) | No |

Steps 5 to 8 do nothing for (a).

**The way with no command** is Approve From Another Device, the last button on
"Add a Runner", below the fold at both sizes.

- New browser: [1280](today/a-from-device-1280.png) · [phone](today/a-from-device-phone.png)
- Browser that already opens the runner: [Devices](today/a-devices-1280.png), [approving](today/a-devices-approve-1280.png) · phone: [Devices](today/a-devices-phone.png), [approving](today/a-devices-approve-phone.png)

**M12.** There, "Add a Device" is about a browser, the third word for it after
"Add This Browser" and "Register This Browser".

### (b) A brand-new runner

| # | Screen or command | Misleads? |
|---|---|---|
| 1 | Install it from a terminal on the computer ([docs/runners.md](../../docs/runners.md)). | The page says only that the computer "needs Far Cooler", in small print at the end, with no link. |
| 2 | The runner's name at the sidebar's foot, then Add Runner. [1280](today/b-runner-sheet-1280.png) · [phone](today/b-runner-sheet-phone.png) | Runners this browser can't open appear here too, with a Set Up button. It opens the same page and forgets which runner you chose. |
| 3 | "Add a Runner". [1280](today/b-add-runner-1280.png) · [phone](today/b-add-runner-phone.png) · whole page: [1280](today/b-add-runner-whole-1280.png), [phone](today/b-add-runner-whole-phone.png) | **M13.** "Adding one takes two steps" isn't true. Step 2's command alone does it. |
| 4 | `runner connect`, the code, `y`, Add This Browser: rows 5 to 8 above. | M8 again: you finish step 1 and land on step 1. |
| 5 | `farcooler join …`, `yes`, They Match, Connect: rows 9 to 12 above. [Compare](today/b-compare-1280.png), [added](today/b-added-1280.png), [open](today/b-open-1280.png) · phone: [compare](today/b-compare-phone.png), [added](today/b-added-phone.png), [open](today/b-open-phone.png) | No |

### (c) A new browser on a new account

Make Passkey ([1280](today/c-passkey-1280.png) · [phone](today/c-passkey-phone.png)),
Register This Browser ([1280](today/c-register-1280.png) · [phone](today/c-register-phone.png)),
then (b) from row 3. That's 13 steps, 4 touches and 2 commands as the page leads.
It misleads only where (b) does.

### What made you run it again

From the screens and code, not from a recording of your session:

1. Nothing offers "open carson here". The only page is Add a Runner (M4).
2. Its first command is `runner connect` (M5).
3. Neither the page nor the terminal says carson is already connected (M6, M7).
4. The browser still can't open carson, and Add This Browser leads back to
   `runner connect` (M8). So it reads as "that didn't take, do it again".

Running it again isn't harmless. It puts the runner's name back to the
computer's, undoing a Rename on Account ([tested](today/runner-connect-twice.txt)).
From the relay's code, it also gives the runner a new token and
notifies your devices that "A runner
was connected to your account". `join` resets the name the same way.

## The options

All three use the same words: you **add** a runner once, and a runner **lets in**
a browser. **Connect** is only for opening a session. All three leave the synced
passkey path alone.

### Option 1: Two doors (recommended)

The page starts from the runners in your account.

| Path | Screens |
|---|---|
| (a) | **"Open Your Runners in This Browser"**, each with Open in This Browser. [1280](options/1-a-runners-1280.png) · [phone](options/1-a-runners-phone.png) |
| | **"Let This Browser Into carson"**: "carson is already in your account, so there's nothing to add or connect again." One command, or none from a browser that opens carson. [1280](options/1-a-carson-1280.png) · [phone](options/1-a-carson-phone.png) |
| | **"Does carson's terminal show this code?"** [1280](options/1-a-match-1280.png) · [phone](options/1-a-match-phone.png), then **"carson opens in this browser now"** [1280](options/1-a-done-1280.png) · [phone](options/1-a-done-phone.png) |
| (b) | **"Add a New Runner"**: install it, then one command. [1280](options/1-b-new-1280.png) · [phone](options/1-b-new-phone.png) |
| | The same code check, then **"studio is in your account and opens here"**. [1280](options/1-b-done-1280.png) · [phone](options/1-b-done-phone.png) |

In dark: [runners](options/1-a-runners-1280-dark.png), [carson](options/1-a-carson-1280-dark.png), [new runner](options/1-b-new-1280-dark.png) ·
phone: [runners](options/1-a-runners-phone-dark.png), [carson](options/1-a-carson-phone-dark.png), [new runner](options/1-b-new-phone-dark.png)

![Option 1's first screen](options/1-a-runners-1280.png)

![carson chosen](options/1-a-carson-1280.png)

**On the wrong path:**

| What happened | What it says |
|---|---|
| `runner connect` on carson | The terminal stops before making a code: "carson is already in alice@example.com's account, so there's nothing to connect. To open it in another browser, go to … and choose carson." [1280](options/1-t-connect-1280.png) · [phone](options/1-t-connect-phone.png) |
| carson's code typed at /connect (an older CLI) | "carson Is Already in Your Account", with Open carson in This Browser. [1280](options/1-w-connect-1280.png) · [phone](options/1-w-connect-phone.png) |
| Add a New Runner, for carson | The page lists what you already have, above step 1. If you run the command on carson anyway, it lets the browser in and says nothing was added twice. [1280](options/1-t-join-1280.png) · [phone](options/1-t-join-phone.png) |
| carson chosen, but the command ran on studio | "This is studio, not carson". [1280](options/1-w-other-1280.png) · [phone](options/1-w-other-phone.png) |

**For:** it fixes the cause, which is one page for two jobs. The browser's key
still reaches the runner inside the command you copy, never through the relay.
It's mostly wording and layout.

**Against:** the command is still 790 characters. On a phone, (a) leads with the
way that needs no command, but (b) from a phone stays hard. `runner connect`
stays for a runner with no SSH, for notifications only, and for `--claim`, so
there are still two commands to document.

### Option 2: One code

`farcooler runner connect` is the only command, for both jobs. You type its 8
letters in the browser, and the page works out whether the runner is new. This
is ov-1719's option A.

| Path | Screens |
|---|---|
| Both | **"Open a Computer in This Browser"**. [1280](options/2-start-1280.png) · [phone](options/2-start-phone.png) |
| (a) | **"Let This Browser Into carson?"** [1280](options/2-a-confirm-1280.png) · [phone](options/2-a-confirm-phone.png) · terminal: [1280](options/2-t-a-1280.png), [phone](options/2-t-a-phone.png) |
| (b) | **"Add studio and Open It Here?"** [1280](options/2-b-confirm-1280.png) · [phone](options/2-b-confirm-phone.png) |
| Both | The same code check. [1280](options/2-match-1280.png) · [phone](options/2-match-phone.png) |

**On the wrong path:** there isn't one. Running it on carson again is how a
browser gets in, and the page says "carson is already in your account. This only
lets this browser open it."

**For:** one thing to remember, and the only option where a phone can add a new
runner easily.

**Against:** the browser's key would reach the runner through the relay. Only
you comparing a long fingerprint would catch a swapped one. ov-1587 (decision 4)
turned that down, and ov-1719 says the security model is unchanged; I agree with
ov-1587. It also makes "connect the runner again" the way to add a browser,
which is the mix-up you want gone. It changes the relay, the CLI and the web app
together, and runners need updating first.

### Option 3: Ask and approve

The new browser asks, and you say yes somewhere that's already trusted.

| Path | Screens |
|---|---|
| (a) | **"Open Your Runners in This Browser"**, each with Ask to Open. [1280](options/3-a-runners-1280.png) · [phone](options/3-a-runners-phone.png) |
| | **"Waiting for a yes from carson"**. [1280](options/3-a-waiting-1280.png) · [phone](options/3-a-waiting-phone.png) |
| | In your other browser: **"Let Chrome on Android open carson?"** [1280](options/3-a-approve-1280.png) · [phone](options/3-a-approve-phone.png) |
| | The code check. [1280](options/3-a-match-1280.png) · [phone](options/3-a-match-phone.png) |
| (b) | The same as option 1: a runner that isn't in the account has nobody to ask. [1280](options/3-b-new-1280.png) · [phone](options/3-b-new-phone.png) |

**On the wrong path:** `runner connect` on carson says there's nothing to
connect, then offers the browser that's waiting. [1280](options/3-t-connect-1280.png) · [phone](options/3-t-connect-phone.png)
The other cases are option 1's.

**For:** the fewest steps for (a), nothing to copy, and it works well on a phone.

**Against:** the key goes through the relay, as in option 2. Anyone signed in to
your account could make the question appear in your browsers, and a tired yes
would let them in. It's the most to build: waiting requests, a prompt on every
screen, and a new command.

## Recommendation

**Option 1.** It removes the confusion at its source, gets both paths to one
command, and changes nothing about who can get in. Option 3's Ask to Open could
later replace the copied code on option 1's "Let This Browser Into carson"
screen. That would need its own security decision.

What option 1 takes:

1. **Web:** the two screens in place of "Add a Runner". Every way in goes to the
   right one: Set Up opens that runner's screen, the runner's sheet says Add a
   New Runner, and a runner that doesn't recognize the browser offers Let This
   Browser In instead of Add Runner.
2. **Relay:** tell `/connect` when the runner is already in the signed-in
   account. Tell a paired runner which account it's in, using its own token.
   Both are new. Keep a runner's renamed name when it connects or joins again.
3. **CLI:** `runner connect` checks first and adds `--again`. `runner connect`
   and `join` end with the new words.
4. **Notices:** only `runner connect` sends "A runner was connected to your
   account". With `join` as the path for new runners, `join` must send it too,
   or a security notice is lost.

One limit: `join` lets the browser in on the runner before you compare codes. So
by the time "This is studio, not carson" shows, studio already lists this
browser. That's true of a mismatch today too. The screen should say how to undo
it, or `join` should enroll only after They Match.

## Counts

A step is one button press, one command run, or one answer or code typed.
Touches for today's paths were counted on Chromium's virtual passkey
([notes](today/notes.txt)), and (b)'s 2 are (c)'s 4 less making and registering
the passkey. The options' counts are from their designs, not measured.

| Path | Steps | Touches | Commands |
|---|---|---|---|
| **Today** (a), following the page: Make a New Passkey, Make New Passkey, Register, run connect, Enter a Code, type it and Continue, Connect Runner, `y`, Add This Browser, Copy, run join, `yes`, They Match, Connect | 14 | 4 | 2 |
| Today (a), knowing to skip step 1 | 8 | 4 | 1 |
| Today (a), approved from another browser | 11 | 5 | 0 |
| Today (a), synced passkey (the same in every option) | 2 | 2 | 0 |
| Today (b), following the page: runner's name, Add Runner, then the last 11 above | 13 | 2 | 2 |
| Today (b), knowing to skip step 1 | 7 | 2 | 1 |
| **Option 1** (a): Make a New Passkey, Make New Passkey, Register, Open in This Browser, Copy, run join, `yes`, They Match, Connect | 9 | 4 | 1 |
| Option 1 (a), from another browser | 11 | 5 | 0 |
| Option 1 (b): runner's name, Add a New Runner, Copy, run join, `yes`, They Match, Connect | 7 | 2 | 1 |
| **Option 2** (a): the three passkey steps, run connect, type the code, Let This Browser In, `y`, They Match, Connect | 9 | 4 | 1 |
| Option 2 (b): runner's name, Add Runner, run connect, type the code, Add studio, `y`, They Match, Connect | 8 | 2 | 1 |
| **Option 3** (a): the three passkey steps, Ask to Open, Let It In, They Match, Connect | 7 | 5 | 0 |
| Option 3 (a), no other browser: yes given at the runner | 8 | 4 | 1 |
| Option 3 (b): as option 1 | 7 | 2 | 1 |

Option 1's (a) is one step longer than today's shortest path. That step is
choosing carson, and it's what keeps you off the wrong path.

## Not checked

Safari, Firefox and real phones. Phone screenshots of today are Chromium at
390 px without touch sizing, so its buttons are a little shorter than on a
phone. `/connect` in the browser used made-up relay answers.

## Files

| File | What it is |
|---|---|
| `options.html` | Every option's screens, drawn by the client's own `tokens.css` and `components.css` |
| `today/`, `options/` | The screenshots, the two `runner connect` transcripts and the capture's notes |
| `src/build.mjs`, `screens.mjs`, `mock.css` | Rebuild `options.html` |
| `src/capture-today.mjs`, `connect-twice.mjs`, `capture-options.mjs` | Redo the captures; each says how to run it |
