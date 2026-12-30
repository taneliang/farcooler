/// A shared screen's hottest elements (ov-2071): the parts of a row that is
/// drawn a screenful at a time. Natively a View and a one-line Text in the
/// theme's style; on the web a plain <div> and <span> with the classes the
/// web's stylesheets draw, since each View or Text react-native-web draws has
/// a component and a dozen hooks of its own, and a Board switched back to has
/// 16 ms for all of them. Everything else is `look`'s (look.ts).
///
/// `as` names another tag for the web, where the element means something
/// there (a list, a paragraph); natively a paragraph (`p`) is a Text that wraps.
///
/// Called, not mounted: an element more, and no component more. (On iOS a Text is one more itself: text.ios.tsx.)

import { createElement, type HTMLAttributes, type ReactElement, type ReactNode } from 'react'
import { View } from 'react-native'

import { Text } from './text'
import { together } from './together'
import { WEB } from './web'

type Web = HTMLAttributes<HTMLElement> & { as?: 'ol' | 'li' | 'p' | 'code' | 'span'; [data: `data-${string}`]: string | boolean | undefined }

export const box = (style: object | undefined, { as, ...web }: Web = {}, ...children: ReactNode[]): ReactElement =>
  WEB ? createElement(as ?? 'div', web, ...children) : createElement(View, { style }, ...children)

export const words = (style: object | undefined, { as, ...web }: Web = {}, ...children: ReactNode[]): ReactElement =>
  WEB ? createElement(as ?? 'span', web, ...children) : createElement(Text, { style, numberOfLines: as === 'p' ? undefined : 1 }, ...children)

/// A row's title: two lines at most, the second never one short word. The web's stylesheets say so for its own.
export const title = (style: object | undefined, web?: Web, ...children: ReactNode[]): ReactElement =>
  WEB ? words(style, web, ...children) : createElement(Text, { style, numberOfLines: 2 }, ...children.map(each => typeof each === 'string' ? together(each) : each))

/// Words that take the lines they need, where nothing else on the page says them in full.
export const lines = (style: object | undefined, web?: Web, ...children: ReactNode[]): ReactElement =>
  WEB ? words(style, web, ...children) : createElement(Text, { style }, ...children)
