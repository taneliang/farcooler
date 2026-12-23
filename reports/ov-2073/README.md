# ov-2073: Landings is one React Native screen

The web and the app now draw `services/native/src/shared/Landings.tsx`. The web's DOM screen is deleted; what the web draws
its own way is `screens/landings-kit.tsx`. The app had no Landings before.

## Against ov-1754's limits

[`landings-paint.mjs`](landings-paint.mjs): the walk's own fixture (its page of landings and 400 older ones), 15 fresh pages
a side, interleaved, main-thread CPU, on Carson. Medians, with the most of the 15 in brackets.

| | Load | DOM screen | This screen | Limit |
|---|---|---|---|---|
| Switch back, data held | 18 | 14.1 ms (15.7) | **14.2 ms** (15.0) | 16 ms |
| | 34 | 14.7 ms (17.3) | **15.0 ms** (18.4) | |
| First switch to Landings | 18 | 38.7 ms (42.8) | 45.8 ms (53.4) | 50 ms |
| | 34 | 42.5 ms (49.1) | 46.0 ms (53.6) | |

The limits are the Board's, which are the budget's only ones for a list screen; they are judged on medians. The first switch
here also starts react-native-web, which the app has done by the time anyone opens Landings.

## The pictures

At 1280 and 390 px, light and dark, and with a row's menu and a repair's question open, the web's pictures are
pixel-identical to the DOM screen's.

## Not shown here

- The owner's real landings: every picture and timing is of made-up ones.
- Only a phone can show: how the list scrolls and pages in older days under a finger; a repair's question opening after the
  menu's sheet has gone (iOS shows one at a time) and staying clear of the keyboard; larger text; VoiceOver and TalkBack.
- J / K on an iPad's or Mac's hardware keyboard: the key map is the web's only, as for Needs you and the Board.
