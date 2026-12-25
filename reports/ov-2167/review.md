# ov-2167: the security review of the design

An agent that hadn't written the design reviewed it before any code, from the design, the code it leans on, and Apple's
and Google's own pages. It ran nothing. Its verdict: "the shape is sound, but don't start code until B1 is settled."

| | Finding | Settled by |
|---|---|---|
| **B1** blocker | The phone's id was the client's word, and it decided which line a new one replaces and which keys Devices shows as one phone. A thief with their own iPhone could take the owner's id, delete the owner's line and appear as the owner's phone | The id is inside the proof, made by native code from a secret that stays on the device |
| S1 | Apple's checks weren't spelled out | All listed in the design. A missing distribution category is accepted: a real iPhone on iOS 17 sends none. The review took `…100.8.6` as a Mac's mark, but Apple's own iPhone sample has it, so the platform's name decides |
| S2 | The iPhone's proof fails if any native code attests bytes JavaScript chose | One function, which takes a name. A test finds any other caller |
| S3 | Android's certificate rules were incomplete | Both roots by key, dates, revoked and suspended, hardware list only, exactly one app |
| S4 | A demotion on an older build misses a kept line, which then works at the old scope | A session key is served at no more than its passkey's line |
| S5 | A key kept within a minute told nobody that it lasts, and the relay would drop a new kind of notice | Words true either way, and the existing kind |
| S6 | Old clients would call a lasting key one that ends in a minute | `held_by`, and an end a hundred years on |
| S7 | The cap of 16 would evict a kept key or find nothing to evict | Two counts |
| S8 | The proof can't be checked under the fence lock | Checked first, and the line looked at again under the lock |
| S9 | No limits on hostile input | Limits listed |
| S10 | The table of what an attacker gains left things out | Rows and a list added |
| N1 | A passkey's connection may keep any of its device's keys | Left: the proof names the key, so there is nothing to gain |
| N3 | The enclave's sealed blob is in `UserDefaults`, so a backup put back on the same phone may revive a signed-out key | Left: it needs the owner's own phone and backup. Signing out also asks the runner in use to drop the line |
| N4 | A connection open across the keep still closes at the old end | Left: it connects again with no prompt |
| N2, N5, N6, N7 | Id format, how old a build, retries, documents | Done as asked |

**Found sound:** keeping with no prompt (no key is added, and its passkey approved this one); no one-time challenge; the
pinned host key and who may enroll; a browser or the relay alone; other people on the runner; a made-up certificate below a
real Android one; an older build refusing the line; revoke, removal and re-key.
