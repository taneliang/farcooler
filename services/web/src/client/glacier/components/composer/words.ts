/// The orchestrator pane's words, in the core's voice (R-112): crates/client
/// glacier_thread.rs `words()`, carried in the frame's words as `thread`.
/// Here, beside the composer, so the shell's words and the pane's screen can
/// both name the type.

export interface ThreadWords {
  /// The thread's accessible name.
  thread: string
  /// The composer's placeholder and name.
  composer: string
  send: string
  stop: string
  /// Shown while older rows page in.
  older: string
  /// A question card's link to the composer.
  reply: string
  /// A question's one line while Needs you has it open, and a landing's link.
  openOnNeeds: string
  /// The same while the page beside the pane is the ticket it is about, and draws it.
  openOnTicket?: string
  openLanding: string
  /// The composer couldn't send: the words stay in the box.
  notSent: string
  /// A refused send's button: the same words, sent again (ov-1908).
  retry: string
  /// Attaching files (ov-1895): the button, the list of what waits, a waiting
  /// file's own button ("Remove {name}"), and the pane while files are held over it.
  attach: string
  attached: string
  remove: string
  drop: string
  /// Why a message or a file wasn't taken, by the runner's word for it; a word not here is `notSent`.
  refused: Readonly<Record<string, string>>
  /// What a file in the thread says and offers.
  files: {
    download: string
    tooLarge: string
    failed: string
    retry: string
    /// "Load image ({size})".
    load: string
    loading: string
    /// "Open {name}".
    open: string
    actual: string
    fit: string
    close: string
  }
  /// No orchestrator yet to send to.
  noOrchestrator: string
  /// First run: what the orchestrator does, and three asks.
  firstRun: { intro: string; prompt: string; asks: readonly string[] }
}
