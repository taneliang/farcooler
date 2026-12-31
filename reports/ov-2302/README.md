# The Mac's first open (ov-2302)

The first signed Mac app (8224.4.1) opened on Home full of sample data, and its menu bar said FarCooler.

## What it does now

- **Signed out,** the app opens on one screen: its name, **Sign In** with the focus on it, so Return presses it, and
  under it **Look Around With Sample Data**. Nothing else is drawn.
- **Signed in with no runner chosen** showed the same sample lists, so it is the same screen: Use Your Passkey, then
  your runners, the first with the focus.
- **Sample data** opens only from that screen, and every screen then has "Sample data. None of this is yours." at the
  top of the window. Signing in or out ends it. The next launch asks again.
- **The menu bar, the app's menu and its About, Hide and Quit** say Far Cooler (`CFBundleName`). The folder's name,
  the program, the bundle ID and the signed build's checks are unchanged.
- **The iPhone, the iPad and Android** open as before. A test build launched on a named screen (`-fcRun`) isn't asked,
  so `scripts/mac.sh open` still reaches its screens.

## Pictures

These are the app's web export at 1024 × 690 in Chrome on Linux, with the Mac switch (`src/mac/is.ts`) forced on for
that export alone. They show what is drawn and where. The fonts and the button's look are the web's, not a Mac's.

First open, light and dark:

![First open, light](first-open-light.png)
![First open, dark](first-open-dark.png)

Sample data, the chat and then the lists:

![Sample data on the chat](sample-chat-light.png)
![Sample data on Needs you, dark](sample-lists-dark.png)

## Not seen on a Mac

- Return pressing the button. It is a key command in the menu bar (Go, Sign In), as the app's other keys are. A test
  holds the names it shares with `Keys.swift`.
- The menu bar's name. A test reads `CFBundleName` from the project `expo prebuild` writes.
- The label over a system sheet or the picture viewer: the system draws those above the app's window.
