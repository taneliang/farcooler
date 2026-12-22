/// An element's look in a shared screen (ov-2005): on the web the classes the
/// web's stylesheets draw and its `data-` attributes, with any web-only
/// property; natively the theme's style.

import { WEB } from './web'

export interface Web { c?: string; data?: Record<string, string | boolean | undefined>; [prop: string]: unknown }

export function look(style: object | undefined, web: Web = {}): object {
  if (!WEB) return style === undefined ? {} : { style }
  const { c, data, ...rest } = web
  // react-native-web's way to a class it didn't make (`$$css`).
  return { ...rest, ...(c ? { style: { $$css: true, c } } : {}), ...(data ? { dataSet: data } : {}) }
}
