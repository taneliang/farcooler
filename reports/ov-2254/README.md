# ov-2254: the message box answers a touch

## What was wrong

The glass lay under the control, in a view with `pointerEvents="none"`, and
wasn't interactive. No touch ever reached it.

## What it is now

- **iOS 26 and later.** The field and the + are each a `UIVisualEffectView` with
  `UIGlassEffect.isInteractive` (`expo-glass-effect`), and the control is inside
  it. The two share one `UIGlassContainerEffect`, 4 pt spacing, so they don't run
  together at rest (the gap is 8). Send is inside the field, so a touch on it
  moves the field's glass. Nothing of ours animates, and nothing clips the glass.
  On a card, the card's fill is inside the glass and grows with it.
- **Android.** The whole field ripples from the finger, the words and their
  padding alike. The + ripples in its circle. Send already did.
- **Older iOS, web.** As before.

## Choices

- `expo-glass-effect`, not SwiftUI's `Glass.interactive` through `@expo/ui`: with
  SwiftUI the text view would have to be hosted inside a SwiftUI view, which
  risks focus, dictation and the box's growing height. It is also not Swift of
  our own that this machine can't compile.
- The test that kept the app free of its own blur now allows `glass.ios.tsx`:
  UIKit's glass follows Reduce Transparency itself.

## It needs a new native build

A native package is new, so an over-the-air update won't reach existing builds.
`Podfile.lock` was edited by hand, with no Mac here. The new pod's checksum was
computed by a method that reproduces `ExpoSymbols`'s pinned one exactly.
`pod install --deployment` has not run; if it refuses, `native.yml` prints the
patch.

## Checked

- **Nothing in the Simulator, and there are no frames or recording of the press.**
  This was done on Linux, with no Mac reachable and no `gh` sign-in to start the
  Native workflow. No Android emulator or phone either.
- `npm run typecheck` passes.
- `expo export` bundles iOS and Android (with stand-ins for the core's wasm).
- `npm test`: 682 tests, 644 passed, 18 skipped, 20 failed. 19 are the signing
  tests (`sign.test.mjs`, `sign-proof.test.mjs`): this machine doesn't allow
  `bwrap`. The other, `duo-bars`, timed out its walk under load and passed when
  run alone.

## Still to check

In the Simulator (iOS 26 or later), with a recording:

- A press on the field, on Send and on the +: the glass grows and shimmers, then
  settles, and nothing cuts its edge. Also on a reply's card.
- The first tap puts the cursor in the box. Select, paste, the + menu, the
  thread's swipe that takes the keyboard, and VoiceOver work as before.
- Whether a touch on the words, and on the + (a SwiftUI menu inside the glass),
  moves the glass. This is the least certain part.
- Reduce Motion and Reduce Transparency.

Only a real phone can show the shimmer and the press as they feel, and
dictation. An Android phone or emulator has to show the ripple.
