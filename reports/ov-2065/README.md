# ov-2065: the page lock's Android proof

The walk can now prove the lock or show a hole, on the installed build's pages and on an update's. **It has not run on an
emulator yet.** The push to main starts that run, the manager reads it, and ov-2022 waits for 14 of 14 on both.

| Acceptance | State |
|---|---|
| The framed file would report back if it loaded | Done, tested in Chrome |
| A control without the lock shows the same try succeeding | Done, tested in Chrome. Its Android run is still to come |
| Both kinds of page are tried and reported, even when one fails | Done, shown with a stand-in phone |
| The live run | Not run. Agents can't start one |

## What was wrong

- **Framing proved nothing.** The page framed a `.js` file and looked inside the frame. A page can't look inside another
  file's frame, so a frame that had loaded also counted as stopped.
- **A failure on the installed build's pages ended the walk**, so an update's pages were never tried.
- **The update half was skipped without a word when there was no key.** It now fails and says `not tried`. (ov-2049 had
  already made the walk sign its update with `sign-test-update.mjs`.)

## How it works now

- **The framed file** (`Framed.tsx`) is an exported page beside the hostile one. In a frame, it tells the page around it
  as soon as its script runs.
- **The control** (`Unlocked.tsx`) is a web view with no policy, no refused navigation and open files. Before the tries,
  it runs the hostile page's own framing function on the same file. If that frame doesn't report either, the walk fails
  with `no control`.
- **The lock is unchanged.** `metro.config.js` gives the control the real web view in a test build only, and
  `test/dom-lock.test.mjs` checks that.

The control is a page of its own, placed at the hostile page's address, not the hostile page with its policy removed.
Android's web view can inject script only after a page has started, so removing the policy that way would be a race.
In Chrome the hostile page itself is also run without the policy, and its frame does load.

## Reading the live run

Both "Page lock" lines in the job summary should say `14 of 14 tries stopped` and nothing more. The files are in
`walk/lock` of the `android-emulator` artifact.

| It says | It means |
|---|---|
| `got out: frame the file beside it` | The lock has a hole |
| `no control: ...` | Nothing is proven about framing: the unlocked page couldn't load the frame either |
| `only slow, not refused: ...` | Another try got no answer. Only framing has a control |
| `not tried: FC_TEST_UPDATE_KEY ...` | There was no key to sign an update with |
| `the app did not take the update` | The update was published but not downloaded |

In `lock-embedded.txt` and `lock-updated.txt`, the framing line ends in `the policy refused it` if the policy was what
stopped it. Without those words, something else did.

**Once the owner commits `certs/certificate.pem`**, the job has no key for the certificate its APK pins. The step will
then fail with `not tried`, until that job is made to pin a throwaway certificate anyway.
