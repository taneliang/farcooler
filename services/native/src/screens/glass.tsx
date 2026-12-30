/// The system's glass behind a control (ov-2236): iOS's alone, from iOS 26 (glass.ios.tsx). Elsewhere nothing is drawn, and
/// the control has a fill of its own.

import type { ReactNode } from 'react'

export const GLASS = false
export const Glass = (_: { radius: number }): ReactNode => null
