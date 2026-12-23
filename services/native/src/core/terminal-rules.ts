/// The core's decisions on what is typed into a terminal (crates/client
/// terminal_input.rs), as a table (ov-2072). The embedded terminal's page has
/// no wasm and must answer each key at once, so the hidden component asks the
/// core every question there is, once, and the page looks the answers up.
/// test/terminal-rules.test.mjs holds the table to the core.
///
/// Only type imports: the Node tests load this file as it is.

import type { TerminalRules } from '@farcooler/web-client/terminal'

type Input = Parameters<TerminalRules['keyAction']>[0]
type Action = ReturnType<TerminalRules['keyAction']>
export const INPUTS: readonly Input[] = ['claiming', 'writable', 'viewing']

export interface RuleTable {
  /// `inputChange`'s answer, by its three arguments.
  change: Record<string, string>
  /// `keyAction`'s, by the first two and whether what is held fits the core's limit.
  key: Record<string, Action>
  /// The most bytes the core holds while a terminal attaches.
  limit: number
  /// The words of what the page can find wrong by itself, by the core's names for them.
  said: Record<string, string>
}

/// More than any limit on keys held: where the core says "no more" to one keystroke.
const PLENTY = 2 ** 30

export function readRules(core: TerminalRules, word: (name: string) => string): RuleTable {
  // The core gives its answer, not its limit: the last size it still holds, by halves.
  let limit = 0
  for (let step = PLENTY; step >= 1; step /= 2) if (core.keyAction('claiming', true, limit, step) === 'buffer') limit += step
  const change: RuleTable['change'] = {}
  const key: RuleTable['key'] = {}
  for (const from of INPUTS) {
    for (const to of INPUTS) for (const held of [false, true]) change[`${from} ${to} ${held}`] = core.inputChange(from, to, held)
    for (const attaching of [false, true]) {
      key[`${from} ${attaching} true`] = core.keyAction(from, attaching, 0, limit)
      key[`${from} ${attaching} false`] = core.keyAction(from, attaching, limit, 1)
    }
  }
  return { change, key, limit, said: Object.fromEntries(['still_attaching', 'writer_keys_refused', 'closed'].map(name => [name, word(name)])) }
}

export const rulesOf = (table: RuleTable): TerminalRules => ({
  inputChange: (from, to, held) => table.change[`${from} ${to} ${held}`]!,
  keyAction: (input, attaching, held, bytes) => table.key[`${input} ${attaching} ${held + bytes <= table.limit}`]!,
})
