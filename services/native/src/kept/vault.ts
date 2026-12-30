/// Where the kept lists are (ov-2207), one file for each runner:
///
/// - **Encrypted** with AES-256-GCM, under a key the system's key store holds
///   and gives out only while the phone is unlocked. What is on disk can't be
///   read while it is locked, or anywhere but on this phone. Android's store
///   has no such setting here, so nothing is kept there (wiring/kept.ts).
/// - **Out of backups:** the files are in the app's cache, which neither system
///   backs up (and the system may clear it, which costs one spinner).
/// - **Gone** at Sign Out, with the key, so that even a file that outlived the
///   delete can't be read; and for a runner that isn't the account's any more.
///
/// Each file is bound to its account and runner, so one can't be read as
/// another's. No React Native here: the Node tests run this over fakes.

/// The app's cache folder of kept lists, by a runner's file name.
export interface Files {
  read(name: string): Promise<Uint8Array | null>
  write(name: string, bytes: Uint8Array): Promise<void>
  remove(name: string): void
  /// The names there are.
  list(): string[]
}

/// The system's own cipher. `key` is the base64 `newKey` made; `bound` must be the same to open what was sealed.
export interface Cipher {
  newKey(): Promise<string>
  seal(key: string, text: string, bound: string): Promise<Uint8Array>
  open(key: string, sealed: Uint8Array, bound: string): Promise<string>
}

export interface VaultDeps {
  files: Files
  cipher: Cipher
  /// The key store's entry for the key, readable only while the phone is unlocked.
  key: { get(): string | null; set(key: string): void }
  /// A runner's id as a file name, which tells no one the id.
  name(runner: string): string
}

export class Vault {
  /// Counts each delete, so a write that was under way when one came doesn't put its file back.
  private gone = 0
  /// The files the last `keepOnly` let stay: a first write under way then isn't on disk for it to remove.
  private allowed: Set<string> | null = null
  /// The same for the last `drop`, the account's pins.
  private named: Set<string> | null = null
  private held: string | null = null
  private making: Promise<string> | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: VaultDeps) {}

  /// Null when there is nothing, or it can't be opened: a locked phone, another account's, a file cut short.
  async read(account: string, runner: string): Promise<string | null> {
    try {
      const key = this.held ?? this.deps.key.get()
      const sealed = key ? await this.deps.files.read(this.deps.name(runner)) : null
      if (!sealed) return null
      const text = await this.deps.cipher.open(key!, sealed, bound(account, runner))
      this.held = key
      return text
    } catch {
      return null
    }
  }

  /// One write at a time, in the order asked. Never rejects: what can't be kept is read from the runner.
  write(account: string, runner: string, text: string): Promise<void> {
    const asked = this.gone
    return this.queue = this.queue.then(async () => {
      if (asked !== this.gone) return
      const name = this.deps.name(runner)
      const stays = (): boolean => asked === this.gone && (this.allowed?.has(name) ?? true) && (this.named?.has(name) ?? true)
      if (!stays()) return
      try {
        const sealed = await this.deps.cipher.seal(await this.key(), text, bound(account, runner))
        if (!stays()) return
        await this.deps.files.write(name, sealed)
        if (!stays()) this.deps.files.remove(name)
      } catch {
        // The key store is shut while the phone is locked, or the disk is full.
      }
    })
  }

  private async key(): Promise<string> {
    const had = this.held ?? this.deps.key.get()
    if (had) return this.held = had
    const asked = this.gone
    const made = await (this.making ??= this.deps.cipher.newKey().finally(() => { this.making = null }))
    if (asked !== this.gone) throw new Error('gone')
    this.deps.key.set(made)
    return this.held = made
  }

  /// `runner`'s lists go.
  forget(runner: string): void {
    this.gone++
    this.remove(this.deps.name(runner))
  }

  /// Every file but these runners', and no other is written until the next call: the runner on show's.
  keepOnly(runners: readonly string[]): void {
    this.allowed = new Set(runners.map(runner => this.deps.name(runner)))
    this.prune(this.allowed)
  }

  /// The files of runners other than these go, and a write under way with them: the account's pins name no others.
  drop(others: readonly string[]): void {
    this.named = new Set(others.map(runner => this.deps.name(runner)))
    this.prune(this.named)
  }

  private prune(keep: Set<string>): void {
    for (const name of this.list()) {
      if (keep.has(name)) continue
      this.gone++
      this.remove(name)
    }
  }

  /// Sign Out: every file, and the key.
  clear(): void {
    this.gone++
    this.held = null
    this.allowed = null
    this.named = null
    for (const name of this.list()) this.remove(name)
    try {
      this.deps.key.set('')
    } catch {
      // Shut: the files are gone, and the next key overwrites this one.
    }
  }

  private list(): string[] {
    try {
      return this.deps.files.list()
    } catch {
      return []
    }
  }

  private remove(name: string): void {
    try {
      this.deps.files.remove(name)
    } catch {
      // The system clears its cache.
    }
  }
}

const bound = (account: string, runner: string): string => JSON.stringify(['fc.kept', 1, account, runner])
