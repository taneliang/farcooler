# ov-2228: iPhone Duo open, fixed from the owner's screenshot

**Nothing here has run on a Mac, a Simulator or an iPhone Duo.** The pictures are the
app's own React Native tree in Chromium, on stand-in data, at the Duo's sizes, with
main on the left and this change on the right. The web export draws its tabs at the left
or the foot, and small titles everywhere. On a Duo the system draws both, so faults 1
and 2 don't show in the "before" pictures as they did in the owner's.

| Acceptance item | What changed |
|---|---|
| Empty states are centered in their column, icon and words on one axis | iOS draws the icon as a view, which `textAlign` doesn't move, so the box now centers it. iOS also gave the list the whole window's side inset, which put it 84 points off; each column now leaves only the side it reaches |
| Both titles share one style, baseline and top edge, on every tab | Large titles are off with two columns, and the orchestrator's title is now the system's own header, like the list's |
| The conversation's margins are equal and no wider than the list's | Open flat, the columns meet on the fold's middle. All 40 points of it were on the conversation's one side. Both margins are now 16, the list's own |
| Nothing is cut through a line above the message box | The conversation fades over its last 20 points at each end, and rests clear of the fade. A ticket's Activity does too |
| With nothing waiting, one line, the agents at work and the latest landings | New: `src/screens/Meanwhile.tsx`. Up to five landings, each opened beside the list. Folded and on phones it is the plain empty state |

Found while retaking the pictures on the newer main, and fixed here: a window that changed
size and changed back before it was laid out left the conversation the whole window's height,
with its message box under the tabs. Main had it too. `duo-shots.mjs` now fails for it.

## On its side, as in the screenshot (951 x 669)

Needs you, nothing waiting:

![Needs you, nothing waiting, light](shots/side-quiet-light.png)
![Needs you, nothing waiting, dark](shots/side-quiet-dark.png)

Needs you:

![Needs you, light](shots/side-needs-light.png)
![Needs you, dark](shots/side-needs-dark.png)

Board:

![Board, light](shots/side-board-light.png)
![Board, dark](shots/side-board-dark.png)

Landings:

![Landings, light](shots/side-landings-light.png)
![Landings, dark](shots/side-landings-dark.png)

Home:

![Home, light](shots/side-home-light.png)
![Home, dark](shots/side-home-dark.png)

## Upright (669 x 951)

Needs you, nothing waiting:

![Needs you, nothing waiting, light](shots/upright-quiet-light.png)
![Needs you, nothing waiting, dark](shots/upright-quiet-dark.png)

Needs you:

![Needs you, light](shots/upright-needs-light.png)
![Needs you, dark](shots/upright-needs-dark.png)

Board:

![Board, light](shots/upright-board-light.png)
![Board, dark](shots/upright-board-dark.png)

Landings:

![Landings, light](shots/upright-landings-light.png)
![Landings, dark](shots/upright-landings-dark.png)

Home:

![Home, light](shots/upright-home-light.png)
![Home, dark](shots/upright-home-dark.png)

An empty Board, open, and Needs you with nothing waiting, folded (this change only):

![Empty Board](shots/side-board-empty.png)
![Folded](shots/folded-quiet-light.png)

## Choices

- **Small titles in both columns, not large ones.** The second column often holds a
  ticket or a landing, whose title is small everywhere else.
- **A fade, not text running under the message box's glass.** The box isn't laid over
  the conversation here, so this is the smaller change with the same effect.
- **Half folded, the whole fold is still kept clear**, so the columns move apart by its
  width as the display starts to fold.
- Only landings that landed are listed. One in the gate, waiting or failed is in Landings.

## Look at first on a real Duo

That both titles are level, that the conversation starts right under its title on every
tab, and that the empty states are centered.

## Checks

- `duo-shots.mjs` passes in both looks. It now also fails for titles that differ or are
  covered, unequal margins, an empty state off its middle, and a missing fade. The check
  for covered titles was added after a picture showed the conversation over its title on
  the Board and Landings, upright: a tab behind the front one had reported no header.
- `shell-shots.mjs` and `every-screen.mjs` pass in both looks, as do the typecheck and
  the web client's `glacier-shell` tests. `shell-shots.mjs`'s "turning the window" check
  can fail on a busy machine: it did once here, and once in five runs on main's build.
- The app's tests pass but for the 19 in `sign.test.mjs` and `sign-proof.test.mjs`, which
  need `bwrap` and can't run on this machine.
