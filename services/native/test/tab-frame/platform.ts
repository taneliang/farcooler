/// Which system the page stands in for, by its title. Imported first: the frame asks as it loads.
import { BackHandler, Platform } from 'react-native'

export const { os, runs } = JSON.parse(decodeURIComponent(document.title))
;(Platform as { OS: string }).OS = os

/// What React Native does with a list under `display: none`, which a browser doesn't (ov-2168):
///
/// - It lays out nothing in there (YogaLayoutableShadowNode::layout), so nothing in it has an `onLayout` as it is hidden.
///   A browser says every size is 0.
/// - On an iPhone the orchestrator's list came back at its start, its newest line (Native run 51677739377). A browser
///   scrolls it back by itself. Which part of iOS does it is not known, so here every hidden list comes back at its
///   start, the harshest it could be: the app has to put each one back itself (ov-2169).
const hiddenAbove = (node: Element): HTMLElement[] => {
  const over: HTMLElement[] = []
  for (let up = node.parentElement; up; up = up.parentElement) if (getComputedStyle(up).display === 'none') over.push(up)
  return over
}
/// Takes a hidden element's scroll, which a browser does only for one with a size. It gets it out of the flow: beside the
/// page, a pane shown for this took all the page's width, and cut short the scroll of whatever showed there (ov-2169).
function toStart(target: Element, over: HTMLElement[]): void {
  const was = over.map(({ style }) => style.cssText)
  for (const { style } of over) style.cssText += ';display:flex !important;position:absolute !important;inset:0 !important'
  target.scrollTop = 0
  over.forEach(({ style }, i) => { style.cssText = was[i] })
}
/// A browser holds what is in view as what is over it grows (scroll anchoring). Neither system does, so the app has to (ov-2170).
document.head.appendChild(document.createElement('style')).textContent = '* { overflow-anchor: none !important }'
const Observer = window.ResizeObserver
window.ResizeObserver = class extends Observer {
  constructor(heard: ResizeObserverCallback) {
    super((entries, self) => heard(entries.filter(({ target }) => {
      const over = hiddenAbove(target)
      if (os === 'ios' && over.length && /auto|scroll/.test(getComputedStyle(target).overflowY)) toStart(target, over)
      return !over.length
    }), self))
  }
}

/// Android's Back, which a browser has none of: the last to ask for it has it first. `left` counts how often the app was left.
export const back = { heard: [] as (() => boolean | null | undefined)[], left: 0 }
Object.assign(BackHandler, {
  exitApp: () => { back.left++ },
  addEventListener: (_: string, listener: () => boolean) => { back.heard.push(listener); return { remove: () => { back.heard.splice(back.heard.indexOf(listener), 1) } } },
})
