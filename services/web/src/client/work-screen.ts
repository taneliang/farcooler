/// Browser navigation and rendering for the shared Rust work view.
import { saidOnce } from './notices'
import { links, type Places } from './readable-links'
import { shell, type TerminalShown } from './shell/store'

export interface Space { id: string; name: string; isMain: boolean; label: string }
interface Choice { id: string; label: string }
interface Prompt { label: string; prompt: string }
interface Preset extends Choice { unavailable: boolean; models: Choice[] }

export interface WorkTerminal {
  id: string
  title: string
  sidebarTitle: string
  sidebarBadge: string | null
  live: boolean
  lost: boolean
  agent: boolean
  state: string
  access: string
  attach: boolean
  attachNote: string
  rename: { label: string } | null
  close: Prompt | null
  recover: {
    action: 'restart' | 'restart_orchestrator' | 'reattach'
    label: string
    sidebarLabel?: string
    sidebarName?: string
    confirm?: string
    /** Why it's off here. */
    disabled?: string | null
  } | null
}

export interface WorkView {
  workspaces: Space[]
  repositories: Choice[]
  worktrees: Choice[]
  workspace: string | null
  orchestrator: string | null
  repository: string | null
  worktree: string | null
  terminal: string | null
  terminals: WorkTerminal[]
  /** Every terminal on the runner, with its workspace. */
  places?: Record<string, string | null>
  /** The ticket each agent works, by its terminal. */
  tickets?: Record<string, string>
  notice: string
  missingTerminal: boolean
  labels: {
    open: string
    /// Said on the Board, in place of a terminal the runner doesn't have.
    gone: string
    link: string
    repository: string
    worktree: string
    close: string
    refresh: string
    emptyTree: string
  }
  create: { open: string; submit: string; name: string; branch: string; disabled: string | null } | null
  start: { preset: string; model: string; submit: string; presets: Preset[]; disabled: string | null } | null
}

interface Selection {
  workspace?: string | null
  preferredWorkspace?: string | null
  repository?: string | null
  worktree?: string | null
  terminal?: string | null
  streamEnded?: boolean
  viewing?: Viewing
}

interface Viewing { terminal: string; reason: string }

type Intent =
  | { action: 'create'; repository: string | null; workspace: string | null; name: string; branch: string }
  | { action: 'start'; worktree: string | null; preset: string; model: string }
  | { action: 'rename'; terminal: string; name: string }
  | { action: 'close' | 'restart' | 'restart_orchestrator'; terminal: string }

interface WorkRunner {
  work_inventory(): Promise<string>
  work_intent(intent: string): Promise<string | undefined>
}
export type WorkError = Error & { code?: string; what?: string }
interface Options {
  runner: string
  current: () => WorkRunner | null
  project: (inventory: string, selection: string) => string | Promise<string>
  select: (view: WorkView, terminal: WorkTerminal | undefined, open: boolean, replace?: string, historyMode?: 'pushState' | 'replaceState') => void
  started: () => void
  /** The runner was asked and doesn't have `terminal`, which this screen was showing. */
  gone?: (terminal: string) => void
  note: (words: string) => void
  prefer: () => string | null
  inventory?: string
  /// A lost terminal's row was pressed: show its page.
  openTerminal: (id: string) => void
  failure: (error: WorkError) => string | Promise<string>
}

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const param = (name: string) => links.here().searchParams.get(name)
export const linkedRunner = () => param('runner')

function fromUrl(): Selection {
  return { workspace: param('workspace'), terminal: param('terminal'), worktree: param('worktree') }
}

export function destination(runner: string, workspace: string | null, terminal?: string, worktree?: string): URL {
  const url = new URL(location.href)
  url.hash = ''
  url.searchParams.set('runner', runner)
  updateParam(url, 'workspace', workspace)
  updateParam(url, 'terminal', terminal)
  updateParam(url, 'worktree', worktree)
  url.searchParams.delete('view')
  // An open ticket's tab and agent are its own: they don't go with the page to the next place.
  for (const name of ['ticket', 'tab', 'agent']) url.searchParams.delete(name)
  return url
}

function updateParam(url: URL, key: string, value?: string | null): void {
  if (value) url.searchParams.set(key, value)
  else url.searchParams.delete(key)
}

function follow(event: MouseEvent, run: () => void): void {
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  run()
}

