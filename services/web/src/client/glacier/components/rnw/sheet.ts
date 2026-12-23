/// Where react-native-web writes its CSS (ov-2005), before it first does.
///
/// It would put a <style> element in <head>, which the page's style-src
/// (the build's one stylesheet, src/headers.ts) refuses: none of its rules
/// would apply and the page would report a violation. It takes the sheet of
/// any element with its id instead, so it gets a constructed sheet, which the
/// policy doesn't cover, adopted by the document. Its rules go in a layer under
/// every rule of ours, so the app's stylesheets always win, and glacier.css
/// reverts its element resets inside a shared screen (`.g-rn`).
///
/// It must run before react-native-web loads, whose StyleSheet asks for the
/// sheet as the module loads: each screen's kit (screens/needs-kit.tsx, board-kit.tsx) imports it first.

const ID = 'react-native-stylesheet'

if (typeof document !== 'undefined' && 'adoptedStyleSheets' in document && !document.getElementById(ID)) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync('@layer rnw {}')
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  const holder = document.createElement('template')
  holder.id = ID
  // The layer's block: react-native-web reads `cssRules` and calls `insertRule`, which it has.
  Object.defineProperty(holder, 'sheet', { value: sheet.cssRules[0] })
  document.head.append(holder)
}

export {}
