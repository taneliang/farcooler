import type { WorkflowAction, WorkflowPort, WorkflowPresentation, WorkflowRepair, RetainedWorkflow } from './workflow'

// Preserve integer tokens BEFORE JSON.parse can round them. Strings/escapes are
// copied as tokens, so numeric-looking text is never rewritten.
export function workflowJSON(raw: string): any {
  const tokens = raw.replace(/"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token => {
    if (token[0] === '"' || /[.eE]/.test(token)) return token
    const integer = BigInt(token)
    return integer > BigInt(Number.MAX_SAFE_INTEGER) || integer < BigInt(Number.MIN_SAFE_INTEGER) ? JSON.stringify(token) : token
  })
  return JSON.parse(tokens)
}
export interface WorkflowSession { workflow_call(method: string, args: string): Promise<string> }
interface Observation { revision: string; epoch: string; run: string }
interface Entry extends RetainedWorkflow { phase: 'preparing' | 'prepared' | 'complete' | 'abandoned'; action: WorkflowAction; reason?: string; prepared?: unknown; attempts: number; result?: string }
interface Journal { entries: Entry[] }
type Exclusive = <T>(key: string, body: () => Promise<T>) => Promise<T>
/** The case Rust sets this page's labels in. */
const STYLE = 'web'
const keyOf = (value: unknown): string => JSON.stringify(value)

