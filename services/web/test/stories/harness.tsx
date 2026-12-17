/// The page a story is drawn on (ov-1919): `?story=Name` picks one of the file's exports. It renders under
/// `CSPProvider disableStyleElements`, as the shell does, so Base UI writes no style element the policy would refuse.
/// `window.__stories` lists the file's stories for the check, with what each asks of it, and `data-ready` says the story has painted.

import { CSPProvider } from '@base-ui/react/csp-provider'
import { createRoot } from 'react-dom/client'

import type { Meta, Story } from './story'

declare global {
  interface Window { __stories: Record<string, Omit<Story, 'render' | 'name'>> }
}

export function mount(file: { default: Meta } & Record<string, unknown>): void {
  const stories = Object.entries(file).filter((entry): entry is [string, Story] => entry[0] !== 'default')
  window.__stories = Object.fromEntries(stories.map(([name, { focus, click, window, keys }]) => [name, { focus, click, window, keys }]))
  const chosen = new URLSearchParams(location.search).get('story')
  const story = stories.find(([name]) => name === chosen)?.[1]
  const host = document.getElementById('story')!
  if (!story) return
  document.title = `${file.default.title}: ${story.name ?? chosen}`
  createRoot(host).render(<CSPProvider disableStyleElements><div className="story-root">{story.render()}</div></CSPProvider>)
  requestAnimationFrame(() => requestAnimationFrame(() => { document.body.dataset.ready = '' }))
}
