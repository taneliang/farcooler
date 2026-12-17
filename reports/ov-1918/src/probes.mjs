// Run in the page (page.evaluate): what a person would trip over on this screen, measured, and every type, icon,
// radius, spacing and motion value in use that ov-1741's tokens (tokens.css) don't name. `touch` judges targets
// at 44 px (Apple's HIG, and WCAG 2.5.5) and inputs at 16 px (below that iOS Safari zooms on focus); otherwise
// targets at 24 px (WCAG 2.5.8).
export function probe({ touch }) {
  const px = v => Math.round(parseFloat(v) * 10) / 10
  const TYPE = new Set([12, 13, 15, 20, 28, 44])
  const SPACE = new Set([0, 1, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48])
  const RADIUS = new Set([0, 4, 6, 8, 12, 999])
  const DUR = new Set([0, 0.09, 0.15, 0.22, 0.8, 1.2, 2.6])
  const ICON = new Set([16, 18])
  const visible = el => {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return false
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false
    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false
    return true
  }
  const name = el => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.') : ''
    const words = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls ? '.' + cls : ''}${words ? ` “${words}”` : ''}`
  }
  const all = [...document.querySelectorAll('body *')].filter(visible)
  const out = { title: document.title, url: location.search + location.hash }

  // Sideways scroll, and what sticks out past the right edge.
  const root = document.scrollingElement
  out.sideways = root.scrollWidth > innerWidth + 1 ? root.scrollWidth - innerWidth : 0
  out.pastRight = all.filter(el => el.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(el).position !== 'fixed')
    .filter(el => !el.closest('.xterm, [style*="overflow"]')).slice(0, 8).map(el => `${name(el)} → ${Math.round(el.getBoundingClientRect().right)}`)

  // Text cut off without an ellipsis, and text that ellipsizes.
  out.clipped = []
  out.ellipsized = 0
  for (const el of all) {
    if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue
    if (el.closest('.xterm')) continue
    const cs = getComputedStyle(el)
    const over = el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
    if (!over) continue
    if (cs.textOverflow === 'ellipsis') out.ellipsized++
    else if (cs.overflowX === 'hidden' || cs.overflow === 'hidden') out.clipped.push(name(el))
  }
  out.clipped = out.clipped.slice(0, 10)

  // Targets.
  const interactive = all.filter(el => el.matches('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=option], [role=menuitem], [role=link], [role=switch], [role=checkbox]'))
    .filter(el => !el.closest('.xterm') && !el.closest('p, li.prose, .g-prose, .markdown'))
  const min = touch ? 44 : 24
  out.smallTargets = interactive.map(el => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width < min || r.height < min)
    .map(({ el, r }) => `${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}`).slice(0, 20)
  out.targetCount = interactive.length

  // Inputs that zoom on iOS.
  out.zoomInputs = all.filter(el => el.matches('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea, select, [contenteditable=true]'))
    .filter(el => !el.closest('.xterm'))
    .filter(el => px(getComputedStyle(el).fontSize) < 16).map(el => `${name(el)} ${getComputedStyle(el).fontSize}`)

  // Type, weights, radius, spacing, icons, motion, and button heights, with where each off-token value is.
  const tally = (map, key, el) => {
    const k = String(key)
    const e = map[k] ?? (map[k] = { n: 0, at: [] })
    e.n++
    if (e.at.length < 3) e.at.push(name(el))
  }
  const type = {}, weight = {}, radius = {}, space = {}, icons = {}, motion = {}, buttons = {}, family = {}
  for (const el of all) {
    const cs = getComputedStyle(el)
    const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
    if (hasText && !el.closest('.xterm')) {
      const fs = px(cs.fontSize)
      if (!TYPE.has(fs)) tally(type, `${fs}px`, el)
      if (!['400', '600'].includes(cs.fontWeight)) tally(weight, cs.fontWeight, el)
      const fam = cs.fontFamily.split(',')[0].trim()
      tally(family, fam, el)
    }
    for (const side of ['TopLeft']) {
      const r = px(cs[`border${side}Radius`])
      if (r && !RADIUS.has(r) && !cs[`border${side}Radius`].includes('%') && r < 900) tally(radius, `${r}px`, el)
    }
    for (const prop of ['paddingTop', 'paddingLeft', 'gap', 'rowGap', 'marginTop', 'marginBottom']) {
      const v = cs[prop]
      if (!v || v === 'normal' || v === 'auto') continue
      const n = Math.abs(px(v))
      if (!SPACE.has(n)) tally(space, `${prop.replace(/Top|Left|Bottom/, '')} ${n}px`, el)
    }
    if (el.tagName.toLowerCase() === 'svg' && !el.closest('.xterm')) {
      const r = el.getBoundingClientRect()
      const s = `${Math.round(r.width)}×${Math.round(r.height)}`
      if (!(ICON.has(Math.round(r.width)) && Math.round(r.width) === Math.round(r.height))) tally(icons, s, el.parentElement ?? el)
    }
    const durs = cs.transitionDuration.split(',').map(d => parseFloat(d))
    for (const d of durs) if (!DUR.has(Math.round(d * 100) / 100)) tally(motion, `transition ${d}s`, el)
    const ad = parseFloat(cs.animationDuration)
    if (cs.animationName !== 'none' && !DUR.has(Math.round(ad * 100) / 100)) tally(motion, `animation ${cs.animationName} ${ad}s`, el)
    if (el.matches('button, [role=button]') && !el.closest('.xterm')) {
      const h = Math.round(el.getBoundingClientRect().height)
      tally(buttons, `${h}px ${cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? 'ghost' : 'filled/bg'} r${px(cs.borderTopLeftRadius)}`, el)
    }
  }
  Object.assign(out, { type, weight, radius, space, icons, motion, buttons, family })

  // What the window says: toasts, banners and status lines on show.
  out.notices = all.filter(el => el.matches('[role=status], [role=alert], .ui-toast, .banner, [aria-live]') && el.textContent.trim())
    .map(el => el.textContent.trim().replace(/\s+/g, ' ').slice(0, 120)).slice(0, 6)
  // Filled (accent) buttons on show: ov-1751 allows one.
  out.filled = interactive.filter(el => el.matches('button, [role=button]')).filter(el => {
    const bg = getComputedStyle(el).backgroundColor
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    return el.classList.contains('primary') || el.matches('.ui-button[data-variant=primary], .ui-button-primary') || (accent && bg && bg.includes(accent))
  }).map(name)
  out.headings = [...document.querySelectorAll('h1, h2, h3')].filter(visible).map(h => `${h.tagName} ${px(getComputedStyle(h).fontSize)}px ${h.textContent.trim().slice(0, 40)}`).slice(0, 8)
  return out
}
