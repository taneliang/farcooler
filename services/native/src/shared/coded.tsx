/// A question's words in the app (ov-2217): what stands between backticks is a command or a name, drawn in the system's
/// fixed-width font, without them. The web draws the words as they are.
///
/// Called, not mounted, inside the Text whose size, weight and color the words have.

import type { ReactNode } from 'react'

import { Text } from './text'
import type { Theme } from './theme'
import { together } from './together'
import { WEB } from './web'

/// `text` in turns of plain words and code, starting with plain. A backtick with no other stays as written.
export const codeParts = (text: string): string[] => text.split(/`([^`\n]+)`/)

export const coded = (text: string, t: Theme): ReactNode => WEB ? text : !text.includes('`') ? together(text)
  : codeParts(together(text)).map((part, i) => i % 2 ? <Text key={i} style={{ fontFamily: t.type.mono.fontFamily }}>{part}</Text> : part)
