# ov-1928: an error toast's Retry and Dismiss are in the accessibility tree

Base UI hides a priority `high` toast's whole box from screen readers until focus is inside it. Every toast is now
priority `low`, and an error's title is `role=alert`. `ToastBox` in `services/web/src/client/ui/overlay.tsx` has the
rules, and `KNOWN` in `stories-check.mjs` is empty.

## Heard

Orca 50.3 with Chrome 159, on Linux (recorded in b3365d291; the code hasn't changed since):

- The error is said once, from a live region Chrome reports as assertive, so it isn't queued behind other speech.
- Down in browse mode, not Tab, reaches "Retry now, button" and "Dismiss, button".
- When an info toast covers the error and then goes, the error is not said again.

## Not heard: VoiceOver and NVDA

Nobody has heard this in VoiceOver or in NVDA. The ticket doesn't need either to land. Readers differ in how they treat
an alert inside another live region, so saying it twice, or not at all, is what to listen for.

A short pass for the owner, on a Mac or a Windows machine. From `services/web`:

    node test/browser/layout-check.mjs page --part gallery --html /tmp/gallery.html

Open that one self-contained file with the reader on (VoiceOver with Safari, or NVDA with Chrome or Firefox).

1. Press "Show an error". "Lost the runner. Reconnecting…" is said once, at once.
2. Move by item (VoiceOver: VO+Right; NVDA: Down), not Tab. "Retry now" and "Dismiss" are both reached.
3. Press "Show a loading toast", then dismiss that toast. The error shows again and is not said again.

If any step differs, file it with the reader, the browser and their versions.

## Checks

`stories-check.mjs --only toast` (60 views of 5 stories, 20 in WebKit), `layout-check.mjs page` (frame, shell and
gallery), the token lint, both type checks, and the 130 unit tests that reach `overlay.tsx` pass. The gallery part holds
the markup: one alert, its box not a live region, both buttons found by role, and no alert after a covering toast goes.
The walks on real runners (`walk-join`, `walk-device`) were not run here; they find toasts by class, which didn't change.
