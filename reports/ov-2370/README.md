# ov-2370: Workspaces beside the chat is Apple's split view

**The code is done and passes in Chrome, on a stand-in for the split view. No Mac or iPhone Duo has run it yet, so nothing here shows how it looks or
moves on one, or that its iOS code compiles in Xcode. Those two runs are the manager's to start, before it lands. See [the runs](#the-runs).**

| Asked | Now |
|---|---|
| 1. On the open Duo and the Mac, Workspaces and the chat are the system's two columns | Written. Not yet seen on either |
| 1. The system's own way to hide Workspaces and bring it back | Hide: its sidebar button over Workspaces, a swipe on the Duo, ⌃⌘S on the Mac. Back: the swipe, ⌃⌘S, or the arrow in the chat's head. Our full screen button is gone there |
| 2. Folding, opening and switching workspace keep the chat's words, place and what is typed | In Chrome, on the stand-in and on our own columns. The Duo and Mac walks now check it too |
| 3. The ways out of ov-2366 | They hold, and `ways.test.mjs` passes. The hidden list is added to it |
| 4. The chat over the lists, Android, the web and the iPad | They keep the code they had, moved to `OwnFront` in `front.tsx`. The chat over the lists on the Mac and the Duo is now in the split view's second column, and looks the same in Chrome |
| 5. The hidden list is the model's | The model keeps it for each tab, as the system tells it. Two new screens, `item` and `itemBeside`, are what is opened with its list hidden, and `WAYS` has the button that shows the list on both: without it the app doesn't compile |
| 5. The drawing reads only `screenOf` | `chat`, `over`, `aside`, `front` and `listing` are gone from what `place.ts` gives. `ways.ts` says what each screen draws |

## How it works

- `wiring/split-front.tsx` has the split view. Workspaces is its first column and the chat its second. Each is made once, and only UIKit moves them.
- The app still says which of the two shows, and how many columns there are. What the person does with the system's button, swipe or key is told to the
  app a moment later (0.7 s). If UIKit hides a column by itself, as while the display folds, it is put back.
- Folded, the chat is over Workspaces in the system's own stack, and goes back by the system's swipe.
- It has a view controller of its own round it. Without one, telling it how many columns there are would tell the tabs under it too.

## The hidden list

- It is kept by tab, for every workspace, as the system has one split view for each tab. A fold keeps it, and a new start of the app shows every list.
- Folded like a laptop the two are one over the other and nothing can be hidden, so the model is told of that too.
- From the chat or Workspaces a hidden list is one press more than its tab: the way to the lists leads to them as they were left. So it is at most
  three presses, and everything else is two, as before.
- One thing beside `screen` is still asked of the model: whether the button for the chat's own column would do anything (`takesBeside`). It would
  not while you have gone back to Workspaces. That is about a press, and not about what shows.
- Workspaces with no workspace open still has "Nothing opened" beside it where there are two columns. `frontOf` in `ways.ts` is the one place that says so.

## Choices

| Choice | Why |
|---|---|
| The arrow in the chat's head stays, to bring Workspaces back | The system's button moves to the chat's own bar once Workspaces is hidden, and that bar would cover the chat's head. ov-2366 also counts on the arrow |
| Our full screen button stays on a Duo folded like a laptop | The two are then one over the other, which a split view can't do |
| ⌃⌘S is for Workspaces while it is beside the chat, or hidden from there | It is the sidebar on show. Elsewhere the key is the navigation's, as before |
| Over the lists, the chat has no swipe or key to Workspaces | They would take the chat from over the lists. Its arrow leads there, as before |
| An app build from before this keeps our columns | An update brings it new JavaScript, but not the iOS code this needs |

## Found in review, and fixed

| Fault | Fix | What holds it |
|---|---|---|
| ⌃⌘S moved the sidebar under the chat, and not Workspaces: at launch, and after the window was narrowed and widened. Both columns set who has the key, and the second took it from the first | Only the first column says it (`SplitColumn.swift`, `MacSidebar.swift`) | `mac-chain.test.mjs` runs both files with two columns, on a stand-in for UIKit, and sees the fault in the code as it was. `split-front.test.mjs`. The Mac walk presses the key again after 700 wide |
| With the chat over the lists, a swipe from the edge or ⌃⌘S would have dropped it and gone to Workspaces | Both are there only on the model's `both` and `full` (`hidesSpaces` in `ways.ts`). If UIKit shows Workspaces there by itself, it is hidden again | `split-front.test.mjs`, on every screen. The Chrome walk, each time it opens that chat. The Mac and Duo walks try the key and the swipe there |

## Not known until the runs

- Whether the system's button shows over Workspaces, and what it is called. The walks look for five names, and say which buttons there are if none is right.
- Whether a swipe from the edge brings a hidden Workspaces back on the open Duo. The walk says so, and doesn't fail over it, as the arrow does it too.
- Whether the chat's head clears the system's bar and the fold.

## The runs

From a temporary branch with this commit:

```
gh workflow run native.yml --ref <branch> -f mac=true
gh workflow run native.yml --ref <branch> -f split_view=duo
```

| Run | What is new in it |
|---|---|
| Mac | `front-<n>-<step>.png`: hidden and brought back by the key, by the system's button and by the arrow, at 1280 and 700 wide, with words typed and the chat part-way; the key again after 700 wide; and the key with the chat over the lists, at 900 (`scripts/mac-front.mjs`) |
| Duo | The last 9 pictures of `split-duo-app-*`: the chat over the lists after a swipe from the edge, then beside the chat, hidden, brought back, folded, swiped back to Workspaces, opened (`testSplitView`) |

## Checks

On the code as it is here, over main at `5f4e20fb2`:

| | Result |
|---|---|
| The app's Node tests, with Swift 6.4.4 for Linux, so the Swift ones too | 1002 pass, 4 skipped. The 19 that fail are all in the 2 files about signing an update (`sign`, `sign-proof`), as `bwrap` may not start where this was written. This changes nothing they use |
| `ways.test.mjs` | Passes, with the hidden list added to its walk. Every old way out is as it was |
| Every walk in Chrome, on the stand-in for the split view | 221 of 222. The other is a time, below |
| The same on our own columns, for the web, the iPad and Android | 221 of 222. The other is a time, below |
| Ten switches of workspace, each under 100 ms | One size failed on each build, a different one each time, with the computer's load at about 30 from other work too. Each passed when run again, still under that load, within its three tries |
| Types, in the app | No errors |

`SplitColumn.swift` and `MacSidebar.swift` were compiled and run on a stand-in for UIKit. Xcode hasn't compiled them.
