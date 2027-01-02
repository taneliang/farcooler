# ov-2356: the stand-in XCUITest knows navigation bars and search fields

ov-2343 made `FrameTests.swift` use `navigationBars`, `searchFields` and `matching(NSPredicate)`, which
`test/frame-check/XCTest.swift` lacked. `FrameTests.swift` is not changed here, so its edge measurements are as they were.

The stand-in now has them. Linux's Foundation can't make an `NSPredicate` from a format, so the stand-in has its own,
and stops on any format but the one it models. The modelled title, search field and first row start at one edge.
`FC_PANE=ragged` moves the title 4 pt, and the picture test checks that the real UI test fails for it.

## The check before landing

`test/frame-check/compile.sh typecheck` type-checks the UI test on the stand-ins: 3.6 s here with Swift 6.4.4. The
landing check and the quick checks before the reviews run it when the change touches `scripts/ios-frame`,
`test/frame-check`, `RiseLook.swift` or `TypedLook.swift`. `bin/xcodebuild` builds with the same script.

**It does not check anything on the landing machine yet.** That machine has no Swift compiler, and the step there prints
`NOT CHECKED` and passes. To turn it on, install a Swift toolchain (6.4.4 for Ubuntu 26.04 from swift.org, about 1.1 GB
to download) and put `swiftc` on the engine's PATH, or name it in `FC_SWIFTC`. It was not installed here: that is a
change to the machine. A text comparison of the names used against the names defined would not be a type check, so
none was made.

## What was run

With Swift 6.4.4 downloaded into the build folder: `ios-frame`, `split-view`, `column-insets` and `typed-look` tests
(26 of 26), `scripts/landing-policy-test.py` (133), and the type check, also with a member taken out of the stand-in
(it fails). Nothing was run on a Mac.
