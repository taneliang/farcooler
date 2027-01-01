/// A topic drawn from a copy the app kept between launches (ov-2207), until the
/// runner's first snapshot of it arrives. It is told by its cursor, which says
/// when the copy was read and is never sent to a runner: a topic is opened with
/// no cursor, and its snapshot brings the runner's own.

import type { State } from '../store/store'

const KEPT = 'kept:'

export const keptCursor = (at: number): string => `${KEPT}${at}`

/// When the kept copy under `cursor` was read, in ms; null for a runner's own cursor.
export const keptAt = (cursor: string | null | undefined): number | null =>
  cursor?.startsWith(KEPT) ? Number(cursor.slice(KEPT.length)) : null

/// Whether a kept Needs you or agents list is still on show. Its needs and terminals may be gone, so the app writes
/// nothing meanwhile, and its buttons say so: one condition for both. A copy that is only put aside is another
/// workspace's, and holds nothing of this one's.
export const writesHeld = (state: State): boolean =>
  Object.entries(state.topics).some(([key, topic]) => (key === 'needs' || key.startsWith('agents:')) && topic.status !== 'aside' && keptAt(topic.cursor) !== null)
