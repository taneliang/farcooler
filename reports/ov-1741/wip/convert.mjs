// One-off: rewrite app.css, chat.css, shell.css onto the new tokens.
import { readFileSync, writeFileSync } from 'node:fs'

const sp = n => n === 1 ? '--hairline' : n === 2 ? '--sp-0' : n <= 5 ? '--sp-1' : n <= 9 ? '--sp-2' : n <= 13 ? '--sp-3' : n <= 17 ? '--sp-4' : n <= 22 ? '--sp-5' : n <= 27 ? '--sp-6' : n <= 34 ? '--sp-8' : n <= 42 ? '--sp-10' : n <= 52 ? '--sp-12' : null
const size = n => n <= 12.5 ? '--fs-sm' : n <= 14 ? '--fs-body' : n <= 18 ? '--fs-lg' : '--fs-xl'
const radius = n => n <= 5 ? '--r-sm' : n <= 8 ? '--r-md' : n <= 10 ? '--r-lg' : n <= 22 ? '--r-xl' : '--r-pill'
const weight = w => Number(w) >= 600 ? '--w-strong' : '--w-regular'

function convert(prop, value) {
  let v = value
  const colorProp = prop === 'color' || prop === 'stroke' && false
  // Old names.
  v = v.replace(/var\(--(button-bg|accent)\)/g, (m, n) => colorProp ? 'var(--accent-text)' : 'var(--accent)')
  v = v.replace(/var\(--danger\)/g, colorProp ? 'var(--danger-text)' : 'var(--danger)')
  const names = {
    'button-text': 'on-accent', bg: 'bg-panel', 'bg-alt': 'bg-card', canvas: 'bg-panel', surface: 'bg-panel', card: 'bg-card',
    chip: 'bg-selected', 'chip-hover': 'bg-pressed', rail: 'bg-app', 'text-2': 'text-muted', muted: 'text-muted', rule: 'border',
    selected: 'bg-selected', 'selected-text': 'text', good: 'ok-text', ok: 'ok-text', 'good-bg': 'ok-soft', attention: 'warn-text',
    amber: 'warn-text', 'attention-bg': 'warn-soft', 'term-bg': 'terminal', shadow: 'shadow-3', sans: 'font-ui', mono: 'font-mono',
    normal: 'w-regular', medium: 'w-regular', semibold: 'w-strong', bold: 'w-strong',
    'radius-small': 'r-sm', 'radius-control': 'r-md', 'radius-panel': 'r-lg', 'radius-pill': 'r-pill',
    s1: 'sp-1', s2: 'sp-2', s3: 'sp-3', s4: 'sp-4', s5: 'sp-5', s6: 'sp-6', s8: 'sp-8', s10: 'sp-10', s12: 'sp-12',
  }
  const types = { meta: 'sm', small: 'sm', label: 'body', body: 'body', section: 'lg', title: 'xl' }
  v = v.replace(/var\(--type-(\w+)\)/g, (_, t) => `var(--fs-${types[t]}) / var(--lh-body)`)
  v = v.replace(/var\(--([\w-]+)\)/g, (m, n) => names[n] ? `var(--${names[n]})` : m)
  v = v.replace(/ui-monospace, "SF Mono", Menlo(, Consolas)?, monospace|(?<![-\w])monospace(?![-\w])/g, 'var(--font-mono)')

  const num = '(\\d*\\.?\\d+)'
  if (prop === 'font') {
    v = v.replace(new RegExp(`^([1-9]00) `), (_, w) => `var(${weight(w)}) `)
    v = v.replace(new RegExp(`${num}(px|em)(?=\\/|\\s|$)`), (m, n, u) => u === 'em' ? 'var(--fs-inline-code)' : `var(${Number(n) === 20 && value.includes('600') ? '--fs-code' : size(Number(n))})`)
    v = v.replace(/\/\s*(1\.\d+)/, (_, n) => `/ var(${Number(n) <= 1.35 ? '--lh-tight' : '--lh-prose'})`)
  } else if (prop === 'font-size') {
    v = v.replace(/^([\d.]+)px$/, (_, n) => `var(${size(Number(n))})`).replace(/^1\.625rem$/, 'var(--fs-xl)')
      .replace(/^1\.3em$/, 'var(--fs-prose-h1)').replace(/^1\.15em$/, 'var(--fs-prose-h2)').replace(/^1em$/, 'inherit')
  } else if (prop === 'font-weight') {
    v = v.replace(/^([1-9]00)$/, (_, w) => `var(${weight(w)})`)
  } else if (prop === 'line-height') {
    v = v.replace(/^1\.[0-3]\d?$/, 'var(--lh-tight)').replace(/^1\.[4-9]\d?$/, 'var(--lh-prose)').replace(/^(1\.25|2)rem$/, 'var(--lh-body)')
  } else if (prop === 'letter-spacing') {
    v = v.replace(/^-0?\.0\d+em$/, 'var(--head-tracking)').replace(/^\.06em$|^0?\.08em$/, 'var(--code-tracking)').replace(/^0?\.25em$/, 'var(--compare-tracking)')
  } else if (/radius/.test(prop)) {
    v = v.replace(/([\d.]+)px/g, (_, n) => `var(${radius(Number(n))})`)
  } else if (/^(padding|margin|gap|row-gap|column-gap|inset|top|right|bottom|left|padding-|margin-|scroll-padding)/.test(prop)) {
    const imp = /\s*!important$/.test(v)
    const parts = v.replace(/\s*!important$/, '').match(/(?:[a-z]+\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|[^\s]+)/g)
    v = parts.map((part, i) => part.replace(/(-?)(?<![\w.-])(\d+)px|(-)(\d+)px/g, (m, neg, n, neg2, n2) => {
      let px = Number(n ?? n2)
      if (px === 0) return '0'
      const minus = neg || neg2
      // A vertical padding of 5 to 7px is the tight step, a horizontal one the next.
      if (prop === 'padding' && px >= 5 && px <= 7 && (i === 0 || i === 2) && parts.length > 1) px = 4
      const token = sp(px)
      if (!token) return m
      return minus ? `calc(-1 * var(${token}))` : `var(${token})`
    })).join(' ') + (imp ? ' !important' : '')
  } else if (/^(border|outline)(-top|-right|-bottom|-left|-inline-start)?(-width)?$|^box-shadow$/.test(prop)) {
    v = v.replace(/(?<![\w.-])1px/g, 'var(--hairline)').replace(/(?<![\w.-])1\.5px/g, 'var(--stroke)')
      .replace(/(?<![\w.-])2px/g, 'var(--focus-w)').replace(/(?<![\w.-])3px/g, 'var(--quote-w)')
  } else if (prop === 'outline-offset') {
    v = v.replace(/^-2px$/, 'calc(-1 * var(--focus-w))').replace(/^2px$/, 'var(--focus-offset)').replace(/^-1px$/, 'calc(-1 * var(--hairline))').replace(/^1px$/, 'var(--hairline)')
  } else if (prop === 'text-underline-offset') {
    v = 'var(--underline-offset)'
  } else if (prop === 'stroke-width') {
    v = v
  } else if (prop === 'transition') {
    v = v.replace(/(?<![\w])0?\.12s/g, 'var(--dur-1) var(--ease-out)').replace(/(?<![\w])0?\.15s/g, 'var(--dur-2) var(--ease-out)')
  } else if (prop === 'animation') {
    v = v.replace(/1\.6s|1\.2s/, 'var(--dur-pulse)').replace(/2\.6s/, 'var(--dur-pulse-slow)')
  } else if (prop === 'opacity') {
    v = v.replace(/^0?\.45$|^0?\.5$|^0?\.55$/, 'var(--opacity-disabled)').replace(/^0?\.6$/, 'var(--opacity-dim)')
  }
  return v
}

for (const file of ['src/client/app.css', 'src/client/chat.css', 'src/client/shell.css']) {
  let css = readFileSync(file, 'utf8')
  // Leave comments alone; rewrite declaration by declaration.
  css = css.split(/(\/\*[\s\S]*?\*\/)/).map((piece, i) => i % 2 ? piece : piece.replace(
    /([{;]\s*)(--[\w-]+|[a-z-]+)(\s*:\s*)([^;{}]+?)(\s*)(?=[;}])/g,
    (m, lead, prop, colon, value, tail) => {
      const p = prop
      let out = value
      const colorProp = p === 'color'
      out = convert(p, value)
      return `${lead}${prop}${colon}${out}${tail}`
    })).join('')
  // `color:` reads the text variants of the accent and danger.
  css = css.replace(/([{;]\s*color\s*:\s*)var\(--accent\)/g, '$1var(--accent-text)').replace(/([{;]\s*color\s*:\s*)var\(--danger\)/g, '$1var(--danger-text)')
  writeFileSync(file, css)
}
