/// What a ticket's embedded pages ask.

import { useMemo } from 'react'

import type { CoreValue } from '../core/CoreProvider'
import type { RuleTable } from '../core/terminal-rules'
import { fixturePages } from '../runner/fixture-pages'
import { bridgedPages } from '../runner/pages'
import type { RunnerSource } from '../runner/source'

export function usePages(core: CoreValue, source: RunnerSource | null, rules: RuleTable) {
  return useMemo(() => source ? bridgedPages({
    call: core.call, events: core.runner.pages, link: () => source.link, onLink: source.onStatus, closed: rules.said.closed!,
  }) : fixturePages(), [source, core, rules])
}
