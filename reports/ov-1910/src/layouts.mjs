// Each option as data: what is on the screen, at each size and posture. mock.mjs draws it.
export const DEVICES = {
  phone: { w: 382, h: 580, name: 'Phone, or the iPhone Duo folded (382 × 580)' },
  short: { w: 594, h: 368, name: 'Duo folded, sideways (594 × 368)' },
  p669: { w: 669, h: 867, name: 'Duo open, upright (669 × 867)' },
  m834: { w: 834, h: 1210, name: 'iPad 11″ upright (834 × 1210)' },
  d951: { w: 951, h: 585, name: 'Duo open, sideways (951 × 585)' },
  l1210: { w: 1210, h: 834, name: 'iPad 11″ sideways (1210 × 834)' },
  x1376: { w: 1376, h: 1032, name: 'iPad 13″ sideways (1376 × 1032)' },
}
export const SCENES = {
  needs: 'Needs you',
  ticket: 'A ticket’s page',
  orch: 'The orchestrator',
  term: 'Terminals side by side',
}
const ACTIVE = { needs: 'needs', ticket: 'board', orch: 'orch', term: 'term' }
const FOLD_V = { dir: 'v', at: 475, label: 'fold' }
const FOLD_H = { dir: 'h', at: 433, label: 'fold' }

/// The page is one column: a phone, or the Duo's cover sideways. Same in every option.
function single(scene, dev) {
  const bar = dev === 'phone'
  const col = { needs: { k: 'needsOne', narrow: bar }, ticket: { k: 'ticket', back: bar }, orch: { k: 'orch' }, term: { k: 'term', i: 0 } }[scene]
  return { active: ACTIVE[scene], tabbar: bar, rail: !bar, items: [col] }
}

const list = (scene, w, extra = {}) => scene === 'ticket' ? { k: 'board', w, ...extra } : { k: 'needs', w, open: false, ...extra }
const detail = (scene, extra = {}) => scene === 'ticket' ? { k: 'ticket', ...extra } : { k: 'nd', ...extra }
const base = (scene, rest) => ({ active: ACTIVE[scene], rail: true, ...rest })

/// Option 1: two-up. A list and what it opened, side by side; the orchestrator is a sheet until there is room.
function twoUp(scene, dev) {
  if (dev === 'phone' || dev === 'short') return single(scene, dev)
  if (dev === 'p669') {
    if (scene === 'orch') return { active: 'orch', tabbar: true, items: [{ k: 'orch' }] }
    if (scene === 'term') return { active: 'term', tabbar: true, items: [{ stack: [{ k: 'term', i: 0 }, { k: 'term', i: 1 }] }], fold: FOLD_H }
    return { active: ACTIVE[scene], tabbar: true, fold: FOLD_H, items: [{ stack: [{ ...list(scene, 0, { narrow: true }), w: undefined, fw: 1 }, { ...detail(scene), fw: 1 }] }] }
  }
  const wide = dev === 'l1210' || dev === 'x1376'
  const paneW = dev === 'x1376' ? 456 : 380
  const fold = dev === 'd951' ? FOLD_V : undefined
  const listW = dev === 'd951' ? 403 : dev === 'x1376' ? 320 : 300
  if (scene === 'term') {
    if (dev === 'm834') return base(scene, { items: [{ stack: [{ k: 'term', i: 0 }, { k: 'term', i: 1 }] }] })
    if (dev === 'd951') return base(scene, { fold, items: [{ k: 'term', i: 0, w: 403 }, { k: 'term', i: 1 }] })
    return base(scene, { items: [{ k: 'term', i: 0 }, { k: 'term', i: 1 }, ...(dev === 'x1376' ? [{ k: 'orch', w: paneW }] : [])] })
  }
  const l = list(scene, listW), d = detail(scene)
  if (scene === 'orch') {
    const l2 = list('needs', listW, { dim: !wide })
    if (wide) return base(scene, { items: [l2, { k: 'nd' }, { k: 'orch', w: paneW }] })
    return base(scene, { fold, scrim: true, sheet: { k: 'orch', w: 420 }, items: [l2, { k: 'nd', dim: true }] })
  }
  return base(scene, { fold, items: wide ? [l, d, { k: 'orch', w: paneW }] : [l, d] })
}

