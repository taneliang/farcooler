# ov-2090: icons, one list and three sources

Every icon in the app and the web client now comes from one list, `services/native/src/shared/icons.ts`. iPhone and iPad draw it with SF Symbols, Android with
Material Symbols, and the web with Lucide, as before.

**None of this has run on a phone, a Simulator or an emulator.** Android's icons were checked in Chrome, from the same font and code the Android app has. The
iPhone's were not seen at all: only their names, types and bundle were checked.

![The app with Android's icons, in Chrome](android-icons.png)

## What changed

- **The tabs have icons,** 24 px over the name, or beside it in the sidebar. Needs you's count is at its icon's corner.
- **The ticket page's ⋯ is in the header,** as in Floe. It still opens the same sheet, whose lines now have icons.
- **Characters that stood for icons are gone:** ⋯ ✕ ↑ ▾ ✓ ○, and the plain dot beside each tool line, which is now the tool's icon.
- **On the web,** icons in a head, the palette's search and the phone's tab bar are a little larger, and the workspace switcher's has a heavier line. 162 story
  pictures were taken again. The palette's Home has the orchestrator's icon, the same as the tab.

## The acceptance items

| Item | How it is held |
|---|---|
| Every icon comes from the list, and a name one source lacks fails | `services/native/test/icons.test.mjs`. SF Symbols are checked for iOS 16.4, the oldest the app runs on. It also fails on an svg, a symbol's own name or a character drawn as an icon |
| Size and weight follow the text | `Icon` takes the style of the text beside it: 1.2 times its size, at its weight, and it grows with large text. On the web, CSS does the same |
| The five tab icons are image files | `src/icons/tabs`: outlined, and filled for the chosen tab, at five densities. ov-2088's tab bar check uses them |
| Every header button has a symbol and a title | `src/screens/header.tsx` is the only way to make one, and needs both. The test fails on any other. Back is the system's own |

## Choices

- **Android gets a font of our icons only.** The whole of Material Symbols is 1 MB for each weight, and text here has four. Ours is 27 KB for all of them. It goes
  with the JavaScript, so an update over the air can add an icon.
- **iPhone uses `expo-symbols`,** which is native code, so this needs a new native build.
- **A few pictures differ on purpose:** Android's menu dots are upright, and Back is a chevron on iPhone and an arrow on Android.
- **The state dot is not an icon.** It fills as an agent works, so it stays our drawing. ov-2092 draws rows, and can change it.

## What only a device can show

- **An SF Symbol's exact size.** `expo-symbols` fits each one to a square instead of drawing it at the text's point size, so a wide one, such as the chevron, may
  look slightly large beside its text.
- Whether ⋯ moves to the side bar on an iPhone Duo, and shows its title there.
- Android's own tab bar with the pictures, their tint, and the filled one on the chosen tab.
- How the icons sit beside San Francisco and Roboto, and at the largest text.
- That VoiceOver and TalkBack skip them.
