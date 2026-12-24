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

/// The pane's width each time the window turns (the device walk waits on it).
export function useDockLog(source: RunnerSource | null, { width, height, layout: { dock } }: Pick<Room, 'width' | 'height' | 'layout'>): void {
  useEffect(() => { if (source) note?.('runner: dock', { width, height, pane: dock }) }, [source, width, height, dock])
}
