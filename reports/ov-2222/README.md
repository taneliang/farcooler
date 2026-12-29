# ov-2222: a tablet's walk swiped the wrong column

**Nothing here has run on an emulator, a Simulator or a device.** This host has no
Android emulator or Xcode. native.yml's next run is the proof. The Swift UI test
was compiled and run on our stand-ins for XCTest, with Swift 6.4.4 from swift.org
(signature checked); that says nothing of what Xcode or iOS do with it.

## Which it was

The walk swiped in the wrong column. It did not show that the list refuses a swipe.

A link to `rows-list` opens Home with that page over it. With two columns, Home's
list is the first and the 600 rows are in the second. On the 800 dp tablet the
first column ran to 392 dp (the 72 dp rail and a 320 dp list). The walk swiped at
35% of the width, 280 dp, which is Home's list. Both checks ended with the
deepest row one short of the rows first made (44 of 45, 28 of 29): neither list
had moved at all.

Nothing in the code lies over the second column while a page is open there: the
orchestrator's pane is `display: none`, and the view that measures the columns
takes no touches. So the app is unchanged, apart from a test ID in the check's
own screen. Whether a finger scrolls the list there is for the tablet step to show.

## The walk

- Android opens the rows without `?run=1`, asks `uiautomator` for the list's box,
  then opens them again to run. A list whose tickets change never comes to rest,
  and `uiautomator` then gives no screen (the failed run's log says so).
- iOS swipes in the column that the line under the list spans, where it used to
  swipe the middle of the screen. That was the wrong column on iPhone Duo too.
- The stand-in phone runs the walk at phone, tablet and iPhone Duo sizes, and a
  swipe outside the list's box moves nothing.

## The Swift stand-in

The first try at this left `test/frame-check` behind, so the UI test no longer
compiled there. It now gives an element a frame, the line under the rows spans
their column, and a drag scrolls the rows only from inside it. The rows are run
at iPhone Duo's and iPad mini's sizes too, and once with a list that takes no
swipe. Only the rows are judged at those sizes: `parts` is for a phone, and on a
Duo the tabs' tests find it can't be turned upright.

Compiling it showed a second break, from ov-2217: `Reading.swift` looks for the
newest question without its backticks, and the stand-in's thread still had them,
so the turning test failed. It passes on the commit before ov-2217. The stand-in
now words a question as the app does. `test/ios-frame.test.mjs`: 10 of 10 pass.

## `gh run download`

No file path is at fault. `gh` 2.46.0 (Ubuntu's, with a backported security fix)
refuses any download of one named artifact into the current folder, before it
reads a file:

    $ gh run download <run> -n android-emulator
    error downloading android-emulator: would result in path traversal

The same with `-D .`. These work:

    gh run download <run> -n android-emulator -D android-emulator
    gh run download <run>

Reproduced against a local fake API, with names like the walk's (`dex.Vvaw/…`
included). The real artifact was not downloaded: this session's token was
refused. It is [cli/cli#10007](https://github.com/cli/cli/issues/10007), fixed in
later releases. Nothing in the artifact can change it, so it is unchanged.