/// Option 2: the orchestrator stays beside. One column of page and the orchestrator, always, from the iPad up.
function beside(scene, dev) {
  if (dev === 'phone' || dev === 'short') return single(scene, dev)
  if (dev === 'p669') return { active: ACTIVE[scene], tabbar: true, fold: FOLD_H, items: [scene === 'term' ? { k: 'term', i: 0 } : { k: scene === 'needs' ? 'needsOne' : scene === 'orch' ? 'orch' : 'ticket', back: true }] }
  if (dev === 'x1376') {
    if (scene === 'term') return base(scene, { items: [{ k: 'term', i: 0 }, { k: 'term', i: 1 }, { k: 'orch', w: 456 }] })
    return base(scene, { items: [list(scene, 320), detail(scene), { k: 'orch', w: 456 }] })
  }
  const paneW = { m834: 340, d951: 360, l1210: 400 }[dev]
  const fold = dev === 'd951' ? FOLD_V : undefined
  const page = scene === 'term' ? { k: 'term', i: 0 } : scene === 'ticket' ? { k: 'ticket', back: true } : { k: 'needsOne' }
  const items = [page]
  if (scene === 'term' && dev === 'l1210') items.push({ k: 'term', i: 1 })
  items.push({ k: 'orch', w: dev === 'd951' ? 475 - 72 + 0 : paneW })
  if (dev === 'd951') { items[0].w = 403; items[1].w = undefined }
  return base(scene, { fold, items })
}

/// Option 3: panels. Every thing is a panel with a minimum width; as many fit as there is room, the rest scroll in.
function panels(scene, dev) {
  if (dev === 'phone' || dev === 'short') return single(scene, dev)
  if (dev === 'p669') {
    const spec = single(scene, 'phone'); spec.items = [{ ...spec.items[0], back: true }]
    return { ...spec, peek: { label: scene === 'needs' ? 'Open item' : scene === 'term' ? 'Terminal 2' : scene === 'ticket' ? 'Orchestrator' : 'Ticket', w: 36 }, dots: [0, 1, 2], dotOn: 0, fold: FOLD_H }
  }
  const fold = dev === 'd951' ? FOLD_V : undefined
  const l = list(scene, dev === 'd951' ? 403 : 320), d = detail(scene)
  if (scene === 'term') {
    if (dev === 'm834') return base(scene, { items: [{ k: 'term', i: 0 }], peek: { label: 'Terminal 2 · Shell', w: 80 } })
    if (dev === 'd951') return base(scene, { fold, items: [{ k: 'term', i: 0, w: 403 }, { k: 'term', i: 1 }] })
    if (dev === 'l1210') return base(scene, { items: [{ k: 'term', i: 0 }, { k: 'term', i: 1 }], peek: { label: 'Terminal 3', w: 56 } })
    return base(scene, { items: [{ k: 'term', i: 0 }, { k: 'term', i: 1 }, { k: 'term', i: 2 }] })
  }
  if (scene === 'orch') {
    if (dev === 'm834') return base(scene, { peekL: { label: 'Ticket list', w: 44 }, items: [{ k: 'nd', w: 340 }, { k: 'orch' }] })
    if (dev === 'd951') return base(scene, { fold, items: [{ k: 'nd', w: 403 }, { k: 'orch' }] })
    return base(scene, { items: [{ k: 'needs', w: 300 }, { k: 'nd' }, { k: 'orch', w: dev === 'x1376' ? 456 : 380 }] })
  }
  if (dev === 'm834') return base(scene, { items: [l, d], peek: { label: 'Orchestrator', w: 44 } })
  if (dev === 'd951') return base(scene, { fold, items: [l, d], peek: { label: 'Orchestrator', w: 44 } })
  return base(scene, { items: [l, d, { k: 'orch', w: dev === 'x1376' ? 456 : 380 }], ...(dev === 'x1376' ? { peek: { label: 'Terminal', w: 44 } } : {}) })
}

export const OPTIONS = {
  1: { name: 'Two-up', fn: twoUp },
  2: { name: 'Orchestrator beside', fn: beside },
  3: { name: 'Panels', fn: panels },
}
export const specFor = (option, scene, dev) => OPTIONS[option].fn(scene, dev)
