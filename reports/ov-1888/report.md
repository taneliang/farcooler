# ov-1888: everyRunner's missing Connect button

## What failed

The ticket says build-box's card never appeared after Connect. The log says
something else. Line 945 at de39a02d1 is `connectOther.waitFor`, the wait for
the **Connect button, before the click**. The screen it printed when it timed
out already listed studio's ask and both of build-box's items (CI run
49883027848, attempt 1):

> Yours1 … Run the tests on studio? … On other runners2 … Run the tests on
> build-box? … Blocked: No disk left on bu

So the rows did arrive. The page had signed in to build-box by itself, so it
had no Connect to offer.

## Cause

After a reload, only the runner in front signs in; the others wait for Connect.
The page knew it had been reloaded only from `history.state.workspaceScope`.

Chromium can lose that state. When a `replaceState` that changes the address
crosses a reload, it loads the old address with `history.state === null`.

ov-1885 added such a write: once the runner's name is read, shortly after
connecting, `?runner=r1` becomes `?runner=studio` (`links.named` → `refresh`).
In a traced walk that write came 31 ms before the reloaded page started. When
the two cross, the page takes the reload for a first visit and signs in to
build-box with a second passkey touch.

A person who reloads at that moment gets the same unasked-for prompt, so this
is a client bug and not only a flaky check.

## Evidence

- **Chromium alone.** A blank page, 120 reloads per row, with the write landing
  0 to 20 ms from the reload. Two runs:

  | The write | State lost |
  | --- | --- |
  | changes the address | 40 and 50 of 120 |
  | keeps the address | 0 and 0 of 120 |

  The navigation's type was `reload` every time, lost state or not (second run;
  the first did not record it).
- **The walk, on CI's own bundle from the failing run**, `--tunnel-delay 100`,
  with the runner list held back so that the name arrived as the walk reloaded:
  the reloaded page started at `?runner=r1` with a null state, build-box's link
  opened with no click, and the walk stopped with CI's screen text. With the
  list let go 4 or 8 ms before the reload, the state survived and it passed.

CI did not record the history state, so that its run lost it is inferred from
the matching screen and from this reproduction.

## Fix

`cameBack` (`reconnect.ts`): when the entry holds no scope, the browser's word
that the page was reloaded decides. The same forced crossing then passes: the
state is null and build-box waits for Connect.

One behaviour changes with it. If a reloaded page has no state and the person
picks a different runner on the connect screen, the other runners now wait for
Connect too. Before, each asked for a touch straight away.

`everyRunner` now also reloads once with the state removed, so this case is
checked on every run. That step fails on the old bundle, with the same screen,
and passes on the new one. No timeout was changed.

## Checks

- `csp-check.mjs --fake-daemon … --tunnel-delay 100`, the whole walk as CI runs
  it: 10 passes in a row on carson, one at a time (two browsers each), 180 to
  186 s each. CI's wasm module, with the client built from this branch.
- An earlier start of that loop stopped in its first run, on a mistake in the
  new walk step: the second reload starts on Needs you, where the work page is
  attached and hidden, and the step waited for it to be visible. The count
  above began again after that was fixed.
- `runner-choice-check`, `readable-link-check`: pass.
- Web unit tests: 706 and 53 pass, 5 of them new (`cameBack`). Type check,
  token, copy, shared-core, layer and file-size checks pass.
