// What a view must hold to in the new shell (ov-1510): at most one filled
// primary button. Run in the page.

/// The visible buttons and links filled with the accent, by their words.
/// Judged by the colors they settle on: a button's background fades
/// (app.css), so one just demoted still computes the accent until the fade
/// moves, and one just promoted doesn't yet (ov-1525).
export const filledButtons = page => page.evaluate(() => {
  for (const fade of document.getAnimations()) if (fade instanceof CSSTransition) fade.finish()
  const probe = document.createElement('span')
  probe.style.background = 'var(--accent)'
  document.body.append(probe)
  const accent = getComputedStyle(probe).backgroundColor
  probe.remove()
  return [...document.querySelectorAll('button, a, [role="button"]')]
    .filter(el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getClientRects().length)
    .filter(el => getComputedStyle(el).backgroundColor === accent)
    .map(el => (el.id ? `#${el.id} ` : '') + (el.textContent ?? '').trim().slice(0, 40))
})
