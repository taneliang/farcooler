/// The page's one Trusted Types policy (`fc`, src/headers.ts): the scripts it
/// may start besides its own, the push service worker and the shared
/// connection's worker. A second policy of that name is refused, so both take
/// their URL here.

type Policy = { createScriptURL(input: string): string }
type PolicyFactory = { createPolicy(name: string, options: Policy): Policy }

const ALLOWED: readonly string[] = ['/web-push-worker.js', __SHARED_WORKER__]
let policy: Policy | undefined

export function scriptUrl(path: string): string {
  const pass = { createScriptURL: (input: string) => {
    if (!ALLOWED.includes(input)) throw new TypeError(`${input} is not a script of this app`)
    return input
  } }
  policy ??= (globalThis as { trustedTypes?: PolicyFactory }).trustedTypes?.createPolicy('fc', pass) ?? pass
  return policy.createScriptURL(path)
}
