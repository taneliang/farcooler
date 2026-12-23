# ov-2081: a modern look on every platform, three directions

**For the owner:** pick 1, 2 or 3. I recommend **1, Floe**. These are mockups only. No product code changed.

![Which one?](choose.png)

| | 1 · Floe | 2 · Signal | 3 · Instrument |
|---|---|---|---|
| In a line | Soft grouped surfaces; the bars float | Colour is the state; big and bold | Dense and exact; a progress track on every row |
| Feels like | Part of your phone | Its own brand | A professional tool |
| Best at | Reading and answering, anywhere | Seeing what needs you from across a room | Watching many tickets at once |
| Weak at | Fewer rows on a screen | A long Board is a wall of colour | Least friendly on a phone |
| Tickets to build | 9 | 10 | 10 |

Every image is in this folder. Each direction has an overview (one screen on every platform), a sheet for iPhone, a sheet
for Android, and each screen on its own in `floe/`, `signal/` and `instrument/`.

Sizes below are in px, phone first. "Laptop" is the web at 1280.

## What is wrong today

![Today](today.png)

- **Nothing is grouped.** Rows sit on plain white with thin lines, so a question, a list and a header all weigh the same.
- **The tabs are words.** No icons, a pale box for the chosen one, and the count is a second line of text.
- **Titles are small and centred, or small and left.** The page's header ends 116 pt down and the orchestrator's 100 pt
  down, on the same phone.
- **Titles are cut to one line** ("Keep the old Plan screen for one more re…") while each row leaves its height empty.
- **Every waiting item is the same orange dot.** A question, a review and a draft look alike.
- **Answers are small and at the left.** Allow and Deny don't use the width a thumb has.
- **The orchestrator is a tab called Home.** It is the main surface (R-159), and nothing on the other screens says it is there.
- **On an iPad the pane repeats the list beside it**, one line for each thing waiting.

## Why the bars look old

**It isn't the SDK.** The build used Xcode 26.6 and the iOS 26.5 SDK (`xcodebuild.log` of run 51361242073), on an
iPhone 17 Simulator. The app doesn't set `UIDesignRequiresCompatibility`, the switch that keeps the old look. Two things
we did cause it:

1. **We paint the navigation bar.** It is Apple's own bar, at the iOS 26 height (54 pt). But `App.tsx:265` gives the
   navigation theme an opaque `card` colour. React Navigation hands that to the bar, and react-native-screens then calls
   `configureWithOpaqueBackground` (`RNSScreenStackHeaderConfig.mm`), which turns the new material off and adds the line under it. We also ask for no large title.
2. **We draw the tab bar by hand.** `AppNav.tsx` is a row of `Pressable`s, so iOS has no tab bar to restyle. Its own
   comment says "Words alone: an icon set would be a native module". The orchestrator's header is hand-drawn too.

So the platform's look is available with the tools we already build with.

## 1 · Floe (recommended)

![Floe on every platform](floe-overview.png)
![Floe on iPhone](floe-iphone.png)
![Floe on Android](floe-android.png)

**What makes it modern.** Content sits in soft groups on a cool ground, with large titles, two-line rows and an icon for
each state. The bars float over the content. A message bar with the orchestrator's last line stays above the tabs on every main
phone screen, so the main surface is always one tap away.

**The same everywhere**

- **Type:** one scale (34 title, 17 body, 14 detail; 26, 14 and 12.5 on a laptop), in each system's own font.
- **Colour:** cool ground, white surfaces, one teal. Amber asks, teal works, green landed, red stopped.
- **Shape and spacing:** groups 20 to 24 round (14 on a laptop), full-round buttons, a 4 px grid, 16 px edges.
- **Icons:** one list of names. **Layout:** today's five width bands, unchanged.
- **Motion:** an answered card closes and the next opens in its place, in 220 ms. Nothing moves with Reduce Motion on.

**What each platform supplies**

| | iPhone and iPad | Android | Web, and later Mac and Windows |
|---|---|---|---|
| Bar material | **Glass** | **Tone**: a solid, tinted layer | **Frost**: a blurred sidebar. Later, Mac vibrancy and Windows Mica |
| Navigation | System tab bar; a glass rail on iPad | System navigation bar with a pill; a rail on tablets | Sidebar; tabs at the foot when narrow |
| Icons | SF Symbols | Material Symbols | Today's Lucide set |
| Sheets | System sheet | System bottom sheet | Dialog |
| Touch or pointer | Haptic on an answer | Haptic and ripple | Hover, focus ring, J / K, 1 to 9 |

