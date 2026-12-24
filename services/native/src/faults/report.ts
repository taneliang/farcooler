/// What the app reports of a crash, a JavaScript error or a screen that failed
/// to draw (ov-2103), and the only thing about one that is ever kept or sent.
///
/// An error's message can hold anything the app was handling: a ticket's title,
/// an address, a token. So no text of an error's own is read into a report:
///
/// - its class, only when it is one of `CLASSES` (else `Error`);
/// - where it was thrown, as numbers: offsets into the app's own bundle;
/// - the screen, by the app's own name for it;
/// - the app's version and build, and the system's.
///
/// The runner refuses anything that isn't such a name or number
/// (crates/daemon/src/crash_reports.rs `checked`).
///
/// No imports: the Node tests load this file as it is, and a DOM component's
/// page does too (dom/page.tsx).

export interface Frame {
  binary: string
  offset: number
  depth: number
  own: boolean
}

/// `crash.report`'s arguments, by their wire names (proto/farcooler.proto `CrashReport`), but for `times` and `send_id` (send.ts).
export interface Report {
  kind: 'crash' | 'error' | 'screen'
  exception_type?: number
  exception_code?: number
  signal?: number
  exception_name: string
  frames: Frame[]
  app_version: string
  app_build: string
  os: string
  screen?: string
}

export type Build = Pick<Report, 'app_version' | 'app_build' | 'os'>

/// The most frames kept, of the 16 the runner takes.
const FRAMES = 10
const BUNDLE = 'main.jsbundle'
/// The classes an error may be named by. An error's `name` is text anyone can set.
const CLASSES = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'InternalError', 'AbortError', 'CodedError',
])

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const whole = (value: unknown): number | undefined => Number.isSafeInteger(value) ? value as number : undefined

/// A line of a stack, as Hermes and V8 write one (`    at fn (address at main.jsbundle:1:42)`) and as WebKit does (`fn@file:1:42`).
/// Hermes' line is 1 and its column the offset into the bytecode.
const LINE = /^(?:\s+at .+|[^\s@]*@.+):\d+:(\d+)\)?$/
const PLACELESS = /^\s+(?:at .*\(native\)|\.\.\. skipping \d+ frames)$/

/// Where `error` was thrown: its frames' offsets, top first. The message comes before them in the stack, and may
/// itself hold lines that look like frames, so it is cut away first.
export function offsetsOf(error: unknown): number[] {
  const { stack, message } = (error ?? {}) as { stack?: unknown; message?: unknown }
  if (typeof stack !== 'string') return []
  const said = typeof message === 'string' && message ? stack.indexOf(message) : -1
  const lines = (said < 0 ? stack : stack.slice(said + (message as string).length)).trimEnd().split('\n')
  const found: number[] = []
  for (const line of lines.reverse()) {
    const at = LINE.exec(line)
    if (at) found.unshift(Number(at[1]))
    else if (!PLACELESS.test(line)) break
  }
  return found.filter(count).slice(0, FRAMES)
}

export const classOf = (error: unknown): string => {
  const name = (error as { name?: unknown } | null | undefined)?.name
  return typeof name === 'string' && CLASSES.has(name) ? name : 'Error'
}

/// An error a DOM component's page couldn't draw through, as the page tells the native side: a class and numbers
/// (dom/locked-page.tsx). The page's other text never crosses.
export class PageError extends Error {
  readonly offsets: number[]
  constructor(name: unknown, offsets: unknown) {
    super('a page failed to draw')
    this.name = classOf({ name })
    this.offsets = Array.isArray(offsets) ? offsets.filter(count).slice(0, FRAMES) : []
  }
}

/// The report of a JavaScript error, or of a screen it kept from drawing.
export function errorReport(error: unknown, build: Build, screen?: string): Report {
  const page = error instanceof PageError
  const binary = page ? 'page.js' : BUNDLE
  const offsets = page ? error.offsets : offsetsOf(error)
  return {
    kind: screen === undefined ? 'error' : 'screen',
    exception_name: classOf(error),
    // The runner takes no report without a frame.
    frames: (offsets.length ? offsets : [0]).map((offset, depth) => ({ binary, offset, depth, own: true })),
    ...build,
    ...(screen === undefined ? {} : { screen }),
  }
}

const NAME = /^[A-Za-z0-9_.$]{0,128}$/
const BINARY = /^[A-Za-z0-9._+-](?:[A-Za-z0-9._+ -]{0,126}[A-Za-z0-9._+-])?$/
const VERSION = /^[A-Za-z0-9 ._(),-]*$/
const version = (text: unknown, max: number): string => typeof text === 'string' && text.length <= max && VERSION.test(text) ? text : ''

/// What the platform says of itself, as the runner takes it.
export const buildOf = (app: string | null, build: string | null, os: string): Build =>
  ({ app_version: version(app, 64), app_build: version(build, 64), os: version(os, 128) })

/// A crash as the device module read it out of MetricKit (modules/fc-device/ios/CrashSignature.swift), or null for
/// anything else. Only the fields a report has are taken.
export function crashReport(from: unknown): Report | null {
  const c = (from ?? {}) as Record<string, unknown>
  if (c.kind !== 'crash' || !Array.isArray(c.frames)) return null
  const frames: Frame[] = []
  for (const f of c.frames.slice(0, 16) as Record<string, unknown>[]) {
    if (typeof f?.binary !== 'string' || !BINARY.test(f.binary) || !count(f.offset) || !count(f.depth)) return null
    frames.push({ binary: f.binary, offset: f.offset, depth: f.depth, own: f.own === true })
  }
  if (!frames.length) return null
  const numbers = { exception_type: whole(c.exception_type), exception_code: whole(c.exception_code), signal: whole(c.signal) }
  return {
    kind: 'crash',
    ...Object.fromEntries(Object.entries(numbers).filter(([, value]) => value !== undefined)),
    exception_name: typeof c.exception_name === 'string' && NAME.test(c.exception_name) ? c.exception_name : '',
    frames,
    app_version: version(c.app_version, 64),
    app_build: version(c.app_build, 64),
    os: version(c.os, 128),
  }
}
