/// The app's web export has no key store, and keeps the stand-in's places in the page's own, so that closing the app and
/// opening it again can be walked (scripts/nav-walk.mjs). Metro gives this to its web bundles alone.

import { PlacesKeeper } from './keep'

export const STAND_IN: string | null = 'stand-in'

export const places = new PlacesKeeper({
  get: () => localStorage.getItem('fc.places'),
  set: value => localStorage.setItem('fc.places', value),
})
