# ov-2105: notices reach the relay only sealed

A runner no longer sends the relay any words about your work. Each notice now
says only what kind of thing happened, with ids and counts. What it was about, a
ticket's title or an agent's question, is sealed, and only your browsers and
iPhone open it. They show the same words and counts as before.

The relay no longer reads such words either. A runner you haven't updated still
sends them, and still works, but the relay doesn't keep, log or pass them on.

## Your steps

**1. Deploy each relay before the runners that use it.** The relay running today
refuses an agent's or a ticket's notice that has no title, so a new runner on an
old relay would lose those notices until the relay is updated.

- **Canary:** landing this on `main` runs the "Relay" workflow. Check that it
  passes before you update a canary runner.
- **Preview and stable:** promoting deploys them. Check that the relay job has
  passed before you update a runner on that channel.
- **A relay you host yourself:** in `services/relay`, `npx wrangler deploy`
  with your own configuration.

There is no migration to run and no secret to change.

**2. Nothing to clean up.** Within five minutes of the deploy, the relay's timer
empties the columns where earlier relays kept agents' names, their last lines,
workspaces, tool names and board names. Cloudflare's own D1 backups (Time Travel)
keep older copies until they expire.

## What changed for people

- The retired iPhone, Android and Mac apps get no alert for a runner's notice any
  more. A lock screen card still moves, but says "Agent" for a name.
- The retired apps' widgets no longer show a board's plan. It carried board names.
- A new device's or browser's notice no longer quotes the label the device gave
  itself. Devices in Far Cooler shows it.

## What the relay can still see

Which pane or runner by id, whether an agent is working, blocked or done, how many
things need you, how many lines changed and when, and the runner's version. A
heartbeat, which is not a notice, also carries the runner's name and its list of
keys, as before. A notice to another member of a team still names the ticket by
its key, such as `ov-12`, never its title.

## Checks

- **What the runner sends:** new tests keep the whole body of every kind of notice
  and hold it to a list of allowed fields and values. They then open the seal and
  check the words and the count.
- **What the relay keeps:** a new test sends every kind of notice as an older runner
  words it, then searches every table, the log, the replies and the pushes sent out.
- **Relay:** 868 tests and the type check pass.
- **Push walk:** a real runner test, the relay and a browser's decryption, end to
  end, pass for a finished agent and for a count. No iPhone was used: its opening
  code is unchanged.
- **Runner:** all but three of about 4,000 unit tests pass, some only when run
  again on their own or once the `farcooler` command was built. The three also fail
  without this change on this machine: two look for a caller that is not under an
  agent, and one runs a nested test build that did not finish. The 99 integration
  tests about notices, enrollment and members pass, and clippy is clean.
- **Security review:** an independent read of the change found no path that sends
  words in the clear on the notice routes, and nothing of high severity. Its one
  medium finding from this change is the deploy order above. Its low findings about
  the tests and an unchecked `terminal` field are fixed; the older ones are below.

## Follow-ups worth a ticket

- (Medium, older than this change.) New-key notices (`/v1/notify/key`) go only to the retired apps' devices, so
  today's web and iPhone apps don't get them.
- Notices to team members have the same gap: they read the retired apps' devices only.
- A member's notice and the heartbeat still name things a person typed: a ticket's
  key, whose prefix is chosen, the computer's name, and comments on its SSH keys.
- The lock screen card and its tables serve only the retired apps, and could go.
