/// The workspace on show: the connection's, or the stand-in runner's.

import { useSyncExternalStore } from 'react'

import { WORKSPACE } from '../fixture'
import type { RunnerSource } from '../runner/source'

const noStatus = (): (() => void) => () => {}

export const useWorkspace = (source: RunnerSource | null): string =>
  useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.workspace ?? null) ?? WORKSPACE
