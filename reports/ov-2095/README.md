# ov-2095: Home, motion and touch

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". The layout is from [Floe](../ov-2081/README.md).

**In short**

- **Home replaces More.** It lists what needs you, the agents at work, and then Plan, Landings, the runner, Account and this device.
- **An answer is felt** as you press it, and again if the runner refuses it.
- **With Reduce Motion on, no page slides.** iOS cross-fades and Android has no animation.
- **Every screen was drawn at the largest text**, light and dark, in both looks. That found two real faults, both fixed.
- **It needs a new build of each app.** The haptics are native code, so an over-the-air update can't bring them. An older build works and stays still.

**None of this has run on a phone, a Simulator or an emulator.** This computer has none, and it can't compile Swift or Kotlin for the apps, so the haptics' native code has not been compiled either.

![Home, Home's end, and Plan; then Home, Landings and a ticket at the largest text, in iOS's look](ios.png)

![The same in Material's look](android.png)

These are the app's web export in Chrome, on made-up data. The colors, sizes and layout are right. The typeface, the header and the bars are not a phone's.

## What the large text check found

- **iOS's own text sizes never reached the app.** ov-2089 gave each of iOS's text styles its own growth curve, but the bundler took another file with nearly the same name first. The curves are in the iOS bundle now, and a test stops that kind of mix-up for every file.
- **Rows squeezed their titles to half words, and a ticket's head left its tabs no room.** From text about a third larger than usual, a row's age and buttons go under its title, and titles aren't cut. A ticket's title and state take up to three tenths of the screen and scroll there.

The Board still cuts a title after two lines, since its rows are all one height.

## Choices I made

- **Five tabs: Orchestrator, Home, Needs you, Board, Landings.** The orchestrator's tab was called Home, so it takes its own name. The app still opens on it.
- **Plan had no screen in the app**, so I added a small one that only shows it. ov-2074 is to replace it.
- **Home shows three questions**, then "Show all" opens Needs you.
- **The runner's row shows its whole status**, however many lines it takes, since what to do next comes at its end. So do the other rows that lead to a page. Questions, agents and the Plan's rows still end after two lines.
- **Every row's words start on one edge**, on Home and the Plan, whether it has a status dot, an icon or neither. What is at a Plan row's end is on its title's baseline.
- **"Orchestrator" doesn't grow under its icon** where the bar or rail is ours. The rail is 72 px, and a larger name broke in the middle of the word. The other names there still grow.
- **The haptic comes with the press**, not when the runner has the answer. The question leaves the screen at once, so a later one would belong to nothing.
- **Swiping back still follows your finger** with Reduce Motion on, and the system's spinners still turn, as in the systems' own apps.
- **On the web only one thing changes**: with Reduce Motion on, its spinner stands still and fades. On a phone's browser, the orchestrator's tab is still called Home there.

## What was checked

| Check | Result |
|---|---|
| Every screen, new `every-screen.mjs`: both looks, light and dark, usual and largest text | 160 views pass, with Home and the Plan also on a phone's side and at 1280: nothing cut without an ellipsis, nothing past the side, no ellipsis in Home's rows that lead to a page, no tab's name broken, one edge for rows' words, and row ends on their titles' baselines |
| The runner's row at 390, 768, 1024 and 1280, both looks, light and dark | Its whole status shows |
| Reduce Transparency | The app draws no blur or glass of its own, and a test keeps it so. Only the system's bars are see-through, and the system makes those solid |
| The app's tests | 435 pass, 6 skipped |
| `shell-shots.mjs`, both looks | 61 cases each pass |
| `failed-screen-shots.mjs` | Pass |
| Rust: `farcooler-client` | 411 pass |
| Web: type check, lints, 193 unit tests on what changed, layout, the walks for a ticket, the conversation and Needs you, 1,272 story checks, the budget's counts | Pass |

`shell-shots.mjs` failed now and then on folding iPhone Duo. The web export can read the screen's edges halfway through a change and keep them. The script now has it read them again. A phone doesn't use that code.

## Not done

- **Changes doesn't grow with the text setting in these pictures.** It is a web page inside the app, and so is the terminal. I didn't change either. It needs a ticket if a phone shows the same.

## What only a device can show

1. **The haptics**: that both apps build with them, and how an answer and a refusal feel.
2. **Largest text on an iPhone**, now that the text styles' own curves are in. ov-2086 takes the Simulator's pictures.
3. "Orchestrator" under its icon on a narrow Android phone. It fits here with little to spare. In our own rail it shrinks to fit if the phone's font is wider; in the system's bar that is the system's to do.
4. Reduce Motion: the cross-fade on iOS, and no animation on Android.
5. Reduce Transparency: the header and tab bar turning solid over a scrolled list.
6. VoiceOver and TalkBack reading Home's rows.
