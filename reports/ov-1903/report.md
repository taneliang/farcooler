# ov-1903: the passkey iPhone Safari refuses

**The cause isn't proven yet: only the iPhone can name the error.** The best suspect is the PRF extension, an encryption key
the page asks the passkey for along with each sign-in. The page now shows the browser's own error, and after a refusal it
asks again without PRF. So the next try should both connect and settle it.

## What to tap on the iPhone

After this is deployed, reload app.canary.farcooler.com, then:

1. Tap **Connect**, and pick the passkey as usual. If it connects, send nothing: it works.
2. If the tap does nothing, close the sheet. The page says **Sign in to …**, with the error under **Details**. Take a screenshot.
3. Tap **Use Passkey** and pick the passkey again. This prompt leaves PRF out.
4. If that fails too, screenshot Details, tap **Try Again** and pick it once more. This one also asks for normal verification.

| What connects | The cause |
| --- | --- |
| Step 3 | PRF, or a one-off failure. Connecting first time after a reload supports PRF |
| Step 4 | `userVerification: 'discouraged'` |
| Nothing | Neither. Details has the error, time taken and request for each try |

Please also note the 1Password version.

## Why PRF is the suspect

- **It is asked of 1Password on every sign-in**, and most sites don't ask. That fits "other sites work".
- **1Password has had trouble here this month** ([release notes](https://releases.1password.com/ios/stable/)). 8.12.48 (Dec 1)
  fixed a crash when filling a passkey for a site that asked for passkey-specific encryption secrets. 8.12.50 (Dec 15) changed
  when 1Password hands out that key. A crash after the tap would look like this, but the phone's version isn't known, and
  no note describes this exact failure.
- **Our request didn't change.** It has asked for PRF since Nov 9 (885af1626), so it worked with PRF before. If PRF is the
  cause, the change that brought it on is outside this repository.

## What was checked

| Lead | Finding |
| --- | --- |
| ov-1590, content policy | Not it. `publickey-credentials-get=(self)` is unchanged, and a policy block would show no sheet |
| ov-1596, 1597, 1601 | Change making and restoring a passkey, not the sign-in request |
| ov-1623, 1653, 1719, 1873 | Change the connection around it, not the request |
| ov-1898, SharedWorker | The prompt is always called in the page, never a worker or iframe. Safari doesn't use the shared worker |
| The tap's activation | Unlikely: the sheet appears. Details now says whether the tap still counted |
| `rpId` | Unchanged, and a wrong one is a SecurityError with no sheet |
| A stale `allowCredentials` id | Unlikely. The failing sign-ins came from the same enrolled device (`farcooler-94fc19866e0d`) that Carson let in on Dec 12 at 21:03. The id is stored with that key |
| `userVerification: 'discouraged'` | Still open. Since October, so also not new |

This comes from reading the code and its history, and Carson's logs. No older build was run on an iPhone. WebKit's source
gives a cancelled sheet, and most failures of a password manager, as NotAllowedError with an empty message. So the name alone
may not tell them apart; which prompt works will.

ov-1900 blamed Carson's 20 s login limit. That limit explains its sshd lines, not a prompt that never answers.

## What changed

- **The error is kept** in the page's store until a passkey answers. Name, message, time taken, what was asked, and whether the tap
  counted, under Details on each failure.
- **The runner logs the error's name** as the reason the connection ended, for example `passkey-NotAllowedError`. Not the
  message: the runner's log takes none of a page's own text (ov-1623). Carson logs `other` until it runs this build.
- **A refused prompt is asked more plainly**: without PRF, then with normal verification, then from the top. What worked is
  kept for 7 days in that browser.

**The cost:** for those 7 days that browser doesn't update its sealed copy of your runners. Dismissing a prompt by hand and then
signing in counts too, since the page can't tell. Signing in is unaffected, and the passkey-signed pins still restore runners.

## Tests

A new case in the `slow-passkey` walk uses a fake passkey that fails every prompt asking for PRF, against a real sshd:

| | Error display only | With the fix |
| --- | --- | --- |
| Chromium, WebKit, Firefox | "Can't connect to studio" | connects from Use Passkey |

**One intermittent failure, not explained:** in the final three-engine run, Chromium's older `late` case (ov-1900, a passkey that
answers after sshd hung up) ended at "studio dropped the connection while Far Cooler was signing in". It then passed 23 of 23 on
the same build, and 18 of 18 on the commit before. The ov-1903 case passed every time.

It shows the page gets past a manager that fails on PRF. It doesn't show that 1Password is one.

Also passing: all web unit tests (739 and 73), the runner's log-word test, type checks, the size, copy and token lints, and the
walks for enrolling, sleep, tabs and the built page. Not run here: the TURN paths walk and the walks against real Rust runners, which CI
runs. `cargo fmt` isn't installed on Carson.
