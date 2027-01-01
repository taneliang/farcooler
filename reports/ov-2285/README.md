# ov-2285: the columns are the system's own

**Not finished. The fix works on a Mac: the columns are the system's, and they are full. iPhone Duo and the iPad have still not been seen with it.**

| Asked | Mac | iPhone Duo | iPad |
|---|---|---|---|
| The system's columns, with something in them | **Yes**, run 53034492277 | Fixed in the code. Its run is queued | Off |
| Picture before | [Yes](shots/mac-before.png) | [Yes](shots/duo-before.png) | None |
| Picture after | [Yes](#the-mac-with-the-fix) | **None** | **None. The run hung** |
| Place kept on folding, turning and resizing | **Not known:** the run's own mistake stopped it | Not known. Holds in Chrome | Not known. Holds in Chrome |

**Next:** the Duo's run 53053690202, then the Mac's and the iPad's again. See [The runs](#the-runs).

## What the first run of this code showed

Native run 53007262125, Dec 31, at d0f75182b, on iPhone Duo's Simulator. The Swift compiles in Xcode, and the app builds and
opens. **But the Board is an empty white page, open and folded:** no list, no ticket, no title bar.

![Run 53007262125: the app open and then folded, with nothing in its columns](shots/duo-empty.png)

| Found | Cause | Now |
|---|---|---|
| The columns are empty | react-native-screens gives a split view its columns only if it is in a window as React Native's changes end. A tab's page comes into the window after that, so the split view was made with none and nothing gave it any. ov-2274's trial was round the whole window, so it never met this | `SplitSeat`, a view beside the split view, gives it the columns once it is in the window (`SplitColumn.swift`) |
| The run passed all the same | Each step that found nothing said "not taken", and that failed nothing | The app's walk fails for each of them, but for a list that no swipe hides |
| "The Simulator is not open-side", though it was | XCTest kept the app's box at 669 wide while the window was 951 | The walk goes by the box that the app draws |
| **"The Duo's divider doesn't drag" isn't known** | This run's drags went by that wrong box, at 0.48 of the width where the edge is at 0.34. ov-2274's walk measured the same way | To be tried again. Don't decide anything on it yet |

**The Mac was empty too**, in run 53007262256 of the same commit, at every width from 600 to 1920. Only the app's own sidebar and strip were drawn, and the run failed at
its pictures' step. The Mac app has its columns in tabs as the Duo does, so it is the same fault.

![Run 53007262256: the Mac app 1280 and 700 wide, with nothing in its columns](shots/mac-empty.png)

**The second half, found in review.** The library also applies the columns' widths, the display mode and the split behavior only as
React Native's changes end. b4cc90583 filled the columns and left those, so a tab in which nothing changed later would have opened with
UIKit's own. `SplitSeat` now has the library do its whole end-of-changes step, which is the columns first and then these.

The cause is read from the library's code and fits all of these runs and ov-2274's. The fix was first shown in Chrome, where the stand-in
for the split view has the same fault: without `SplitSeat` the walk fails at its first step. The Mac's run, next, shows it on an Apple system.

## The Mac, with the fix

Native run 53034492277, Dec 31, of 9b0987652: the app builds in Xcode and its columns fill, on all four lists and at every width.

![Before, main on the Mac, run 52953688957: the strip lies across both columns](shots/mac-before.png)

![After: Needs you with its first question open, and the Board with a ticket open](shots/mac-after.png)

![After: the list dragged wider with the sidebar hidden, and the same window at 760](shots/mac-after-dragged.png)

The menu in the second picture is the run's mistake, below.

| Seen in its pictures | |
|---|---|
| Title bars | One to a column. The Board's search is in the list's |
| The strip | Over the list's foot alone, and as wide as the list as that is dragged |
| Selection | The opened row stays marked |
| Dragging | The edge took the mouse 16 points past a row, where the column ends. The rows went from 288 to 347 points wide, and were so when the app was opened again |
| The divider | The system draws no line there. Both columns have the same ground |
| Control-Command-S | Hides the sidebar, as `docs/mac-app.md` has it, and not the list |
| Under 760 | One column at 700 and 600, with the strip across it |

**The run is marked failed, and most of that was its own mistakes**, now fixed. No run has tried the fixes yet.

| What went wrong | Why | Now |
|---|---|---|
| Later clicks opened a row's menu and no ticket, so **a ticket's place, Back and the ticket under 760 were not tried** | The tool's Control-Command-S left Control down for the clicks after it | Each event says its own modifiers, and the key lets them go |
| The edge was said not to move | The first tries took the list's scroll bar and scrolled away the row it was measured by | It is tried from the column's end and measured by the column |
| The hidden list was looked for and wasn't hidden | The walk took the sidebar's key for the list's | The key has to hide the sidebar and bring it back. Then the list is dragged shut. If that hides it, there must be a strip and a way back |
| The Board narrowed to 600 had its Active, Backlog and Done under the search | A list at rest was moved as the window changed. Main fixed it (ov-2305) | Merged in |
| Two native parts were refused as "Failure error 1", which fails the run | The Keychain's reason was lost on the way to the app, since ov-2264 | The reason is given, and is the one that an unsigned app must get |

The run's own list of failures is only in its log, for someone signed in, so these causes are worked out from its pictures and the code. The next run shows whether they are right.
That list is now kept with the pictures (`wrong.txt`).

## The iPad stays off, and has no picture

Its run 53034682917, of the same commit, built the app and then hung GitHub's Mac in the first walk. The job was cut off at 45 minutes and kept nothing.
ov-2274's iPad run went the same way, and in both the first walk was on the system's columns. That fits two causes, and nothing here
tells them apart: the split view takes all the memory on an iPad, or that Mac can't hold an iPad's Simulator.

The next run will tell. It walks the iPad on our own columns first and keeps those pictures, which are also the "before". Then it asks for the
system's. The app and its test are held to 2500 MB: past that the run ends them and says which it was, and at which step.

If the `system` walk passes and its pictures look right, turn it on by changing `isPad ? systemColumns` to `isPad` in `src/screens/split.ts`,
with the test that keeps every iPad off. If not, its picture is the reason to give here.

## The Duo's picture before

![Before, main on the Duo, Dec 30: open with a ticket, and folded](shots/duo-before.png)

How a place is kept: a ticket's Activity goes by the row at its top, and its Brief, a question and a landing by the paragraph
there. It also holds where the page isn't made again: an iPad turned, or a Mac's window resized.

## What changed after the first review

- **The iPad is off.** ov-2274's iPad run (52969006831) saved no picture, so nothing showed that the split view works there.
  Its files say that GitHub's Mac was overloaded by its second walk (load 648 on 3 cores), which stopped before it had a Simulator. Taking `isPad` out wasn't enough: an iPad's screen is as square as the Duo's, so it would have
  been taken for one. A test now has every iPad size, both ways up.
- **Hiding the list no longer hides the way to the chat.** The strip moves to the foot of the ticket while the list is
  hidden, and goes back with it. The "Show the list" button is there too.
- **The iPad's strip is under its list**, and not across both columns as it was. That is our own card, as before iOS 26.
- **The strip is tried where it really is.** The Chrome stand-in moved it out of the way before. Now it lies over the list, whose
  last row ends above it, and over the foot of the ticket, whose message box does too.
- **The Mac and Duo runs do what a person would**, and fail where one would be stuck.

## Which devices

| Device | Columns | Why |
|---|---|---|
| iPhone Duo | The system's | Run 52968823091 showed it: one title bar per column with the search in the list's, one divider, and folding and opening kept the ticket |
| Mac | The system's | Run 53034492277, [above](#the-mac-with-the-fix) |
| iPad | Ours | Never seen to work. **There is no picture to give as the reason:** [both runs hung](#the-ipad-stays-off-and-has-no-picture) |
| Duo half folded like a laptop | Ours | One page is over the other there, and a split view only has columns side by side. The strip is over the list's foot, [as measured in Chrome](#half-folded-like-a-laptop). Not tried on a Duo |
| Other iPhones | One column | They never have room for two. Not tried |
| iOS before 26, Android, the web | Ours | Not tried on the first. The others have no such part |

![The trial on the Duo, open: the system's columns, with our bars](shots/trial-duo-open.png)

![The trial on the Duo, folded with the ticket open](shots/trial-duo-folded.png)

These are the trial's pictures, not this code's. The white band at the list's foot is the strip gone flat, which is changed here. The
Mac's are in [ov-2274's report](../ov-2274/README.md).

## Where each item stands

| Asked | How | Seen on an Apple system? |
|---|---|---|
| Edges, divider, dragging | UIKit's. A list opens at up to 320 and drags from 260 to 480 | On the Mac, yes. On the Duo it isn't known, as above. If none of the five points moves it, the owner has to say whether that will do |
| Hiding | UIKit's. The strip moves to the ticket, with a button that brings the list back | No |
| Selection | The app's row | On the Mac, yes |
| One title bar per column, search in the list's | The bar Split.Host adds is hidden, as in the trial | On the Mac, yes. On the Duo in the trial |
| The strip belongs to one column | A glass capsule over the list's foot, or the ticket's while the list is hidden. With one column it is the tab bar's accessory | On the Mac, yes, with the list on show |
| Folding, turning and resizing keep everything | With one column all pages are in the list's own stack. A ticket is made again, with its typed words and its place kept | No. In Chrome only |
| Pictures before and after | Above | The Mac's are done |

## Half folded like a laptop

The second review feared that the strip lies there over the upper half's list, with nothing to keep that list's last rows clear. The list is the
**lower** half: the two boxes are drawn from the bottom up (`column-reverse`). So the column's foot, which is told to stay clear, is the list's own.
The layout stays as it was. Measured in Chrome at 669 × 951, with the fold from 455.5 to 495.5:

| Part | From | To |
|---|---|---|
| The ticket | 0 | 455.5, the fold. Its message box ends at 447.5 |
| The list | 495.5 | 873, our tab bar in Chrome |
| The strip | 817 | 865, over the list's foot. The last row ends above it |

![Half folded in Chrome: the ticket over the fold, and the list with its strip under it](shots/half-folded-chrome.png)

`nav-walk.mjs` now measures this, and fails with the two boxes swapped. Chrome has no glass, so the rows show through the strip here. The stand-in for UIKit
had also kept the strip's room free in the ticket. UIKit's safe area reaches only what is at the column's foot, so the stand-in no longer does.

## The runs

| Run | Of | Now |
|---|---|---|
| 53034492277, Mac | 9b0987652 | Failed, on the walk's mistakes. Its pictures are above |
| 53034682917, iPad | 9b0987652 | Hung |
| 53023001355, Duo | b4cc90583 | Failed to build: a scan of the packages had five seconds. Main fixed it (ov-2307), and that is merged in |
| **53053690202, Duo** | efb9bee0e | **Queued**, behind two of main's |

Agents have no GitHub login, so someone has to start the other two:

```
gh workflow run native.yml --ref ov-2285-system-split -f mac=true
gh workflow run native.yml --ref ov-2285-system-split -f split_view=ipad-13
```

Then the next round needs their artifacts on this machine: `mac`, `split-duo-app`, `split-ipad-13-app` and `split-ipad-13-system`. They are kept when a run
fails too, and a run's failures now show on its public page.

| To check | Where it is |
|---|---|
| The Duo's columns have something in them, the list 320 wide or less beside the ticket, one title bar each | `split-duo-app`, by eye. The run fails if they are empty |
| The Duo folded, opened, swiped and dragged, and a ticket's place kept | The same. It fails if the place is lost |
| The Duo's strip with the list hidden | The same. It says "not taken" if no swipe hid the list |
| The Mac's ticket, Back and place at 760, 700 and 600 wide | `mac`, `columns-*.png` and `wrong.txt` |
| Whether a Mac's list can be hidden at all | The same, "dragged shut" in the log. If the system won't hide it, the owner has to say whether that will do |
| The iPad, on ours and on the system's | `split-ipad-13-app` and `split-ipad-13-system` |

## Choices I made

- **A split view in each tab, of two columns.** The trial had one for the whole window. This way the system's tab bar, the
  chat over everything and the model stay as they are.
- **We say how many columns there are, and UIKit follows.** `SplitColumn.swift` tells the split view it is compact exactly when
  the app wants one column. Two rows of the table above rest on this, and only a run can show it.
- **The strip moves, rather than a chat button in the ticket's bar.** It keeps Ask, the drag and the orchestrator's last words.
- **`SplitSeat` calls two methods of the library's by name.** The other way was to patch the library, which
  every install would have to repeat. A test fails if a new version hasn't those names. The library's own fix would end the need.
- **ov-2274 advised against this on the Mac.** It called it close and the owner's to choose, and this ticket asks for it.

It costs a new native build, and `react-native-screens` compiled with its experimental parts in every iOS build (`split-plugin.js`).

## The Mac's pins

`mac/Podfile.lock` has two new checksums, the Podfile's and RNScreens'. `mac/pods.json` stays: it is of the pods that are downloaded, and
react-native-screens is in npm's packages.

They come from CocoaPods 1.17.0 on Linux, resolving the Mac's Podfile as `pod install` does and stopping before it installs a pod. `xcodebuild` and `xcrun`
were stand-ins.

| Resolved | Against the committed lock |
|---|---|
| The Mac's | Those two lines differ, and no other |
| The Mac's without `split-plugin.js`'s line | The same as main's, every line |
| The iPhone's | Both of its new checksums are the same. Eight lines differ, on where four of Expo's pods are read from, and they differ in the same way for main's |

`pod install` itself has not run with them on a Mac. `scripts/mac.sh build` does that first, and stops if a pin is wrong. `mac.test.mjs` now
fails on Linux when either app's lock is of another Podfile, and does with the old pin. It can't tell for a podspec, which takes CocoaPods.

## Checks here

- The native tests on the merged tree: 825 pass, 11 are skipped and 19 fail, in `sign.test.mjs` and `sign-proof.test.mjs`, where this machine refuses `bwrap`.
- The Mac run's walk is tried on a stand-in for the app. On a good one every step passes. One where a person would be stuck fails by name for each.
- **Nothing has compiled the Swift changed since the Mac's run:** the mouse tool's modifiers, and the Keychain's reason. I found no Swift compiler on this machine.
- `nav-walk.mjs` on the merged tree, all 11 sizes: all 1173 actions on our columns, and all 1216 on the stand-in for the system's, are where the model says.
  With five of these walks at once, taps timed out on this machine. The numbers are of two at a time.
- The guard on memory is tried on a stand-in: a process that says it has 3000 MB is ended and named, and the pictures before it are kept.
- The types check passes. `duo-shots.mjs`, `slide-walk.mjs` and `split-walk.mjs` were not run again.
