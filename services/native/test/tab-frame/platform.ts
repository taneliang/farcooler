/// Which system the page stands in for, by its title. Imported first: the frame asks as it loads.
import { BackHandler, Platform } from 'react-native'

export const { os, runs } = JSON.parse(decodeURIComponent(document.title))
;(Platform as { OS: string }).OS = os

/// Android's Back, which a browser has none of: the last to ask for it has it first. `left` counts how often the app was left.
export const back = { heard: [] as (() => boolean | null | undefined)[], left: 0 }
Object.assign(BackHandler, {
  exitApp: () => { back.left++ },
  addEventListener: (_: string, listener: () => boolean) => { back.heard.push(listener); return { remove: () => { back.heard.splice(back.heard.indexOf(listener), 1) } } },
})
