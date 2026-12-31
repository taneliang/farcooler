# What the Mac's first pictures showed (ov-2280)

The first pictures are from CI run 52898075862 (main 20e0c2d3b). **Nothing below has been seen on a Mac.**
There is none here, so the next `mac` run of native.yml is the first proof.

| Fault | Cause | Change |
| --- | --- | --- |
| `alone` never answered | It did: refused, `ASAuthorizationError 1004`, as an unsigned app must be. The page ran its checks twice, and the run stopped once it had as many notes as there are parts. | The run waits for each part by name. |
| Drawn as an iPad at 77% | No device family 6. | The Mac's build has `TARGETED_DEVICE_FAMILY = "1,2,6"`, and type and controls of the Mac's sizes (`theme-apple.ts`, `mac`). |
| "Far Cooler Test" over "Board" | The title bar drew the app's name. | The window is named for the list, and the title bar draws no name. |
| "Needs you" over the rows at 900 | React Native's scroll value is 0 until the list says it scrolled. At rest under the header the offset is minus its height, so the first head was drawn that far down. | The header's height is counted only once the list has said where it is. |
| Most of 1920 empty | Nothing said what the empty side was for. | It says what to choose. Needs you already opens its first question. |

The empty side could have opened the first row instead, as Needs you does. That is a change to the navigation every
platform shares (`select/navigation.ts`), so this takes the words.

## What the next run must show

The run now fails where the app isn't in the Mac's idiom, a window isn't named for its list, or a list has no strip
under it. The strip is the system's bar accessory, which may not be drawn in the Mac's idiom. If the strip check
fails, the fix is to draw our own strip on a Mac (`ACCESSORY` in `wiring/strip.tsx`).

Look at the pictures for:

- the header and the sidebar in the Mac's idiom, which may put a page's title or its buttons in the window's toolbar;
- icons and padding, which keep their sizes in points and so are larger beside the text than before;
- the web pages (terminal, changes), whose CSS sizes are also larger than at 77%.
