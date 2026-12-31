# Versions and releases

Far Cooler is a few things that have to agree, and one that deliberately does not. The runner (the CLI and the daemon), the web client and the relay are the parts people use. The runner ships as a canary build from every push to `main`. The web client and the relay deploy from the same repository.

There is no native app. The Mac app, the iPhone and Android apps, their updates (Sparkle), disk images, TestFlight and Play are gone. People work in the web client and install runners.

## One number

`[workspace.package] version` in `Cargo.toml` is the version of the whole
system. Nothing else holds a literal:

| Component | Where the version comes from |
| --- | --- |
| CLI, daemon | `CARGO_PKG_VERSION`, stamped with the commit sha into `FARCOOLER_BUILD` by `crates/protocol/build.rs` |
| Runner archives | The same stamp, plus the build number in the archive's name |
| Relay, web client | Not versioned with the rest. See below |

`scripts/version.sh` is the only implementation of "what version is this":

    ./scripts/version.sh          0.2.0
    ./scripts/version.sh build    1284             # commit count
    ./scripts/version.sh channel  local|canary|preview|stable
    ./scripts/version.sh display  0.2.0 (preview 3)  # what a person is shown
    farcooler --version           0.2.0+a1b2c3     # what components report to each other

The last one is not this script. The stamp components check against each other
is computed once, in `crates/protocol/build.rs`, and both binaries report it:
a second implementation would be the drift the script exists to prevent.

The build number is `git rev-list --count HEAD`. It's the one monotonic
integer this repository already has: no counter file, no state, no
coordination between a laptop and CI, and it names the commit it came from. The
runner feed uses it to name each archive.

### Why not per-component versions

Because the failure they produce is not a build error. A client talking to a
daemon built from different source doesn't fail to launch; it behaves like a
bug you already fixed is still happening. This project has hit that more than
once, when a build copied a stale binary instead of building one, and when a
Mac drove a Linux host over SSH running older source.

So there's no such thing as a client-only patch release. A change anywhere is
a change to the system.

- **MAJOR**: the protocol between a client and a daemon breaks. The only break
  a user has to do anything about.
- **MINOR**: features.
- **PATCH**: fixes.

## Channels: local, canary, preview, stable

A preview of `0.2.0` **is** `0.2.0`: same marketing version, different build.
What differs is which one someone has, and that's what the channel answers.
Without it a bug report says "0.2.0" and there's no way to know which.

The names are the ones a developer-tool audience already knows: Rust ships
`nightly`/`beta`/`stable`, Chrome ships a `canary`, Zed ships `preview`.

| Channel | Who has it | How it's built |
| --- | --- | --- |
| `local` | you, on your own machine | `cargo build`, no CI |
| `canary` | runners on the canary feed | every push to `main`, automatically |
| `preview` | nobody yet | Promote ▸ `preview`, tagged `v0.2.0-preview.N` |
| `stable` | nobody yet | Promote ▸ `stable`, tagged `v0.2.0` |

**Canary is the only channel with a runner release path for now.** Preview and
stable have no installer, feed or update path, so there's no way for a person to
receive one. Promote still tags a commit, and the relay and web client for that
channel deploy from it.

The channels install side by side: separate runtime directory, database, tmux
server, binary name and relay. A canary runner can't see another channel's
fleet, which is what makes it safe to run one on the computer your real work
lives on.

The channel is derived from a tag, never from a flag someone remembers to pass:

| Tag | Channel | Shown as |
| --- | --- | --- |
| clean tag `v0.2.0` | `stable` | `0.2.0` |
| clean tag `v0.2.0-preview.3` | `preview` | `0.2.0 (preview 3)` |
| `FARCOOLER_CHANNEL=canary`, set by CI | `canary` | `0.2.0 (canary a1b2c3)` |
| untagged, or a dirty tree | `local` | `0.2.0 (local a1b2c3)` |

Canary is the one that can't be derived: a commit on `main` carries no tag, so
CI states it outright. Forgetting to yields `local`, which is the safe
direction: a build that can't prove what it is stays isolated from every other
channel's data.

**Which tag, though.** Promotion can put two tags on one commit, a preview and
a stable. `git tag --points-at HEAD` then returns both, sorted, and `v0.2.0`
comes before `v0.2.0-preview.3`. So `version.sh channel` takes an optional tag,
and the promotion workflow passes what it just created via `FARCOOLER_TAG`.
Without it a promoted commit would report `stable` forever.

**A channel is a separate installation**, not a label: its own runtime
directory, database, tmux server, binary name, service unit and relay, so
channels coexist on one host and none can see another's state. See
`docs/superpowers/specs/2026-08-11-release-channels-design.md` (written when
the apps still existed).