Android's tone is Material's own way to lift a bar, so it looks chosen and not like missing glass. With Reduce
Transparency on, glass and frost become that same solid tone.

**Mac and Windows, in all three.** Our plan (ov-1945) runs the iPad app on Macs first, so a Mac gets each direction's iPad screens before any Mac work.
Windows comes later, as its own app sharing our React Native code. Expo's packages don't run there, so fonts and Floe's Mica need a Windows
version, and any other package needs a check first. Neither has haptics; an answer shows its result on screen.

**What it costs**

- **Shared React Native code:** all five screens, and the kit: surface, row, state mark, button, segments, message bar.
- **Per platform:** the bar material, the icon source, the tab bar and the haptic. A few small files each.
- **Packages:** `@react-navigation/bottom-tabs` 7.24.0, `expo-symbols` 58.0.5 (needs `expo-font`), `expo-glass-effect` 58.0.6,
  `expo-haptics` 58.0.8. The app only; the web adds none. `@react-navigation/native` moves from 7.5.4 to 7.5.5.
- **Watch:** the native tab bar is still under React Navigation's `/unstable` path, and throws on the web, so the web draws
  its own. Its slot for our message bar is iOS 26 and later. Material Symbols adds a font of about 1 MB to the Android app.
- **Web limits (ov-1754):** two-line rows add about two elements a row, but rows of about 50 px put fewer on screen than today's 36 px ones.
  The 120-row limit is safe. The 16 ms switch back is the one to measure, at 11 to 12 ms today. Frost goes on the sidebar only, never over a scrolling list.

## 2 · Signal

![Signal on every platform](signal-overview.png)
![Signal on iPhone](signal-iphone.png)
![Signal on Android](signal-android.png)

**What makes it modern.** Colour fills the shape and isn't a dot. The screen turns yellow when something needs you, and that one
question takes the top half with big answers. The orchestrator is a character, our own bear.

**The same everywhere**

- **Type:** Figtree on every platform (20 KB).

  | | Page title | Ticket title | Section | Body | Detail |
  |---|---|---|---|---|---|
  | Phone and tablet | 40 | 31 | 21 | 17 | 14.5 |
  | Laptop | 34 | 27 | 18 | 15 | 13 |

- **Colour:** the fill is the state. Yellow asks, blue works, green landed, coral stopped, grey hasn't started. Pale blue is
  the orchestrator and ink is the bar. Each tile also names its state in words, so it never relies on colour alone.
- **Spacing:** 6 between tiles. A tile's padding is 14 by 18, and 10 by 16 on a laptop. Tiles start 14 from a phone's edge and
  the top block's words 22. On wide screens, 10 between panels. Answers are 60 tall, 44 on a laptop.
- **Shape:** tiles 22 round, 16 on a laptop. The top block is 36 round at its foot on a phone, and every panel is 28 on wide screens.
- **Icons:** one Material set, filled where it has a filled form. The orchestrator is our bear.
- **Layout:** today's five width bands change at the same widths. Under 744, the ink bar with four tabs, the orchestrator being one. From
  744, an ink rail with the orchestrator docked. From 1280, the full ink sidebar. The parts float, so their widths change: the rail is
  88 (72 today), the sidebar 206 (232), and the pane 320 to 420 (340 to 456). On the smallest iPad, upright, that leaves the page 292, 40 less
  than today. A phone on its side has the rail and no pane, so the bear joins the rail there.
- **Motion:** a chosen thing changes shape as well as colour, in 200 ms. The tab's pill opens to show its name. With Reduce Motion on, both change at once.

**What each platform supplies:** sheets, scrolling, back gestures and haptics, as in Floe. The web gets hover, the focus ring and
the keys. **No material is used**, so nothing needs an equivalent: ink is ink on all of them.

**Later, on Mac and Windows.** It fits with little change, because it borrows nothing from the system.

- **Window:** the ink sidebar and the panels float in it as they do on the laptop, with no vibrancy or Mica. The top needs a strip to drag the
  window by: the Mac's three buttons sit at the left above the sidebar, and Windows' at the right above the pane. The mockups don't draw that strip.
- **Sidebar or rail:** the same widths decide, so a narrow window gets the rail, then the ink bar.
- **Keyboard and pointer:** the web's keys, listed in the Mac's menu bar. A tile darkens under the pointer, and its focus ring is ink, 2 px outside
  the fill, because a coloured ring would be lost on a coloured tile. Right-click opens a tile's actions.

**What it costs**

