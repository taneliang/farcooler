// What a view must hold to in the new shell (ov-1510): at most one filled
// primary button, and text that meets WCAG AA contrast. Run in the page.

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

/// The WCAG contrast of each pair: [what, ratio, minimum], from the colors the
/// page actually computed for its own elements and tokens.
export const contrastPairs = page => page.evaluate(() => {
  // A color as [r, g, b, alpha]; the fills are translucent, so each is laid
  // over the surface under it before measuring.
  const rgb = value => {
    const probe = document.createElement('span')
    probe.style.color = value
    document.body.append(probe)
    const [r, g, b, a = 1] = getComputedStyle(probe).color.match(/[\d.]+/g).map(Number)
    probe.remove()
    return [r, g, b, a]
  }
  const token = name => rgb(`var(${name})`)
  const over = ([r, g, b, a], base) => [r, g, b].map((v, i) => v * a + base[i] * (1 - a))
  const lum = ([r, g, b]) => {
    const c = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b)
  }
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
    return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100
  }
  const surfaces = ['--bg-app', '--bg-panel', '--bg-card', '--bg-raised']
  /// The worst of `fg` on each of `fills` laid over each of `bases`.
  const worst = (fg, bases, fills = [null]) => Math.min(...bases.flatMap(base => fills.map(fill => {
    const under = token(base).slice(0, 3)
    const back = fill ? over(token(fill), under) : under
    return ratio(over(token(fg), back), back)
  })))
  const panels = ['--bg-app', '--bg-panel']
  const fills = [null, '--bg-hover', '--bg-selected']
  return [
    ['Main text / surfaces and fills', worst('--text', surfaces, fills), 4.5],
    ['Muted text / surfaces and fills', worst('--text-muted', surfaces, fills), 4.5],
    ['Faint text / surfaces', worst('--text-faint', surfaces), 4.5],
    ['Faint text / selected row', worst('--text-faint', panels, ['--bg-selected']), 4.5],
    ['Primary action label / fill', worst('--on-accent', ['--accent']), 4.5],
    ['Primary action label / hover fill', worst('--on-accent', ['--accent-hover']), 4.5],
    ['Primary action label / pressed fill', worst('--on-accent', ['--accent-pressed']), 4.5],
    ['Link and accent text / surfaces', worst('--accent-text', surfaces), 4.5],
    ['Connected text / status surface', worst('--ok-text', panels, ['--ok-soft']), 4.5],
    ['Lost-session text / status surface', worst('--warn-text', panels, ['--warn-soft']), 4.5],
    ['Danger text / surfaces', worst('--danger-text', surfaces), 4.5],
    ['Danger text / its own surface', worst('--danger-text', panels, ['--danger-soft']), 4.5],
    ['Control edge / surfaces', worst('--control-edge', ['--bg-app', '--bg-panel', '--bg-card']), 3],
    ['Focus ring / surfaces and selection', worst('--focus', surfaces, [null, '--bg-selected']), 3],
    ['Terminal text / terminal surface', worst('--terminal-text', ['--terminal']), 4.5],
  ]
})
