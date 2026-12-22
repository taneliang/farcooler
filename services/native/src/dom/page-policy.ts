import { CSP } from './lock'

if (process.env.NODE_ENV === 'production') {
  const policy = document.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = CSP
  document.head.append(policy)
}

// Android's web view may run the page before it has been handed its first
// props. Expo's entry would then stop; with these it starts empty, says it is
// up, and is sent them.
declare global {
  interface Window { $$EXPO_DOM_HOST_OS?: string; $$EXPO_INITIAL_PROPS?: { names: string[]; props: Record<string, never> } }
}
window.$$EXPO_DOM_HOST_OS ??= 'android'
window.$$EXPO_INITIAL_PROPS ??= { names: [], props: {} }