An unstamped build reports `local`, deliberately: defaulting the other way
would let a hand-made build pass itself off as a release.

## Cutting one

Local and canary are automatic. Preview and stable are buttons: the **Promote**
workflow, run from the Actions tab, choosing a channel and typing the version
you believe you're shipping.

There are no channel branches. Everything happens on `main`, and a tag names
what a build is.

| | What runs it | What it tags |
| --- | --- | --- |
| local | a build on your machine | nothing |
| canary | every push to `main` | nothing: canary has no compatibility promise to record |
| preview | Promote ▸ `preview` | `v<version>-preview.<highest + 1>` |
| stable | Promote ▸ `stable` | `v<version>` on the preview's commit |

**A stable release carries the draft notes.** `docs/release-notes/next.md` holds
what people should know before updating, added to as each change lands. When
you cut stable, paste it into the release's notes, then reset the file to its
header in the next pull request.

**The version is confirmed, never chosen.** The button reads
`[workspace.package] version` from `Cargo.toml` and refuses unless what you
typed matches. Moving the version is an ordinary pull request, because
`crates/protocol/build.rs` stamps `FARCOOLER_BUILD` from that literal. A tag
naming a version `Cargo.toml` disagreed with would have two components
reporting different releases to each other, which is the exact failure the one
number rule exists to prevent.

**Renaming a version in flight** costs one pull request and the next preview
press: bump `Cargo.toml`, promote, and the counter restarts at `preview.1`
because that build genuinely is the first preview of the new version. The
abandoned tags stay where they are. The promotion workflow requires versions to
move forward.

One workflow does both the tagging and the build, and that's load-bearing: a
tag pushed with the default `GITHUB_TOKEN` does **not** trigger another
workflow. GitHub suppresses those events to prevent recursion, so a button that
tagged and stopped would silently never build anything.

`.github/workflows/release.yml` builds the Linux `x86_64` and `aarch64`
binaries, static musl, in the `dist/<arch>-linux/` layout `farcooler runner
install --from` reads, **from the single commit the tag points at**, and
attaches them to a GitHub release. A tag containing `-preview.` is published as
a GitHub prerelease, so it never becomes the download someone lands on.

## Where the Linux binaries come from