// App/origin storage is injected for private-profile tests. setItem is
// synchronous and must succeed before any mutation is sent.
export class WorkflowSessionPort implements WorkflowPort {
  private observed = new Map<string, Observation>()
  private busy = new Set<string>()
  private hosts = new Map<string, { session: WorkflowSession; host: string }>()
  constructor(private current: () => { account: string; host: string; session: WorkflowSession } | null,
    private storage: Pick<Storage, 'getItem' | 'setItem'>,
    private exclusive: Exclusive = async (key, body) => await navigator.locks.request(key, body)) {}
  private scope(workspace: string) {
    const current = this.current()
    if (!current || !current.account || !current.host) throw new Error('Workflow session unavailable')
    const identity = this.hosts.get(keyOf([current.account, current.host]))
    if (!identity || identity.session !== current.session) throw new Error('Refresh workflow host identity')
    return { ...current, key: 'workflow.intent.v1.' + keyOf([current.account, identity.host, workspace]) }
  }
  private async checksum(payload: string): Promise<string> {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
    return [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, '0')).join('')
  }
  private async load(key: string): Promise<Journal> {
    const raw = this.storage.getItem(key)
    if (raw === null) return { entries: [] }
    const envelope = JSON.parse(raw)
    if (envelope.schema !== 1 || typeof envelope.payload !== 'string' ||
        await this.checksum(envelope.payload) !== envelope.checksum) throw new Error('Workflow journal integrity failure')
    const journal: Journal = JSON.parse(envelope.payload)
    if (!Array.isArray(journal.entries)) throw new Error('Invalid workflow journal')
    for (const e of journal.entries) {
      if (![e.id, e.item, e.run, e.label].every(v => typeof v === 'string') || !e.action ||
          !Number.isSafeInteger(e.attempts) || e.attempts < 0 ||
          !['preparing','prepared','complete','abandoned'].includes(e.phase)) throw new Error('Ambiguous workflow journal')
      if ((e.phase === 'preparing' || e.phase === 'abandoned') && (e.prepared !== undefined || e.attempts !== 0 || e.result !== undefined)) throw new Error('Ambiguous workflow journal')
      if (e.phase === 'prepared' && (!e.prepared || e.result !== undefined)) throw new Error('Ambiguous workflow journal')
      if (e.phase === 'complete' && typeof e.result !== 'string') throw new Error('Ambiguous workflow journal')
    }
    return journal
  }
  private async save(key: string, journal: Journal): Promise<void> {
    const payload = JSON.stringify(journal)
    this.storage.setItem(key, JSON.stringify({ schema: 1, payload, checksum: await this.checksum(payload) }))
  }
  async read(workspace: string): Promise<WorkflowPresentation> {
    const current = this.current()
    if (!current || !current.account || !current.host) throw new Error('Workflow session unavailable')
    const snapshot = workflowJSON(await current.session.workflow_call('workflow.snapshot', keyOf({ workspace, style: STYLE })))
    const now = this.current()
    if (!now || now.account !== current.account || now.host !== current.host || now.session !== current.session) throw new Error('Workflow session changed')
    if (typeof snapshot.host !== 'string' || !snapshot.host) throw new Error('Invalid workflow host identity')
    this.hosts.set(keyOf([current.account, current.host]), { session: current.session, host: snapshot.host })
    const scope = this.scope(workspace)
    const view = snapshot.presentation as WorkflowPresentation
    if (view.schema !== 2 || view.workspace !== workspace) throw new Error('Invalid workflow presentation')
    for (const run of view.runs) for (const action of run.actions) this.observed.set(keyOf([scope.key, run.item, action]), {
      revision: String(view.revision), epoch: String(view.epoch), run: run.run,
    })
    return view
  }
  async pending(workspace: string): Promise<RetainedWorkflow[]> {
    const scope = this.scope(workspace)
    const journal = await this.load(scope.key)
    if (this.scope(workspace).key !== scope.key) throw new Error('Workflow account changed')
    return journal.entries.filter(e => e.phase === 'prepared' || e.phase === 'preparing')
      .map(({ id, item, run, label, phase }) => ({ id, item, run, label, reinspect: phase === 'preparing' }))
  }
  async dispatch(workspace: string, item: string, action: WorkflowAction, reason?: string): Promise<string> {
    const key = this.scope(workspace).key
    return this.exclusive(key, () => {
      if (this.scope(workspace).key !== key) throw new Error('Workflow account changed')
      return this.dispatchLocked(workspace, item, action, reason)
    })
  }
  private async dispatchLocked(workspace: string, item: string, action: WorkflowAction, reason?: string): Promise<string> {
    const scope = this.scope(workspace)
    if (this.busy.has(scope.key)) throw new Error('Workflow action already in progress')
    this.busy.add(scope.key)
    try {
      const journal = await this.load(scope.key)
      if (this.scope(workspace).key !== scope.key) throw new Error('Workflow account changed')
      // Repeated press on the same observation is the same intent, even after
      // a process restart or an unconfirmed response. Never prepare it twice.
      const prior = journal.entries.find(e => e.phase !== 'abandoned' && e.item === item && keyOf(e.action) === keyOf(action))
      if (prior && prior.reason !== reason) throw new Error('Inspect the refreshed run or retry the retained decision before changing its reason')
      if (prior?.result) return prior.result
      if (prior) throw new Error('Use Retry Retained Action for the existing intent')
      const observation = this.observed.get(keyOf([scope.key, item, action]))
      if (!observation) throw new Error('Refresh before selecting an action')
      const entry: Entry = { phase: 'preparing', id: crypto.randomUUID(), item, run: observation.run, label: action.label, action, ...(reason === undefined ? {} : { reason }), attempts: 0 }
      journal.entries.push(entry); await this.save(scope.key, journal)
      const current = this.scope(workspace)
      if (current.key !== scope.key) throw new Error('Workflow account changed')
      const reply = workflowJSON(await current.session.workflow_call('workflow.prepare_selection', keyOf({
        workspace, style: STYLE, item, action, ...(reason === undefined ? {} : { reason }), revision: observation.revision, epoch: observation.epoch,
      })))
      if (this.scope(workspace).key !== scope.key) throw new Error('Workflow account changed')
      if (reply.kind === 'Validation') {
        if (typeof reply.error?.text !== 'string') throw new Error('Invalid workflow validation')
        entry.phase = 'abandoned'; await this.save(scope.key, journal); return reply.error.text
      }
      if (reply.kind === 'Inspection') {
        entry.phase = 'complete'; entry.result = keyOf(reply.intent); await this.save(scope.key, journal); return entry.result
      }
      if (reply.kind !== 'Mutation' || !reply.prepared) throw new Error('Invalid workflow prepare result')
      entry.phase = 'prepared'; entry.prepared = reply.prepared; await this.save(scope.key, journal)
      return await this.submit(workspace, scope.key, journal, entry)
    } finally { this.busy.delete(scope.key) }
  }
  async retry(workspace: string, id: string): Promise<string> {
    const key = this.scope(workspace).key
    return this.exclusive(key, () => {
      if (this.scope(workspace).key !== key) throw new Error('Workflow account changed')
      return this.retryLocked(workspace, id)
    })
  }
  // Not kept in the journal: the runner looks again on each press, so a step it refused to end can be pressed again
  // once what was in the way is gone, though its row hasn't changed. Rust holds the press to that row.
  async repair(workspace: string, item: string, repair: WorkflowRepair, reason?: string): Promise<string> {
    const outcome: { message: string; detail: string | null } = JSON.parse(await this.scope(workspace).session.workflow_call('workflow.repair', keyOf({
      workspace, selection: { item, kind: repair.kind, guard: repair.guard, ...(reason === undefined ? {} : { reason }) } })))
    return outcome.detail ? `${outcome.message} ${outcome.detail}` : outcome.message
  }
  private async retryLocked(workspace: string, id: string): Promise<string> {
    const scope = this.scope(workspace)
    if (this.busy.has(scope.key)) throw new Error('Workflow action already in progress')
    this.busy.add(scope.key)
    try {
      const journal = await this.load(scope.key)
      if (this.scope(workspace).key !== scope.key) throw new Error('Workflow account changed')
      const entry = journal.entries.find(e => e.id === id)
      if (!entry) throw new Error('No retained attempt available')
      if (entry.phase === 'preparing' && !entry.prepared && entry.attempts === 0 && entry.result === undefined) {
        // Explicit reset is permitted only for a valid durable never-submitted
        // marker, after a fresh authenticated inspection. It sends no mutation.
        await this.read(workspace)
        if (this.scope(workspace).key !== scope.key) throw new Error('Workflow account changed')
        entry.phase = 'abandoned'; await this.save(scope.key, journal)
        return 'No action was submitted. Inspect the refreshed run and choose an action.'
      }
      if (entry.phase !== 'prepared' || !entry.prepared || entry.result) throw new Error('No retained attempt available')
      return await this.submit(workspace, scope.key, journal, entry)
    } finally { this.busy.delete(scope.key) }
  }
  private async submit(workspace: string, key: string, journal: Journal, entry: Entry): Promise<string> {
    const current = this.scope(workspace)
    if (current.key !== key || !entry.prepared || entry.attempts >= Number.MAX_SAFE_INTEGER) throw new Error('Workflow session changed')
    ++entry.attempts; await this.save(key, journal)
    const latest = this.scope(workspace)
    if (latest.key !== key) throw new Error('Workflow account changed')
    const raw = await latest.session.workflow_call('workflow.submit_action', keyOf({ prepared: entry.prepared }))
    // Retain the original response as text, without lossy number conversion.
    entry.phase = 'complete'; entry.result = raw; await this.save(key, journal)
    if (this.scope(workspace).key !== key) throw new Error('Workflow account changed')
    return raw
  }
}
