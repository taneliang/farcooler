# ov-2072: the ticket page as one React Native screen

`ticket-paint.mjs` measures the page before (the DOM screen) and after (React Native, on the web through
react-native-web), as `budget-check.mjs` measures the Board: main-thread CPU, medians of 15 fresh pages a side.

| ms | First show | Switched back | Worst switch back |
|---|---|---|---|
| DOM, load 8 (two runs) | 28.5, 27.4 | 9.2, 8.9 | 11.7, 11.5 |
| React Native, load 8 (two runs) | 33.3, 32.8 | 10.2, 9.9 | 12.9, 10.8 |
| DOM, load 19 | 40.2 | 13.4 | 14.4 |
| React Native, load 19 | 48.5 | 14.5 | 17.2 |

The host's load moves both sides alike. At load 19 one React Native page of 15 went over 16 ms; the median did not.

Limits (ov-1754): 50 ms for a first switch, 16 ms for a switch back.

The page's content is the ticket walk's: about a screen of calls, replies, a note and a failed call's output (30 lines).
A ticket with longer replies costs more; that was not measured. The app on a phone was not measured either.

    WEB_WASM_DIR=<wasm> node reports/ov-2072/ticket-paint.mjs 15 dom=<services/web before> rn=services/web