function choices(select: HTMLSelectElement, items: (Choice & { unavailable?: boolean })[], chosen?: string | null): void {
  const signature = JSON.stringify(items)
  if (select.dataset.choices !== signature) {
    select.replaceChildren(...items.map(({ id, label, unavailable }) => {
      const option = new Option(label, id)
      option.disabled = !!unavailable
      return option
    }))
    select.dataset.choices = signature
  }
  if (chosen !== undefined) select.value = chosen ?? ''
}

function action(button: HTMLButtonElement, label?: string, run?: () => void): void {
  button.hidden = !label
  button.textContent = label ?? ''
  button.onclick = run ?? null
}

export function mountWork(options: Options) {
  const lostList = get('lost-terminals')
  const dialog = get<HTMLDialogElement>('start-work')
  const form = get<HTMLFormElement>('work-create')
  const repo = get<HTMLSelectElement>('work-repository')
  const tree = get<HTMLSelectElement>('work-worktree')
  const preset = get<HTMLSelectElement>('work-preset')
  const model = get<HTMLSelectElement>('work-model')
  const workNote = get('work-note')
  const start = get<HTMLButtonElement>('work-start')
  const newTree = get<HTMLButtonElement>('work-new')
  const create = get<HTMLButtonElement>('work-create-submit')
  const refreshButton = get<HTMLButtonElement>('work-refresh')
  const mutationControls = [repo, tree, preset, model, create, start, newTree, refreshButton]
  let inventory = options.inventory
  let selection: Selection = { preferredWorkspace: options.prefer(), ...fromUrl() }
  let view: WorkView | undefined
  /// What the open terminal's page shows.
  let shown: WorkTerminal | undefined
  let drawId = 0
  let readId = 0
  let navigationId = 0
  /** How often the app has moved to another route (`moved`). */
  let moves = 0
  let busy = false
  let disposed = false
  let replaced: string | undefined
  /** What a command's read is to do with its answer while reads are out: a newer read (the page's poll) takes the
   * older one's place, and opens the terminal it was going to open (ov-1808). The newest read settles it, answered
   * or failed, and going elsewhere drops it: no later read moves the page. */
  let owed: { open: boolean; historyMode?: 'pushState' | 'replaceState' } | undefined
  const ended = new Set<string>()
  let viewing: Viewing | undefined

  // Not twice: the dialog's disabled controls may say the same sentence.
  const noteShows = (words: string) => !!words && dialog.open && words !== get('work-reason').textContent
  const notify = (words: string) => {
    workNote.textContent = words
    workNote.hidden = !noteShows(words)
    options.note(words)
  }
  // `#work-status` is behind the Glacier screen whenever one is drawn, so a failure is also said where it was asked:
  // the start dialog (`notify`), the lost terminals' sheet, or the terminal page (which gets the sentence back).
  // A failed read has no such place, and is a toast until a read succeeds.
  const lostNote = get('lost-note')
  const lostSays = (words: string) => {
    lostNote.textContent = words
    lostNote.hidden = !words
  }
  // The sheet stays open until the Recover is done, so a refusal has somewhere to show. Closed by the person in the
  // meantime, it says nothing, and the refusal is a toast.
  const recoverLost = async (id: string) => {
    lostSays('')
    const why = await send({ action: 'restart', terminal: id })
    const sheet = lostNote.closest('dialog')
    if (!why) sheet?.close()
    else if (sheet?.open) lostSays(why)
    else shell.notices.say('lost', { title: why, sticky: true })
  }
  const sayRead = saidOnce(shell.notices, 'work')
  const readFailed = (words: string) => sayRead(words ? { title: words, sticky: true } : null)

  // A control the view turned off says so in `data-off`, and stays off
  // when a command in flight finishes.
  const off = (control: HTMLElement) => control.dataset.off === 'true'
  const turn = (control: HTMLButtonElement | HTMLSelectElement | HTMLInputElement, reason?: string | null) => {
    control.dataset.off = String(!!reason)
    control.disabled = busy || !!reason
  }

  function lock(on: boolean): void {
    busy = on
    for (const control of mutationControls) control.disabled = on || off(control)
    for (const button of lostList.querySelectorAll('button')) button.disabled = on || off(button)
    shell.set({ busy: on })
    dialog.setAttribute('aria-busy', String(on))
  }

  function why(id: string, reason?: string | null): void {
    const line = get(id)
    line.textContent = reason ?? ''
    line.hidden = !reason
  }

  /** The chosen agent's models; a shell has none. */
  function drawModels(): void {
    const models = view?.start?.presets.find(p => p.id === preset.value)?.models ?? []
    get('work-model-row').hidden = models.length === 0
    choices(model, models)
  }

  async function project(open: boolean, historyMode?: 'pushState' | 'replaceState', replace?: string): Promise<WorkTerminal | undefined> {
    if (!inventory) return
    const revision = ++drawId
    const next = JSON.parse(await options.project(inventory, JSON.stringify({ ...selection, viewing }))) as WorkView
    if (disposed || revision !== drawId) return
    view = next
    const terminal = next.terminals.find(t => t.id === next.terminal)
    draw(next, terminal)
    options.select(next, terminal, open, replace, historyMode)
    return terminal
  }

  /// What the open terminal's page shows of it: the core's words for its name, state and commands.
  function shownOf(view: WorkView, terminal: WorkTerminal): TerminalShown {
    const offer = terminal.recover
    // Restarting a running orchestrator interrupts it, and a button that's off does nothing: neither is the page's
    // filled action.
    const interrupts = offer?.action === 'restart_orchestrator' && terminal.live
    return {
      id: terminal.id, title: terminal.title, state: terminal.state, access: terminal.access, agent: terminal.agent,
      orchestrator: view.orchestrator === terminal.id, attach: terminal.attach, notice: terminal.attachNote || view.notice,
      rename: terminal.rename, close: terminal.close,
      recover: offer ? { label: offer.label, confirm: offer.confirm, disabled: offer.disabled, loud: !interrupts && !offer.disabled, menu: interrupts } : null,
    }
  }

  function draw(view: WorkView, terminal: WorkTerminal | undefined): void {
    choices(repo, view.repositories, view.repository)
    choices(tree, view.worktrees.length ? view.worktrees : [{ id: '', label: view.labels.emptyTree }], view.worktree ?? '')
    get('work-title').textContent = view.labels.open
    get('work-repository-label').textContent = view.labels.repository
    get('work-worktree-label').textContent = view.labels.worktree
    // The page header's filled action (shell.tsx).
    shell.set({ startWork: view.labels.open, places: view.places ?? {} })
    shell.handle({
      startWork: () => {
        if (disposed || dialog.open) return
        // From a ticket, on its worktree (ov-2033).
        const { pageWorktree } = shell.read()
        if (pageWorktree) void openOn(pageWorktree, true)
        else openDialog()
      },
    })
    action(get('work-done'), view.labels.close, () => dialog.close())
    action(refreshButton, view.labels.refresh, () => void refresh())
    action(newTree, view.create?.open, () => {
      form.hidden = !form.hidden
      if (!form.hidden) get('work-name').focus()
    })
    if (!view.create || view.create.disabled) form.hidden = true
    turn(newTree, view.create?.disabled)
    turn(create, view.create?.disabled)
    why('work-reason', view.start?.disabled ?? view.create?.disabled)
    if (view.create) {
      get('work-name-label').textContent = view.create.name
      get('work-branch-label').textContent = view.create.branch
      create.textContent = view.create.submit
    }
    get('work-start-fields').hidden = !view.start
    if (view.start) {
      get('work-preset-label').textContent = view.start.preset
      get('work-model-label').textContent = view.start.model
      choices(preset, view.start.presets)
      drawModels()
      for (const control of [preset, model, start]) turn(control, view.start.disabled)
      action(start, view.start.submit, () => {
        void send({ action: 'start', worktree: view.worktree, preset: preset.value, model: model.value })
      })
    }
    const focused = lostList.contains(document.activeElement) ? document.activeElement as HTMLElement : null
    const lostRows: HTMLDivElement[] = []
    for (const t of view.terminals) {
      if (!t.lost) continue
      const link = document.createElement('a')
      link.className = 'terminal-choice'
      link.title = `${t.title} · ${t.state}`
      if (t.sidebarBadge) {
        const badge = document.createElement('span')
        badge.className = 'terminal-badge'
        badge.textContent = t.sidebarBadge
        link.append(badge)
      }
      if (t.sidebarTitle) {
        const name = document.createElement('span')
        name.textContent = t.sidebarTitle
        link.append(name)
      }
      link.href = links.readable(destination(options.runner, view.workspace, t.id)).href
      link.dataset.terminal = t.id
      link.setAttribute('aria-label', t.title)
      link.setAttribute('aria-description', t.state)
      link.onclick = e => follow(e, () => {
        if (!busy) options.openTerminal(t.id)
      })
      const row = document.createElement('div')
      row.className = 'lost-terminal'
      row.append(link)
      if (t.recover?.action === 'restart') {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'quiet'
        button.textContent = t.recover.sidebarLabel ?? ''
        button.setAttribute('aria-label', t.recover.sidebarName ?? '')
        button.dataset.terminal = t.id
        turn(button, t.recover.disabled)
        if (t.recover.disabled) {
          button.title = t.recover.disabled
          button.setAttribute('aria-description', t.recover.disabled)
        }
        button.onclick = () => void recoverLost(t.id)
        row.append(button)
      }
      lostRows.push(row)
    }
    lostList.replaceChildren(...lostRows)
    lostList.hidden = lostRows.length === 0
    if (focused?.dataset.terminal) {
      [...lostList.querySelectorAll<HTMLElement>('[data-terminal]')].find(control =>
        control.tagName === focused.tagName && control.dataset.terminal === focused.dataset.terminal)?.focus()
    }
    shown = terminal
    const open = terminal ? shownOf(view, terminal) : null
    const gone = view.missingTerminal && selection.terminal ? { id: selection.terminal, words: view.notice } : null
    shell.set({ lost: lostRows.length, terminal: open, terminalLost: !!open?.recover?.loud, gone })
    notify(terminal ? '' : view.notice)
  }

  function openDialog(): void {
    if (disposed || dialog.open) return
    dialog.showModal()
    workNote.hidden = !noteShows(workNote.textContent ?? '')
  }

  /** The start dialog on `worktree`. One this page's last read doesn't have was made since: ask. One the runner
   * doesn't have opens the dialog as it would otherwise be only when it is wanted `anyway`. */
  async function openOn(worktree: string, anyway: boolean): Promise<void> {
    selection = { ...selection, worktree }
    await project(false)
    if (!disposed && view?.worktree !== worktree) await refresh()
    if (disposed || selection.worktree !== worktree) return
    if (view?.worktree !== worktree) {
      selection = { ...selection, worktree: null }
      await project(false)
      if (!anyway) return
    }
    openDialog()
  }

  async function refresh(open = false, historyMode?: 'pushState' | 'replaceState'): Promise<void> {
    const runner = options.current()
    if (!runner || disposed) return
    const revision = ++readId
    // One named after this read began may be newer than its answer.
    const asked = selection.terminal
    if (open || historyMode) owed = { open, historyMode }
    try {
      const data = await runner.work_inventory()
      if (disposed || revision !== readId) return
      if (runner !== options.current()) {
        owed = undefined
        return
      }
      inventory = data
      links.inventory(data)
      const due = owed
      owed = undefined
      readFailed('')
      if (due?.open) {
        if (selection.terminal) ended.delete(selection.terminal)
        selection.streamEnded = false
      }
      const old = replaced
      await project(due?.open ?? false, due?.historyMode, old)
      if (replaced === old) replaced = undefined
      // A command of this page's own says itself what became of its terminal.
      if (asked && !busy && selection.terminal === asked && !(JSON.parse(data) as Places).terminals?.some(t => t.id === asked)) options.gone?.(asked)
    } catch (e) {
      if (disposed || revision !== readId) return
      owed = undefined
      const why = await options.failure(e as WorkError)
      if (disposed || revision !== readId) return
      notify(why)
      readFailed(why)
    }
  }

  /// Run `intent`, and say why it wasn't done, or null. Null means done: a command that was never sent has its
  /// sentence too, so a dialog asking for it stays open.
  async function send(intent: Intent): Promise<string | null> {
    const runner = options.current()
    const unsent = !runner || disposed ? 'not_connected' : busy ? 'command_running' : null
    if (unsent || !runner) {
      const why = await options.failure(new Error(unsent ?? 'not_connected'))
      if (!disposed) notify(why)
      return why
    }
    const navigation = navigationId
    const route = moves
    const destination = { workspace: view?.workspace, worktree: view?.worktree }
    const restarts = intent.action === 'restart' || intent.action === 'restart_orchestrator'
    const pushHistory = intent.action === 'start' || (restarts && intent.terminal !== view?.terminal)
    lock(true)
    notify('')
    try {
      const id = await runner.work_intent(JSON.stringify(intent))
      if (disposed) return null
      if (intent.action === 'close' || restarts) replaced = intent.terminal
      if (navigation !== navigationId) {
        await refresh()
        return null
      }
      switch (intent.action) {
        case 'create':
          selection = { workspace: intent.workspace, repository: intent.repository, worktree: id }
          form.reset()
          form.hidden = true
          break
        case 'start':
        case 'restart':
        case 'restart_orchestrator':
          if (intent.action === 'start') options.started()
          selection = { workspace: destination.workspace, terminal: id }
          if (dialog.open) dialog.close()
          break
        case 'close':
          selection = destination
          break
      }
      if (route !== moves) {
        await refresh()
        return null
      }
      const opensTerminal = intent.action === 'start' || restarts
      await refresh(opensTerminal, pushHistory ? 'pushState' : 'replaceState')
      return null
    } catch (e) {
      const why = await options.failure(e as WorkError)
      if (!disposed) notify(why)
      return why
    } finally {
      if (!disposed) lock(false)
    }
  }

  preset.onchange = () => drawModels()
  repo.onchange = () => {
    // The app follows to the repository's workspace.
    selection = { workspace: null, repository: repo.value }
    void project(false, 'pushState')
  }
  tree.onchange = () => {
    selection = { ...selection, worktree: tree.value }
    void project(false)
  }
  form.onsubmit = e => {
    e.preventDefault()
    if (!view?.create) return
    void send({
      action: 'create', repository: view.repository, workspace: view.workspace,
      name: get<HTMLInputElement>('work-name').value, branch: get<HTMLInputElement>('work-branch').value,
    })
  }
  return {
    refresh,
    /** The open terminal page's commands, each answering why it wasn't done. */
    rename: (id: string, name: string) => send({ action: 'rename', terminal: id, name }),
    close: (id: string) => send({ action: 'close', terminal: id }),
    /** Restart or reattach, as the page's one button offers. A confirmation is the page's to ask. */
    async recover(id: string): Promise<string | null> {
      const offer = shown?.id === id ? shown.recover : null
      if (!offer || offer.disabled) return null
      if (offer.action !== 'reattach') return send({ action: offer.action, terminal: id })
      // Reattaching is a read, and a read that fails says so itself (`readFailed`).
      if (!options.current()) return options.failure(new Error('not_connected'))
      await refresh(true)
      return null
    },
    /** The app went to another route, whether or not it has this screen `show` anything (ov-1808): a command
     * started before that moves nothing. */
    moved() {
      moves++
      owed = undefined
    },
    /** Whether this browser watches `id` without being its writer. */
    viewing(id: string, reason: string | null) {
      const next = reason ? { terminal: id, reason } : undefined
      if (!next && viewing?.terminal !== id) return
      if (JSON.stringify(next) === JSON.stringify(viewing)) return
      viewing = next
      if (view?.terminal === id) void project(false)
    },
    async show(workspace: string | null, terminal?: string, worktree?: string) {
      navigationId++
      owed = undefined
      if (selection.worktree && selection.worktree !== worktree && dialog.open) dialog.close()
      if (terminal) ended.delete(terminal)
      selection = { workspace, terminal, worktree }
      await project(false)
      // The Agents list may know of a terminal before the inventory does, or this one is gone: ask now.
      if (terminal && !disposed && selection.terminal === terminal && view?.missingTerminal) void refresh()
      if (!disposed && selection.worktree === worktree && worktree && view?.worktree === worktree && !dialog.open) {
        dialog.showModal()
      }
    },
    /** The start dialog on `worktree`, over whatever page is showing. */
    startIn: (worktree: string) => openOn(worktree, false),
    hasTerminal: (id: string) => !!view?.terminals.some(t => t.id === id),
    streamEnded(id: string) {
      ended.add(id)
      if (id !== view?.terminal) return
      selection = { ...selection, terminal: id, streamEnded: true }
      void refresh()
    },
    dispose() {
      disposed = true
      if (dialog.open) dialog.close()
      lostList.replaceChildren()
      lostList.hidden = true
      lostSays('')
      readFailed('')
      shell.notices.clear('lost')
      lock(false)
      shell.set({ startWork: null, terminal: null, terminalLost: false, busy: false, lost: 0 })
      shell.handle({ startWork: () => {} })
    },
  }
}
