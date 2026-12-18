# ov-1909: mobile web: no zoom, no huge text, a quiet reconnect, an aligned sidebar

## What was wrong

| You saw | Cause | Fix |
| --- | --- | --- |
| A field zooms the page | iOS zooms to a focused field under 16 px; the composer and others were 13 px | Every field is 16 px on touch. Pinch zoom is untouched |
| One line drawn huge | iOS Safari's text autosizing. The line is a plain paragraph in the transcript, so Markdown never made it a heading; in your screenshot it is about 1.46 times body size and not bold | `text-size-adjust: 100%` |
| A big banner on every reopen | The notice showed for every state that wasn't connected, including ones that fix themselves | The notice only shows when it has a button to tap. Otherwise a small spinner |
| A crooked sidebar | On touch, nav rows were 44 px and agent rows 28. Search sat off the rail's centre. Three different right edges | One row height, one icon column, one right edge |

The huge-text cause can't be reproduced here: neither Chromium nor desktop WebKit autosizes. The check holds the
setting and the real line's size. Please look on the phone after a deploy.

## Where the spinner is

The phone's top bar beside Search, the sidebar's foot on a tablet or desktop, and the tab bar on a phone's ticket. Its
label for a screen reader or a pointer is the core's "Reconnecting to …". Needs you also keeps its list while the page
reconnects by itself. A cold start (the app was killed, not suspended) still shows the full "Connecting" page, since there
is nothing to draw yet.

## Checks

- `layout-check.mjs page --part frame`: sidebar grid at 1280, the 1100 rail, and touch at 834, 1194 and 1366; field
  sizes and the real line at 390; the spinner's places. The grid check failed at all five sizes before the fix.
- `walk-reconnect.mjs daemon --part sleep`: every case fails if a notice with nothing to tap is ever shown.
- `reconnect.test.ts` and `glacier-pane.test.ts` (the real line parses as one paragraph).
- All passed: `npm test`; `shared-core-lint.py` and `copy-lint.py`; `layout-check.mjs page`; the page, daemon, dist,
  runner and three-browser engines stages of the walks. The walk ticket's `engine` stage was not run.
- The final proof is that run. No `cargo mutants` proof: no Rust file changed, and no test was moved or deleted.

## Not done

Nothing was added specifically for an unfolded iPhone Duo. At the width in your screenshot it gets the phone layout,
which these fixes cover. A two-column layout at that width would be its own ticket.

## Screenshots

In `shots/`, `before-*` and `after-*`, from the frame harness with ov-1751's content.

| | Before | After |
| --- | --- | --- |
| 1280, light | ![](shots/before-1280-light.png) | ![](shots/after-1280-light.png) |
| 1280, dark | ![](shots/before-1280-dark.png) | ![](shots/after-1280-dark.png) |
| Tablet rail, 1100 | ![](shots/before-1100-light.png) | ![](shots/after-1100-light.png) |
| Tablet sidebar, light | ![](shots/before-tablet-1194-sidebar-light.png) | ![](shots/after-tablet-1194-sidebar-light.png) |
| Tablet sidebar, dark | ![](shots/before-tablet-1194-sidebar-dark.png) | ![](shots/after-tablet-1194-sidebar-dark.png) |
| Tablet, 834 dark | ![](shots/before-tablet-834-dark.png) | ![](shots/after-tablet-834-dark.png) |
| Phone, light | ![](shots/before-phone-light.png) | ![](shots/after-phone-light.png) |
| Phone, dark | ![](shots/before-phone-dark.png) | ![](shots/after-phone-dark.png) |

Reconnecting: [phone light](shots/after-reconnecting-phone-light.png), [phone dark](shots/after-reconnecting-phone-dark.png),
[1280 light](shots/after-reconnecting-1280-light.png), [1280 dark](shots/after-reconnecting-1280-dark.png).
