/// The local test setup's log, in a test build: a normal one logs nothing.

import { useEffect } from 'react'

import type { nativeGlacier } from '../glacier'
import type { RunnerSource } from '../runner/source'
import type { Room } from '../screens/room'
import { testSetup } from '../test-setup'

/// Null in a normal build.
export const note = testSetup?.note ?? null

/// What a real runner's Needs you and thread hold: only a test build has the code (test-setup/watch.ts).
export function useRunnerLog(source: RunnerSource | null, glacier: ReturnType<typeof nativeGlacier>, workspace: string): void {
  useEffect(() => source ? testSetup?.watchNeeds(glacier) : undefined, [glacier, source])
  useEffect(() => source ? testSetup?.watchThread(glacier, workspace) : undefined, [glacier, source, workspace])
}

/// The list's width beside what is open, each time the window turns (the device walk waits on it).
export function useColumnsLog(source: RunnerSource | null, { width, height, layout: { list } }: Pick<Room, 'width' | 'height' | 'layout'>): void {
  useEffect(() => { if (source) note?.('runner: columns', { width, height, list: list ?? null }) }, [source, width, height, list])
}
