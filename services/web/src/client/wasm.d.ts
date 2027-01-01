/// The wasm module's JavaScript face, as the page uses it. The build
/// (scripts/build.mjs) points `fc-web` at crates/web's wasm-bindgen glue, which
/// crates/web/build.sh made.

declare module 'fc-web' {
  export default function init(options: { module_or_path: string | ArrayBuffer }): Promise<unknown>
  export function newWriterKey(): string
  /// The ticket keys in `lines` (a JSON array) that `index`
  /// (`WebRunner.ticketIndex`) holds, as JSON; `workspace`'s ticket wins a
  /// key two boards hold.
  export function ticketHits(index: string, lines: string, workspace?: string | null): string
  /// The words around a ticket's card, as JSON.
  export function ticketWords(): string
  type WriterInput = 'claiming' | 'writable' | 'viewing'
  /// The composer projection, as JSON with can_send and problem fields.
  /// What a pane does with its held keys, as JSON with changed, flush,
  /// discard and problem fields.
  export function terminalInputChange(previous: WriterInput, next: WriterInput, buffered: boolean): string
  export function terminalKeyAction(input: WriterInput, attaching: boolean, bufferedBytes: number, keyBytes: number): 'ignore' | 'buffer' | 'still_attaching' | 'write'
  /// A new ceremony's reply key, as its secret half. Kept while the code on
  /// screen is up, and given to `makeOffer` and `openReply`.
  export function newReplySecret(): string
  /// The offer this browser shows, as the JSON its code carries. It names the
  /// public half of `replySecret`, so a phone can post a sealed reply.
  export function makeOffer(name: string, account: string, keyA: string, replySecret: string): string
  /// Opens the EARLIEST reply in the relay's answer (`{replies:[…]}` as JSON)
  /// and answers `{code, granted_by, runners}` as JSON, or throws an Error
  /// whose message is the ceremony's word (`unopened`, `stale`, …).
  export function mergeRunnerGrants(known: string, added: string): string
  export function openCliReply(sealed: string, offer: string, replySecret: string, shownAtMs: number): string
  export function openReply(relayAnswer: string, offer: string, replySecret: string, alreadyTaken: boolean, shownAtMs: number): string
  /// The Account sheet's words and rows (ov-1549), as JSON.
  export function accountView(overview: string, here: string, nowMs: number): string
  /// What this browser's passkey signs to make one account change (ov-1549);
  /// `subject` is empty for signing out everywhere.
  export function accountChangeData(account: string, challenge: string, keyLine: string, action: string, subject: string): Uint8Array
  /// The armored proof an account change carries, from the passkey's answer.
  export function accountChangeProof(
    account: string,
    challenge: string,
    keyLine: string,
    action: string,
    subject: string,
    authenticatorData: Uint8Array,
    clientDataJson: Uint8Array,
    signature: Uint8Array,
  ): string
  /// What this browser's passkey signs to register `keyLine` for `account`.
  export function registrationData(account: string, challenge: string, keyLine: string): Uint8Array
  /// The armored proof `devices/register` takes, from the passkey's answer.
  export function registrationProof(
    account: string,
    challenge: string,
    keyLine: string,
    authenticatorData: Uint8Array,
    clientDataJson: Uint8Array,
    signature: Uint8Array,
  ): string
  export function offerIsStale(shownAtMs: number): boolean
  export function freshnessMs(): number
  /// The one command Add Runner shows (ov-1490).
  export function joinCommand(offer: string, ticket: string, team: string): string
  /// A new browser's code, checked: `{name, fingerprint}` as JSON.
  export function approvalAsking(code: string, account: string, ownKeyLine: string): string
  /// `{sealed, compare, ceremony}` as JSON, granting `runners` to `code`'s browser.
  export function sealApproval(code: string, account: string, ownKeyLine: string, runners: string): string
  /// What Add Runner, approval and Devices say (`say.ts`).
  export function enrollWords(say: string): string
  export function sessionKeyNames(keys: string, now: number, utcOffsetMinutes: number): string
  /// `[{name, lastSeenAt}]` as JSON: the account's runners not opened here.
  export function unenrolledRunners(teams: string, account: string, grants: string): string
  /// This build's app host: the RP ID its passkey is made and used for.
  export function rpId(): string
  /// This build's CLI name, as a person types it on a runner (ov-1612).
  export function cliName(): string
  /// A passkey's SPKI (`getPublicKey()`) as an `sk-ecdsa` OpenSSH line.
  export function passkeyKeyLine(spki: Uint8Array, comment: string): string
  export function fingerprint(publicKey: string): string | undefined
  /// This computer's own core through `farcooler web` (local.ts, ov-1471):
  /// `conn` is the first WebSocket to the bridge, `open` another for each
  /// channel after it. No SSH and no passkey; `onLost` is `connect`'s.
  export function connectLocal(
    conn: import('./tunnel').TunnelConn,
    open: () => Promise<import('./tunnel').TunnelConn>,
    onLost: (cause: string, idleMs: number) => void,
    writerKey?: string,
  ): Promise<WebRunner>
  /// A session key's `raw` public point as its OpenSSH line (ov-1899).
  export function sessionKeyLine(point: Uint8Array): string
  export function connect(
    conn: import('./tunnel').TunnelConn,
    hostKey: string,
    user: string,
    keyA: string,
    /// `navigator.credentials.get` over the login's data; rejects with
    /// `declined` when the person or the browser said no.
    assert: (challenge: Uint8Array) => Promise<import('./device').Signed>,
    /// Called once if this connection goes silent for nine seconds, closes, or
    /// fails a check (crates/web/src/liveness.rs), with why (`probe-timeout`,
    /// `silence`, `socket-close`) and how long nothing had arrived. Not called
    /// when the runner is freed.
    onLost: (cause: string, idleMs: number) => void,
    writerKey?: string,
    /// This browser's session key for the runner, tried first: its line, and
    /// `crypto.subtle.sign` with it (r then s).
    sessionLine?: string,
    sessionSign?: (data: Uint8Array) => Promise<ArrayBuffer>,
    /// The line of the session key `assert`'s signature will enroll: the login
    /// names it, so that signature is for that key alone (ov-2148).
    enrolls?: string,
  ): Promise<WebRunner>
  /// An SSH login with no session of its own, for every tab to share
  /// (shared/hub.ts): `connect`'s pin, keys and at most one touch.
  export class WebLink {
    /// Carry `conn` on a new channel to the runner's daemon; resolves once the
    /// runner took it.
    channel(conn: import('./tunnel').TunnelConn): Promise<void>
    /// How many more channels the runner takes, up to `want`. Opens none for good.
    room(want: number): Promise<number>
    free(): void
  }
  export function openLink(
    conn: import('./tunnel').TunnelConn,
    hostKey: string,
    user: string,
    keyA: string,
    assert: (challenge: Uint8Array) => Promise<import('./device').Signed>,
    sessionLine?: string,
    sessionSign?: (data: Uint8Array) => Promise<ArrayBuffer>,
    enrolls?: string,
  ): Promise<WebLink>
  export function build(): string
  export function recoveryView(count: number, current: boolean): string
  /// The workflow runs' presentation (crates/client's `workflow_presentation`), JSON in and out.
  export function workflowPresentation(request: string): string
  export function workspacePageAvailable(page: string, workspace: boolean, ticket: boolean): boolean
  export function webShortcuts(request: string): string
  /// Glacier's frame (ov-1742), from crates/client's glacier_shell: its words as
  /// JSON, the Agents list's rows from `{workspace, terminals, needs}`, and the
  /// Needs you rows from `needs_you.list`; the last two answer `{changes}` JSON.
  export function glacierWords(): string
  export function glacierAgents(request: string): string
  export function glacierNeeds(list: string): string
  /// The orchestrator pane's thread (ov-1743): a page of `agentRows` as
  /// `{changes, more, after}`, and `agentRowsFollow`'s answer as `{changes,
  /// after}`, or `null` when the thread is to be read again.
  export function glacierRows(page: string, thread: string): string
  export function glacierRowsFollow(answer: string, thread: string, epoch: number): string
  /// Glacier's Board (ov-1756, glacier_board): its rows as `{changes}` from
  /// `{today, summaries, drop}`, which reads make up each tab, its words, and
  /// a row's short age.
  export function glacierBoard(request: string): string
  export function glacierBoardReads(): string
  export function glacierBoardWords(): string
  /// The ticket page's own words (ov-1757, glacier_ticket).
  export function glacierTicketWords(): string
  export function glacierLandings(request: string): string
  export function glacierLandingsWords(): string
  export function glacierPlan(request: string): string
  export function glacierPlanWords(): string
  export function glacierAge(at: number, now: number): string
  export function runnerHealth(runner: string, connection: string): string
  export function needsYouView(request: string): string
  export function workView(inventory: string, selection: string): string
  export function reviewFailure(word: string, code: string, what: string): string
  export function reviewApprovalResult(raw: string): string
  export function boardFailure(word: string, code: string, what: string): string
  export function workFailure(word: string, code: string, what: string): string
  export class WebRunner {
    devices(keyA: string): Promise<string>
    readonly takesSessionKeys: boolean
    readonly takesNoticeKeys: boolean
    /// Whether it keeps a phone's key until it is revoked (ov-2167): the native app's alone to ask.
    readonly takesPhoneKeys: boolean
    /// `{fingerprint, heldBy}` as JSON, for `{platform, proof, phone}` as JSON.
    keepSessionKey(fingerprint: string, proof: string): Promise<string>
    /// `{fingerprint, expiresAt}` as JSON; only on a login the passkey signed.
    /// `login`: the assertion that signed this connection in (ov-1968), or null.
    enrollSessionKey(line: string, label: string, replaces: string, keyA: string, hostKey: string, assert: (challenge: Uint8Array) => Promise<unknown>, login: unknown, notifyKey: string): Promise<string>
    /// `[{clientId, fingerprint, label, expiresAt}]` as JSON.
    sessionKeys(): Promise<string>
    revokeSessionKey(device: string, fingerprint: string): Promise<void>
    approveBrowser(code: string, account: string, keyA: string, hostKey: string, assert: (challenge: Uint8Array) => Promise<unknown>): Promise<void>
    /// `statement` is what `challenge` is the SHA-256 of.
    removeDevice(device: string, keyA: string, hostKey: string, assert: (challenge: Uint8Array, statement: Uint8Array) => Promise<unknown>): Promise<void>
    /// Tell the runner this is a sign-out; how long nothing had arrived, ms.
    signing_out(): number
    /// Tell the runner why the page lets this link go (`page-leave`,
    /// `replaced`); how long nothing had arrived, ms (ov-1623).
    ending(cause: string): number
    /// Tell the runner why the page opened this link, and how its last one
    /// ended (empty for none) (ov-1623).
    opening(why: string, after: string): void
    /// Hold the silence rule off while ICE restarts, or let it go (ov-1653).
    hold(on: boolean): void
    terminal_writer_supported(): boolean
    /// Whether this browser's grant may start and restart terminals (Control).
    may_operate(): boolean
    on_terminal_writer_change(listener: ((terminal: string | null) => void) | undefined): void
    terminal_writer(terminal: string, action: string): Promise<string>
    web_review(workspace: string, ticket: string, request: string): Promise<string>
    /// Glacier's Board read (ov-1756): `read` as `{status, since, pageSize,
    /// pageAfter, omitFinished}` JSON, each optional; the answer as
    /// `{summaries, revision, next, removed, readAgain}`.
    boardSummary(workspace: string, read: string): Promise<string>
    /// The workspaces as chats (ov-2246): what differs from `after`, held while nothing does; and how far one was read.
    glacierChats(after: string, waitMs: number): Promise<string>
    chatRead(workspace: string, atMs: number): Promise<void>
    /// An open ticket (ov-1757) as Glacier's entities: its page and newest notes; the notes before one; its changed files.
    glacierTicket(task: string, front: boolean): Promise<string>
    glacierNotes(task: string, before: string): Promise<string>
    glacierChanged(task: string, worktree: string): Promise<string>
    /// One crash's signature, as JSON, for the runner's owner alone (ov-2103); `{count, task}` as JSON.
    crashReport(report: string): Promise<string>
    /// Every ticket on the runner's boards, by key, as JSON for `ticketHits`.
    ticketIndex(): Promise<string>
    /// The ticket a link names by key: `{id, key, workspace}` as JSON, or null.
    ticketByKey(key: string): Promise<string>
    board_intent(workspace: string, intent: string): Promise<void>
    /** JSON `{ words, alert }`. */
    runtime_health(): Promise<string>
    work_inventory(): Promise<string>
    work_intent(intent: string): Promise<string | undefined>
    workflow_call(method: string, args: string): Promise<string>
    terminals(): Promise<string>
    attach(terminal: string, output: (bytes: Uint8Array) => void, ended: () => void): Promise<WebPane>
    /// Needs You in the phones' shape (crates/client's needs_you_json).
    needsYou(): Promise<string>
    /// Answer an ask Needs You lists (its `ask_id`, the action's `id`). A
    /// refusal rejects with message `refused` and the runner's `code` and
    /// `what`.
    answer(terminal: string, ask: string, option: string): Promise<void>
    /// Answer a decision with the option's text, on its task.
    answerDecision(task: string, body: string): Promise<void>
    /// The whole plan: `plan_json`, the shape `farcooler plan --json` prints.
    /// With `since` (a revision the page holds), what moved after it
    /// (`since` in the answer names the parts, or says to read again).
    plan(workspace: string, since?: number): Promise<string>
    boardOrder(workspace: string): Promise<string | undefined>
    boardOrderLabel(): string | undefined
    reorderTask(task: string, anchor: string, after: boolean): Promise<void>
    /// `workspace.list` as `workspace_json`.
    workspaces(): Promise<string>
    /// The plan's edits, each the CLI's own RPC. A refusal rejects with message
    /// `refused` and the runner's `code` and `what`.
    setThemeNext(theme: string, next: string): Promise<void>
    keepRuling(ruling: string): Promise<void>
    keepAllRulings(workspace: string): Promise<number>
    /// An agent's rows in the apps' shape (crates/client's rows_json): the
    /// newest, or up to `limit` before row `before`; and what changed after a
    /// revision, held by the runner while nothing has.
    agentRows(terminal: string, before: number | undefined, limit: number, agent?: string): Promise<string>
    agentRowsFollow(terminal: string, epoch: number, afterRev: number, waitMs: number, agent?: string): Promise<string>
    /// A file an agent sent (`agent.file`), and a prompt's image (`agent.image`).
    agentFile(terminal: string, row: string, index: number, agent?: string): Promise<Uint8Array>
    agentImage(terminal: string, row: string, index: number): Promise<Uint8Array>
    /// Send a message as the person's; true when the agent was busy and it waits.
    /// `pasted` is what of `text` they pasted; the rest arrives as typed.
    compose(terminal: string, text: string, pasted: string[], key?: string): Promise<boolean>
    /// `compose`, with images (`{mime, data}`) typed into the agent's box
    /// too, and `files` of any kind (ov-1895), whose paths on the runner are
    /// typed before the text. A refusal for size rejects with message
    /// `refused` and `what` of `image_too_large`, `images_too_large`,
    /// `file_too_large` or `files_too_large`.
    composeImages(terminal: string, text: string, images: { mime: string; data: Uint8Array }[], pasted: string[], files?: { name: string; data: Uint8Array }[], key?: string): Promise<boolean>
    /// `composeImages` in place of the draft a person left in the agent's box
    /// (ov-2235): `expected` is that draft as `boxDraft` gave it, and
    /// undefined one it couldn't, which claude itself puts aside.
    composeOver(terminal: string, text: string, images: { mime: string; data: Uint8Array }[], pasted: string[], files: { name: string; data: Uint8Array }[], expected?: string, key?: string): Promise<boolean>
    /// The words a person left in the agent's box, unsent. Empty for none.
    boxDraft(terminal: string): Promise<string>
    /// What the composer may send, as `{images, once, files, over, each, total}` JSON.
    composeLimits(): string
    /// Look at the quiet-link rule now, from the caller's clock (ov-2239).
    look(): void
    /// One task with its record (`farcooler task show --json`), as JSON.
    task(task: string): Promise<string>
    /// Add a note to a task as the person's.
    addNote(task: string, body: string): Promise<void>
    /// Stop the turn the agent is working on.
    interrupt(terminal: string): Promise<void>
    /// Whether the runner answers right now. False means the connection is
    /// over, and `onLost` is called.
    check(): Promise<boolean>
    readonly lost: boolean
    /// `listener(json)` for each event the runner sends (crates/client's
    /// `event_json`), and `{"kind":"lost"}` when no more will come. One
    /// listener: a second replaces the first; `undefined` stops it.
    subscribe(listener?: ((json: string) => void) | null): void
    free(): void
  }
  export class WebPane {
    write(bytes: Uint8Array): Promise<void>
    resize(columns: number, rows: number): Promise<void>
    close(): void
    free(): void
  }
}

declare module 'fc-go-runtime' {}

/// The hashed paths of the two modules, stamped by the build.
/// The shared connection's worker script (shared/worker.ts), by its hashed URL.
declare const __SHARED_WORKER__: string
declare const __WASM__: { web: string }
declare const __BUILD__: string
declare const __CHANNEL__: string
