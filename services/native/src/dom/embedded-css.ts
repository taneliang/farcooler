// The stylesheets of a ticket's embedded pages (ov-2072), in the order services/web/scripts/styles.mjs joins them,
// without the frame's, which neither page draws.
import '@xterm/xterm/css/xterm.css'
import '@farcooler/web-client/tokens.css'
import '@farcooler/web-client/components.css'
import '@farcooler/web-client/app.css'
import '@farcooler/web-client/glacier/glacier.css'
import type { CSSProperties } from 'react'

/// The page's box. Its content starts where the native page's does around it (shared/Ticket.tsx), `edge` px in (theme.ts).
export const pageBox = (edge: number): CSSProperties => ({ '--page-pad': `${edge}px`, display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, flex: 1 }) as CSSProperties