A runner's installer needs the Linux daemon built for the host. Someone
installing Far Cooler onto a machine they SSH to has the `farcooler` command
and nothing else: no checkout, no Rust, no `scripts/build-linux.sh`. So the
published canary feed carries both Linux archives, and
`farcooler runner install you@box` downloads and verifies the one that fits.
See [Download the canary Linux runners](runners.md#download-the-canary-linux-runners).

`.github/workflows/linux-binaries.yml` builds them once, and every workflow
that ships them calls it: `release.yml` for tags, `canary.yml` for canary. It's
a file of its own so no caller can ship without them.

The channel is stamped into those binaries like any other build, and for a
canary it has to be **said** rather than derived: a commit on `main` carries no
tag. `linux-binaries.yml` resolves the channel on the runner and passes it in
as `FARCOOLER_CHANNEL`, and `Cross.toml` is what carries it across the
container boundary: `cross` forwards `CARGO_*`, `CROSS_*` and `RUSTFLAGS` and
nothing else, so a variable not named there never reaches the build script.
Both halves are needed and the failure is silent in the usual direction: an
unstamped binary calls itself `local` and writes the Local channel's runtime
directory on every host it reaches, so a stable and a canary install on one
machine would quietly share a database.

`Cross.toml` earns its keep on a laptop too: `FARCOOLER_CHANNEL=preview
./scripts/build-linux.sh` reaches the build script the same way it does in CI,
where before it stopped at the container.

## What a machine needs to build the release binaries

- **The Mac's daemon and CLI:** the pinned Rust toolchain and nothing else.
  `darwin-arm64` is host-native: no cross-compiler, no `-isysroot`.
- **The Linux daemon and CLI:** `x86_64-linux-musl-gcc` or
  `aarch64-linux-musl-gcc`, as Rust's linker for the musl target
  (`.cargo/config.toml` names them), from `brew install
  FiloSottile/musl-cross/musl-cross` on a laptop or a pinned `musl-cross`
  release in CI. Ubuntu packages neither name, and packages nothing at all for
  aarch64.

No release build needs Go.

## The runner feed

Cutting a release gets a build onto GitHub. A runner that installed last month
has to find out about a newer one on its own, and that's the signed runner feed.
`farcooler runner update` reads it, and `farcooler runner version` compares
the installed build with it. (They replace `farcooler app update` and `app
version`, which went with the app.)

The `mac-runner` job in `canary.yml` (`canary-mac.yml`) builds, Developer
ID-signs, and notarizes the CLI, daemon, and LFS filter for each commit pushed
to `main`, while CI tests it. One still waiting for a Mac when a newer commit
has passed CI steps aside, and that commit ships only its Linux archives. And `linux` builds the two Linux archives from
`linux-binaries.yml`. Nothing is published until `gate` sees CI pass on that
same commit (`scripts/canary-gate.py`). Then `publish-linux` and `publish-mac`
each publish their own platform, so a failing Mac job does not stop Linux.

**What's published.** CI uploads each SHA-256-addressed archive under
`canary/runner/<platform>/` (`arm64`, `x86_64-linux`, `aarch64-linux`) at
`https://updates.farcooler.com`, before replacing the one
`canary/runner/arm64/latest` object. That object holds the manifest (one line
per archive) and its detached OpenSSH signature. Publishing uses the R2
credentials listed under [Secrets](#secrets).

**How it's assembled.** `scripts/package-mac-runner.sh` takes the signed Mac
binaries, copies in `scripts/install-mac-runner.sh`, and checks each binary
against the Developer ID requirement with `codesign --verify`.
`scripts/package-linux-runner.sh` takes the two Linux tarballs and refuses one
that lacks `farcooler`, `farcoolerd`, `farcooler-lfs-filter` or
`farcooler-tunnel`. Each reads the live manifest, verifies it against the pinned
key and replaces only its own platform's lines (`scripts/merge-runner-manifest.sh`;
a missing or unverifiable live object fails the job), signs the whole with
`scripts/sign-mac-runner-manifest.swift`, and then verifies its own output with
`ssh-keygen -Y verify` against the key `install-mac-runner.sh` pins, so a feed
no client could read never gets published. A shared concurrency group orders
the two writes. CI runs `scripts/mac-runner-package-test.py` on macOS and
`scripts/linux-runner-package-test.py`. Apple notarization goes through
`scripts/notarytool-retry.sh`, which retries a dropped network connection but
never a verdict from Apple.

**How it's signed.** The manifest is signed with the key stored in
`CANARY_SPARKLE_KEY`. The name is left over from the app's updater, which no
longer exists; the secret still holds the base64 Ed25519 private key. The
signature uses the `runner@farcooler.com` namespace, so it can't be mistaken
for any other use of the key. The public half is committed at
`scripts/mac-runner-public-keys.txt`, and `install-mac-runner.sh` pins the same
key. It's committed on purpose: changing whose code a runner installs should
show up as a line in a commit somebody reviews. The signing script refuses to
sign with a key that doesn't match the committed public half.

**What a person sees.** On a Mac, `scripts/install-mac-runner.sh` installs the
newest canary runner. After that, `farcooler-canary runner update` checks the
feed and installs a newer build; `--wait` lets the runner's landing checks
finish first. On Linux, `farcooler runner install you@box` installs again from
a downloaded archive. See
[the Mac runner install instructions](runners.md#standalone-mac-runner-canary).

**Only canary.** The feed is `canary/` alone. Intel Mac artifacts, preview and
stable have no feed.

## The relay and the web client: one per channel

There are three relays, and each gets its code the way its channel does
(`.github/workflows/relay.yml`):

| Trigger | Target |
| --- | --- |
| push to `main` touching `services/relay/**` | canary, continuously |
| Promote ▸ `preview` | preview, at the tagged commit |
| Promote ▸ `stable` | stable, at the tagged commit |
| Actions ▸ Relay ▸ Run workflow | any of them, from any ref |

The web client (`services/web`) is served by the relay's origin and deploys
with it (`.github/workflows/web.yml`, and `site.yml` for the promoted
channels).

Separate deployments rather than one channel-aware relay, because a preview
lives in its own WorkOS environment: `accounts.id` **is** the WorkOS user id,
so the accounts don't carry across anyway, and one relay serving two
environments would have to choose which credentials to verify a token against
before it knows who the caller is. Every per-channel value was already a var or
a secret, so `services/relay/src` needs no idea any of this exists.

**Additive only.** New routes and new optional fields; never a removed route,
never a changed meaning, never a new required field on an existing request. A
route that genuinely must change shape becomes `/v2/…`, and `/v1/…` keeps
working until the analytics say nobody is calling it.

That rule is what lets an older browser tab, and a runner that hasn't updated
yet, keep working, not the deploy cadence. Canary is the continuous one, and
`workflow_dispatch` still puts any commit on the release relay in one press
when something is actually broken.

## The wire has the same rule

The relay is not the only thing that must serve something older than itself. A
runner updates when someone runs `farcooler runner update`, and the web client
updates when the page reloads, so a browser tab left open for days talking to a
daemon updated this morning is the ordinary case.

**Additive only, same as the relay.** Tags are never reused, fields are reserved
rather than removed, meanings never change, and no existing message gains a
required field.

**Anything a client must know exists, it asks for by name.** Capabilities ride
in the `ServerHello`, so every client has the answer before its first request.
Never by comparing version strings.

**`PROTOCOL_VERSION` is reserved for a framing break** that additivity cannot
express — the envelope, the length prefix, the handshake itself. Bumping it is a
MAJOR release. Expected frequency: never. It is the fire alarm, not the
mechanism, and a number that is never pulled can be trusted when it is.

**A new field on an existing payload names its capability.** An older daemon
drops one as an unknown proto3 field and does the old thing, so the client
believes it asked for something it did not get — silently. Naming the capability
in `Request.required_capabilities` turns that into a refusal.

`./scripts/proto-lint.py` enforces the first rule against
`proto/baseline/<channel>.proto`, which the promotion workflow commits for
preview and stable, and `canary-baseline.yml` commits for canary when a Canary
run that shipped ends. How long a field is frozen depends on the channel: **permanent**
once it ships in a stable release, **one preview** in preview — that is where the
protocol's shape is still being discovered, and carrying every exploratory field
to 1.0 is worse than a tester having to update. In canary a field is frozen
**from the moment a Canary build carrying it ships**, because that build is on
the owner's runner within the hour and the next push's daemon has to decode it.
Local freezes nothing.

Removing a field means reserving its number (`reserved 4;`, and its name if you
like): the lint accepts that, as protobuf does, and refuses a reserved number
used again. A changed meaning takes a new number.

**In canary, on main is as good as shipped.** The baseline is recorded when a
Canary run ends, so both per-push CI and Canary's `wire` jobs run
`--since-baseline` (with full checkout history). The landing gate reads CI's
wire steps and runs the same check. The candidate is checked against every
version of the proto on main since the recorded commit. That includes commits
no build ever carried, such as a run cancelled mid-build or the middle commits
of a push of several, so a field added in one commit and renamed in the next
is red on its first push. The way
out is the same as for a shipped field: reserve the old number. If it certainly
never shipped, a hand commit on main may instead move the first line of
`proto/baseline/canary.proto` to a commit at or after the fix; Canary ignores a
push to `proto/baseline/`, so that ships nothing. When landing a repair by
cherry-pick, a candidate commit ID will be rewritten and must not be the anchor.
Use an existing main commit at the end of the unshipped interval as the history
anchor. The recovered snapshot must require the corrected schema: for a rename
repair, restore the original field name, and check it against both the original
addition and the last shipped baseline. The anchor's proto may contain the
unshipped mistake; the snapshot must not preserve it. Record this distinction
and the excluded interval in a comment. This excludes only the known unshipped
interval while still checking the corrected snapshot and every subsequent proto.
The lint refuses a baseline whose first line names no commit, or one main no
longer has, rather than check the baseline alone.

## CI

`.github/workflows/ci.yml` runs on every push and pull request:

| Job | What it protects |
| --- | --- |
| `wire` | that a client already in the field can still talk to this: the proto lint, its own self-tests, what `version.sh` answers, and that the four channels stay four WorkOS projects |
| `rust` (Linux + macOS) | clippy at -D warnings and tests, against a real tmux — a fake one would agree with whatever this code believed |
| `relay` | typecheck, `vitest` inside workerd against a real D1, and a `wrangler deploy --dry-run` |
| `web-tests`, `web-stories`, `web-bundles`, `web-stable`, `web` | the web client's unit tests, its stories, its bundles and browser checks, and its deploy |

GitHub Actions specifically because this repo is public: public repos get
unlimited minutes on standard runners, macOS included. A private repo would burn
its allowance on macOS runners in days — they bill at 10× Linux — and that is
the point at which CircleCI's open-source plan would be worth the move.

## Setting a repository up

Nothing below is in the repo, and none of it can be. It is set once in the
GitHub repository settings, except the relay's own secrets, which live only in
Cloudflare.

### Secrets

| Secret | Used by | Notes |
| --- | --- | --- |
| `MACOS_CERTIFICATE`, `MACOS_CERTIFICATE_PASSWORD`, `MACOS_SIGN_IDENTITY` | the standalone Mac runner job, and mac-app.yml | Developer ID, base64 `.p12` |
| `APPLE_ID`, `APPLE_APP_PASSWORD`, `APPLE_TEAM_ID` | the same jobs' notarization | app-specific password |
| `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_P8`, and `APPLE_TEAM_ID` above | testflight.yml, the iPhone app, and mac-app.yml, the Mac's | The key must be **Admin**: Apple's cloud signing refuses any other. The `.p8` as text or base64. Steps in `reports/ov-2067/README.md` |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | relay and web deploy, and the runner feed publish | Four permissions for the relay, plus **R2 Object Read & Write** for the feed. The last two relay permissions are the ones nobody expects, see below |
| `CANARY_SPARKLE_KEY` | `scripts/package-mac-runner.sh` | The base64 Ed25519 private key that signs the runner manifest. The matching public half is committed at `scripts/mac-runner-public-keys.txt`, so a fork can only sign its own feed. The name comes from the app updater that used the same key; it signs nothing else now |

`PREVIEW_SPARKLE_KEY` and `STABLE_SPARKLE_KEY` were for the app's updates, and
nothing reads them now.

### Credentials that need more than the obvious setup

**The Cloudflare token needs zone permissions as well as account ones.** Account
▸ Workers Scripts ▸ Edit and Account ▸ D1 ▸ Edit get the script uploaded and the
migrations applied, which is far enough to look like it works. Every relay
declares `custom_domain = true`, and attaching that route is a ZONE call:
without Zone ▸ Workers Routes ▸ Edit and Zone ▸ Zone ▸ Read, scoped to
`farcooler.com`, the deploy fails on its last API call with
`Authentication error [code: 10000]`. Unlike the Apple key, a Cloudflare token
can be edited in place, so no secret has to change.

**Analytics Engine has to be switched on for the account** before any relay can
deploy, because every environment binds a dataset. It isn't a wrangler setting
and the error names no fix beyond a dashboard link: `You need to enable
Analytics Engine ... [code: 10089]`. Creating one dataset in the dashboard
provisions it; the datasets themselves are still created implicitly on first
write, so there is nothing to keep in step with `wrangler.toml`.

**The R2 bucket for the runner feed must be named `farcooler-updates`.** The
publish step doesn't read that name from anywhere: it's a literal in the
`wrangler r2 object put` call in canary.yml, so a bucket created under any
other name fails every upload with `The specified bucket does not exist`,
which says nothing about the name being wrong. Give it `updates.farcooler.com`
as a custom domain: that's the URL `scripts/install-mac-runner.sh` and
`farcooler runner update` read the feed from, and it's a property of the
bucket, not of the token. One path there, `/native/*`, is a Worker's route:
the app's signed updates (`services/updates`), in a bucket of their own.

### Variables, which are the on switches

Repository **variables**, not secrets, for the reason two sections down. This
one isn't set by default, so a fresh fork builds everything and ships nothing.

| Variable | Set to | Without it |
| --- | --- | --- |
| `RELAY_DEPLOY` | `true` | the relay job skips, and every channel's relay stays where it is |

The standalone runner feed publishes whenever its signing secrets are present,
with no switch of its own.

### The `promote` environment

`promote.yml` runs its tag job in a GitHub environment named `promote`, which
does not exist until someone creates it. Give it required reviewers: it is the
pause that shows you the channel and the version you typed before a tag exists.
Published tags identify the builds already distributed.

### Four WorkOS projects, one per channel

The same partition as the runtime directories and the relays, and it has to be,
because `accounts.id` in the relay **is** the WorkOS user id. Two channels
sharing a project are not two environments that look alike: they're the same
accounts, and a preview would be signing people into the stable environment's
identities.

Both halves have to agree per channel: the relay holds its channel's client id
as `WORKOS_CLIENT_ID` in its `[env.*]` block in `services/relay/wrangler.toml`,
and the web client's Worker holds the same value as `APP_WORKOS_CLIENT_ID` in
`services/web/wrangler.toml`. These are committed, not secrets: the id names
the client rather than authenticating as it.

### Why the gates use `vars` and `env`, never `secrets`

`if: ${{ secrets.X != '' }}` looks like it gates a job on having a credential.
It does not. The `secrets` context is not available to `if` at job or step
level, so the expression compares `''` against `''` and is **always false**:
silently, and failing closed, which is why it looks like it works. The relay
job simply never deploys, and a release publishes an unsigned, un-notarized
runner with no failure signal.

So: the relay job gates on the repository variable `RELAY_DEPLOY`, and the
signing steps gate on job-level `env` that maps the secret to a boolean, which
`if` can read.

The relay's own secrets, such as the WorkOS API key, are set with `wrangler
secret put` and are never visible to a workflow. A deploy does not need them,
and a workflow that could print a secret is a workflow that eventually does.