- **Shared:** the screens, the kit, and the bars too. **Per platform:** haptics, sheets and safe edges only.
- **Packages:** `react-native-svg` 15.16.2 (icons), `expo-font`, `expo-haptics`, and `react-native-reanimated` 4.9.0 with
  `react-native-worklets` 0.15 for the shape changes. Both support React Native 0.88.
- **Watch:** we own the tab bar's accessibility and large-text behaviour. The web loads one font. Needs you changes from
  a list to one question at a time. In dark, the yellow screen is bright at night.
- **Web limits:** each row is a filled tile, so a scroll paints more. Measure the 8 ms scroll frame first.

## 3 · Instrument

![Instrument on every platform](instrument-overview.png)
![Instrument on iPhone](instrument-iphone.png)
![Instrument on Android](instrument-android.png)

**What makes it modern.** Flat planes that differ only by tone, exact type, and a four-part track (Build, Checks, Review,
Land) on every ticket, so progress reads without opening anything. On a phone the message field and the tabs are one bar.

**The same everywhere**

- **Type:** IBM Plex Sans, with Plex Mono for ids (60 KB for both).

  | | Page title | Ticket title | Question | Body | Detail |
  |---|---|---|---|---|---|
  | Phone and tablet | 22 | 23 | 21 | 16 | 14 |
  | Laptop | 18 | 23 | 21 | 14 | 13 |

- **Colour:** three cool planes, white to grey, and one blue, for what you can press and what is being worked on. Amber asks, green landed, red stopped.
- **Spacing:** 16 at every edge, and 2 between rows in place of lines. A row is two lines on a phone (66 tall, more when a title wraps), and one line on
  wide screens: 46 on an iPad, 38 on a laptop. Answers are 48 tall, 34 on a laptop.
- **Shape:** planes are square. Buttons and cards are 7 round, and message fields 9.
- **Icons:** Lucide, drawn thin (1.6), on every platform.
- **Layout:** four of today's five width bands stay as they are. Under 744, one bar holds the message field and three tabs. From 744, the 72 rail and
  the docked orchestrator, 340 to 400 wide. **The fifth, from 1280, changes:** it keeps the 72 rail where today has the 232 sidebar, so the list
  gains 160. The pane stays 456. Full screen, the orchestrator has a 308 list of agents at work beside it. A phone on its side has the rail and no
  pane, so the message field stays at the foot of the page there.
- **Motion:** almost none. A part of the track changes colour in 120 ms, and nothing slides.

**What each platform supplies:** sheets, scrolling, back gestures and haptics, as in Floe. The web gets hover, the focus ring and
the keys, with a number shown on each answer. **No material is used**, so nothing needs an equivalent.

**Later, on Mac and Windows.** This is where it fits best: dense rows, the keys on show, and room for the list.

- **Window:** flat planes from edge to edge, with no vibrancy or Mica. The page's and the pane's 52 px headers become the part you drag. The Mac's three
  buttons are about as wide as the 72 rail, so the rail's first icon starts below them. Windows' buttons sit at the right of the pane's header, so its own
  button moves left. The mockups don't draw either.
- **Sidebar or rail:** the rail at every width from 744, and the phone's joined bar in a narrower window.
- **Keyboard and pointer:** the web's keys, listed in the Mac's menu bar. The row under the pointer takes the darker plane, the focus ring is blue and inside the
  row, and right-click opens a row's actions. Rows of 38 suit a pointer; a Windows touch screen gets the iPad's 46.

**What it costs**

- **Shared:** everything but haptics, sheets and safe edges. **Packages:** `react-native-svg`, `expo-font`, `expo-haptics`.
- **Per platform:** those three only. We own the joined bar's accessibility and large-text behaviour, as in Signal.
- **Watch:** the track needs each ticket's stage in the Board's data, which its rows don't carry today. The rail at 1280 px
  changes `select/layout.ts`. It is the closest to today's look, so it answers "hella ugly" least.
- **Web limits:** the safest. The track adds up to five elements a row; draw it as one gradient if the 16 ms switch moves.

## Recommendation: Floe

- It answers the complaint most directly: the old bars, the flat rows and the text tabs all go.
- It is the only one that uses each system's own bars, so it keeps up when Apple and Google change theirs.
- It keeps today's screens, words, widths and accent. The work is a kit and bars, not new behaviour.
- It puts the orchestrator on every main phone screen, which today's app doesn't.

One idea is worth taking from Instrument later: its progress track, on the Board. It isn't in the plan below.

## The build plan, if you pick Floe

Each is one review. Finished screens change together because they already draw from the same tokens and, after 3, the same kit.

