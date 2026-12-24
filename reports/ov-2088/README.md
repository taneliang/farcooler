# ov-2088: which system parts we use, on each platform

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". Layout starts from Floe
([ov-2081](../ov-2081/README.md)). Where the mockup and the platform's own control differ, the platform wins. Screens, words, data and behavior stay shared
(R-160).

**In short**

- **The system draws what frames a page:** the tab bar, headers, search, sheets, menus, segments, switches and alerts.
- **We draw what is in a page:** rows, cards, buttons in rows and the message box, in the system's colors, text sizes and shapes. They stay one
  piece of code.
- **The Board's list stays our FlatList.** The system's lists would need every row written again in SwiftUI and in Compose.
- **Android tablets have no system rail to use**, in react-native-screens or in @expo/ui. We draw that one.
- **iPhone Duo is the strongest case for system bars.** iOS moves them to the side of the display by itself. It never moves one we draw.

**The spike's first run on an Android emulator failed its tab bar and passed its lists.** [ov-2120](#the-first-run-on-android-ov-2120) has the causes and the fixes, which
`native.yml` has yet to run. **On iOS too:** [ov-2121](#the-first-run-on-ios-ov-2121) has what is known, and its cause is not proven. [What is proven so far](#the-spike) says what else is open.

## The parts

Versions, for Expo 58.1.4 and React Native 0.88.2:

| Short name | Package | In the app now |
|---|---|---|
| **Tabs** | `@react-navigation/bottom-tabs` 7.24.0, its `/unstable` native tabs, over `react-native-screens` 4.31.0 | Added here |
| **Stack** | `@react-navigation/native-stack` 7.21.3, over `react-native-screens` 4.31.0 | Yes |
| **UI** | `@expo/ui` 58.2.1: SwiftUI on iOS, Compose (Material 3) on Android | Added here |
| **RN** | `react-native` 0.88.2 | Yes |
| **Ours** | Shared code in `src/shared`, with a kit for each platform | Yes |
| **Web** | `react-native-web` 0.21.4, and `@base-ui/react` 1.9.0 for menus and dialogs | Yes |

"iPhone" includes a Duo that is folded. "Same" means as in the column to its left.

| Part | iPhone | iPhone Duo, open | iPad | Android phone | Android tablet | Web | If it fails |
|---|---|---|---|---|---|---|---|
| **Tab bar** | Tabs: the system's bar. On a folded Duo iOS puts it at the side | Same: at the side on its side, at the foot upright. Keep the bar, not the sidebar: the orchestrator needs the width | Tabs, `tabSidebar`: the bar at the top, which opens to a sidebar | Tabs: Material's bar | **Ours**: an 80 dp Material rail, with Tabs' own bar hidden so its pages stay | Ours: sidebar, rail, or tabs at the foot | Our bar, with `expo-glass-effect` 58.0.6 on iOS and a Material tone on Android |
| **Page header** | Stack: large title, clear until you scroll | Same. iOS moves its buttons to the side | Same | Stack: Material's top app bar | Same | Ours | Stack with a small title |
| **List and row** | RN FlatList, our row, in inset groups | Same | Same | RN FlatList, our row, as Material list items | Same | Ours: dense rows, hover and focus | UI's `List` and `LazyColumn`, with rows written for each |
| **Button** | In a header: Stack's bar items. In a page: ours, 44 pt | Same. Each header button needs a symbol and a title | Same | In a header: Stack. In a page: ours, full round, 48 dp to touch | Same | Ours | A plain RN `Pressable` |
| **Segmented control** | UI `Picker`, segmented | Same | Same | UI `SingleChoiceSegmentedButtonRow` | Same | Ours | Today's hand-drawn one |
| **Switch** | RN `Switch` (UISwitch) | Same | Same | UI `Switch`. RN's is the older AppCompat one | Same | Base UI | RN `Switch` |
| **Menu** | Stack's header menu; UI `Menu` in a page | Same | Same | UI `DropdownMenu` | Same | Base UI | Today's sheet of choices |
| **Sheet** | Stack `formSheet`, with detents | Same: iOS centers it and keeps it off the fold | Same | Stack `formSheet`: Material's bottom sheet | Same | Base UI dialog | RN `Modal` |
| **Dialog** | RN `Alert` | Same | Same | UI `AlertDialog`. RN's is the older one | Same | Base UI | RN `Alert` |
| **Text field** | RN `TextInput` (UITextView) | Same | Same | RN `TextInput` (EditText), in Material's shape | Same | Ours | None needed |
| **Search** | Stack's header search | Same | Same | Stack's header search | Same | Today's search | A text field at the top of the list |
| **Badge** | Tabs' own on the bar; ours in a row | Same | Same | Same | Ours on the rail | Ours | A number in the tab's name |
| **Loading** | RN `ActivityIndicator` | Same | Same | UI `CircularProgressIndicator` | Same | Ours | RN `ActivityIndicator` |
| **Empty state** | Ours: a symbol, a title and a sentence, laid out as iOS does | Same | Same | Ours | Same | Ours | None needed |
| **Message bar** (the orchestrator's last line, above the tabs) | Tabs' `bottomAccessory`, iOS 26 and later | Where iOS puts it beside a side bar is unknown | None: the orchestrator is docked | Ours, above the bar | None: docked | Ours when narrow | Leave it out: Home is one tap away |

## Native parts against our own

| | System bars, sheets and menus | System lists (UI) | Our bar on `expo-glass-effect` 58.0.6 | Our own drawing |
|---|---|---|---|---|
| **Look** | Right by definition, and it moves with each iOS and Android | Right for rows. No heads that stick on Android | The real Liquid Glass, on iOS 26 and later. The bar's shape, layout and motion are still ours to match. A plain `View` on Android, the web and older iOS | Has to be matched by hand, and again each year |
| **Accessibility** | VoiceOver and TalkBack names, traits and order come with it | Same | None comes with it: it is a background. Names, traits and order are ours. It can be there with Reduce Transparency on, so we'd ask iOS for that setting | Ours to write and test. Rows already have it |
| **Large text** | Bars and menus have the system's own answer, such as iOS's enlarged label on a long press | Rows grow | Ours: no enlarged label | Ours. The Board's row heights are worked out from `fontScale`, not measured. Rows in Needs you and Landings take the height of their text |
| **Speed** | Bars cost JavaScript nothing. Every tab once shown stays mounted | Makes about 20 rows more than show, for each group. A new list of tickets draws the whole pool again | One effect view for each piece of glass, so for bars and never for rows. A tab press goes through JavaScript. Not measured | At most 109 rows at once for 600 tickets, at every height measured, and one row for one change (in Chrome) |
| **Upkeep** | Tabs is under `/unstable` until React Navigation 8, so 7.x may break it. Pinned exactly | Three rows to keep instead of one, against R-160 | Small, but one more native package. Two of its 58.0 fixes are for glass that didn't draw after a fade. The bar on it is still ours to keep up | One row for every platform |

**Why not our own bar on `expo-glass-effect`.** It gives the material and nothing else. The bar on it would have to copy the system's by hand, and iOS would never move it to a Duo's
side. So it is the tab bar's fallback on iOS, and isn't in the app now.

**Why FlatList and not the system's list.** `List` and `LazyColumn` take only SwiftUI or Compose views as rows. The Board's shared row would become three,
and the same for Needs you and Landings. The system's list has to win by enough to pay for that. FlatList as the app had it did miss
ov-1754's limit of 120 rows: it kept 7 views of rows, so a taller list made more. [It now keeps fewer views the taller it is](#the-boards-rows-by-height), and holds the limit. If CI
shows that it drops frames and the system's list doesn't, look again.

**Why buttons in a page are ours.** Each UI control sits in a native host view of its own. Needs you has two or three answers a row, so that is a host for each.
A segmented control or a menu is one to a screen.

## Colors, type and corners

| Token | Whose | iPhone, iPad and Duo | Android | Web |
|---|---|---|---|---|
| **Accent**, and the text on it | **Ours** | `#0E7480` light, `#3DB0B9` dark, with a stronger pair for Increase Contrast (`DynamicColorIOS`) | The same, set over the system's `primary` | The same |
| **Grounds, surfaces, text, lines, fills** | System | `PlatformColor`: `systemGroupedBackground`, `label`, `separator` and so on | The wallpaper's neutrals on Android 12 and later, Material's baseline before (`useMaterialColors`, UI) | `tokens.css` |
| **State: asks, landed, stopped** | System hues, our meaning | `systemOrange`, `systemGreen`, `systemRed` | `error` from the system. Amber and green are ours: Material has no role for them | `tokens.css` |
| **Diffs and the terminal** | **Ours** | Same everywhere | Same | Same |
| **Type** | System | San Francisco by text style: `dynamicTypeRamp` on RN `Text` | Roboto by Material's type scale, in sp | `system-ui` |
| **Corners** | System | iOS's for groups, sheets and buttons | Material's shape scale | `tokens.css` |
| **Bar materials** | System | Liquid Glass | Material's tone | A solid tone, or frost on the sidebar |
| **Spacing** | **Ours**: the 4 px grid. The edge margin is the system's | 16 pt edges, and each side's own safe area | 16 dp, 24 dp on a tablet | `tokens.css` |
| **Row heights, bands, pane widths** | **Ours** | `select/layout.ts` | Same | Same |

- The accent is the only brand color. It marks what is chosen, the one filled button, and links.
- The bars look old because `App.tsx` gives the navigation theme an opaque `card` color. Taking that away is most of the header's work.
- Android's tab bar does not follow the wallpaper by itself. Its colors have to be passed in.
- System colors can't be checked for contrast from a list of hex values. The web's check stays, and the app needs its own check of the accent on the system's
  lightest and darkest grounds.

## iPhone Duo

From Apple's [Designing for iPhone Duo](https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo) and
[Prepare your app for iPhone Duo](https://developer.apple.com/iphone-duo/prepare/), and Expo's
[guide for SDK 58](https://expo.dev/blog/supporting-iphone-duo).

| | Folded | Open, on its side | Open, upright | Beside another app |
|---|---|---|---|---|
| **Width class** | Compact | Regular | Regular | By the window's width: Expo gives 469 pt for the left one |
| **System bars** | At the side, under the clock | At the side | Along the top and foot | On the window's outer edge, so left for the left app |
| **Safe areas** | Unequal: about 84 pt on the bar's side (Expo) | Unequal | Top and foot | Unequal, on either side |
| **Tab bar or sidebar** | Tab bar | Tab bar. iOS also offers a sidebar (`tabBarSidebarPreferredPlacement`) | Tab bar | Tab bar |
| **Our orchestrator** | A tab | Docked, 340 wide | Docked, 300 wide, or 280 beside a system column, with the tabs at the foot | A tab |

**What the SDK changes.** The code is the same. What it is built with decides:

| Built with | On a Duo |
|---|---|
| iOS 26 SDK | Doesn't reach under the status bar and camera |
| iOS 27 SDK | Reaches the status bar |
| **iOS 27.1 SDK**, CI's since ov-2098 | The whole display, with system bars at the side |

- Only the system's bars move. Our `AppNav` would stay a row at the foot of a short display.
- react-native-screens 4.30 and 4.31 already carry fixes for the Duo, one of them for tabs missing when the app starts unfolded.
- A header button needs a symbol **and** a title. A button with only words stays in a horizontal bar.
- iOS moves alerts, menus and sheets off the fold. Nothing of ours moves, so the edge of the docked orchestrator should fall on the fold.
- Each box already leaves its own side's inset (`edgesOf`, ov-2098). The spike's docked pane does too, since ov-2120.
- **Open question for the Duo Simulator:** the spike puts the docked orchestrator beside the tabs, so the tabs don't reach the window's right edge. The side bar may then land
  between the two. If it does, let the tabs fill the window and lay the docked pane over them, as the spike already does on a phone.

[ov-2098](../ov-2098/README.md) has the build with Xcode 27.1 and the sizes: 669 × 951 pt open, 466 × 678 folded. The layout in the orchestrator's row is its own.

## The spike

It is in the test build only (`FC_TEST_BUILD=1`). A normal build holds none of its code, and a test looks for it.

**The tab bar** (`src/test-setup/TabFrame.tsx`). The system's bar, with the real orchestrator, Needs you and Board. The orchestrator is not inside its tab. That tab is
empty and measures the room the bar leaves, and the one pane is laid over it. Docked, the same pane stands beside the tabs. So a tab change or a turn never makes it again. Put
inside the tab, docking would make it again and lose the line being read, which is kept only while it is mounted.

On Android the tabs never change (ov-2120). Docked, the system's bar is hidden and our own (`AppNav`) is at the side. On iOS the orchestrator's tab goes.

**The list** (`src/test-setup/Rows.tsx`). The Board with 600 live tickets, one changing twice a second. Drawn once by our FlatList and once by the system's list.

| Check | Limit | iOS Simulator | Android phone and tablet |
|---|---|---|---|
| Another tab and back: the same line, the same words | Exact | **Failed** before it: [no thread found](#the-first-run-on-ios-ov-2121) | Phone passed. Tablet: not reached |
| Turned and turned back: the same words, and the pane made once | Exact | Not reached | Phone **failed**. Tablet: not reached |
| Rows made at once, scrolled hard | 120 (ov-1754) | 101 in both lists | Ours 101 on both. The system's 46 and 51 |
| Rows drawn for one ticket's change | 1 | 1 in both lists | 1 on both, in both lists |
| First row, one change, late frames | Reported only (ov-1773) | First row 55 ms ours, 181 ms the system's. Longest frame 28 and 32 ms | In `parts-phone.json` and `parts-tablet.json` |

### The first run on Android (ov-2120)

Native run 51486419207, on db28c9157. Android's column above is that run. The rows passed and the tab bar failed on both sizes. Both faults were the frame's, not the check's.

| | Phone, turned on its side | Tablet, typing |
|---|---|---|
| **What the check said** | The pane was not on the screen in 120 s | The box still had only its hint |
| **Cause** | Docking took the orchestrator's tab away while the bar was on it. react-native-screens 4.31.0 looks that tab up to leave it, throws `No selected tab present`, and the app dies | The docked pane left no room for the system's bar. The message box was under it, so the bar had the tap and nothing was typed |
| **Fix** | On Android the tabs never change. Docked, the system's bar is hidden and ours is at the side, as the table of parts has it for tablets | The docked pane keeps within the system's edges, by the same rule as the app's own (`edgesOf`) |

- **How sure:** the causes were read from the frame's code and the library's, then reproduced in Chrome by `test/tab-frame.test.mjs`, over a stand-in for the system's tabs. That run's
  crash log and pictures could not be fetched here. The next Native run on `main` is the proof.
- **For ov-2091:** on Android, never add or remove a tab while the app runs. One added later is not shown either.
- **The check now says** what stopped the app, which window and words were on the screen, and where the picture is. An app that stops fails it at once, not after two minutes.

### The first run on iOS (ov-2121)

The same run. The rows passed. Both tab bar tests stopped at their first look: "no thread in the pane".

**Why the thread was not found is not proven.** The run kept no picture and no list of what was in the pane, and no Mac has tried since.

| Could it be | What is known |
|---|---|
| The frame draws no thread | Not by its code or its layout. In Chrome, over a stand-in with iOS's rules, the app's own pane draws a thread 652 pt tall in the same frame. An iPhone picture from an earlier run shows the thread in the app's own frame |
| A second or an empty pane | One pane in the code and in Chrome. The next failure says how many iOS counted |
| **The check (most likely)** | It took for granted that iOS tells of a React Native list as a scroll view inside `g-pane`. No Mac had ever run that code: the turning tests that share it were always skipped or cut off |

- **The check now** asks for the thread by its own name (`pane-thread`), gives it 20 s to come, and still fails if it is missing, has no height, or is not inside the pane.
- **A fault in the frame, found on the way and fixed.** The pane was laid from the top of the screen, under the clock, and ended 62 pt above the bar. react-native-screens' `SafeAreaView`
  leaves the edges as a margin of its own, and the frame measured a view inside it, which is always at 0, 0. It was so on Android too. It doesn't explain the missing thread.
- **A failure now says** what was in the pane, and leaves `failed-<test>.png` and `.txt`, the screen and all that XCTest saw, in the `ios-simulator` artifact's `parts` folder.
- **`shell_shots` pictures** are now taken when this check fails, if the app was built and passed its smoke test. The run is still red.

What was checked here, on Linux:

- **It compiles for Android:** the release test build, one processor type, with Tabs and UI in it.
- **It bundles for iOS,** and Expo writes the iOS project. No Swift was compiled against Xcode here.
- **One ticket's change draws one row** in our list with the 600 live tickets, through react-native-web in Chrome.
- **Our list's rows at each height:** below.
- **Both device checks can fail.** On stand-ins they pass a part that works, and fail one that loses its place, its words or its count, or makes the pane again.

### The Board's rows, by height

The most rows at once in the app's own list, with 600 tickets scrolled from end to end, through react-native-web in Chrome. It is not a phone. The limit is 120.

| List | Height | Row | Before | Now |
|---|---|---|---|---|
| A short phone | 432 | 48 | 85 | 81 |
| A phone | 690 | 48 | **123** | 102 |
| A tall phone | 800 | 48 | **139** | 102 |
| Android tablet, as the spike draws it | 1100 | 48 | **183** | 101 |
| Android tablet | 1100 | 44 | **197** | 109 |
| Android tablet's whole window | 1280 | 44 | **225** | 109 |
| iPad mini | 1050 | 44 | **189** | 109 |
| 13-inch iPad, as the spike draws it | 1250 | 48 | **205** | 102 |
| 13-inch iPad's whole window | 1376 | 44 | **241** | 109 |
| 13-inch iPad, turned and turned back | 1250, 900, 1250 | 44 | **221** | 109 |

- **Before**, the list had `windowSize` 7 and 20 first rows, which it always keeps. This was in the app already, so tablets and taller phones were over the limit.
- **Now** `src/screens/list-window.ts` works out `windowSize` from the list's height and its lowest row, and the first rows are 16. A tall list pays for it with fewer rows ready past
  its view: about one view each way on a 13-inch iPad, and two on a phone. Only a device shows whether a hard scroll outruns that.
- `test/board-list.test.mjs` holds it, with no device: the sum at every height from 100 to 2400 px, and the list itself in Chrome at the heights above.

**iPad is not covered on a Simulator.** The Native workflow runs these checks on one iPhone Simulator. An iPad's list heights are checked in Chrome only, and its top tab bar and
sidebar nowhere. Android's checks run on a phone and a tablet.

**Where to read the answer:** the Native workflow's run on `main`. iOS: the step "The native tab bar and list", and `parts/parts.log` in the `ios-simulator` artifact. Android: the
two "Native tab bar and list" steps, and `walk/parts/parts-phone.json` and `parts-tablet.json`. The workflow holds no landing, so a red one is an answer.

**If it fails:**

- **Tab bar:** our own bar in the same frame, with `expo-glass-effect` on iOS and Material's tone on Android. On a Duo that bar stays along the foot.
- **System list:** nothing changes, since we keep FlatList.
- **FlatList:** if it is over 120 rows, a lower count in `list-window.ts`. If it shows blank rows or drops frames, the system's list on the platform that failed.

## What should change in tickets 2 to 8

| Ticket | Change |
|---|---|
| **2 · ov-2089** Colors, type, corners | It can't be done from `theme.ts` and `tokens.css` alone. In the app, neutrals become system colors, which have no hex, so `native-theme.mjs` writes only our accent, amber, green, diffs and spacing. Drop "all colors from tokens" for the app. Add a contrast check of the accent. Fix the opaque header here |
| **3 · ov-2090** Icons | Android's tab bar takes pictures only, so the five tab icons are needed as image files as well as symbols. Every header button needs a symbol and a title for the Duo |
| **4 · ov-2091** Bars, headers, sheets | Start from the spike's `TabFrame`. **The Android tablet rail is ours.** iPad gets the system's top bar and sidebar, not Floe's glass rail. Five tabs is the limit, so Plan goes under More. Wait for the spike's CI run, check the Duo's side bar beside the docked pane, and give that pane ov-2098's insets. It is large: move sheets and menus to a ticket of their own |
| **5 · ov-2092** Lists, rows, buttons | Keep FlatList and the shared row. "Material lists" means their look, not Compose's `LazyColumn`. The 120-row limit now holds in the app at any height, with a test. A new row or head height has to go through `list-window.ts`, and never a fixed `windowSize` |
| **6 · ov-2093** Ticket page, Landings | Replace three hand-drawn `Modal`s (two on the ticket page, one on Landings) with `formSheet`, menus and alerts. Its tabs become the system's segments. Landings' list still has a fixed `windowSize` of 7, so a tablet makes too many rows there as well. Its rows have no known height, so bound it by the lowest one |
| **7 · ov-2094** Conversation | Say whether the orchestrator's message bar is in. Floe has it on every phone screen, and **no ticket in this plan does**. iOS draws its content twice, so its state has to live in the store. Recommended: add it here, after ov-2091 |
| **8 · ov-2095** Home, motion, full pass | Add the Duo to the list of pictures: folded, open both ways, and beside another app. Reduce Transparency needs no work on system bars |

**Order:** ov-2098 has landed, so CI builds with the 27.1 SDK. Take its Duo pictures before ov-2091 is finished: they show where the bars go on the owner's own phone.

## What only a device can show

- How the glass, the haptics and the scrolling feel.
- The Duo's fold half open, and the camera's corner. A Simulator shows the layout, not the hand.
- Late frames on real hardware. An emulator without a graphics card says little.
- The wallpaper's colors on a real Android phone.
- VoiceOver and TalkBack in use.

## What this adds to the app

Tabs is JavaScript: its native half already ships with react-native-screens. `@expo/ui` is native code in the real app too, before any screen uses it, so this change needs a new
native build and can't go out over the air. It adds 2.3 MB to the Android release APK (32.9 to 35.2 MB, one processor type). iOS was not measured.
