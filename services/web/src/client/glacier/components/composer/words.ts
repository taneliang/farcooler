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
  openLanding: string
  /// The composer couldn't send: the words stay in the box.
  notSent: string
  /// No orchestrator yet to send to.
  noOrchestrator: string
  /// Why an answer wasn't taken, by the runner's `what`, its code, or the connection's word; `other` for the rest.
  notTaken: Readonly<Record<string, string>>
  /// First run: what the orchestrator does, and three asks.
  firstRun: { intro: string; prompt: string; asks: readonly string[] }
}
