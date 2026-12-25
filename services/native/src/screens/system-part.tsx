/// A system part, and what ov-2088 names in its place (`instead`) if it fails to draw: an update over the air may meet a
/// build whose native half differs. The failure is kept for the owner's runner, as a failed screen's is (faults/).

import { Component, type ReactNode } from 'react'

import { saw } from '../faults/native'

export class SystemPart extends Component<{ of: string; instead: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true } }
  override componentDidCatch(error: unknown): void { saw(error, this.props.of) }
  override render(): ReactNode { return this.state.failed ? this.props.instead : this.props.children }
}
