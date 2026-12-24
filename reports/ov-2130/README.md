# ov-2130: a new key's notice reaches today's web and iPhone apps

When a device or a browser's 7-day key is added to one of your runners, every
browser and iPhone you turned notifications on for now says so. Before, only the
retired apps were told. Team members' notices go the same way, to that member's
own browsers and iPhones.

The notice names the runner. That name is sealed, so only your devices read it.
The relay, Apple and the browsers' push services see fixed words such as "A device
was added to one of your runners". Nothing quotes the name the new device gave
itself: Devices shows it.

In a browser, a tap opens Devices on that runner. The iPhone app has no Devices
screen yet, so the notice says where to look: on the web, under Settings, then
Devices.

## Your steps

**Deploy in this order.** There is no migration to run and no secret to change.

1. **Relay.** It must go first. Today's relay refuses a new key's or a member's
   notice of more than 4 KB, which a sealed one can be with several devices. The new
   key's notice would then be lost; for a member's Needs You notice you would be
   told instead. The new relay works with runners you haven't updated.
2. **Web.** Until then a browser shows the relay's fixed words, and a tap opens
   the app but not Devices.
3. **Runners.** Until then notices arrive without the runner's name.
4. **iPhone app,** through TestFlight. Until then a phone shows the fixed words.

For canary, landing on `main` starts the relay and web deploys together. Check that
"Relay" passed before you update a runner. For preview and stable, promoting
deploys them: check the same. For a relay you host, run `npx wrangler deploy` in
`services/relay` with your own configuration.

**Optional: remove `FCM_SERVICE_ACCOUNT`.** The relay no longer sends through
Google's FCM and no longer reads this secret. It was left as it is.

## What else changed

- **Devices added to or removed from your account** are told to browsers and
  iPhones too, in fixed words. This notice used to quote the device's label.
- **Sign out everywhere** tells your other iPhones. Browsers can't be told, as their
  sessions have just ended.
- **Every new key is told of.** A second 7-day key within a minute of the first was
  silently skipped. Each is now its own notice, and removing the runner's pairing
  doesn't take it back.
- **The retired apps get no alerts at all.** Someone who uses only one of those, or
  who has notifications on nowhere, hears nothing. Their lock screen card still moves.
- **A member's notice names less.** Its ticket's key, pane and runner id no longer
  reach the relay.

## Checks

- **A tap opens Devices:** in Chrome, against a real runner and `sshd`, both links
  the notification uses open the Devices list, and a reload doesn't open it again.
- **What the runner sends:** each body is held to a list of allowed fields, then
  opened as the owner's or the member's browser would. A member's notice opens only on
  their devices and names only their items. No device label is in either part.
- **Relay:** all 914 tests and the type check pass.
- **Web:** all 823 tests and the type check pass.
- **iPhone app:** 251 tests and the type check pass, and 10 are skipped off a Mac. The
  notification extension's Swift is among those, so `native.yml` checks it. No
  iPhone was used, and no push was sent through Apple or a browser's push service.
- **Runner:** 1,691 tests were run, covering notices, enrollment, members, logins,
  approvals and the watcher. 1,689 pass and clippy is clean.
  - Two fail: `a_caller_detached_under_a_claude_neither_removes_nor_assigns` and
    `outside_the_runner_an_agent_is_still_an_agent`. Both ask whether a caller is under
    an agent, in code this change doesn't touch. ov-2105 reported two such failures on
    this machine without its change. They weren't rerun here without this one.
  - The rest of the runner's tests, mostly the workflow engine's, have no result: that
    run was stopped before it reported. CI runs them.

## Security review

An independent read of the change found nothing of high severity, and it passes with
these fixed:

- (Medium, older.) A second session key within a minute was never announced.
- (Medium.) One runner's token could push another runner's waiting notices out of
  the relay. The limit of 16 is now for each runner.
- (Low.) A member's login and approval notices could pile up on a screen. The newest
  now replaces the last from that runner.
- (Low, in part.) A member's notices stayed after a runner was withdrawn. They now go
  with it. After an owner deletes the runner's token they can still stay up to a day.

Accepted:

- A runner writes what it seals, so whoever controls one can word a new key's notice
  on it, or a login or approval notice to its team members. A tap still opens only
  Far Cooler's own pages.
- A stolen runner token can send any number of new-key notices, and only the newest
  16 of each kind from that runner wait for a browser that is offline.

## Follow-ups worth a ticket

- A new key's notice is sent once. If the relay can't be reached at that moment it is
  lost, though Devices still lists the key.
- Notices are sealed to the 8 newest keys. Someone who adds many could leave your
  devices with only the fixed words.
- `account_notices` has no index on `source`. It holds only a day's notices.
- A Devices screen in the iPhone app, for the tap to open.
- The lock screen card, its tables and the `devices` table serve only the retired apps.
