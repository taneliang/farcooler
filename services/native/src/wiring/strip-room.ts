/// The strip over the foot of a split view's column (strip.tsx), and what that column keeps clear for it (columns.tsx).
export const STRIP = Object.freeze({ height: 48, gap: 8 } as const)
export const STRIP_ROOM = STRIP.height + 2 * STRIP.gap
