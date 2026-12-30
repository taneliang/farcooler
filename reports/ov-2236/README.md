# ov-2236: the message box, beside Messages and Google Messages

**Nothing here has run on an iPhone, a Simulator, a Mac or an Android phone.** The checks and pictures are the app's own
React Native tree in Chrome, on stand-in data, with a gray box for the keyboard. The new Swift (`KeyboardFollow.swift`)
hasn't been compiled, and the glass can't be drawn here. Both, and the camera, need a new native build.

## Our box beside theirs

The figures for ours are from the code. **The two apps' were not measured**: I found nothing published by Apple or Google
on their boxes, so those columns are how the apps are known to behave, with "about" where a figure is a judgement. Check
them against a phone.

| | Ours before | Messages (iOS 27) | Google Messages | Ours now: iOS / Android |
|---|---|---|---|---|
| Height at one line | 44 / 48 | About 36 to 44 | About 48 to 56 | 44 / 48 |
| Padding | In the text view, so it scrolled away: words touched the top edge | Even, at any height | Even, at any height | 11 / 12 over and under, outside the text view, the same at one line and when it scrolls |
| Corner | 22 / 24 | A capsule at one line, the same corner when tall | The same | 22 / 24, a capsule at one line |
| Fill | A flat card color | Glass | A tonal fill | Glass from iOS 26, else the card color / a tonal fill |
| Growth | Jumped a line at a time, to 6 lines or 30% of the window | Moves up smoothly, then scrolls | Moves up smoothly, then scrolls | Moves over 0.2 s to 8 lines, less where the keyboard leaves little room, then scrolls |
| + | In a gray circle / in the field | A circle beside the field | Beside or in the field | A glass circle beside the field / a mark in the field |
| Send | Always there, gray when empty | In the field, from the first character | Beside the field, from the first character; voice before that | In the field / a circle beside it, from the first character or file |
| What + opens | Photos, Files | A menu: Camera, Photos and more | A sheet: Gallery, Camera, Files and more | The system's menu: Photos, Camera, Files |
| Text size | 17 / 16 | 17, and follows the system's size | 16, and follows the system's size | 17 / 16, and follows the system's size |
| Keyboard's own key | Drawn as Send, but made a new line | Return, a new line | Return, a new line (Send is a setting) | Return, a new line |
| Dictation | The keyboard's | The keyboard's, and a mic in the field | The keyboard's, and a voice message | The keyboard's |
| Thread and keyboard | Rose together. On a swipe the keyboard left alone, and the box followed after | Move together; a swipe down takes both with the finger | Rise together | iOS: as Messages. Android: rise together, as before |

