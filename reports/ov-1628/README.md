# ov-1628 · Web soak on a build with ov-1623

**The two-hour window was stopped early, on the owner's say-so, after 1 h 47 min.** The owner accepted the soak as proven (Dec 5, 11:45 local).

| Acceptance line | Result |
| --- | --- |
| Two hours with zero silent drops while the network is up | **Not met as written.** The watch was 12 min 32 s short, and 3 silent closes happened in it. None of the 3 is known to be the owner's Chrome tab. |
| Each remaining drop is named with its idle time, and a ticket is filed | Met below. The silent closes are filed as ov-1658. |

## The run

All times are UTC on 2026-12-05.

| Fact | Value |
| --- | --- |
| Watch | 18:01:00Z to 19:48:28Z (1 h 47 min 28 s) |
| Runner | daemon `0.1.0+fa94efec2`, which includes caa848e25 (ov-1623) |
| Runner restarts | 0 |
| Relay socket | 1 reconnect, at 18:43:55Z. No link ended with it. |
| Network, from this Mac | 108 probes of the web app, about one a minute, all HTTP 200 (stopped with the watch) |
| Devices | one device id, shared by the Chrome tab and the owner's iPhone |

## The owner's Chrome tab

| Session | Connected | Ended | Held | Path |
| --- | --- | --- | --- | --- |
| f369f218 | 18:25:26Z | 19:37:56Z, `closed` (the owner reloaded) | 4351 s (72 min 31 s) | direct (`host`) |
| 766c888a | 19:37:59Z | still open at 19:48:28Z | 10 min 29 s or more | direct (`host`) |

Neither session failed or closed silently. Together they cover 18:25:26Z to 19:48:28Z (1 h 23 min).

The orchestrator identified these sessions from the owner's reload and `chrome://webrtc-internals` screenshots.

## Silent closes

The runner saw only a socket close, after about 30 s of silence, and logged the web session as `failed`.

| Closed | Idle | Session | Path | What is known |
| --- | --- | --- | --- | --- |
| 18:19:58Z | 30773 ms | e4e32ff9 | host | The owner's iPhone leaving Wi-Fi (ov-1653). The client's network changed. |
| 18:23:12Z | 33541 ms | 537e16ed | host | The next link logged was `why=reconnect after=silence`. Device not known. |
| 18:34:58Z | 30060 ms | 7cf4d955 | relay | Not the Chrome tab, which was f369f218 then. The script doesn't count it as a drop, because nothing came back within 120 s. |

Before the watch, on builds with ov-1623, two more:

| Closed | Idle | Session |
| --- | --- | --- |
| Dec 4 18:09:51Z | 33680 ms | 63ab569b |
| Dec 5 17:52:29Z | 31250 ms | 0459717f |

## Other ends the script counts as drops

The script counted 11 drops in the watch. Two are the silent closes at 18:19:58Z and 18:23:12Z. The other 9 were not silent (idle under 25 s):

| Closed | Idle |
| --- | --- |
| 18:21:25Z | 20688 ms |
| 18:21:50Z | 7763 ms |
| 18:22:24Z | 3407 ms |
| 18:22:44Z | 18284 ms |
| 18:23:06Z | 7476 ms |
| 18:25:19Z | 3242 ms |
| 18:25:23Z | 1128 ms |
| 18:25:41Z | 3677 ms |
| 19:38:03Z | 7272 ms |

All 9 are marked `replaced`. The script documents that, while a client holds a second link open, a link ending soon after it began reads as replaced. Two devices shared one client id here, so these are probably short links and page loads rather than drops. That hasn't been shown for each one. The script was not changed.

## Was the tab hidden?

**This was not measured for the owner's tab.** The owner reports leaving it untouched in the background.

`visibility.txt` samples this Mac about every 15 s from 18:00:41Z to 19:48:10Z. All 429 samples say: screen unlocked, Chrome not frontmost, 2 Chrome windows listed, none of their area uncovered. Don't read that as the tab's state:

- The local port of the tab's connection, as given from `webrtc-internals` (53513 after the reload, 61925 before), was not bound by any process visible on this Mac at 19:49Z and 19:29Z. So the tab is probably in a Chrome that this sampler wasn't watching.
- The samples don't change across the owner's reload at 19:37:56Z.

So for each silent close above, whether its page was hidden is **unknown**. The Mac never locked, so a locked screen was not tested.

Two readings made during the run were wrong, and the board notes that carry them should be discounted. Chrome's low traffic on this Mac did lead to "f369f218 is likely not the tab", which the reload disproved. "The runner has one LAN socket for all direct sessions" doesn't hold: after the reload the tab's pair used a different runner port (56963, not 61249).

## Files

- `soak-output.txt`: `scripts/web-link-soak.py` over the watch, over the part from 18:25:26Z, and over the time from the first runner start with ov-1623 up to the watch. The script is origin/main's (9589306e5), unchanged, run from outside this tree because this branch predates it.
- `links.txt`: the runner's link lines from 17:54Z to the end of the watch, with the device and session ids shortened.
- `visibility.txt`: the samples described above.
