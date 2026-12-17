/// The page's one Trusted Types policy (`fc`, src/headers.ts): the scripts it
/// may start besides its own, the push service worker and the shared
/// connection's worker. A second policy of that name is refused, so both take
/// their URL here.

type Policy = { createScriptURL(input: string): string }
type PolicyFactory = { createPolicy(name: string, options: Policy): Policy }

/// No URL at all. A browser reads a worker's options before it parses the URL,
/// so one asked for here says which options it knows, and starts nothing.
export const NO_SCRIPT = 'https://['

const ALLOWED: readonly string[] = Object.freeze(['/web-push-worker.js', __SHARED_WORKER__, NO_SCRIPT])

function makePolicy(): Policy {
  const pass = { createScriptURL: (input: string) => {
    if (!ALLOWED.includes(input)) throw new TypeError(`${input} is not a script of this app`)
    return input
  } }
  return (globalThis as { trustedTypes?: PolicyFactory }).trustedTypes?.createPolicy('fc', pass) ?? pass
}
const policy = Object.freeze(makePolicy())

export const scriptUrl = (path: string): string => policy.createScriptURL(path)
