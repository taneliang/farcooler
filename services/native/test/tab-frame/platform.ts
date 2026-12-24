/// Which system the page stands in for, by its title. Imported first: the frame asks as it loads.
import { BackHandler, Platform } from 'react-native'

export const { os, runs } = JSON.parse(decodeURIComponent(document.title))
;(Platform as { OS: string }).OS = os

/// What React Native does with a list under `display: none`, which a browser doesn't (ov-2168):
///
/// - It lays out nothing in there (YogaLayoutableShadowNode::layout), so nothing in it has an `onLayout` as it is hidden.
///   A browser says every size is 0.
/// - On an iPhone the orchestrator's list came back at its start, its newest line (Native run 51677739377). A browser
///   scrolls it back by itself. Which part of iOS does it is not known, so this is what was seen and no rule of its code.
const hiddenAbove = (node: Element): Element | null => {
  for (let up = node.parentElement; up; up = up.parentElement) if (getComputedStyle(up).display === 'none') return up
  return null
}
const Observer = window.ResizeObserver
window.ResizeObserver = class extends Observer {
  constructor(heard: ResizeObserverCallback) {
    super((entries, self) => heard(entries.filter(({ target }) => {
      const over = hiddenAbove(target)
      if (os === 'ios' && target.matches('[data-testid="pane-thread"]') && over instanceof HTMLElement) {
        const { display } = over.style
        over.style.display = 'flex'
        target.scrollTop = 0
        over.style.display = display
      }
      return !over
    }), self))
  }
}

/// Android's Back, which a browser has none of: the last to ask for it has it first. `left` counts how often the app was left.
export const back = { heard: [] as (() => boolean | null | undefined)[], left: 0 }
Object.assign(BackHandler, {
  exitApp: () => { back.left++ },
  addEventListener: (_: string, listener: () => boolean) => { back.heard.push(listener); return { remove: () => { back.heard.splice(back.heard.indexOf(listener), 1) } } },
})
