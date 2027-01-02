# Far Cooler native app

The Expo React Native app (ov-1945 spike; plan and walk in `reports/ov-1945/`).

    npm ci && npm test       the Node tests (test/*.test.mjs)
                             one `expo export` at a time on a machine, and one for an
                             unchanged tree (`scripts/one-export.mjs`)
    npm run updates:serve    the local test setup: update server and stand-in runner, on 127.0.0.1 only
    npm run updates:publish  export the JavaScript, unsigned, to the local update server
    npm run release:check -- <apk>  may this APK be given to anyone?

## The frame (ov-2243)

What every action does is one table, [`docs/app-navigation.md`](../../docs/app-navigation.md),
and one state machine, `services/glacier-core/src/select/navigation.ts` (ov-2242). Never move
the navigator yourself: call `place` (`src/wiring/place.ts`), which holds the model.
`routes.ts` makes the navigator show what the model says, and tells the model what the
system's own bar and Back did.
Which buttons lead out of each screen is the model's to say too (`WAYS`), and `ways.ts` draws them (ov-2366).
What is drawn goes by the model's `screenOf` alone, and `ways.ts` says what each screen has; a tab's hidden list is a screen of its own (ov-2370).

Workspaces, a list of chats, is up from the chat (ov-2246; [the report](../../reports/ov-2246/README.md)).
`wiring/front.tsx` has both, side by side where there are two columns. On a Mac and iPhone Duo those are the system's split view
(`wiring/split-front.tsx`, [ov-2370](../../reports/ov-2370/README.md)); elsewhere `OwnFront` draws them. The rows are `chatRows`
(glacier-core's `select/chats.ts`), drawn by `screens/Workspaces.ios.tsx` in SwiftUI and by
`workspaces-drawn.tsx` elsewhere. A workspace left stays in the store `aside`: a copy that nothing keeps
current, shown at once when it is opened again. Lists are never combined, so a selector takes the
workspace it is for. A screen with a list goes in `SpotAt`, which keeps its place per workspace;
`src/places/` writes the places down, and never what is typed.

`src/wiring/shell.tsx` puts it together: the work, and the chat with the orchestrator over all of
it (`chat.tsx`), as wide as is comfortable to read. `strip.tsx` joins them, in the system's own
accessory over the tab bar from iOS 26 and drawn at the list's foot elsewhere. The system's tab bar is over the page on
Android too, so what is at a page's foot must leave it room ([ov-2327](../../reports/ov-2327/README.md)). `slide.tsx` has the
finger, which on a phone the system's own views follow (`modules/fc-device`'s `ChatSlide`, ov-2271; [the report](../../reports/ov-2271/README.md)). The chat is made once and never moved, so it keeps its place and what is typed.
Down, or on its way, its conversation is hidden or still: it stays laid out and draws none of the words that come until it is up
(`still-words.tsx`). A Native run says what each opening and closing was like, and fails an iPhone's that draws a row
of the conversation; its frame times judge nothing ([why](../../reports/ov-2287/README.md)).
`src/shared/Frame.tsx`, which docks the orchestrator, is the web client's alone.

The tab bar and the headers are the system's own (ov-2091;
[the report](../../reports/ov-2091/README.md)). `src/wiring/tabs.tsx` has the four
tabs, each with a stack of its own; `tab-names.ts` names them, and five is the
most there can be, so a new screen gets a row on Home (ov-2095). A page whose title shrinks on iOS
must start with its scroll view (`src/screens/header.tsx`). A ticket's can't, so its page says when it shrinks (`src/screens/large-title.ts`). `AppNav` is Android's
rail and the web export's bar.

`src/App.tsx` only puts the app together (ov-2136). A screen registers from its
own file in `src/wiring/screens/`, and what screens share (the connection,
notifications, the workspace, the window) is wired in a file each in
`src/wiring/`. Give a screen something new there: `Wired` in `stack.ts` is made of
what those hooks return, so `App.tsx` needn't change.

On iPhone Duo (ov-2098) the app fills the display only when it is built with the
iOS 27.1 SDK, which `scripts/ios-sdk.sh` checks and GitHub's `xcode-27` image
has. Sizes come from the window (`src/screens/room.ts`), never the screen. The
system can keep a column at one side alone: it is taken off the width first, and
each box leaves only its own side's inset (`appLayoutOf`, `edgesOf`). On iOS the
system's bars are in that column.

From 620 wide the app has two columns (ov-2216): a tab's list, and beside it what was
opened from it, or "Nothing opened". Each tab is still one stack, which
`src/wiring/columns.tsx` draws as two of the system's. On a Mac and iPhone Duo from iOS 26 they are
the columns of the system's split view (`src/wiring/split.tsx`, [ov-2285](../../reports/ov-2285/README.md)), which
`split-plugin.js` has react-native-screens compiled with. An iPad keeps our own until a walk there
has pictures of the system's (ov-2340; the walk is [ov-2310](../../reports/ov-2310/README.md)'s). The list has the layout's own width
(300 upright, 320 on its side on iPhone Duo). Only half folded do the columns part at the fold,
which iOS says (`src/screens/fold.tsx`), by `columnsOf` (ov-2272). The chat crosses a flat
fold, and half folded has the part that what was opened has. With room for it too, it has a
column of its own at the right (`besideOf`, ov-2273, [the report](../../reports/ov-2273/README.md)).

The look is each system's own (ov-2089; [the report](../../reports/ov-2089/README.md)).
`src/shared/theme.ios.ts` names UIKit's colors and `theme.android.ts` Material's
roles; both take our accent, amber, green, diffs and spacing from `tokens.ts`,
which `node scripts/native-theme.mjs` (in `services/web`) writes from
`tokens.css`. Which system color draws what is `system-colors.ts`. Draw words
with `src/shared/text`, not React Native's `Text`, and in a size of `theme.type`,
so iOS grows them by its own styles. `test/system-look.test.mjs` holds the accent
to every ground.
Changes is a web page, so it takes the phone's text size from `changes-text.css`
(`src/dom/`), and its code scrolls sideways (ov-2194).

    npx expo export --platform web --output-dir DIR
    node --no-warnings --import ./test/ts-resolve.mjs --experimental-transform-types scripts/nav-walk.mjs DIR [--look android]     every row of docs/app-navigation.md about one workspace, at each size
    EXPO_OVERRIDE_METRO_CONFIG=test/split/app-metro.config.js npx expo export --platform web --output-dir SPLIT     the same app on a stand-in for the system's split view, for nav-walk.mjs
    node scripts/shell-shots.mjs DIR --out SHOTS     every width, light and dark, and turning the window
    node scripts/shell-shots.mjs DIR --out SHOTS --look android     the same in Material's look
    node scripts/duo-shots.mjs DIR --out SHOTS     iPhone Duo's two columns, the fold, and folding with something open
    FC_TEST_BUILD=1 npx expo export --platform web --output-dir TEST && node scripts/slide-walk.mjs TEST     the chat opened and closed: no row drawn, nothing laid out (ov-2271), the strip still ([ov-2301](../../reports/ov-2301/README.md))
    node --test scripts/table-shots.mjs     a conversation's tables and other Markdown, at iPhone Duo's sizes (ov-2268)
    node scripts/every-screen.mjs DIR --out SHOTS --text largest    every screen at the largest text, light and dark: nothing cut or past the side
    scripts/ios-shell-shots.sh build TESTS                               on Simulators (a Mac): first its UI test, scripts/ios-frame
    scripts/ios-shell-shots.sh shoot <test build's .app> TESTS SHOTS     upright and on their sides, iPhone Duo first
    scripts/ios-shell-shots.sh turn <test build's .app> TESTS SHOTS      and whether turning keeps the conversation

To take the Simulator screenshots in CI, run the Native workflow by hand with
`shell_shots` on. One Mac takes every size: iPhone Duo's are in the
`shell-shots-duo` artifact as soon as they are taken, and all of them, with the
logs, in `shell-shots`. Each step has a time limit (`scripts/ios-shoot.mjs`): the
job's log says `STUCK` and which one passed it, `stuck-*.txt` has the Simulator's
state, and `steps.tsv` each step's time. `OUT OF TIME` is a size whose time ended,
not a hang: a slow boot of iPhone Duo's takes the time of the sizes after it. The job can be run again for three days.
After a boot the log says what it waits for before it installs the app: the Mac's load and
memory, and `STILL BUSY` when it installs without them (`reports/ov-2139`).

With no Mac, `FC_SWIFTC=swiftc npm test` runs that script and its UI test on
stand-ins, and shows the turn check failing on a chat that loses its place
(`test/ios-frame.test.mjs`).

## Markdown (ov-2268)

A reply, a ticket's Brief and its notes are read by the web's own parser
(`services/web/src/client/glacier/components/prose/markdown.ts`), so the app
draws what the web does. `src/prose.ts` makes blocks of its tokens and
`src/screens/reply.tsx` draws them. A table's column widths are worked out from
its words (`src/table.ts`), so nothing moves once it is drawn; one wider than the
pane scrolls sideways by itself.

## The native parts (ov-2088)

`reports/ov-2088/README.md` says which parts are the system's on each platform.
Two of them are tried in a test build, on every Native run:

    farcooler-spike-test://tabs                        the app, saying where its tabs are
    farcooler-spike-test://rows-list?run=1             600 live tickets in our list
    farcooler-spike-test://rows-native?run=1           the same in SwiftUI's List or Compose's LazyColumn
    scripts/android-emulator.sh parts phone APK OUT PROVIDER    the check on an emulator (scripts/parts-walk.mjs)
    scripts/ios-shell-shots.sh parts UDID TESTS OUT    and on a Simulator, with the app installed

`test/board-search.test.mjs` types into the app's Board in Chrome. Its search field is the system's, which only a
device shows.
`test/board-list.test.mjs` needs no device: it scrolls the app's Board list in
Chrome at a phone's, an Android tablet's and an iPad's heights, and holds it to
120 rows at once. Nor does `test/tab-frame.test.mjs`: it turns the app's own
tabs in Chrome, over a stand-in with each system's rules for them (ov-2120). A
hidden list isn't told that it is, on either system, and may lose its place. So
every list is `KeptList` (`src/screens/kept-list.tsx`, ov-2169), which finds out
and comes back at its row. `test/kept-list.test.mjs` fails for a list that isn't
one. Home, Needs you, Board and Landings are each turned, opened and folded there while read (ov-2300).
A landing check runs both tests for a change to the app's source.
`test/title-apart.test.mjs` holds the Board's tabs below iOS's large title in Chrome (ov-2233), under a
stand-in header that changes height as the window turns and says so 100 ms late, as React Navigation does.
`test/duo-bars.test.mjs` folds, opens and turns the app's frame on an iPhone Duo's sizes (ov-2234), over iOS as its
pictures had it: a tab's new size comes late and is said once, a badge stays where it was written, and a keyboard
goes unsaid. So what measures the system's bars is made anew once the window is at rest (`src/wiring/settled.ts`).
`test/system-bars.test.mjs` holds what each system is asked for, and that every
tab and header has a name.

## Icons (ov-2090)

`src/shared/icons.ts` is the one list, for the app and the web client: a name, and
what SF Symbols, Material Symbols and Lucide each call it. Draw one with
`src/icons/Icon.tsx`, and give it the style of the text beside it as `like`: its
size, weight and color follow. A header button is made by `src/screens/header.tsx`
alone, since iPhone Duo's side bar needs a symbol and a title.

    npm run icons                             after a change to the list: Android's fonts and tab pictures
    (cd ../web && node scripts/sprite.mjs)    and the web's sprite

`test/icons.test.mjs` fails on a name one set lacks, on a file out of date, and on
an icon drawn another way.

## A photo or a file with a message (ov-2112)

The orchestrator's box and a ticket's have a + that opens the system's photo
picker, camera or file picker (`src/screens/attaching.tsx`, `pick.ts`). What is chosen waits above
the box, a photo as a small picture and any other file by name, and goes with the
message.

- **Limits** are the runner's, sent with each dial, and `glacier-core`'s
  `sync/attach.ts` holds files to them, as on the web. A file over them is
  refused without being read.
- **Over the bridge** a file goes in pieces of 384 KB, then the message
  (`src/runner/uploads.ts`). The hidden page sends it as the web does.
- **An iPhone's photo** arrives as a JPEG: agents don't read its own format. A
  screenshot stays a PNG.
- **Only the camera asks for a permission**, the first time it is chosen
  (ov-2236). The pickers are the system's. `app.json` gives Apple the three usage
  texts it checks an upload for, and blocks the other Android permissions
  `expo-image-picker` would add.
- The pickers are native code: this needs a new build, not an update.
- **To see it work with no device:** the `attach` flow of
  `reports/ov-2104/src/app-walk.mjs`.

## The message box (ov-2236)

The orchestrator's conversation, a ticket and a reply on Needs you have one box
(`src/screens/message-field.tsx`). A message leaves it for the thread at once, as
a bubble that says Sending, Delivered or Not Delivered
(`src/screens/outgoing.tsx`). Its state is `glacier-core`'s (`Draft.out`,
`select/outgoing.ts`, `sync/arrivals.ts`), and is kept on the phone. One that may have
arrived stays until the person sends it again, takes it back or removes it: no row of
the thread can tell that it did. The web keeps its own box.

On an iPhone UIKit keeps the box and the conversation on the keyboard, in the keyboard's own animation
(`modules/fc-device/ios/KeyboardFollow.swift`, ov-2314), which needs a new build. Don't lay a page out for the keyboard
there: `src/screens/follows.tsx` says what a page is told and when. `scripts/ios-shell-shots.sh parts` measures each
frame of it on a Simulator. An animation added in the middle of a move has to say when it begins, or it is behind by as long as
the main thread is busy (`test/keyboard-follow.test.mjs`, ov-2333). Android still makes room by React Native's `KeyboardAvoidingView`.

What is copied is pasted by the system's own menu and keyboard (ov-2385), which needs a new build: one from before says so by
having no `FcDevice.rooms`, and works as it did. `WordsRoom` (`modules/fc-device`) lies under the words and fills the field. It
gives a press on the field's padding to the system's text view, whose menu a long press then brings, and takes a pasted
picture by `UITextPasteDelegate` or `OnReceiveContentListener`. The picture waits above the box like one that was chosen.
Words are left to the text view. A reply on Needs you takes no files: an iPhone offers no Paste for a picture there, and
Android says that it can't be sent. The native parts' UI tests paste on each Native run (`FrameTests.swift`'s
`testTheBoxPastes`, and `paste` in `scripts/parts-walk.mjs`, for which the test passkey provider is the app that copies).
`scripts/duo-shots.mjs` draws the box over a stand-in keyboard.

## Pictures in a conversation (ov-2205)

A picture an agent sent, or the person did, is drawn in its row in the orchestrator's
thread and in a ticket's Activity (`src/screens/pictures.tsx`), and a tap opens it
full screen (`viewer.tsx`; its sums are `zoom.ts`).

- **The runner decides** what is a picture and what is drawn unasked, as on the web.
  A file is asked for by its row and place. An image in a reply is a file that the
  agent sent under that name, or its alt text (`placed` in `src/prose.ts`): no
  address in a message is ever loaded.
- **Only near the screen** is one read: three rows past the view (`near.ts`), which
  every `KeptList` tells its rows.
- **The list keeps its place** because a picture's box has one height, whether it is
  loading, failed or drawn. Don't give it the picture's own.
- **Over the bridge** a file comes in pieces of 384 KB (`src/runner/downloads.ts`).
- **On the phone** it is a file in the app's cache (`src/local-picture.ts`), which goes
  once nothing keeps or draws it. Only PNG, JPEG, GIF and WebP by their own first
  bytes become one, and none over 64 million pixels.
- `test/pictures-page.test.mjs` draws and scrolls it all in Chrome. A pinch, and
  the systems' own decoding, are only for a device to show.

## The test build (ov-2044)

The device checks, the core's cost screen and the log the walks wait on talk to
`http://127.0.0.1:8787`, which on a phone is whatever app holds that port. So
they are only in a **test build**, made with `FC_TEST_BUILD=1`. The flag is off
by default, and a normal build has none of that code
(`test/test-build.test.mjs` exports the app and looks).

    export FC_TEST_BUILD=1                    # for every step below
    npx expo prebuild --platform android --clean
    (cd android && ./gradlew assembleRelease --max-workers 2)

- It alone may use cleartext HTTP, and its updates come from
  `http://10.0.2.2:8787`, the emulator's name for the computer it runs on
  (`test-build.js`).
- It is another app: package `dev.farcooler.spike.test`, links
  `farcooler-spike-test://`, its own Keystore and its own update runtime. Its
  checks sign with the key `fc-test-session`, which no runner enrolls.
- The walks (`scripts/android-walk.sh`, `core-walk.sh`, `lock-walk.sh`,
  `signin-walk.sh`, `pane-device-shots.sh`), and `native.yml`'s iOS smoke test
  and Android emulator walk (ov-2043), need one.
- **Always prebuild with `--clean` when switching** between the two. Gradle
  doesn't know about the flag and could reuse the other build's JavaScript.
  Bundling with the flag stops if `android/` or `ios/` was prebuilt without it.
- Never distribute one. The one exception is the owner's own iPhone, over
  TestFlight's internal testing (below). For `signin-walk.sh --play`, sign it with a key of its
  own and list `dev.farcooler.spike.test` with that certificate for canary
  (`proto/android-apps.json`) only while you walk it.

## A runner link asks first (ov-2045)

`farcooler-spike://runner?at=<the address farcooler web printed, URL-encoded>`
asks before it connects, and names the address. Nothing is sent to it until
Connect; Cancel keeps the current runner. `src/runner/choice.ts` holds the
rules. While connected, the chat says it is a local runner.

A walk adds `&ask=0` to skip the question. Only the test build heeds it.

## DOM pages are locked (ov-2046)

Script in a DOM component's page can't leave the page, call out, or read the
app's files. `src/dom/lock.ts` holds the rules and says which file applies each.

- **To add a DOM component:** write it in `src/dom/`, then export
  `lockedPage(YourComponent)` from `src/dom/pages.tsx` and draw that. It takes
  the component's own props and a `style`; web view options aren't the caller's.
  `test/dom-lock.test.mjs` fails on a component drawn any other way.
- **A page has no network.** It gets data from its props and asks the native
  side for the rest through an action. Only WebRTC works from a page.
- **A ticket's Terminal and Changes** (ov-2072) are the web client's own, in two
  such pages. `src/runner/pages.ts` says what each may ask of the runner, and
  only about the terminal or ticket it was opened on. Changes can take one
  approval: the one the runner's review offers on its ticket. The terminal's
  page has no wasm: it gets the core's decisions on each key as a table
  (`src/core/terminal-rules.ts`). A page that goes takes its script with it, so
  the native side lets go of its terminal for it. It does so too for a page
  behind another tab, which attaches again once it shows.
- **In development** (`expo start`) Metro serves the page over the network, so
  the policy and the network block are off. The navigation lock stays on.
- **To see it hold on a device:** `FC_TEST_UPDATE_KEY=<throwaway-key.pem>
  scripts/lock-walk.sh <apk> <shots dir>`, on a test build that pins that key's
  certificate. It tries the build's own pages and an update's, and tells both.

## The native code is pinned (ov-2146)

What Xcode and Gradle build into the app is named by hash in this repository, and
a build with anything else stops. It holds for the real app and a test build alike.

| Pin | What it covers | Who checks it |
|---|---|---|
| `Podfile.lock` | every pod's version, source and podspec checksum | `pod install --deployment`, before it downloads a pod, then `scripts/pods.mjs` |
| `pods.json` | React Native's and Expo's prebuilt archives, and the files of every pod CocoaPods downloads | `scripts/pods.mjs`, before Xcode runs |
| `gradle-verification.xml` | every plugin and library Gradle downloads | Gradle's dependency verification, on wherever `expo prebuild` has run (`gradle-pins.js`) |
| `gradle-pins.js` | Gradle itself | Gradle's wrapper |

**When a native package changes,** `npm test` says which pin was left behind. Write
them again from a clean checkout, and read the diff before committing: each new line
is code the app will run, and nothing after this asks where it came from.

    # The iPhone's, on a Mac. FC_TEST_BUILD must be unset.
    npx expo prebuild --platform ios --clean --no-install
    node scripts/pods.mjs pin

    # Android's, on Linux or a Mac. It adds what is new and drops nothing.
    npx expo prebuild --platform android --clean --no-install
    (cd android && GRADLE_USER_HOME=$(mktemp -d) ./gradlew --no-daemon --write-verification-metadata sha256 :app:assembleRelease)
    cp android/gradle/verification-metadata.xml gradle-verification.xml

- **No Mac at hand?** Let `native.yml` run. When a pin is stale, "Prebuild and
  install pods" fails and prints the change to `Podfile.lock` and `pods.json` as a
  patch. Read it, then apply it. Take the timestamps off first if the log has them.
- **A podspec's checksum depends on Ruby** (ov-2164). CocoaPods hashes the JSON it
  writes of a podspec, and Ruby's `json` before 2.8 (Ruby 3.3 and older) writes an
  empty list another way. The pins are of the newer way. `pods.mjs` translates, so
  any Ruby writes and passes the same pins. Don't copy `ios/Podfile.lock` over by
  hand: use `pods.mjs pin`.
- **Run the whole Android build**, not `--dry-run`: some files are asked for only
  as a task starts. And with an empty Gradle folder, as above: Gradle leaves out
  some of what it already has.
- **`aapt2` has a file for each kind of computer,** and Gradle writes only the one
  it used. The list needs `-linux.jar` and `-osx.jar`: hash the other from
  `https://dl.google.com/dl/android/maven2/com/android/tools/build/aapt2/`.
- **When Expo's template moves to another Gradle,** the prebuild stops. Its hash is
  at the address in `gradle-pins.js` with `.sha256` added.
- Not pinned here: Xcode, CocoaPods, the JDK and the Android SDK, which are the
  computer's own.

## A release build (ov-2049)

A build made without `FC_TEST_BUILD` is the real app. It sends nothing in
cleartext, asks for updates over `https://`, and keeps its data out of Android's
backups. `release-profile.js` reads the project `expo prebuild` wrote and fails
the prebuild if any of these isn't so.

    npx expo prebuild --platform android --clean
    (cd android && ./gradlew assembleRelease --max-workers 2)
    # sign it with the release key, on the owner's machine:
    apksigner sign --ks <release keystore> --out app.apk android/app/build/outputs/apk/release/app-release.apk
    npm run release:check -- "$PWD/app.apk"

- **Give out no APK that `release:check` refuses.** Gradle signs a release with
  React Native's debug key, which is public: anyone could sign an "update" to
  that app. The check passes an APK only if every certificate it is signed with
  is listed for its package in `proto/android-apps.json`, and never passes a
  test build. The list is empty today, so it refuses every APK.
- It needs `$ANDROID_HOME`'s build-tools, and Java: JDK 21 to run Gradle and
  JDK 17 for React Native's plugin, which Gradle may not download itself.
- **The real app can't open a `farcooler web` address** (`http://127.0.0.1:…`):
  that is cleartext, to a port any app on the phone can hold. Use a test build
  for that until the app reaches runners another way.
- `expo start` serves over `http://` too. Android's debug builds allow it; on iOS
  use a test build.
- `updates.farcooler.com/native/manifest` isn't served until the owner deploys
  `services/updates` (`reports/ov-2106/README.md`). Until then the app finds no
  update and runs the JavaScript it was built with.

## The Mac app (ov-2260)

The iPhone app's own project and JavaScript, built with Mac Catalyst. There is no second app and no screen of its own.

```
npm ci && npm run core
FC_TEST_BUILD=1 scripts/mac.sh build <folder>          # unsigned; prints the .app's path
scripts/mac.sh open <the .app> <folder for pictures>   # the chat and the four lists, at three widths
```

It needs a Mac with Xcode 27.1 and CocoaPods. In CI, run Native by hand with `mac`; no push or pull request builds it.

- **`mac-catalyst.js`** makes the project the Mac's, and says why each change is there. `FC_MAC=1` adds it, and
  `scripts/mac.sh` sets that. Don't load it otherwise: a file the config loads is in the app's fingerprint, and
  the iPhone's and Android's builds would stop taking updates.
- **`ios/` is the Mac's after a Mac build.** For an iPhone build, run `expo prebuild --clean` again.
- **On a Mac `Platform.OS` is `ios` and `Platform.isPad` is true.** `Platform.isMacCatalyst` tells it apart.
- **Its cache is every program's,** since it isn't sandboxed: `~/Library/Caches`. Take a folder there from `src/cache-folder.ts`,
  which puts it under the bundle ID on a Mac, and never from `Paths.cache`.
- **Its pods are pinned apart from the iPhone's,** in `mac/`, since most are compiled here. After a native package changes,
  write them too: `FC_MAC=1 npx expo prebuild --platform ios --clean --no-install`, then `FC_MAC=1 node scripts/pods.mjs pin`.
- **`.github/workflows/mac-app.yml` makes the app the owner installs** (ov-2264): Developer ID, notarised, a download. Only
  the owner can start it, from `main`; the steps are in `reports/ov-2264/README.md`. `scripts/mac-app.mjs` says what the app
  claims, `scripts/mac-profiles.mjs` makes its two profiles at Apple and is the only file that changes anything there, `scripts/mac-sign.sh` signs it, and `scripts/mac-open.sh` opens it on a Mac with no key.
- **Its updates are off** until `mac/updates.json` names a lasting key and a feed. Then `scripts/mac-updater.sh` puts Sparkle
  in, which `scripts/mac-update-proof.mjs` tries in Native's `mac` job.
- `src/test-setup/mac.ts` asks each native part whether it works there. `reports/ov-2260` has what each needs.

## TestFlight (ov-2067)

`.github/workflows/testflight.yml` signs the normal iPhone build and uploads it
to TestFlight's internal testers. Only the owner can start it, from `main`. The
steps are in `reports/ov-2067/README.md`.

- On iOS the app is `com.farcooler.ios.canary`, the old canary app's record.
- `scripts/testflight.mjs check` asks Apple whether an upload can work, and
  changes nothing. `scripts/testflight-sign.sh` signs and uploads.
- With no `certs/certificate.pem` committed, `app.config.js` turns over-the-air
  updates off, so a new version is a new upload.
- An entitlement the app gains must be in `testflight.mjs`'s `claims()`. The
  archive job stops when prebuild's list differs.
- The app claims Associated Domains, for passkeys (below). An upload stops until
  that capability is on for the bundle ID.

## Google Play (ov-2266)

The Android app is `com.farcooler.android.canary`, the old app's package, so it
updates the old canary app where that is installed. To send a build to Play's
internal testing, run **Android to Play** (`.github/workflows/android-play.yml`)
on `main`, from Actions or with `gh workflow run android-play.yml --ref main`.
Nothing else starts it.

- The versionCode is the commit count, or one above the highest Play has
  (`scripts/play.mjs`).
- The bundle is built with no secret, then signed by another job with the upload
  key (`scripts/play-sign.sh`). Gradle's own signature, from React Native's
  public debug key, is taken out first.
- It is arm64 alone, and nothing is cached.
- The launcher's icon is the web client's master. `npm run icons` draws the front
  layer from it (`src/icons/launcher.png`).

Play signs what phones install with a key of its own, and a passkey counts only
for a certificate in `proto/android-apps.json`. To read that certificate from
Play, run the same workflow with `certificate_only`
(`gh workflow run android-play.yml --ref main -f certificate_only=true`). It
builds nothing, and its notice has the fingerprint and says whether it is listed
(ov-2317).

[The report](../../reports/ov-2266/README.md) has what Android still lacks.

## Passkeys on an iPhone (ov-2053)

iOS shows the app the passkey sheet only when both of these name each other:

- The app is signed with `webcredentials:<app host>` (`ios.associatedDomains`
  in `app.json`).
- That host's `/.well-known/apple-app-site-association` lists the app. The
  list is `services/web/src/apple-apps.json`, and the owner's Apple Team ID is
  `TEAM` in `apple-association.ts`. Both are empty, so no iPhone build signs in
  yet. The app's entry is `com.farcooler.ios.canary`, and the test build's is
  `dev.farcooler.spike.test`.

A runner can't tell the app from the host's own page, so that list is the only
gate. List the test build for canary only while you try it. Taking an app off
is slow: Apple and the phone both keep a copy, for a day or more. To stop a
test build at once, delete it from the phone and expire it in TestFlight.

"Try a passkey with no runner" on the test build's "This device" screen needs no
computer. It makes a passkey and signs a made-up login. "Send the result"
shares public keys and signatures, in the shape of one host in
`test/fixtures/ios-signin.json`. On a real iPhone it is the one sign-in check:
nothing there makes `127.0.0.1` the computer's, so the app never asks it. The
steps to install through TestFlight are in `reports/ov-2053/README.md`.

## A runner somewhere else (ov-2022)

Under **Account** the owner signs in, uses their passkey once, and picks a
runner. The app dials it over WebRTC through the relay, as a browser does, and
opens on it again next time.

Opening the app lands on the chat, and so does connecting (ov-2243). With no runner
in use it opens on Account, to sign in. A tapped notification opens what it
names instead.

- **In the hidden page:** the WebRTC connection and fc-web's SSH session
  (`src/dom/GlacierCore.tsx`: `tunnelOpen`, `linkLogin`, `linkEnroll`, `linkKeep`). It has no
  token, key or pin of its own.
- **On the native side:** the relay sign-in (`src/account/relay.ts`), the pins
  and session keys (`src/account/phone.ts`), the two signers
  (`src/signin/bridge-signers.ts`), and the dial (`src/runner/remote.ts`).
- **Pins** come only from statements the owner's passkey signed in a browser.
  The checks are the web client's own `pins.ts` and `vault.ts`, run in Hermes over
  `src/signin/web-crypto.ts`. A runner with no pin is never dialed.
- **Prompts:** the passkey's sheet shows only after a press. A reconnect uses
  the session key. If the runner refuses that, the app stops and shows Connect.
- **The session key** (ov-2048) signs only while the phone is unlocked, so a
  reconnect on a locked phone waits and tries again. On Android 12 to 14 a face
  unlock isn't enough for it: unlock with the PIN, or press Connect. A phone
  with no secure hardware for the key keeps none, and each connection asks for
  the passkey. Only a test build and the Simulator use a software key.
  Its sealed blob is in the app's defaults on an iPhone, and in the Keychain on a Mac,
  where every program can read an app's defaults (`ios/SessionKeys.swift`, ov-2264).
- **A key that lasts** (ov-2167). Once a key is enrolled, and on each connection by
  one that still ends, the phone's own module says what shows that its hardware
  holds the key (`provePhoneKey`), and the runner keeps it until it is revoked: no
  more prompts, renewals or reminders. An iPhone asks Apple's App Attest, in
  `modules/fc-device/ios/PhoneKeys.swift` and nowhere else, since what Apple signs
  is only as good as the code that asks. Android has the Keystore's certificates.
  No connection waits for it. If it fails, the key ends in seven days, and the app
  tries again on a connection six hours later. The Simulator and test builds always
  fail it. Signing out has the runner in use take the key off its list.
- **Renewing a key that ends** (ov-2115, `src/account/renewal.ts`). In a key's last two
  days Home, Needs you, Runner and Account offer to renew it, and an iPhone
  shows one notification of its own a day before the end
  (`src/notices/reminders.ts`). Nothing extends a key: Renew connects again
  with the passkey, once, and the runner puts a new key in the old one's place.
  The relay is told of the new key first. The old key's notice key opens what was
  sealed to it until that key's own end, and no longer.
- **A key from before notifications** (ov-2160). A key enrolled before the app
  read notices has no notice key, so every push keeps the relay's fixed words.
  Once notifications are on, those screens offer the same renewal at any age, and
  Account says which runners' notifications can't say what they are about. Each
  runner has one offer on a screen, with both reasons when its key is also about
  to end. Renewing takes a touch because the runner takes a notice key only under
  the passkey's signature: a page on a connection the session key made could otherwise name a
  key of its own, and go on reading summaries after it was closed.
- **Android** signs in only once its release certificate is in
  `proto/android-apps.json`. A test build has no account sign-in on Android,
  since the link scheme belongs to the real app.

`npm test` covers the rules. `scripts/remote-walk.mjs` runs the exported page in
headless Chrome against a stub relay, a real sshd and a real workday core; its
header has the command. `reports/ov-2022/README.md` has the owner's steps.

## Coming back to the app (ov-2365)

iOS ends the connection of an app in the background, so this is the usual way in and is never called a loss.

- **The runner holds the session** for 15 minutes, so the app asks for that one first and moves it to the network
  it is on now (`src/runner/back.ts`). One that is gone is dialed anew at once. A new one is dialed beside it
  only when the runner hasn't answered in 6 s, or the path isn't back 12 s after it did (`src/runner/link.ts`).
- **A path that goes while the app is open** is moved the same way (ov-2382), and silence ends no session meanwhile.
- **What was read before is shown at once**, with one small turning mark in the page's header or the
  chat's head, and the answers held. The line comes when a
  try has failed, or ten seconds after the app came to the front (`src/connection.ts`).
- **The check** is `scripts/reopen-walk.mjs`, whose header has the command: it takes the app away past the connection's
  end and back, and says how long live rows took. `reports/ov-2365` and `reports/ov-2382` have the times.

## Which workspace (ov-2113)

Each list and the chat show the workspace's name. Workspaces, the strip's swipe and its
long press go to another, at the place it was left.

- **Which one is on show** is the connection's to say (`src/runner/link.ts`): the one
  asked for, else the one remembered for this runner (`src/account/phone.ts`), else
  the runner's first. Signing out forgets them all.
- **The names** are `workspaceNames` (glacier-core): a repository's own name for its "Main", and a second
  line only where two would read the same.
- **The list is live**, and a workspace made since is in it. A runner from before the rows gives names alone, at each connection.
- **A tapped notification** opens the workspace it is about (`workspaceOf` in
  `src/notices/shown.ts`). One naming things in several opens Workspaces,
  since no list has them all.

## Notifications on an iPhone (ov-2075)

What needs you arrives through APNs. The runner seals what it is about to a key
only this phone holds, and the phone opens it.

- **The key** is made when the app enrolls a session key with a runner
  (`src/runner/remote.ts`), one per runner, and is deleted with it. It is in a
  Keychain group of its own (`modules/fc-device/ios/NoticeKeys.swift`).
- **The extension** (`modules/fc-device/notify/`) opens each push before iOS shows
  it. `notify-extension.js` adds it to the Xcode project at prebuild. It reads
  that one Keychain group and nothing else of the app's: no sign-in, no session
  key, no network. A push it can't open keeps the relay's fixed words.
- **The app** (`src/notices/`) tells the relay where Apple reaches this phone
  (`register.ts`), takes handled notifications down, and opens what a tap names
  (`shown.ts`). The person turns notifications on under Account. A new key on a
  runner (ov-2130) opens Account on that key, which the runner names by a hash.
- **Devices** (ov-2206), on Account, are the phones, browsers and devices that can
  open the runner in use (`src/runner/devices.ts`). A key is revoked with no prompt. Removing a
  device is signed by the passkey, which signs that one removal and no other request
  (`src/signin/removal.ts`), whatever the hidden page asks for.
- **To give the extension another entitlement,** change `notify-extension.js` and
  `testflight.mjs`'s `extensionClaims()` together. The archive job stops when they
  differ, and the signing job refuses any that isn't claimed.
- **To check its Swift:** `node --test test/notice-swift.test.mjs` on a Mac, which
  native.yml's Simulator job does. It opens the fixture the runner's Rust sealed.

Android has none yet. A Simulator can't register with Apple. On a real iPhone, a
build with no provisioning profile to read is a TestFlight or App Store one, so
its token is Apple's production service's (`register.ts`). iOS announces every token
it is asked for to the app's token listener, so that listener must never ask for one.

## Crashes and failed screens (ov-2103)

A normal build logs nothing. Instead the phone keeps what went wrong and its
owner's runner files each as a ticket (`crates/daemon/src/crash_reports.rs`).

- **What is kept:** a native crash (iOS's MetricKit tells the app on a launch
  after, `modules/fc-device/ios/Crashes.swift`), a JavaScript error nothing
  caught, and a screen that failed to draw. `src/faults/native.ts` starts
  before the rest of the app.
- **What a report holds:** the error's class, offsets into the app's own code,
  the screen's name, and the app and system versions. No text of an error's own
  is read into one (`src/faults/report.ts`): a message can hold anything.
- **Where an Objective-C exception was thrown (ov-2312):** MetricKit gives only the
  thread that ended, and may not give the exception's name. So as one ends the app,
  `Crashes.swift` writes its name and its throw's offsets to a file, never its
  message, and the next launch puts them in that crash's report. Such a report's
  frames start at the throw, in `CoreFoundation` and `libobjc.A.dylib`. One that starts
  in `libsystem_kernel.dylib` is where the app ended: no such exception was written
  down, or the phone has iOS 16, which doesn't say which process crashed. In
  about the first ten seconds expo-updates throws a new exception in place of
  a fatal one React Native handed it, so the frames are then expo-updates' own.
- **Where it goes:** the runner the owner's passkey pinned, over the session the
  app already has, when it connects (`src/faults/send.ts`). The core first asks
  that runner whose this phone is, and sends nothing to a runner that is someone
  else's. An error that keeps happening is one call a connection.
- **Whose they are:** the account signed in. Signing out forgets them all, and so
  does another account signing in after a sign-in that ended by itself
  (`src/account/native.ts`). The same account finds its own again.
- **An answer lost on the way:** each send has an id the phone keeps until the
  runner answers, and the runner counts an id once. Only `invalid-argument` drops
  a report for good; after a timeout or anything else it waits for the next
  connection.
- **A failed screen** shows a sentence, Try Again and a way out
  (`src/faults/Held.tsx`). Try Again is filled only where it isn't one of two
  columns: the window has one filled button. A DOM page that fails does so through
  `src/dom/locked-page.tsx`. A new screen in the stack has this already.
- **Account** lists each one, how often it happened, and whether it was sent.

To see failed screens without a phone, with the real core in `.fc-web`:

    npx expo export --platform web --output-dir DIR
    node scripts/failed-screen-shots.mjs DIR --out SHOTS

`FC_SWIFTC=swiftc` and `test/crash-swift.test.mjs` check the Swift that reads a
crash down, on a Mac or with Linux's Swift. `Crashes.swift` itself needs Xcode. Offsets are read with the build's
source map (JavaScript) or dSYM (native). An Android native crash isn't kept yet.

`test/mac-swift.test.mjs`, with Linux's Swift, compiles the Mac's own Swift for the Mac the app asks for, and fails where a name of a newer
macOS isn't asked for first (ov-2285). A name new to those files goes in its stand-ins, with its version from Apple's documentation.

## Over-the-air updates are signed (ov-2007)

The app downloads only updates signed by the owner's key. `app.json` pins
the certificate (`updates.codeSigningCertificate: ./certs/certificate.pem`,
keyid `main`, `rsa-v1_5-sha256`), and the build compiles it in. On every check,
expo-updates refuses a manifest that has no `expo-signature`, names a
different keyid, or doesn't verify against that certificate. The manifest lists the SHA-256 of the bundle and of each asset, and expo-updates
checks those too, so the one signature covers everything the update ships.
`test/signing.test.mjs` shows a good update being taken and these updates
being refused: unsigned, signed by another key, changed after signing,
garbled, for another build, and a certificate not issued for code signing.

**An update for another build is never run.** expo-updates may download one that
the owner signed, but it picks only an update with its own runtime to run.

**The algorithm name in `expo-signature` chooses nothing.** The app always
verifies with RSA and SHA-256. expo-updates has code that logs a name other
than the pinned one and verifies anyway, but in 58.0.24 no name reaches it:
reading the header refuses every name except `rsa-v1_5-sha256`. A test reads
both in the installed package.

**Keep `metadata` empty in signed manifests.** The server's
`expo-manifest-filters` header is unsigned, and it filters on the keys there. An
update that fails a filter loses to any other signed one, an older one included.
So one key, such as a channel, would let the server force a downgrade.

### When updates stop coming (ov-2050)

Nothing signed says "there is no newer update", so a server can hold one back.
**This device** (under Home) is where that shows:

- The date of the running update, or of the build for the JavaScript inside it.
  This is the only sign of a server that keeps answering "nothing new", which
  counts as a check that succeeded.
- A warning once no check has succeeded for 14 days, counted from the first
  launch if none ever has. A check fails if the server can't be reached or its
  answer doesn't verify. One that finds an update counts once that update is
  downloaded.

A build with no certificate to pin takes no updates, says so, and never warns.
`src/updates.ts` holds the rules.

### Until Jan 6, 2027: a temporary key in GitHub (ov-2159)

The rules below are for the owner's own key. Until it exists, updates are
signed by a temporary one in GitHub's `update-signing` environment, by
`.github/workflows/native-update.yml`, each after the owner's approval. A run
first passes the app's type check and tests and the update server's tests, for
the commit and for `main`, whose scripts sign it: CI's landing lanes have none of
them. The key's certificate is named temporary and ends after 30 days, and only
the canary app pins it (`update-certificate.js`). Once the owner's own certificate is on
`main`, that workflow refuses every run. `reports/ov-2159/README.md` has the
steps, how to stop at once, and how the swap goes.

### Where the key lives

- **The private key** (`private-key.pem`) stays on the owner's own machine,
  outside any git checkout: `~/.config/farcooler/update-signing/`, mode 600.
  It is encrypted with a passphrase, so a copy of the file isn't a copy of the
  key. `local/sign.mjs` refuses a plaintext key and one inside a checkout, and
  `.gitignore` keeps out `keys/` and `*private-key*.pem`.
- **Sign on a machine where no agents run**, and nothing else you don't trust.
  The passphrase protects a stolen file. It can't protect you from a program
  running as you while you type it, or one that edits `sign.mjs`. The packages
  that make the export are kept from both ("What the export can reach").
- **Never on the update host.** The host (`services/updates`, a Worker and an
  R2 bucket; `local/server.mjs` on your computer) holds signed manifests and assets, nothing else. It
  builds no manifest and signs nothing. It serves `manifest-<platform>.json`
  as stored and puts its `manifest-<platform>.sig` in the `expo-signature`
  header. Someone who controls the host can stop updates or serve old ones,
  but can't make the app run code the owner didn't sign. A test checks the
  server imports no signing code.
- **Not in CI secrets** either, but for the temporary key above. A key CI could read would be as easy to
  reach as the deploy itself (S-1, ov-1922 question 4). Releases are signed
  by hand, on the owner's machine.
- **The certificate** (`certs/certificate.pem`) is public and committed. Each
  build pins the certificate it was built with. CI's never-distributed test
  builds pin a throwaway one instead.

### How a release signs

1. On that machine, which runs Linux, in a clean checkout of `main` you have
   just pulled, run this in a terminal, from `services/native`:

       node local/sign.mjs <commit> \
         --key ~/.config/farcooler/update-signing/private-key.pem \
         --origin https://<update host> [--platform ios]

   It needs bubblewrap (`/usr/bin/bwrap`), Node, git, python3, clang, a C
   compiler, the Rust toolchain in `rust-toolchain` with the
   `wasm32-unknown-unknown` target, binaryen's `wasm-opt`, and the network
   without a proxy. It signs only what it exports itself:
   - It makes its own checkout of `<commit>`, installs the locked packages,
     builds the core's wasm, and exports, all in a sandbox (below).
   - It shows the commit, runtime, bundle hash and date. **Check that the commit
     is the one you mean and the date is right**, then type `sign`.
   - It asks for the key's passphrase. There is no flag or variable for it.
   - It refuses an export dated in the future, or no newer than the last release
     signed for that runtime. It also refuses a key that doesn't match the
     certificate in that commit.
2. Upload the directory it names, under `local/store/`:

       node local/upload.mjs <that directory> --account <Cloudflare account ID>

   It asks for the access key of an R2 token that can write to the bucket
   `farcooler-native-updates` alone. It uploads nothing an app would refuse, puts
   the manifest up last, then asks the host for the update as a phone would. The
   asset URLs under `--origin` are part of what's signed.

#### What the export can reach (ov-2145)

The export runs hundreds of packages' code just before you type the passphrase,
so `sign.mjs` treats it as hostile. `local/apart.mjs` runs it in bubblewrap:

- **Files:** it writes one throwaway folder. It can read `/usr`, a few files of
  `/etc` and the build tools. Your home, the key and the checkout you run
  `sign.mjs` from aren't there.
- **Before it starts:** nothing the commit can choose runs outside the sandbox.
  `rust-toolchain` must be a plain version, such as `1.100.1`, that rustup has
  installed already: rustup would run a program of the commit's for a path. Your
  git config's filters don't run on the checkout.
- **Processes and terminal:** it sees only its own, and has no terminal.
- **Network:** a proxy that connects to npm's registry and crates.io alone, and not
  your localhost. Other sites share their CDN, so hostile code could still send
  out what it sees, which is nothing of yours.
- **Kernel keyrings:** it may make no call for them, so it can't read yours.
- **Afterwards:** `sign.mjs` asks you nothing until everything the export started
  is dead, `setsid` or not. It then takes plain files alone from the folder: a
  link, or a name outside the update, stops the release. It keeps only the files
  the update names.

It doesn't protect you from a hole in the Linux kernel, or from a bad bundle: a
hostile package can still change the update you are about to sign.
`test/sign-proof.test.mjs` runs an attack on the real signer, and the same
attack without the sandbox, where it works.

**On a Mac it refuses to sign.** macOS has no such sandbox. Use a Linux
computer, or a Linux virtual machine on the Mac that shares no folder with it,
and keep the key, the checkout and the tools inside. It must run x86-64 programs:
React Native's `hermesc` for Linux is built for nothing else. An Apple silicon
Mac needs Rosetta in the virtual machine for that, which nobody has tried here.

Ubuntu lets bwrap make a sandbox only with an AppArmor profile for it. If the
export stops at once with an error from `bwrap`, look for
`/etc/apparmor.d/bwrap-userns-restrict`, which Ubuntu's `apparmor` packages have.

`releases.json`, beside the key, is the list of what was signed. Keep it with the
key: without it, `sign.mjs` can't tell that a release is older than the last one.

`npm run updates:publish` only exports, for the local update server. What it
writes is unsigned, and the app refuses it. Set `FC_TEST_BUILD=1` to export for a
test build; without it, it needs `--origin https://<update host>` (ov-2049).

### The owner's one-time setup

Run these on the machine you'll sign on, from `services/native`. They need
OpenSSL 3 (`openssl version`; on a Mac, `brew install openssl` and use
`$(brew --prefix openssl)/bin/openssl`, not the built-in LibreSSL). The key is
encrypted before it reaches the disk. OpenSSL asks for the passphrase: use a
long random one from your password manager.

    mkdir -p ~/.config/farcooler/update-signing certs && chmod 700 ~/.config/farcooler/update-signing
    (umask 077; openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 \
      | openssl pkcs8 -topk8 -v2 aes-256-cbc -v2prf hmacWithSHA256 -iter 1000000 \
          -out ~/.config/farcooler/update-signing/private-key.pem)
    openssl req -x509 -new -sha256 -days 3650 -subj '/CN=Far Cooler updates' \
      -addext keyUsage=critical,digitalSignature -addext extendedKeyUsage=critical,codeSigning \
      -key ~/.config/farcooler/update-signing/private-key.pem -out certs/certificate.pem
    head -1 ~/.config/farcooler/update-signing/private-key.pem    # -----BEGIN ENCRYPTED PRIVATE KEY-----
    git add certs/certificate.pem    # the public half only

Don't use `expo-updates codesigning:generate` for this: it writes the key in
plaintext. Keep an offline copy of `private-key.pem` somewhere other than the
password manager that holds its passphrase, then commit
`certs/certificate.pem`. Builds made after that commit pin your certificate.

**Changing the key needs a new native build.** The certificate is compiled
into each build, and expo-updates has no revocation. If the key is lost, no
update reaches the installed builds until they install a new build. If the
key leaks, ship a build that pins a new certificate. The old builds keep
trusting the leaked key until they're replaced.
