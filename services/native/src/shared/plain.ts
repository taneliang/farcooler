/// A shared screen's hottest elements (ov-2071): the parts of a row that is
/// drawn a screenful at a time. Natively a View and a one-line Text in the
/// theme's style; on the web a plain <div> and <span> with the classes the
/// web's stylesheets draw, since each View or Text react-native-web draws has
/// a component and a dozen hooks of its own, and a Board switched back to has
/// 16 ms for all of them. Everything else is `look`'s (look.ts).
///
/// Called, not mounted: an element more, and no component more.

import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from 'react'
import { Text, View } from 'react-native'

import { WEB } from './web'

type Web = HTMLAttributes<HTMLElement> & { [data: `data-${string}`]: string | boolean | undefined }

export const box = (style: object | undefined, web?: Web, ...children: ReactNode[]): ReactElement =>
  WEB ? createElement('div', web, ...children) : createElement(View, { style }, ...children)

export const words = (style: object | undefined, web?: Web, ...children: ReactNode[]): ReactElement =>
  WEB ? createElement('span', web, ...children) : createElement(Text, { style, numberOfLines: 1 }, ...children)

/// Words that take the lines they need, where nothing else on the page says them in full.
export const lines = (style: object | undefined, web?: Web, ...children: ReactNode[]): ReactElement =>
  WEB ? words(style, web, ...children) : createElement(Text, { style }, ...children)