1. **Tokens.** Floe's colours, type, corners and spacing in `tokens.css`, and the app's theme written from it. Needs you,
   the Board, Landings and the ticket page change colour together on every platform. *Contrast and web budget pass.*
2. **Icons.** One list of names with three sources: SF Symbols, Material Symbols, Lucide. *A test fails on a name one source lacks.*
3. **The kit, on Needs you and the Board.** Surface, row, state mark, button and segments, in `services/native/src/shared`.
   *Old and new shown at 390, 768, 1024 and 1280; the 16 ms switch and 8 ms scroll hold.*
4. **The kit, on Landings and the ticket page.** After ov-2073 and ov-2072 land. **ov-2074 (Plan) starts after this one**,
   so it is built once.
5. **Phone bars.** System tab bar, clear headers and large titles on iPhone and Android; the web's narrow tabs to match. The first
   step is a check: the orchestrator must keep its place, typed words and scroll when a tab changes or a phone turns. If
   the native bar can't do that, draw our own bar with `expo-glass-effect` and say so.
6. **The orchestrator's message bar and thread.** The bar on every main phone screen; bubbles, cards and answers from the kit. An open question
   beside the pane stays one line.
7. **Wide screens.** The rail, sidebar and docked pane as surfaces, with glass on iPad, tone on Android and frost on the web.
8. **Home.** Needs you, agents at work, and links to Plan, Landings, this runner and Account. Replaces the More list.
9. **Sheets, haptics and motion**, then a full pass: largest text, Reduce Motion, Reduce Transparency, VoiceOver and
   TalkBack names, and fresh Simulator and emulator screenshots.

Only your phone can show how the glass, the haptics and the scrolling feel. TestFlight after 5 is the first good moment to look.

## What changes in the plan for Signal or Instrument

Tickets 1, 3, 4, 8 and 9 keep their scope, with that direction's values. The rest change:

| Floe's ticket | Signal (10 tickets) | Instrument (10 tickets) |
|---|---|---|
| 2. Icons, three sources | **Icons and typeface.** One source, Material, drawn with `react-native-svg`; Figtree | **Icons and typeface.** One source, Lucide, drawn with `react-native-svg`; both Plex fonts |
| 5. System tab bar | **The ink bar.** Ours on every platform, with the bear as its fourth tab. The check that the orchestrator keeps its place still comes first | **The joined bar.** Ours on every platform: message field and three tabs in one. Same check first. The ticket page and the orchestrator show the field alone |
| 6. Message bar and thread | **The thread only.** The bear's tab replaces the message bar | **The thread only.** The bar is already built in 5 |
| 7. Wide screens in glass, tone and frost | **Ink rail, sidebar and panels**, with their new widths in `select/layout.ts` and `tokens.css`. No materials | **The rail from 744 up, 1280 included**, in `select/layout.ts`; flat planes; the list of agents at work. No materials |
| Added | **One question at a time** on Needs you, after 3 | **Each ticket's stage in the Board's data**, before 3, because the kit's row draws the track |

In Instrument, 8 also draws the count of tickets at each stage, from that same data.

## What is real in these pictures

- Ticket names, ids, states, the re-scope question, the review findings and the counts are from our board on Dec 23.
  Some long words are shortened, and Today's picture shows the app's sample data. The orchestrator's replies are written for the mockup from those facts.
- The badge counts the two questions. Today's would also count the 18 "engine stopped processes" notices.
  Splitting those into their own group is a suggestion, and it needs its own ticket.
- They are web pages drawn to look like each device, not builds. Inter stands in for Apple's font, and Lucide for SF Symbols.
  The glass is a plain blur; Apple's also bends light.
- Every word was checked by script: none runs out of its box (long ones end in …), and each has at least 4.5:1 contrast (3:1 at 24 px and up) on its solid background. Words over glass were checked by eye.

## Draw them again

`src/kit.mjs` has the words and devices, and each direction is one file. `MOCK_NPM` is a folder of unpacked npm packages:
`playwright-core` 1.64.1, `lucide-static`, `@material-symbols/svg-400`, and `@fontsource` Inter, Roboto, Figtree, IBM Plex
Sans and Mono, under the folder names `kit.mjs` and `render.mjs` read.

    export MOCK_NPM=… CHROME=<chrome-headless-shell> MOCK_OUT=<folder>
    node src/render.mjs && node src/sheets.mjs     MOCK_TODAY=<shell-shots folder> adds today.png
    python3 -I src/shrink.py "$MOCK_OUT" .
