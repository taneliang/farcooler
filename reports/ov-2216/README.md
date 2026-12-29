# ov-2216: open, iPhone Duo keeps the list beside what you opened

**Nothing here has run on a Mac, a Simulator or an iPhone Duo.** The new Swift
file has not been compiled. The pictures are the app's own React Native tree in
Chromium, on stand-in data, at the Duo's sizes. The bars in them are the web
export's: on a Duo the system draws its own, in its column at the side. The fold
in them is made up, 20 points wide at the middle; the app asks iOS for the real one.

| Acceptance item | State |
|---|---|
| Needs you, the Board and Landings keep their list in one column, and show what was opened in the other. With nothing opened it is the orchestrator, one tap away from anywhere | Done |
| Folding and opening keep the item, the place in the list and typed words | Done, shown in Chromium. Two small gaps are below |
| Nothing lies on the fold, by the system's own reserved area | Done on its side, and half folded either way. **Open flat and upright, rows do cross it** (below) |
| iPads and Android tablets of the same width get the same; phones and a folded Duo look as before | Done |
| Before and after, light and dark, and what we still don't use | This page |

## Before and after

Open, upright (669 × 951):

![Needs you](shots/upright-needs-light.png)
![Board](shots/upright-board-light.png)
![Landings](shots/upright-landings-light.png)
![Needs you, dark](shots/upright-needs-dark.png)
![Board, dark](shots/upright-board-dark.png)
![Landings, dark](shots/upright-landings-dark.png)

Open, on its side (951 × 669):

![Needs you](shots/side-needs-light.png)
![Board](shots/side-board-light.png)
![Landings](shots/side-landings-light.png)
![Needs you, dark](shots/side-needs-dark.png)
![Board, dark](shots/side-board-dark.png)
![Landings, dark](shots/side-landings-dark.png)

Half folded:

![Upright](shots/half-folded-upright.png)
![On its side](shots/half-folded-side.png)

Folded, after opening something on the open display. Back leads to the list:

![Folded](shots/folded-after-open.png)

An Android tablet, 744 wide:

![Tablet](shots/tablet-android.png)

## How it works

| Window | What shows |
|---|---|
| 620 to 999 wide, and taller than 479 (from 744 tall under 744 wide) | Two columns: the list, and what was opened or the orchestrator |
| 1000 and wider | As before: a whole page, and the orchestrator docked beside it |
| A phone, a folded Duo, half of Split View | As before: one page |

- Each tab is still one stack of pages. With two columns, that stack is drawn as
  two of the system's: the list, and everything over it. So folding changes no
  page, and Back, links and notifications work as they did.
- On its side, the columns part exactly at the fold, flat or not, so nothing moves
  as the display folds.
- Half folded and upright, what you opened is over the fold, and the list is under
  it with the tabs.
- If the orchestrator is on show as the display opens, it stays, in the second
  column. A ticket left open on the tab before it closes, since only one of them
  fits there. The app's link to the orchestrator closes what is open there too.
- An answered question makes way for the next one, as in the list on a phone.
- A question or landing opened in its list while folded moves beside it when the
  display opens.

## Choices

- **Our own two columns, not `UISplitViewController`.** The ticket prefers Apple's.
  React Native has it only as `SplitHost`, which react-native-screens marks
  experimental. By its source, it puts a second navigation bar over ours, folds its
  columns without telling the app which page is showing, and would wrap every phone
  too. It does nothing for Android tablets. Each column here is still the system's
  own navigation controller, with its own bars.
- **iPads get this too, up to 999 wide.** An iPad mini upright used to have the
  docked orchestrator beside every page. Now the orchestrator is there until you
  open something.
- **The conversation shows questions whole beside Needs you**, since the list there
  has them all closed.

## Not covered

- **Open flat and upright, the fold runs across both columns, and rows cross it.**
  iOS calls that region inactive when the display is flat, meaning content may
  cross. A list that scrolls can't avoid it without a permanent gap. Once the
  display starts to fold, the region is active and the columns stack clear of it.
- What was opened is drawn again as the display folds, so how far it was scrolled is
  lost. So is an open sheet, though not the words typed in it.
- Turning an iPad between two columns and a docked pane, on Needs you, can move the
  conversation if a question was at its top. The same already happened between tabs.
- Android has no fold here: Jetpack WindowManager's fold isn't read yet, so an open
  Android foldable parts its columns by width alone.

To look at first on a real Duo: that the columns part at the fold, that folding with
something open keeps it, and that Orchestrator is in the bar beside a list.

## What the system gives that we still don't use

| What | What it would give us |
|---|---|
| `UISplitViewController` | Its own resizing, keyboard focus between columns, and collapse |
| `UIArrangementViewController` (`ArrangementView`) | The system's own parting of two views at the fold |
| The tab bar as a sidebar on the open display | More than five places to go, with no Home in between |
| The hinge's angle | Layouts for a display propped up, past folded or flat |
| Bar item priorities, groups and the overflow menu | The system chooses which buttons stay in the Duo's side bar |
| Camera (occlusion) regions | Only bars avoid the camera now, through the safe area |
| More than one window, and the outer display as a second one | Two tickets at once |
| Drag and drop between columns | A ticket dropped into the conversation |

## Checks

    cd services/native
    npx expo export --platform web --output-dir DIR
    node scripts/duo-shots.mjs DIR --out SHOTS                  this page's pictures and checks
    node scripts/duo-shots.mjs DIR --out SHOTS --look android

- `duo-shots.mjs` (new) fails if a control or line of text is on the fold or under
  the system's column, or if folding loses the item, its header's title and menu, the
  list's place or typed words.
  It doesn't check the flat, upright fold. It passes in both looks.
- `shell-shots.mjs` passes in both looks. On main its ticket pages failed on a
  diff's long lines, which have scrolled sideways since ov-2194; it now allows them.
- The app's tests, its typecheck, and the web client's Glacier tests and typecheck pass.
  `sign.test.mjs` and `sign-proof.test.mjs` can't run on this machine, which refuses
  `bwrap` its namespaces; nothing here touches signing.
