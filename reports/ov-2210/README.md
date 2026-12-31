# ov-2210: the iPhone app's icon shows how many things need you

**Nothing here has run on a Mac, a Simulator or an iPhone.** The ticket asks for no device
proof.

## What sets the number

- **A notification about Needs you.** The extension opens the sealed summary and puts its
  count on the icon. Other notices (a finished turn, a landing, a red main, a new device)
  leave the number as it is.
- **Each read of Needs you by the app.** It counts what the tab counts, so a quiet note
  isn't in it. Nothing waiting takes the badge off.
- **Signing out** takes it off.

The runner's sealed count now leaves out theme asks and quiet notes, which Needs you
doesn't list. This needs a runner update; until then the number from a notification can
be higher than the app's.

## Permission

No new prompt. The app already asks with `requestPermissionsAsync()` and no options, which
asks iOS for alerts, badges and sounds. With badges turned off in Settings, iOS shows none.

## The relay

No change to the relay or to what it is sent. The number reaches the icon only from
inside the sealed notice.

## When the number can be old

Nothing tells the phone that something was answered or went away. A push is sent only for
new items. So the number stays until the next Needs you notification, or until the app is
opened and reads the list:

- **You answered on another device**, the Mac or the web, and the app is closed. This is
  the usual case. The icon keeps the higher number.
- **An item cleared by itself**: an agent carried on, or a run finished.
- **Something new that sends no notification**: an item on a pane you had open elsewhere,
  one that came back shortly after leaving, or one from before the runner restarted. The
  icon is too low.
- **A push that didn't arrive**, or one this phone couldn't open (a key it no longer
  holds, or a summary too big to send). The number doesn't change.
- **More than one runner.** The number is one runner's: the last to send a notification,
  or the one the app last read. It is not a total across runners.
- **A member of a shared runner.** A notification counts the member's own items. The app's
  list, once read, decides.

Clearing it from another device would take a silent push for each answer. That isn't in
this ticket.
