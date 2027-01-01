# ov-2285: the columns are the system's own

**Not finished. The Mac's columns are shown to work, and a place is kept at every width. iPhone Duo and the iPad have still not been
seen with the fix: that takes a run on each, which agents can't start.**

| Asked | Mac | iPhone Duo | iPad |
|---|---|---|---|
| The system's columns, with something in them | **Yes**, run 53054066605 | Fixed in the code. Its run is waiting | Off |
| Picture before | [Yes](shots/mac-before.png) | [Yes](shots/duo-before.png) | None |
| Picture after | [Yes](#the-mac-with-the-fix) | **None** | **None. The run hung** |
| Place kept on folding, turning and resizing | **Yes**, 1280, 760, 700 and 600 wide | Not known. Holds in Chrome | Not known. Holds in Chrome |

**The Mac's run also found a fault: Control-Command-S hid the sidebar for good.** [It is changed here](#the-sidebar-never-came-back), and no Mac has built or run that yet. The pictures below are of d2efe9e27, before it.

**Next:** someone with a GitHub login starts the Mac's and the iPad's runs, and brings their artifacts and those of the Duo's run 53053690202 here. See [The runs](#the-runs).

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

Native runs of Dec 31: 53034492277, and 53054066605 of d2efe9e27, which has the columns as they are now. They fill on all four lists and at every width.

![Before, main on the Mac, run 52953688957: the strip lies across both columns](shots/mac-before.png)

![After: Needs you with its first question open, and the Board with a ticket open](shots/mac-after.png)

![After: the list's edge dragged wider, and dragged as far shut as it goes](shots/mac-after-dragged.png)

![After: the same ticket at 760 and 700 wide, and Back to the list at 600](shots/mac-narrow.png)

![A long ticket read half-way at 1280, and at 1280 again after 760 and 700: both start at note 35](shots/mac-place.png)

| Seen in the second run's pictures | |
|---|---|
| Title bars | One to a column. The Board's search is in the list's |
| The strip | Over the list's foot alone, and as wide as the list as that is dragged |
| Selection | The opened row stays marked |
| Dragging | The list's edge moves with the mouse, and the width is kept when the app is opened again |
| Hiding the list | The system doesn't, on a Mac: dragged shut, it stops at its least width, 260 |
| A ticket's place | Kept from 1280 to 760, 700, 1280 and 600 |
| Under 760 | One column, with the strip across it and the system's Back, which goes to the list |
| The divider | The system draws no line there. Both columns have the same ground |

The run is marked failed, for nine things. One is the sidebar. Eight are the Mac's hands (ov-2306): seven failed in
main's own run 53039056040 too, and the eighth ran out of time. ov-2311, merged in here, has the causes and changes all of them.

### The sidebar never came back

| | |
|---|---|
| What happens | Control-Command-S hides the sidebar. Pressed again, it does nothing. The app then opens without it each time, and has no button for it, so Needs you, Board, Landings and Home are gone from the window |
| How sure | It is in the pictures of both runs: each pressed the key twice, and the sidebar is gone after the second |
| Why | Not proven. The system asks whoever answers `toggleSidebar:`, starting from what has the keys, and a tab's split view is on that way. Whether main has the fault too isn't known, as no run of it pressed the key |
| Now | The app has the key itself, as View, Show Sidebar or Hide Sidebar, and asks the tab bar (`MacSidebar.swift`). That takes macOS 15. The app opens from macOS 13.3, and before 15 the system's command stays, with this fault if it has it there |
| Why the walk missed it | It measured where the list starts. The system lays the list's column under the sidebar, so that is 0 either way. It now measures where the list ends |

![Before the key, and after it was pressed twice](shots/mac-sidebar.png)

**One more thing to look at.** In the run's last picture, 1280 wide after a ticket was opened at 600, the ticket's page is still faint over the list. The
search field is half drawn there too, so it looks like the system's fade caught under way. The walk now takes one more picture after a wait.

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
| Mac | The system's | Run 53054066605, [above](#the-mac-with-the-fix) |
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
| Hiding | UIKit's. The strip moves to the ticket, with a button that brings the list back | On the Mac the system never hides the list. On the Duo, no |
| Selection | The app's row | On the Mac, yes |
| One title bar per column, search in the list's | The bar Split.Host adds is hidden, as in the trial | On the Mac, yes. On the Duo in the trial |
| The strip belongs to one column | A glass capsule over the list's foot, or the ticket's while the list is hidden. With one column it is the tab bar's accessory | On the Mac, yes, with the list on show |
| Folding, turning and resizing keep everything | With one column all pages are in the list's own stack. A ticket is made again, with its typed words and its place kept | On the Mac, yes, as its window is resized. On the Duo, no |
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
| 53034492277, Mac | 9b0987652 | Failed, on the walk's mistakes |
| 53054066605, Mac | d2efe9e27 | Failed, on the sidebar, and on eight that main has. Its pictures are above |
| 53034682917, iPad | 9b0987652 | Hung |
| 53023001355, Duo | b4cc90583 | Failed to build: a scan of the packages had five seconds. Main fixed it (ov-2307), and that is merged in |
| **53053690202, Duo** | efb9bee0e | **Waiting** behind main's for a Mac, still at 01:46 UTC on Jan 1. The Duo's columns have not changed since that commit |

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
| The Mac's sidebar hidden, and back again | `mac`, `columns-*-the-sidebar-*.png` and `wrong.txt`. The run fails if it doesn't come back |
| The ticket's page gone from the list at the end | `mac`, `columns-*-1280-wide-and-left-alone.png`, by eye |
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

- The native tests on this commit, with a Swift compiler: 864 pass, 4 are skipped and 19 fail, in `sign.test.mjs` and `sign-proof.test.mjs`, where this machine refuses `bwrap`.
- The tests that need a Swift compiler were run, with Swift 6.1 on Linux. They pass, and try the iPhone's and Duo's walk on a stand-in.
- The Mac run's walk is tried on a stand-in for the app. On a good one every step passes. One where a person would be stuck fails by name for each, and a sidebar that stays hidden is one of them.
- **No Apple compiler has built `MacSidebar.swift` or the change to `Keys.swift`.** As first committed (95f0026a0) they could not have been built: the tab bar's
  `sidebar` came with Mac Catalyst 18, the app is built for 16.4, and nothing asked which it was on. The check here compiled as Linux, where Swift doesn't look at that.
- `mac-swift.test.mjs` now compiles both as far as their types for Mac Catalyst 16.4, on Linux, against stand-ins that say which version each name came with.
  It refuses 95f0026a0's, by both names, and passes these. The stand-ins are ours, so only the Mac's run shows that Apple's names and types are the same.
- `nav-walk.mjs` on the merged tree, all 11 sizes: all 1173 actions on our columns, and all 1216 on the stand-in for the system's, are where the model says.
  With five of these walks at once, taps timed out on this machine. The numbers are of two at a time.
- The guard on memory is tried on a stand-in: a process that says it has 3000 MB is ended and named, and the pictures before it are kept.
- The types check passes, and so does `duo-shots.mjs`. `slide-walk.mjs` and `split-walk.mjs` were not run again.
