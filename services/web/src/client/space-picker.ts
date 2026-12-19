/// What the browser remembers of the pick, per runner. Only a convenience: a
/// browser that won't keep it opens the main workspace.
const KEY = (runner: string) => `fc-space:${runner}`

export function savedSpace(runner: string): string | null {
  try {
    return localStorage.getItem(KEY(runner))
  } catch {
    return null
  }
}

export function saveSpace(runner: string, space: string): void {
  try {
    localStorage.setItem(KEY(runner), space)
  } catch {}
}