Sources that were found, all second-hand: [two](https://github.com/hoppin-app/ios/pull/26)
[apps](https://github.com/RocketChat/Rocket.Chat.ReactNative/pull/8047) that copy the iOS 26 box, and
[9to5Google](https://9to5google.com/2025/08/26/google-messages-chat-redesign/) and
[Android Police](https://www.androidpolice.com/google-messages-tests-material-3-expressive-redesign/) on Google's redesign.

## A sent message

It leaves the box for the thread at once, as the owner's bubble. The store holds it, so it goes on when the page is left.

It is the last thing in the thread, beside the box, under the agents at work and the open questions. So it and what became of
it are on show, however many questions wait. A failure brings the thread to it. Its own row then goes with what was said,
over the questions, as before.

| Under the bubble | When | A tap |
|---|---|---|
| Sending | The runner hasn't answered | |
| Delivered | The runner took it. The thread's own row then takes the bubble's place, and says Delivered too | |
| Not Delivered, with why | The runner refused it | Sends it again |
| May Not Be Delivered | Nothing said whether it arrived, or the app ended meanwhile | Asks first, as it could arrive twice |

- **Edit**, under a failed one, takes it back into the box, before anything typed there since.
- **Never lost**: the box empties and the bubble comes in one change to the store, which is also what is kept on the phone.
- **Never sent twice**: messages go one at a time, two taps are one send, and nothing is sent by itself after a restart.
- A file isn't kept past the app's end. Its message then says to put it back in the box, which names the file to attach.
- The runner gives a message no name, so its row is found by its words and by being newer than the message. A message that
  *may* have arrived needs the very same words, and a refused one is never matched.
- **A row takes no words with it.** A message still behind another isn't matched, as the runner doesn't have it yet. One whose
  row comes before the runner's answer is held until that answer, and is back as Not Delivered if it is a refusal. And a
  message to a busy agent, which is a row that waits and then a turn, counts once: the turn isn't taken for a second message
  with the same words, also after the app was closed. Where the runner itself holds that row, the row goes in one change and the
  agent's own comes in another, before or after. The app waits for it, so it still counts once. The runner puts what it holds
  last each time it reads the thread again, so a row that was there before a message is known by its id, not only by its place. That reading also
  numbers every row anew, lower than before, so the message keeps the ids of the newest rows it came after and finds its place by them, also
  after the app was closed. If the runner gave the held one
  up, no row of it comes, and a later message with the same words that may have arrived stays as May Not Be Delivered.
- **What is still a guess**: where nothing said whether a message arrived, and another device sent the very same words after it,
  that row is taken for it.

## Pictures (this change)

Growing, sending, delivered, refused, and unsure, the last four with all 28 of the stand-in's questions waiting:

![iPhone](shots/ios-phone.png)
![Android](shots/android-phone.png)

iPhone Duo open on its side, the keyboard up: the conversation, a ticket, a reply.

![Open](shots/ios-duo-open.png)
![Open, Material](shots/android-duo-open.png)

Folded, the keyboard up: each at one line, then full.

![Folded](shots/ios-duo-folded.png)
![Folded, Material](shots/android-duo-folded.png)

Sent on the Duo with the keyboard up and questions waiting, with nothing scrolled by the script. A ticket there has little
room, so what the agent does now is left out, as the line under the title says it too. A refused message then shows all of why,
Not Delivered and Edit, also with the core's longest sentence. Its words may be partly above.

![Sent](shots/ios-duo-sent.png)
![Sent, Material](shots/android-duo-sent.png)

Icons are Material's in Chrome. An iPhone has SF Symbols: Send is an arrow up.

## Choices

- **The box stops short of eight lines where the room is small**: 40% of the window over the keyboard, and half of what a
  ticket's title and tabs leave. On the open Duo's side that is 5 lines in the conversation, and 2 or 3 on a ticket.
  At 7 lines the thread had one row left, which the two fades met on. The fades are now shorter in a short thread.
- **A reply on Needs you is the same box, with the card's gray under its glass**, and no +: a reply takes no files. It is an
  answer to a question and not a message in a thread, so it stays in its box until the runner takes it, as before.
- **A reply was behind the keyboard** in the list, so Needs you now scrolls to it, and as it grows.
- **No mic of our own.** The keyboard has dictation on both systems.
- **The web client's box is unchanged.** It shares the ticket page and Needs you, not this box.
- **Android now asks for the camera**, the first time Camera is chosen. Below Android 10 Camera isn't in the menu: it would
  need the whole phone's storage. Google Play may treat the camera as required and hide the app from devices without one.
- **An app updated over the air, without the new build**, has all but the box following the finger; iOS may refuse the
  camera with its old reason on show.

## Not changed here

A message that a busy agent takes into the turn it is on leaves the thread once taken: the core leaves that row out
(`glacier_thread.rs`, `Queued` as `Sent`), on the web too. The agent has it. It needs a ticket of its own.

## Look at first on an iPhone

- Swipe the thread down slowly with the keyboard up: the box stays on the keyboard, and doesn't jump as the finger lifts.
- The glass behind the box and +, light and dark, and in a reply's card.
- Type to eight lines and delete them: the box and the thread move together.

## Checks

- `npm run typecheck`, and `npm test` in `services/native`, with `outgoing.test.mjs` new. `sign.test` and `sign-proof.test`
  fail on this machine, which refuses `bwrap`; this change doesn't touch them.
- `shell-shots.mjs` and `duo-shots.mjs`, both looks, and `every-screen.mjs`. `duo-shots` now draws the box over a stand-in
  keyboard in all three places, and checks its padding, its height and that none of it is behind. Both scripts now check that a
  sent message and what became of it are on show with questions waiting, without scrolling to it: `duo-shots` with the
  keyboard up, in the conversation and on a ticket. It also checks that why a message was refused is whole, and names the
  ticket's agent on a ticket. `ticket-agent.test.mjs` checks those words with `npm test`.
- `services/web`: typecheck, token lint and the Glacier tests. `farcooler-client`: the thread's tests.
- Changed but not run, as they need a runner or a device: `runner-walk.mjs` and `pane-shots.mjs`.
