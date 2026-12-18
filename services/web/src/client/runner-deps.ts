import type { WebRunner } from 'fc-web'
import type { RunnerDeps } from './fleet'
import type { Reconnector } from './reconnect'
import type { RunnerConn } from './tunnel'

/// What reads and answers for the runner `rec` is connected to.
export function depsOf(rec: Reconnector<WebRunner, RunnerConn>): RunnerDeps {
  const live = (): WebRunner => {
    const current = rec.current
    if (!current) throw new Error('closed')
    return current
  }
  return {
    list: async () => await live().needsYou(),
    ask: async (terminal, ask, option) => await live().answer(terminal, ask, option),
    decide: async (task, body) => await live().answerDecision(task, body),
    task: async id => await live().task(id),
    note: async (id, body) => await live().addNote(id, body),
  }
}
