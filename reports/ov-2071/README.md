# ov-2071: the Board is one React Native screen

The web and the app now draw `services/native/src/shared/Board.tsx`. The web's DOM screen, the app's embedded web page
and the app's separate one-tab Board are deleted.

## Against ov-1754's budget

[`board-paint.mjs`](board-paint.mjs): budget-check's page and 1,560-ticket fixture, 11 fresh pages a side, interleaved,
main-thread CPU medians, on Carson. Run 1 at load 18, run 2 at load 35.

| | DOM screen | This screen | Every row part a react-native-web element | Limit |
|---|---|---|---|---|
| First switch to the Board | 32.4 / 30.9 ms | 38.4 / 35.4 ms | 47.9 / 43.9 ms | 50 ms |
| Switch back, data held | 10.5 / 10.0 ms | **11.9 / 11.0 ms** | 17.8 / 16.6 ms | 16 ms |

The third column is why a row's parts are `box` and `words` (`shared/plain.ts`): plain elements on the web, React Native's
in the app. `budget-check.mjs --runs 5` is within budget on every line (switch back 9.8 ms, a scroll frame 3.6 ms, 34 rows
in the DOM).

An earlier run read the orchestrator pane's mount at 10.6 ms against its limit of 10; the last read 7.5. This change doesn't
touch the pane, and in the probe the old tree read 10.6 and 10.1 too (this one 11.4 and 10.5).

## Sticky heads

The web's Board had none; its heads scrolled away. The ticket asks for them, so the web has them now: past the top, the
head of the group being read stays, and the next group pushes it out. The app uses `FlatList`'s own. Unscrolled, the web's
Board is unchanged: four of five screenshots are pixel-identical to the DOM screen's, and the fifth differs by 7 pixels.

## Not shown here

- The owner's real board. Smoothness was measured in a browser on a generated board of 1,560 tickets.
- Only a phone can show: how the app's list scrolls with hundreds of tickets, the sticky heads and the segmented tabs
  under a finger, larger text sizes, and VoiceOver and TalkBack. The app's own tree was drawn through its web export.
- J / K on an iPad's or Mac's hardware keyboard: the key map is the web's only, as for Needs you.
