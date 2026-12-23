/// What the system's own list is handed in the list check (Rows.tsx).

import type { BoardLine } from '@farcooler/glacier-core/select/board'

export interface NativeRowsProps {
  label: string
  lines: readonly BoardLine[]
  onOpen(index: number): void
  age(ms: number): string
  /// A row was made for this line; the answer is called when it goes.
  made(line: string): () => void
}
